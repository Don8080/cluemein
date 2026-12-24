// Live play sessions: Waiting Room (A2), presence, automatic role
// assignment, and the board (C1) with turn-locked clicking.
//
// A RuleSet has at most one session. Its state is kept in memory and saved
// to the play_sessions table after every change, so boards survive a
// server restart. Browsers long-poll /state, which doubles as a presence
// heartbeat.
const { sessionTiming, sessionPlayers, isPlayed, playedBoards } = require('./session_stats');
const { Game, randomState, nextGameState, wordsForPass } = require('./game');
const sounds = require('./sounds');
const { assignRoles, chooseTeamCluers, newStats, promoteCluer, recordCluer, register } = require('./roles');

// Automatic absence detection (a silent browser or a closed tab makes the
// player absent) is switched OFF for now: players stay present until they
// choose Leave the Session. Set PRESENCE_TIMEOUTS=on to switch it back on.
const PRESENCE_TIMEOUTS = process.env.PRESENCE_TIMEOUTS === 'on';
// Silent this long => no longer present. PRESENCE_GRACE_MS overrides it for testing.
const GRACE_MS = PRESENCE_TIMEOUTS ? Number(process.env.PRESENCE_GRACE_MS) || 2 * 60 * 1000 : Infinity;
const CLOSING_TAB_MS = 15 * 1000; // after a tab closes (long enough for a reload)
const LONG_POLL_MS = 15 * 1000;
const SWEEP_MS = 5 * 1000;
// Pause each player must leave between presses of Prev Board, Next Board and Next Game.
const BOARD_BUTTON_MS = 500;

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function setupSessions(app, db, requireAuth) {
  const live = new Map(); // rulesetID -> entry

  const getRuleset = db.prepare('SELECT * FROM rulesets WHERE id = ?');
  const getMembers = db.prepare(
    // Members are stored by email; user_id is null until they have an account.
    `SELECT u.id AS user_id, m.email, m.player_name AS name, u.email_verified, u.phone
       FROM ruleset_members m LEFT JOIN users u ON u.email = m.email
      WHERE m.ruleset_id = ? ORDER BY m.rowid`
  );
  const isMember = db.prepare(
    'SELECT 1 FROM ruleset_members m JOIN users u ON u.email = m.email WHERE m.ruleset_id = ? AND u.id = ?'
  );
  const saveStmt = db.prepare(
    'INSERT INTO play_sessions (ruleset_id, state) VALUES (?, ?) ON CONFLICT(ruleset_id) DO UPDATE SET state = excluded.state'
  );

  // ---- Loading, saving, notifying -----------------------------------------

  function newEntry(s) {
    // boardPresses: userID -> their last Prev Board / Next Board / Next Game
    // press { at, refused } (not saved).
    return { s, presence: new Map(), waiters: new Set(), boardPresses: new Map() };
  }

  // The session for a RuleSet, loading it from the database if needed.
  function getEntry(rulesetID) {
    if (live.has(rulesetID)) return live.get(rulesetID);
    const row = db.prepare('SELECT state FROM play_sessions WHERE ruleset_id = ?').get(rulesetID);
    if (!row) return null;
    const s = JSON.parse(row.state);
    s.boards.forEach((b) => (b.game = Game.restore(b.game)));
    s.loggedOff = s.loggedOff || [];
    const entry = newEntry(s);
    // After a restart, assume everyone who was present still is, for one
    // grace period, until their browsers check in again.
    const until = Date.now() + GRACE_MS;
    for (const uid of s.presentIDs || []) entry.presence.set(uid, new Map([['restored', until]]));
    live.set(rulesetID, entry);
    return entry;
  }

  function createEntry(rs) {
    const words = db
      .prepare('SELECT word FROM ruleset_words WHERE ruleset_id = ? ORDER BY word')
      .all(rs.id)
      .map((r) => r.word);
    if (words.length < 25) throw new Error('This game needs at least 25 words in its vocabulary.');
    const s = {
      rulesetID: rs.id,
      startedAt: Date.now(),
      status: 'waiting', // 'waiting' (A2) or 'playing' (C1)
      version: 1,
      words,
      deck: null, // { seed, perm_index, words }: position in the shuffled words of this pass
      roles: {}, // userID -> { team: 'red'|'blue'|null, role: 'cluer'|'guesser'|'floater' }
      floatersCanClick: false,
      boards: [], // { game, roles (as dealt), guesses: [{ team, word, color }] }
      current: -1,
      resumable: false, // a board was interrupted by dropping below quorum
      stats: newStats(), // role-rotation history (see roles.js)
      presentIDs: [],
      loggedOff: [], // players removed with Log Off, until they click Play again
    };
    db.prepare("UPDATE rulesets SET last_used_at = datetime('now') WHERE id = ?").run(rs.id);
    const entry = newEntry(s);
    live.set(rs.id, entry);
    return entry;
  }

  // Save and wake every waiting browser.
  function changed(entry) {
    const s = entry.s;
    s.version++;
    s.presentIDs = presentIDs(entry);
    saveStmt.run(s.rulesetID, JSON.stringify(s));
    const waiters = [...entry.waiters];
    entry.waiters.clear();
    waiters.forEach((fn) => fn());
  }

  function endSession(entry, reason) {
    live.delete(entry.s.rulesetID);
    db.prepare('DELETE FROM play_sessions WHERE ruleset_id = ?').run(entry.s.rulesetID);
    entry.s.ended = reason;
    entry.s.endedAt = Date.now();
    db.prepare('UPDATE rulesets SET last_session_ended_at = ? WHERE id = ?').run(entry.s.endedAt, entry.s.rulesetID);
    // Session log for Admin → Session Stats (sessions that dealt a board).
    const s = entry.s;
    if (s.boards.length && reason !== 'deleted') {
      const players = sessionPlayers(s);
      const { gameStart, lastClick } = sessionTiming(s);
      const { lastInsertRowid: logID } = db
        .prepare(
          `INSERT INTO session_log
             (ruleset_id, started_at, ended_at, players, boards, game_started_at, last_click_at, played_boards)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(s.rulesetID, s.startedAt, s.endedAt, players.length, s.boards.length, gameStart, lastClick, playedBoards(s));
      const addPlayer = db.prepare(
        'INSERT OR IGNORE INTO session_log_players (session_id, user_id) SELECT ?, id FROM users WHERE id = ?'
      );
      players.forEach((uid) => addPlayer.run(logID, uid));
    }
    const waiters = [...entry.waiters];
    entry.waiters.clear();
    waiters.forEach((fn) => fn());
  }

  // ---- Presence ------------------------------------------------------------

  function presentIDs(entry) {
    const now = Date.now();
    const loggedOff = entry.s.loggedOff || [];
    const ids = [];
    for (const [uid, tabs] of entry.presence) {
      if (loggedOff.includes(uid)) continue;
      if ([...tabs.values()].some((t) => t > now)) ids.push(uid);
    }
    return ids.sort((a, b) => a - b);
  }

  // Record a heartbeat. Returns true if the player wasn't present before.
  function touch(entry, uid, tab) {
    const wasPresent = presentIDs(entry).includes(uid);
    let tabs = entry.presence.get(uid);
    if (!tabs) entry.presence.set(uid, (tabs = new Map()));
    tabs.delete('restored');
    tabs.set(String(tab || 'default'), Date.now() + GRACE_MS);
    return !wasPresent;
  }

  // Present players who are (still) members of the RuleSet.
  function presentMembers(entry) {
    const members = new Set(getMembers.all(entry.s.rulesetID).map((m) => m.user_id));
    return presentIDs(entry).filter((id) => members.has(id));
  }

  // ---- Roles ---------------------------------------------------------------

  // A player who arrives mid-board starts as a Floater.
  function addFloater(s, uid) {
    register(s.stats, [uid]);
    s.roles[uid] = { team: null, role: 'floater' };
    const board = currentBoard(s);
    if (board) board.roles[uid] = { team: null, role: 'floater' };
  }

  // New Cluers, guessers and Floaters among the present players (roles.js).
  // With 2 players there is always a Single Cluer (team 'both'); with 3 there
  // is one while the session has chosen it (s.singleCluer); other sizes
  // always have two Cluers.
  function reassign(s, ids, rs) {
    if (ids.length !== 3) s.singleCluer = false;
    const { roles, floatersCanClick } = assignRoles(s.stats, ids, rs.min_team_size, { single: !!s.singleCluer });
    s.roles = roles;
    s.floatersCanClick = floatersCanClick;
    s.floatersAuto = floatersCanClick; // switched on automatically, not by a player
  }

  // Floaters Can Click follows the roles while it was set automatically:
  // on when nobody is a guesser, off again once both teams have a guesser.
  function autoFloaters(s) {
    const roles = Object.values(s.roles);
    const hasGuesser = (team) => roles.some((r) => r.role === 'guesser' && r.team === team);
    if (!hasGuesser('red') && !hasGuesser('blue')) {
      s.floatersCanClick = true;
      s.floatersAuto = true;
    } else if (s.floatersAuto && hasGuesser('red') && hasGuesser('blue')) {
      s.floatersCanClick = false;
      s.floatersAuto = false;
    }
  }

  // Roles for a new game (Next Game, or Begin Game after the first), by the
  // game's Team Assignment Mode:
  //   random       everyone is reassigned (roles.js, all three goals)
  //   fixed_teams  teams stay; each team gets a new Cluer (goals 1 and 2)
  //   fixed_roles  nothing changes
  // The session's first game, or one where a team has nobody present, is
  // assigned at random. Players without a role start as Floaters.
  function nextGameRoles(s, ids, rs, entry) {
    const mode = rs.team_mode || 'random';
    const onTeam = (team) => ids.filter((id) => s.roles[id]?.team === team);
    // Single Cluer games (2 players, or 3 by choice): Fixed Roles keeps
    // everything; otherwise the Single Cluer rotates by the fairness rules.
    const singleNow = ids.length === 2 || (ids.length === 3 && s.singleCluer);
    if (singleNow && s.boards.length && mode === 'fixed_roles' && ids.some((id) => s.roles[id]?.team === 'both')) {
      s.roles = Object.fromEntries(ids.map((id) => [id, s.roles[id] ? { ...s.roles[id] } : { team: null, role: 'floater' }]));
      normalizeSmall(s, rs, entry);
      autoFloaters(s);
      return;
    }
    if (singleNow || mode === 'random' || !s.boards.length || !onTeam('red').length || !onTeam('blue').length) {
      reassign(s, ids, rs);
      return;
    }
    register(s.stats, ids);
    const roles = {};
    for (const id of ids) roles[id] = s.roles[id] ? { ...s.roles[id] } : { team: null, role: 'floater' };
    if (mode === 'fixed_teams') {
      const red = onTeam('red');
      const blue = onTeam('blue');
      const [redCluer, blueCluer] = chooseTeamCluers(s.stats, ids, red, blue);
      red.forEach((id) => (roles[id] = { team: 'red', role: id === redCluer ? 'cluer' : 'guesser' }));
      blue.forEach((id) => (roles[id] = { team: 'blue', role: id === blueCluer ? 'cluer' : 'guesser' }));
      s.roles = roles;
    } else {
      s.roles = roles;
      ensureCluers(s, rs, entry); // a Cluer who left is replaced
    }
    autoFloaters(s);
  }

  // Every team needs a present Cluer. When one is missing, promote one of
  // that team's guessers by the fairness rules, as long as the team still
  // reaches the minimum team size; otherwise reassign everyone. A new Cluer
  // has seen the board as a guesser, so a new board is dealt.
  // Returns true if roles changed.
  function ensureCluers(s, rs, entry) {
    const present = presentMembers(entry);
    // A Single Cluer covers both teams; if they're gone, reassign.
    const single = Object.keys(s.roles).map(Number).find((id) => s.roles[id].team === 'both');
    if (single !== undefined) {
      if (present.includes(single)) return normalizeSmall(s, rs, entry);
      reassign(s, present, rs);
      return true;
    }
    if (present.length <= 2) return normalizeSmall(s, rs, entry);
    let changedRoles = false;
    for (const team of ['red', 'blue']) {
      const cluerID = Object.keys(s.roles).map(Number).find((id) => s.roles[id].team === team && s.roles[id].role === 'cluer');
      if (cluerID && present.includes(cluerID)) continue;
      if (cluerID) delete s.roles[cluerID];
      const guessers = present.filter((id) => s.roles[id]?.team === team && s.roles[id].role === 'guesser');
      const floaters = present.filter((id) => s.roles[id]?.role === 'floater').length;
      // After promotion: 1 Cluer + remaining guessers + all Floaters.
      if (!guessers.length || guessers.length + floaters < rs.min_team_size) {
        reassign(s, present, rs);
        return true;
      }
      const other = present.find((id) => s.roles[id]?.team !== team && s.roles[id]?.role === 'cluer');
      const pick = promoteCluer(s.stats, present, guessers, other, guessers);
      s.roles[pick] = { team, role: 'cluer' };
      changedRoles = true;
    }
    return changedRoles;
  }

  // Two players: always one Single Cluer and one Floater. If one Cluer is
  // still here they become the Single Cluer (same board); otherwise roles
  // are reassigned. Three players with a Single Cluer: anyone without a
  // role floats. Returns true when a new board must be dealt.
  function normalizeSmall(s, rs, entry) {
    const present = presentMembers(entry);
    if (present.length > 3 || present.length < 2) return false;
    const cluers = present.filter((id) => s.roles[id]?.role === 'cluer');
    if (present.length === 3) {
      if (!cluers.some((id) => s.roles[id].team === 'both')) return false;
      present.forEach((id) => {
        if (!s.roles[id]) s.roles[id] = { team: null, role: 'floater' };
      });
      return false;
    }
    if (cluers.length === 1) {
      s.roles = { [cluers[0]]: { team: 'both', role: 'cluer' } };
      present.filter((id) => id !== cluers[0]).forEach((id) => (s.roles[id] = { team: null, role: 'floater' }));
      autoFloaters(s);
      return false;
    }
    reassign(s, present, rs);
    return true;
  }

  // ---- Boards --------------------------------------------------------------

  function currentBoard(s) {
    return s.current >= 0 ? s.boards[s.current] : null;
  }

  const clone = (o) => JSON.parse(JSON.stringify(o));

  // The game's vocabulary, re-read for each board so Modify Vocabulary
  // edits made during a session take effect on the next board.
  function refreshWords(s) {
    const words = db
      .prepare('SELECT word FROM ruleset_words WHERE ruleset_id = ? ORDER BY word')
      .all(s.rulesetID)
      .map((r) => r.word);
    if (words.length >= 25 && words.join('\n') !== s.words.join('\n')) {
      s.words = words;
      s.deck = null; // reshuffle the new vocabulary
    }
  }

  // How many times each word was on a board that was really played (two or
  // more guesses) this session.
  function timesPlayed(s) {
    const times = {};
    for (const b of s.boards) {
      if (isPlayed(b)) b.game.words.forEach((w) => (times[w] = (times[w] || 0) + 1));
    }
    return times;
  }

  // leavingRoles: the roles as they were on the board being left, taken
  // before any change that led to this deal (Next Game, a new Cluer...).
  function dealBoard(s, rs, leavingRoles = s.roles) {
    // Remember the roles as they ended on the board being left (Prev Board
    // restores them; Session History shows them). A finished board keeps
    // the roles it was won with (recordResult).
    const leaving = currentBoard(s);
    if (leaving && !leaving.game.winning_team) leaving.finalRoles = clone(leavingRoles);
    refreshWords(s);
    // Go on through the shuffled words; when they run out (or the vocabulary
    // changed), start a new pass, where words already played are less likely.
    const next =
      (s.deck && nextGameState({ ...s.deck, word_set: s.deck.words || s.words })) ||
      randomState(wordsForPass(s.words, timesPlayed(s)));
    s.deck = { seed: next.seed, perm_index: next.perm_index, words: next.word_set };
    const game = new Game(String(s.boards.length + 1), next, {
      first_turn_ms: rs.timer_on ? rs.first_turn_seconds * 1000 : 0,
      next_turn_ms: rs.timer_on ? rs.next_turn_seconds * 1000 : 0,
      enforce_timer: !!(rs.timer_on && rs.enforce_timer),
    });
    // marks: word indexes each team's guessers flagged for later.
    s.boards.push({ game, roles: clone(s.roles), guesses: [], marks: { red: [], blue: [] } });
    s.current = s.boards.length - 1;
    s.status = 'playing';
    s.resumable = false;
  }

  // Guessers mark words; so do Floaters when nobody is a guesser (e.g. a
  // 2-player game).
  // The team in play has no guessers of its own (e.g. Blue has only a
  // Cluer while Red has a guesser): Floaters guess for it, whatever the
  // Floaters Can Click setting, or nobody could.
  function floatersNeeded(s) {
    const board = currentBoard(s);
    if (s.status !== 'playing' || !board || board.game.winning_team) return false;
    const team = board.game.currentTeam();
    return !Object.values(s.roles).some((r) => r.role === 'guesser' && r.team === team);
  }

  // Floaters mark words when they are the team in play's only guessers.
  function mayMark(s, uid) {
    const r = s.roles[uid];
    if (r?.role === 'guesser') return true;
    return r?.role === 'floater' && floatersNeeded(s);
  }

  function mayClick(s, uid) {
    const board = currentBoard(s);
    const r = s.roles[uid];
    if (s.status !== 'playing' || !board || board.game.winning_team || !r) return false;
    if (r.role === 'guesser') return r.team === board.game.currentTeam();
    if (r.role === 'floater') return s.floatersCanClick || floatersNeeded(s);
    return false; // Cluers never click
  }

  function soundView(s, present) {
    const devices = {};
    let anyOn = false;
    for (const [id, d] of Object.entries(s.devices || {})) {
      devices[id] = !d.off;
      if (!d.off && present.has(d.uid)) anyOn = true;
    }
    return { devices, any_on: anyOn, all_off: !!s.allSoundOff, session_started: s.startedAt };
  }

  // ---- What each player sees -----------------------------------------------

  function view(entry, uid) {
    const s = entry.s;
    if (s.ended) return { ended: s.ended, ended_at: s.endedAt };
    if (s.loggedOff.includes(uid)) return { logged_off: true };
    const rs = getRuleset.get(s.rulesetID);
    const present = new Set(presentIDs(entry));
    const players = getMembers.all(s.rulesetID).map((m) => ({
      user_id: m.user_id,
      email: m.email,
      name: m.name,
      // 'none' (No Account), 'pending' (not verified yet) or 'verified'.
      status: m.user_id === null ? 'none' : m.email_verified ? 'verified' : 'pending',
      phone: m.phone || '',
      present: present.has(m.user_id),
      team: s.roles[m.user_id]?.team ?? null,
      role: s.roles[m.user_id]?.role ?? null,
      // Role changed since this board was dealt (shown with an asterisk).
      changed: !!(currentBoard(s) && s.roles[m.user_id] && JSON.stringify(currentBoard(s).roles[m.user_id]) !== JSON.stringify(s.roles[m.user_id])),
    }));
    const presentCount = players.filter((p) => p.present).length;

    const out = {
      version: s.version,
      status: s.status,
      me: uid,
      ruleset: {
        id: rs.id,
        name: rs.name,
        description: rs.description || '',
        min_players: rs.min_players,
        team_mode: rs.team_mode,
        highlight_me: !!rs.highlight_me,
        sounds: sounds.info(db, rs.id), // timer sound URLs (default or custom)
        video_url: rs.video_url || '',
        graffito_message: rs.graffito_message || '',
        graffito_url: rs.graffito_url || '',
      },
      players,
      quorum: { present: presentCount, needed: rs.min_players },
      resumable: s.resumable,
      boards_played: s.boards.length, // 0 before the session's first game
      // The checkbox shows on (and can't be turned off) while the team in
      // play has no guessers of its own.
      floaters_can_click: s.floatersCanClick || floatersNeeded(s),
      floaters_forced: floatersNeeded(s),
      // Timer sound per device (one browser): devices maps id -> on; any_on
      // covers the devices of players who are here.
      sound: soundView(s, present),
      board: null,
    };

    const board = currentBoard(s);
    if (s.status === 'playing' && board) {
      const g = board.game;
      const isCluer = s.roles[uid]?.role === 'cluer';
      const over = !!g.winning_team;
      out.board = {
        number: s.current + 1,
        words: g.words,
        // Colors of unrevealed words go only to Cluers until the game ends.
        layout: g.layout.map((c, i) => (isCluer || over || g.revealed[i] ? c : 'hidden')),
        revealed: g.revealed,
        round: g.round,
        starting_team: g.starting_team,
        current_team: g.currentTeam(),
        winning_team: g.winning_team,
        remaining: { red: g.remaining('red'), blue: g.remaining('blue') },
        round_started_at: g.round_started_at,
        timer_duration_ms: g.turnDurationMs(),
        enforce_timer: g.enforce_timer,
        guesses: board.guesses,
        // Posted clues by turn (round): { team, word, number }.
        clues: board.clues || {},
        // Marks are for guessers; Cluers don't see them.
        marks: isCluer ? { red: [], blue: [] } : board.marks || { red: [], blue: [] },
        can_mark: mayMark(s, uid) && !over,
        has_prev: s.current > 0,
        can_click: mayClick(s, uid),
        // A turn can only be ended after at least one guess.
        guessed_this_turn: board.guesses.some((x) => x.round === g.round),
        // Time ran out with no guess: one guess allowed, then the turn ends.
        last_guess: board.lastGuessRound === g.round,
      };
    }
    return out;
  }

  // ---- Background sweep: presence changes, quorum and session end ------------

  setInterval(() => {
    for (const entry of [...live.values()]) {
      const s = entry.s;
      const rs = getRuleset.get(s.rulesetID);
      const now = presentIDs(entry);
      if (!rs || Date.now() > s.startedAt + rs.max_session_hours * 3600e3) {
        endSession(entry, 'time');
        continue;
      }
      if (now.length === 0) {
        endSession(entry, 'empty');
        continue;
      }
      let dirty = now.join(',') !== (s.presentIDs || []).join(',');
      // Below quorum mid-play: everyone back to the Waiting Room; the board
      // in progress is kept and resumes when quorum returns.
      if (s.status === 'playing' && presentMembers(entry).length < rs.min_players) {
        const board = currentBoard(s);
        s.status = 'waiting';
        s.resumable = !!(board && !board.game.winning_team);
        dirty = true;
      }
      if (dirty) changed(entry);
    }
  }, SWEEP_MS).unref();

  // ---- Routes --------------------------------------------------------------

  // Resolves the session for :rid and checks membership. `create` makes a
  // new session if none is running.
  function load(req, res, create = false) {
    const rid = Number(req.params.rid);
    const uid = req.session.userID;
    const rs = Number.isInteger(rid) && getRuleset.get(rid);
    if (!rs || !isMember.get(rid, uid)) {
      res.status(404).json({ error: 'Game not found.' });
      return null;
    }
    // A deleted game: end its session, which sends everyone back to Start.
    if (!rs.active) {
      const running = getEntry(rid);
      if (running) endSession(running, 'deleted');
      res.json({ ended: 'deleted', ended_at: null });
      return null;
    }
    let entry = getEntry(rid);
    if (!entry && create) {
      try {
        entry = createEntry(rs);
      } catch (err) {
        res.status(400).json({ error: err.message });
        return null;
      }
    }
    if (!entry) {
      res.json({ ended: 'none', ended_at: rs.last_session_ended_at || null });
      return null;
    }
    return { entry, s: entry.s, rs, uid };
  }

  // Heartbeat bookkeeping shared by /join and /state.
  function checkIn(ctx, tab, device) {
    const { entry, s, uid } = ctx;
    if (s.loggedOff.includes(uid)) return; // logged off: no longer counts as here
    let dirty = touch(entry, uid, tab);
    // Everyone who took part, for the session log.
    s.everPresent = s.everPresent || [];
    if (!s.everPresent.includes(uid)) s.everPresent.push(uid);
    // A device seen for the first time starts with the room's sound setting.
    s.devices = s.devices || {};
    if (device && !s.devices[device]) {
      s.devices[device] = { uid, off: !!s.allSoundOff };
      dirty = true;
    }
    if (s.status === 'playing' && !s.roles[uid]) {
      addFloater(s, uid); // joining mid-game: start as a Floater
      dirty = true;
    }
    if (dirty) changed(entry);
  }

  // Play (A1): join the RuleSet's session, starting one if needed.
  app.post('/api/play/:rid/join', requireAuth, (req, res) => {
    const ctx = load(req, res, true);
    if (!ctx) return;
    ctx.s.loggedOff = ctx.s.loggedOff.filter((id) => id !== ctx.uid); // Play again rejoins
    checkIn(ctx, req.body.tab, req.body.device);
    res.json(view(ctx.entry, ctx.uid));
  });

  // Long-poll for changes; also the presence heartbeat.
  app.post('/api/play/:rid/state', requireAuth, (req, res) => {
    const ctx = load(req, res);
    if (!ctx) return;
    const { entry, s, uid } = ctx;
    checkIn(ctx, req.body.tab, req.body.device);
    if (req.body.version !== s.version || s.loggedOff.includes(uid)) return res.json(view(entry, uid));

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      entry.waiters.delete(finish);
      res.json(view(entry, uid));
    };
    const timer = setTimeout(finish, LONG_POLL_MS);
    entry.waiters.add(finish);
    res.on('close', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      entry.waiters.delete(finish);
    });
  });

  // Sent by the browser as a tab closes (navigator.sendBeacon, plain text).
  app.post('/api/play/:rid/bye', require('express').text({ type: '*/*' }), (req, res) => {
    const entry = live.get(Number(req.params.rid));
    const tabs = entry && req.session.userID && entry.presence.get(req.session.userID);
    const tab = String(req.body || '');
    if (PRESENCE_TIMEOUTS && tabs && tabs.has(tab)) tabs.set(tab, Math.min(tabs.get(tab), Date.now() + CLOSING_TAB_MS));
    res.status(204).end();
  });

  // Runs a player action; `fn` returns an error message (or an object with
  // `error` and more for the browser) or nothing.
  function action(path, fn) {
    app.post(`/api/play/:rid/${path}`, requireAuth, (req, res) => {
      const ctx = load(req, res);
      if (!ctx) return;
      if (ctx.s.loggedOff.includes(ctx.uid)) return res.status(400).json({ error: "You have left this session. Click Join Session to rejoin." });
      const err = fn(ctx, req.body || {});
      if (err) return res.status(400).json(typeof err === 'string' ? { error: err } : err);
      changed(ctx.entry);
      res.json(view(ctx.entry, ctx.uid));
    });
  }

  // Prev Board, Next Board and Next Game: refuses a player's presses that
  // come too soon after their last one (a key held down, a stuck or repeated
  // click). The three buttons count together, and refused presses count too,
  // so pressing continuously never gets through: the player has to stop for
  // BOARD_BUTTON_MS. Other players aren't affected.
  function boardAction(path, label, fn) {
    action(path, (ctx, body) => {
      const { entry, uid, rs } = ctx;
      const now = Date.now();
      const last = entry.boardPresses.get(uid);
      const refused = !!last && now - last.at < BOARD_BUTTON_MS;
      entry.boardPresses.set(uid, { at: now, refused });
      if (!refused) return fn(ctx, body);
      // Log the first refusal of each burst.
      if (!last.refused) {
        const who = getMembers.all(rs.id).find((m) => m.user_id === uid)?.name;
        console.log(`[too fast] ${who} (user ${uid}): ${label} in "${rs.name}"`);
      }
      return {
        too_fast: true,
        error: `You are pressing ${label} too quickly, so your extra presses were ignored. Make sure no key or button is being held down, then try again.`,
      };
    });
  }

  function requireQuorum(ctx) {
    const n = presentMembers(ctx.entry).length;
    return n < ctx.rs.min_players ? `Waiting for quorum: ${n} of ${ctx.rs.min_players} players are here.` : null;
  }

  // Begin Game (A2): resume an interrupted board, or deal a new one with
  // fresh role assignments.
  action('begin', (ctx) => {
    const { s, rs, entry } = ctx;
    if (s.status !== 'waiting') return null;
    const err = requireQuorum(ctx);
    if (err) return err;
    const ids = presentMembers(entry);
    if (s.resumable && currentBoard(s)) {
      ids.filter((id) => !s.roles[id]).forEach((id) => addFloater(s, id));
      s.status = 'playing';
      s.resumable = false;
      // A Cluer who is no longer here must be replaced (new board).
      const before = clone(s.roles);
      if (ensureCluers(s, rs, entry)) dealBoard(s, rs, before);
      return null;
    }
    const before = clone(s.roles);
    nextGameRoles(s, ids, rs, entry);
    dealBoard(s, rs, before);
    return null;
  });

  // Next Board: same player assignments, new words.
  boardAction('next-board', 'Next Board', (ctx) => {
    const { s, rs } = ctx;
    if (s.status !== 'playing') return 'The game is not in progress.';
    const err = requireQuorum(ctx);
    if (err) return err;
    dealBoard(s, rs);
    return null;
  });

  // Next Game: new words, and player assignments by the Team Assignment Mode.
  boardAction('next-game', 'Next Game', (ctx) => {
    const { s, rs, entry } = ctx;
    if (s.status !== 'playing') return 'The game is not in progress.';
    const err = requireQuorum(ctx);
    if (err) return err;
    const before = clone(s.roles);
    nextGameRoles(s, presentMembers(entry), rs, entry);
    dealBoard(s, rs, before);
    return null;
  });

  action('guess', (ctx, body) => {
    const { s, uid } = ctx;
    // Two teammates clicking the same word at about the same time: the second
    // click finds it already revealed (and perhaps the turn over); ignore it
    // quietly instead of showing an error.
    const shown = currentBoard(s);
    if (s.status === 'playing' && shown && Number.isInteger(body.index) && shown.game.revealed[body.index]) return null;
    if (!mayClick(s, uid)) return "It isn't your turn to guess.";
    const board = currentBoard(s);
    const team = board.game.currentTeam();
    const round = board.game.round;
    try {
      board.game.guess(body.index);
    } catch (err) {
      return err.message;
    }
    s.lastClickAt = Date.now(); // for session lengths (session_stats.js)
    // `round` groups a team's guesses by turn for the guess lists.
    const word = board.game.words[body.index];
    const sameTurn = board.guesses.filter((g) => g.round === round && g.team === team);
    board.guesses.push({ team, round, word, color: board.game.layout[body.index] });
    countPairs(word, sameTurn.map((g) => g.word));
    if (board.game.winning_team) recordResult(ctx, board);
    // Time ran out before this turn's first guess: that one guess ends it.
    else if (board.lastGuessRound === round) {
      board.game.nextTurn(round); // no effect if a wrong guess already ended it
      board.lastGuessRound = null;
    }
    return null;
  });

  // Word-pair tally (all games): each new guess pairs with every earlier
  // guess of the same turn.
  const addPair = db.prepare(
    `INSERT INTO word_pairs (word_a, word_b, count) VALUES (?, ?, 1)
     ON CONFLICT(word_a, word_b) DO UPDATE SET count = count + 1`
  );
  function countPairs(word, earlier) {
    for (const other of earlier) {
      const [a, b] = word < other ? [word, other] : [other, word];
      addPair.run(a, b);
    }
  }

  // Outcome of a finished board: "Blue by 3" (3 unguessed Red words left)
  // or "Red by Assassination" (Blue guessed the Assassin).
  function boardResult(board) {
    const g = board.game;
    if (!g.winning_team) return null;
    const loser = g.winning_team === 'red' ? 'blue' : 'red';
    const assassinated = board.guesses.some((x) => x.color === 'black');
    return {
      winner: g.winning_team,
      by_assassination: assassinated,
      margin: assassinated ? null : g.remaining(loser),
      text: assassinated ? `${cap(g.winning_team)} by Assassination` : `${cap(g.winning_team)} by ${g.remaining(loser)}`,
    };
  }

  // Player history: one row per Cluer and guesser (not Floaters) when a
  // board is played to completion, using the final role configuration.
  const addHistory = db.prepare(
    `INSERT INTO player_history (ruleset_id, user_id, role, won, by_assassination, margin)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  function recordResult(ctx, board) {
    if (board.recorded) return;
    board.recorded = true;
    // Session History shows who played this board, as it ended.
    board.finalRoles = clone(ctx.s.roles);
    // Single Cluer boards (one Cluer for both teams) aren't anyone's win or loss.
    if (Object.values(ctx.s.roles).some((r) => r.team === 'both')) return;
    const result = boardResult(board);
    for (const [id, r] of Object.entries(ctx.s.roles)) {
      if (r.role === 'floater' || !r.team) continue;
      addHistory.run(
        ctx.rs.id, Number(id), r.role, r.team === result.winner ? 1 : 0,
        result.by_assassination ? 1 : 0, result.margin
      );
    }
  }

  // Mark (right-click or Safe Click Mode): a guesser flags a word for later
  // for their team; marking it again clears their team's mark. Floaters
  // and Cluers can't mark.
  // Post the current turn's clue (optional; anyone in the session). The
  // number runs from 0 to the current team's unguessed words; with one word
  // left it is 1. Posting again replaces it.
  action('clue', (ctx, body) => {
    const { s } = ctx;
    const board = currentBoard(s);
    if (s.status !== 'playing' || !board || board.game.winning_team) return 'No board in play.';
    const g = board.game;
    if (body.round !== g.round) return 'That turn is over.';
    const word = String(body.word || '').trim().replace(/\s+/g, ' ');
    if (!word) return 'Type a clue first.';
    if (word.length > 30) return 'A clue can be at most 30 characters.';
    const team = g.currentTeam();
    const max = g.remaining(team);
    let number = Number(body.number);
    if (max <= 1) number = 1;
    if (!Number.isInteger(number) || number < 0 || number > max) return `The number must be from 0 to ${max}.`;
    board.clues = board.clues || {};
    board.clues[g.round] = { team, word, number };
    return null;
  });

  // Add the clue for a turn that started without one (the ****** in the
  // guess lists and Session History), on any board of the session. Same
  // rules as posting live; the number's limit is the team's unguessed words
  // when that turn began.
  action('late-clue', (ctx, body) => {
    const b = ctx.s.boards[Number(body.board)];
    if (!b) return 'That board is not in this session.';
    const round = Number(body.round);
    const turnGuesses = b.guesses.filter((x) => x.round === round);
    if (!turnGuesses.length) return 'That turn has no guesses yet; use the clue box above the board.';
    const team = turnGuesses[0].team;
    const word = String(body.word || '').trim().replace(/\s+/g, ' ');
    if (!word) return 'Type a clue first.';
    if (word.length > 30) return 'A clue can be at most 30 characters.';
    const max = b.game.remaining(team) + b.guesses.filter((x) => x.color === team && (x.round ?? -1) >= round).length;
    let number = Number(body.number);
    if (max <= 1) number = 1;
    if (!Number.isInteger(number) || number < 0 || number > max) return `The number must be from 0 to ${max}.`;
    b.clues = b.clues || {};
    b.clues[round] = { team, word, number };
    return null;
  });

  action('mark', (ctx, body) => {
    const { s, uid } = ctx;
    const board = currentBoard(s);
    const r = s.roles[uid];
    if (s.status !== 'playing' || !board || board.game.winning_team) return 'No board in play.';
    if (!mayMark(s, uid)) return 'Only guessers can mark words.';
    const idx = body.index;
    if (!Number.isInteger(idx) || idx < 0 || idx >= board.game.words.length || board.game.revealed[idx]) {
      return 'That word can not be marked.';
    }
    board.marks = board.marks || { red: [], blue: [] };
    // A Floater (when nobody is a guesser) marks for the team whose turn it is.
    const list = board.marks[r.role === 'floater' ? board.game.currentTeam() : r.team];
    const at = list.indexOf(idx);
    if (at >= 0) list.splice(at, 1);
    else list.push(idx);
    s.lastClickAt = Date.now();
    return null;
  });

  // (D1) Session History: every board of this session with its teams,
  // guesses by turn, result and final board. Unfinished boards keep their
  // unrevealed colors hidden (except from that board's Cluers), since play
  // can return to them with Prev Board.
  app.post('/api/play/:rid/history', requireAuth, (req, res) => {
    const ctx = load(req, res);
    if (!ctx) return;
    const { s, uid } = ctx;
    const names = new Map(getMembers.all(s.rulesetID).map((m) => [m.user_id, m.name]));
    const nameOf = (id) => names.get(Number(id)) || 'Former player';
    // Final roles: as won, as left, or live for the current board in play.
    const rolesOf = (b, i) => (i === s.current && !b.game.winning_team ? s.roles : b.finalRoles || b.roles);
    // How many times a player was a Cluer (or Floater) up to board i: board i
    // always counts, earlier boards only if they were completed.
    const timesAs = (uid, role, i) =>
      s.boards.filter((b, j) => j <= i && (j === i || b.game.winning_team) && rolesOf(b, j)[uid]?.role === role).length;
    const boards = s.boards.map((b, i) => {
      const g = b.game;
      const roles = rolesOf(b, i);
      const members = (pred) =>
        Object.entries(roles)
          .filter(([, r]) => pred(r))
          .sort(([, a], [, b2]) => (a.role === 'cluer' ? -1 : b2.role === 'cluer' ? 1 : 0))
          .map(([id, r]) => ({
            name: nameOf(id),
            cluer: r.role === 'cluer',
            // Shown after Cluers' and Floaters' names.
            count: r.role === 'cluer' || r.role === 'floater' ? timesAs(id, r.role, i) : null,
          }));
      const over = !!g.winning_team;
      const sawColors = roles[uid]?.role === 'cluer';
      // Guesses grouped into turns, each with its posted clue (if any); a turn
      // with a clue but no guesses yet is included too.
      const turns = [];
      b.guesses.forEach((x, j) => {
        const prev = b.guesses[j - 1];
        if (!prev || prev.round !== x.round || prev.team !== x.team) {
          turns.push({ team: x.team, round: x.round, number: x.round !== undefined ? x.round + 1 : null, guesses: [] });
        }
        turns[turns.length - 1].guesses.push({ word: x.word, color: x.color });
      });
      for (const [round, c] of Object.entries(b.clues || {})) {
        if (!turns.some((t) => t.round === Number(round))) {
          turns.push({ team: c.team, round: Number(round), number: Number(round) + 1, guesses: [] });
        }
      }
      turns.sort((a, c) => (a.round ?? 0) - (c.round ?? 0));
      turns.forEach((t) => (t.clue = (b.clues || {})[t.round] || null));
      return {
        number: i + 1,
        current: i === s.current,
        first_team: g.starting_team,
        // A Single Cluer appears in both team columns.
        red: members((r) => r.team === 'red' || r.team === 'both'),
        blue: members((r) => r.team === 'blue' || r.team === 'both'),
        floaters: members((r) => r.role === 'floater'),
        turns,
        result: boardResult(b)?.text || null,
        winner: g.winning_team || null,
        final_board: {
          words: g.words,
          layout: g.layout.map((c, k) => (over || sawColors || g.revealed[k] ? c : 'hidden')),
          revealed: g.revealed,
          remaining: { red: g.remaining('red'), blue: g.remaining('blue') },
          winning_team: g.winning_team,
        },
      };
    });
    res.json({ boards });
  });

  // Prev Board: go back to the previous board of this session, with the
  // roles as they were when it was left.
  boardAction('prev-board', 'Prev Board', (ctx) => {
    const { s } = ctx;
    if (s.status !== 'playing') return 'The game is not in progress.';
    if (s.current <= 0) return 'This is the first board of the session.';
    if (!currentBoard(s).game.winning_team) currentBoard(s).finalRoles = clone(s.roles);
    s.current--;
    const board = currentBoard(s);
    s.roles = clone(board.finalRoles || board.roles);
    // Players who have since left drop out; newcomers become Floaters.
    s.loggedOff.forEach((id) => delete s.roles[id]);
    presentMembers(ctx.entry)
      .filter((id) => !s.roles[id])
      .forEach((id) => addFloater(s, id));
    return null;
  });

  action('end-turn', (ctx, body) => {
    const { s, uid } = ctx;
    const board = currentBoard(s);
    if (!board) return 'No board in play.';
    const g = board.game;
    // The timer may end a turn from any browser once it has run out.
    const expired =
      g.enforce_timer && Date.now() - Date.parse(g.round_started_at) >= g.turnDurationMs();
    if (!mayClick(s, uid) && !expired) return "It isn't your turn.";
    // A turn needs at least one guess. If an enforced timer runs out before
    // any guess, the team gets exactly one more guess and then the turn
    // ends (see 'guess').
    if (!board.guesses.some((x) => x.round === g.round)) {
      if (!expired) return 'Make at least one guess before ending the turn.';
      if (body.round === g.round) board.lastGuessRound = g.round;
      return null;
    }
    g.nextTurn(body.round);
    return null;
  });

  // Change a player's role (any player may do this for any player):
  //   'red' / 'blue'  become a guesser on that team
  //   'floater'       float
  //   'cluer'         a guesser takes over their team's Cluer role; the old
  //                   Cluer becomes a guesser on the same team and a new
  //                   board is dealt, since the new Cluer has seen this one.
  //   'single'        (3 players) this player becomes the Single Cluer for
  //                   both teams; the other two guess, one per team
  //   'double'        back to two Cluers (3 players)
  // Cluers can't switch teams. Changing a Cluer deals a new board.
  action('set-role', (ctx, body) => {
    const { s, rs, entry } = ctx;
    const target = Number(body.user_id);
    const cur = s.roles[target];
    if (s.status !== 'playing' || !cur) return 'That player has no role in this game.';
    const to = body.to;
    const present = presentMembers(entry);
    const singleID = Object.keys(s.roles).map(Number).find((id) => s.roles[id].team === 'both');
    const before = clone(s.roles); // for the board being left, if a new one is dealt
    if (to === 'single' || to === 'double') {
      if (present.length !== 3) return 'Single Cluer is for games with exactly 3 players.';
      if (to === 'double') {
        if (singleID === undefined) return 'There are already two Cluers.';
        s.singleCluer = false;
        reassign(s, present, rs);
      } else {
        if (cur.team === 'both') return null;
        s.singleCluer = true;
        // The other two guess; each keeps their team where possible.
        let [a, b] = present.filter((id) => id !== target);
        if (s.roles[a]?.team === 'blue' || s.roles[b]?.team === 'red') [a, b] = [b, a];
        s.roles = { [target]: { team: 'both', role: 'cluer' }, [a]: { team: 'red', role: 'guesser' }, [b]: { team: 'blue', role: 'guesser' } };
        recordCluer(s.stats, present, target, null, [a, b]);
      }
      dealBoard(s, rs, before);
      autoFloaters(s);
      return null;
    }
    if (cur.role === 'cluer') return 'Cluers can not switch teams.';
    if (to === 'cluer' && singleID !== undefined) {
      // A guesser takes over as Single Cluer; the old one takes their place.
      if (cur.role !== 'guesser') return "Only a guesser can take over the Cluer role.";
      s.roles[singleID] = { team: cur.team, role: 'guesser' };
      s.roles[target] = { team: 'both', role: 'cluer' };
      const guessers = Object.keys(s.roles).map(Number).filter((id) => s.roles[id].role === 'guesser');
      recordCluer(s.stats, present, target, null, guessers);
      dealBoard(s, rs, before);
      autoFloaters(s);
      return null;
    }
    if (to === 'red' || to === 'blue') {
      s.roles[target] = { team: to, role: 'guesser' };
    } else if (to === 'floater') {
      s.roles[target] = { team: null, role: 'floater' };
    } else if (to === 'cluer') {
      if (cur.role !== 'guesser') return 'Only a guesser can take over their team\'s Cluer role.';
      const team = cur.team;
      const ids = Object.keys(s.roles).map(Number);
      const oldCluer = ids.find((id) => s.roles[id].team === team && s.roles[id].role === 'cluer');
      if (oldCluer) s.roles[oldCluer] = { team, role: 'guesser' };
      s.roles[target] = { team, role: 'cluer' };
      const other = ids.find((id) => s.roles[id].team !== team && s.roles[id].role === 'cluer');
      const teammates = ids.filter((id) => s.roles[id].team === team && s.roles[id].role === 'guesser');
      recordCluer(s.stats, presentMembers(entry), target, other, teammates);
      dealBoard(s, rs, before);
    } else {
      return 'Unknown role.';
    }
    autoFloaters(s);
    return null;
  });

  // Leave the Session (any player, for any player): removes them from the
  // session at once. A departing Cluer is replaced by a teammate (fairness
  // rules), and if too few players remain, everyone returns to the Waiting
  // Room.
  action('log-off', (ctx, body) => {
    const { s, rs, entry } = ctx;
    const target = Number(body.user_id);
    if (!isMember.get(rs.id, target)) return 'That player is not in this game.';
    if (!s.loggedOff.includes(target)) s.loggedOff.push(target);
    entry.presence.delete(target);
    const wasCluer = s.roles[target]?.role === 'cluer';
    delete s.roles[target];
    const before = clone(s.roles); // without the player who left, as before
    const board = currentBoard(s);
    if (board) delete board.roles[target];
    if (s.status !== 'playing') return null;
    if (presentMembers(entry).length < rs.min_players) {
      s.status = 'waiting';
      s.resumable = !!(board && !board.game.winning_team);
      return null;
    }
    if (wasCluer ? ensureCluers(s, rs, entry) : normalizeSmall(s, rs, entry)) dealBoard(s, rs, before);
    autoFloaters(s);
    return null;
  });

  // Sound (C1 popup): on or off for this device ("My Device") or for every
  // device in the session ("All Players"). Lasts for the session.
  action('sound', (ctx, body) => {
    const { s, uid } = ctx;
    s.devices = s.devices || {};
    const off = !body.on;
    if (body.scope === 'all') {
      s.allSoundOff = off; // devices that join later start this way too
      for (const d of Object.values(s.devices)) d.off = off;
      return null;
    }
    const device = String(body.device || '');
    if (!device) return 'Unknown device.';
    s.devices[device] = { uid, off };
    return null;
  });

  action('floaters-can-click', (ctx, body) => {
    ctx.s.floatersCanClick = !!body.on;
    ctx.s.floatersAuto = false; // a player chose; leave it alone from now on
    return null;
  });

  // Add Player (P1): permanently adds a player to the RuleSet by email;
  // they need not have an account yet.
  action('add-player', (ctx, body) => {
    const email = String(body.email || '').trim().toLowerCase();
    const name = String(body.name || '').trim();
    if (!email || !name) return 'Enter both an email and a name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return `${email} is not a valid email address.`;
    if (db.prepare('SELECT 1 FROM ruleset_members WHERE ruleset_id = ? AND email = ?').get(ctx.rs.id, email)) {
      return `${email} is already a player in this game.`;
    }
    const taken = db
      .prepare('SELECT 1 FROM ruleset_members WHERE ruleset_id = ? AND player_name = ?')
      .get(ctx.rs.id, name);
    if (taken) return `The name "${name}" is already used in this game.`;
    db.prepare('INSERT INTO ruleset_members (ruleset_id, email, player_name) VALUES (?, ?, ?)').run(ctx.rs.id, email, name);
    return null;
  });

  // After an admin restores the database: drop sessions held in memory so
  // they are reloaded from the restored data. Browsers still waiting are
  // answered at once, and then fetch the restored state.
  function forgetLive() {
    for (const entry of live.values()) {
      const waiters = [...entry.waiters];
      entry.waiters.clear();
      waiters.forEach((fn) => fn());
    }
    live.clear();
  }

  return { forgetLive };
}

module.exports = { setupSessions };

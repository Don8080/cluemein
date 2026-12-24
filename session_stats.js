// Admin → Session Stats: figures for the sessions begun in the last 7, 30,
// 91 and 365 days. Finished sessions come from session_log; sessions still
// open (they stay open for hours or days after play stops) come from
// play_sessions. Only sessions that dealt a board count.

const DAY = 24 * 60 * 60 * 1000;
const WINDOWS = [7, 30, 91, 365];
// Real use began on 10/11/26 and the session log on 10/16/26 (midnight
// Eastern). A window reaching back before that is incomplete.
const LOG_BEGAN = Date.parse('2026-10-16T00:00:00-04:00');

// When play began (the first board was dealt) and the last click on a board
// (a guess or a mark), as epoch ms; lastClick is null if nobody clicked.
function sessionTiming(s) {
  const gameStart = s.boards.length ? Date.parse(s.boards[0].game.created_at) : null;
  let lastClick = s.lastClickAt || null;
  if (!lastClick) {
    // Sessions begun before clicks were timed: when a board with guesses last changed.
    const times = s.boards.filter((b) => b.guesses.length).map((b) => Date.parse(b.game.updated_at));
    if (times.length) lastClick = Math.max(...times);
  }
  return { gameStart, lastClick };
}

// Everyone who took part.
const sessionPlayers = (s) => [...new Set([...(s.everPresent || []), ...Object.keys(s.roles).map(Number)])];

// A board counts as played once it has two or more guesses.
const isPlayed = (board) => board.guesses.length >= 2;
const playedBoards = (s) => s.boards.filter(isPlayed).length;

// The most sessions being played at the same moment.
function maxConcurrent(sessions) {
  const events = sessions.flatMap((x) => [
    [x.gameStart, 1],
    [x.lastClick, -1],
  ]);
  // At the same instant, starts come before ends.
  events.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let now = 0;
  let max = 0;
  for (const [, step] of events) max = Math.max(max, (now += step));
  return max;
}

function sessionStats(db, now = Date.now()) {
  const playersOf = {};
  for (const r of db.prepare('SELECT session_id, user_id FROM session_log_players').all()) {
    (playersOf[r.session_id] = playersOf[r.session_id] || []).push(r.user_id);
  }
  const sessions = db
    .prepare('SELECT * FROM session_log')
    .all()
    .map((r) => ({
      start: r.game_started_at || r.started_at,
      gameStart: r.game_started_at, // null: ended before timing was collected
      lastClick: r.last_click_at,
      players: r.players,
      ids: playersOf[r.id] || [],
      boards: r.ignore_boards ? null : r.boards, // null: the count is known to be wrong
      played: r.played_boards, // null: logged before this was collected
    }));
  for (const { state } of db.prepare('SELECT state FROM play_sessions').all()) {
    const s = JSON.parse(state);
    if (!s.boards.length) continue;
    const ids = sessionPlayers(s);
    const t = sessionTiming(s);
    sessions.push({ start: t.gameStart, ...t, players: ids.length, ids, boards: s.boards.length, played: playedBoards(s) });
  }

  return WINDOWS.map((days) => {
    const from = now - days * DAY;
    const list = sessions.filter((x) => x.start >= from);
    const partial = from < LOG_BEGAN;
    const untimed = list.some((x) => !x.gameStart);
    const timed = list.filter((x) => x.gameStart && x.lastClick);
    const lengths = timed.map((x) => x.lastClick - x.gameStart);
    const avg = (a) => (a.length ? a.reduce((t, x) => t + x, 0) / a.length : null);
    const max = (a) => (a.length ? Math.max(...a) : null);
    const players = list.map((x) => x.players);
    const boards = list.map((x) => x.boards).filter((n) => n !== null);
    const ignored = boards.length < list.length;
    const played = list.map((x) => x.played).filter((n) => n !== null);
    const unplayed = played.length < list.length; // some sessions' counts are missing
    // incomplete: the cell gets an asterisk.
    const cell = (value, incomplete = partial) => ({ value, incomplete });
    return {
      days,
      sessions: cell(list.length),
      players: cell(new Set(list.flatMap((x) => x.ids)).size),
      min_players: cell(players.length ? Math.min(...players) : null),
      avg_players: cell(avg(players)),
      max_players: cell(max(players)),
      // Needs the times of play, like the lengths.
      max_concurrent: cell(timed.length ? maxConcurrent(timed) : untimed ? null : 0, partial || untimed),
      avg_length_ms: cell(avg(lengths), partial || untimed),
      max_length_ms: cell(max(lengths), partial || untimed),
      avg_boards: cell(avg(boards), partial || ignored),
      avg_played: cell(avg(played), partial || unplayed),
      max_boards: cell(max(boards), partial || ignored),
      max_played: cell(max(played), partial || unplayed),
    };
  });
}

module.exports = { sessionStats, sessionTiming, sessionPlayers, isPlayed, playedBoards };

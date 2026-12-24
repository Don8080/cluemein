// db.js - SQLite schema and word-list seeding.
// Uses Node.js built-in node:sqlite (requires Node v22.5+).
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'cluemein.db');
const ASSETS = path.join(__dirname, 'assets');

// Standard lists. English lists are shown on row 1 of the list picker (in this
// order); every other language list goes on row 2, alphabetically.
// `key` is the list's name in assets/words.json; `file` is a plain word file.
const ENGLISH_LISTS = [
  { name: 'Original', key: 'English (Original)' },
  { name: 'Duet', key: 'English (Duet)' },
  { name: 'Roebuck', file: 'roebuck.txt' },
  { name: 'Ribald', key: 'English (Deep Undercover) [MA]' },
];

function normalizeWord(w) {
  return String(w).trim().replace(/\s+/g, ' ').toUpperCase();
}

// On Railway the database must live on the attached volume; anywhere else it
// is thrown away at every deploy. Railway sets RAILWAY_VOLUME_MOUNT_PATH when
// a volume is attached. Refuse to start rather than run with a throwaway DB.
function checkVolume() {
  if (!process.env.RAILWAY_ENVIRONMENT_NAME) return;
  const mount = process.env.RAILWAY_VOLUME_MOUNT_PATH;
  const onVolume = mount && path.resolve(DB_PATH).startsWith(path.resolve(mount) + path.sep);
  if (!onVolume) {
    console.error(
      `Database ${DB_PATH} is not on a Railway volume (volume: ${mount || 'none attached'}). ` +
        'Attach a volume and set DB_PATH to a file on it, e.g. /data/cluemein.db. Refusing to start.'
    );
    process.exit(1);
  }
}

function initDb() {
  checkVolume();
  const isNew = !fs.existsSync(DB_PATH);
  console.log(`Database: ${DB_PATH}${isNew ? ' (new, empty)' : ''}`);
  const dbDir = path.dirname(DB_PATH);
  if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  upgradeSchema(db);
  return db;
}

// Creates any missing tables and columns and loads missing word lists. Run
// at startup, and again after an admin restores an older backup.
function upgradeSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      email_verified INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_login DATETIME
    );

    -- One-use emailed links: 'verify' (confirm a new account) and 'reset'
    -- (forgot password: direct login or set a new password).
    CREATE TABLE IF NOT EXISTS auth_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('verify', 'reset')),
      token TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL        -- epoch milliseconds
    );

    -- Login sessions (express-session store), so logins survive restarts.
    CREATE TABLE IF NOT EXISTS sessions (
      sid TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );

    -- Word list names (the "Wordlist names" table).
    CREATE TABLE IF NOT EXISTS wordlists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL COLLATE NOCASE,
      language TEXT NOT NULL,
      picker_row INTEGER NOT NULL,      -- 1 = English lists, 2 = other languages
      sort_order INTEGER NOT NULL
    );

    -- Every word of every standard list.
    CREATE TABLE IF NOT EXISTS standard_words (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wordlist_id INTEGER NOT NULL REFERENCES wordlists(id) ON DELETE CASCADE,
      word TEXT NOT NULL COLLATE NOCASE,
      UNIQUE (wordlist_id, word)
    );

    -- A RuleSet (shown on screens as a "Game").
    CREATE TABLE IF NOT EXISTS rulesets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL COLLATE NOCASE,
      description TEXT,                 -- up to 75 characters, shown beside the name
      max_session_hours REAL NOT NULL DEFAULT 4,
      min_players INTEGER NOT NULL DEFAULT 4,
      min_team_size INTEGER NOT NULL,
      video_url TEXT,
      graffito_message TEXT,
      graffito_url TEXT,
      timer_on INTEGER NOT NULL DEFAULT 0,
      first_turn_seconds INTEGER NOT NULL DEFAULT 300,
      next_turn_seconds INTEGER NOT NULL DEFAULT 120,
      enforce_timer INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_used_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- Players in a RuleSet, by email, so a player can be added before they
    -- have an account (they join automatically when they sign up with
    -- that email). The player name is per RuleSet.
    CREATE TABLE IF NOT EXISTS ruleset_members (
      ruleset_id INTEGER NOT NULL REFERENCES rulesets(id) ON DELETE CASCADE,
      email TEXT NOT NULL COLLATE NOCASE,
      player_name TEXT NOT NULL COLLATE NOCASE,
      PRIMARY KEY (ruleset_id, email),
      UNIQUE (ruleset_id, player_name)
    );

    -- Which standard lists a RuleSet has added (lists can't be removed).
    CREATE TABLE IF NOT EXISTS ruleset_wordlists (
      ruleset_id INTEGER NOT NULL REFERENCES rulesets(id) ON DELETE CASCADE,
      wordlist_id INTEGER NOT NULL REFERENCES wordlists(id),
      PRIMARY KEY (ruleset_id, wordlist_id)
    );

    -- A RuleSet's own copy of its vocabulary. wordlist_id is the source list,
    -- or NULL for words added by hand ("Manual"). Deleting a word deletes
    -- only this row, never the standard list.
    CREATE TABLE IF NOT EXISTS ruleset_words (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ruleset_id INTEGER NOT NULL REFERENCES rulesets(id) ON DELETE CASCADE,
      word TEXT NOT NULL COLLATE NOCASE,
      wordlist_id INTEGER REFERENCES wordlists(id),
      UNIQUE (ruleset_id, word)
    );

    -- The live session of a RuleSet (at most one), saved as JSON so boards
    -- survive a server restart. Deleted when the session ends.
    CREATE TABLE IF NOT EXISTS play_sessions (
      ruleset_id INTEGER PRIMARY KEY REFERENCES rulesets(id) ON DELETE CASCADE,
      state TEXT NOT NULL
    );

    -- Words guessed in the same turn, counted across all games. The pair
    -- is stored in alphabetical order (word_a < word_b). Kept permanently.
    CREATE TABLE IF NOT EXISTS word_pairs (
      word_a TEXT NOT NULL,
      word_b TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (word_a, word_b)
    );

    -- One row per non-floater player per completed board.
    CREATE TABLE IF NOT EXISTS player_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ruleset_id INTEGER REFERENCES rulesets(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      played_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      role TEXT NOT NULL CHECK (role IN ('cluer', 'guesser')),
      won INTEGER NOT NULL,             -- 1 = won, 0 = lost
      by_assassination INTEGER NOT NULL DEFAULT 0,
      margin INTEGER                    -- "by #": unguessed words of the losing team
    );
  `);

  // One row per finished session that dealt at least one board (Admin →
  // Ruleset Stats). Times are epoch ms; players = members who took part.
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ruleset_id INTEGER NOT NULL REFERENCES rulesets(id) ON DELETE CASCADE,
      started_at INTEGER NOT NULL,
      ended_at INTEGER NOT NULL,
      players INTEGER NOT NULL,
      boards INTEGER NOT NULL
    );

    -- Who took part in each logged session (Admin → Account Stats).
    CREATE TABLE IF NOT EXISTS session_log_players (
      session_id INTEGER NOT NULL REFERENCES session_log(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (session_id, user_id)
    );
  `);

  // Columns added after a table was first created.
  const hasColumn = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  if (!hasColumn('rulesets', 'description')) {
    db.exec('ALTER TABLE rulesets ADD COLUMN description TEXT');
  }
  if (!hasColumn('session_log', 'game_started_at')) {
    // Epoch ms, for session lengths (session_stats.js). Both are null for
    // sessions that ended before these were collected.
    db.exec('ALTER TABLE session_log ADD COLUMN game_started_at INTEGER');
    db.exec('ALTER TABLE session_log ADD COLUMN last_click_at INTEGER');
  }
  if (!hasColumn('session_log', 'played_boards')) {
    // Boards with two or more guesses; null for sessions logged before this.
    db.exec('ALTER TABLE session_log ADD COLUMN played_boards INTEGER');
  }
  if (!hasColumn('session_log', 'ignore_boards')) {
    // 1 = leave this session's board count out of Session Stats. Set for the
    // 11/29/26 session, whose 147 boards came from a button held down.
    db.exec('ALTER TABLE session_log ADD COLUMN ignore_boards INTEGER NOT NULL DEFAULT 0');
    db.exec('UPDATE session_log SET ignore_boards = 1 WHERE ruleset_id = 1 AND started_at = 1795982263245 AND boards = 147');
  }
  if (!hasColumn('rulesets', 'last_session_ended_at')) {
    // Epoch ms; the Start screen shows "Previous session ended ...".
    db.exec('ALTER TABLE rulesets ADD COLUMN last_session_ended_at INTEGER');
  }
  if (!hasColumn('rulesets', 'active')) {
    // 0 after Delete (B2): the game is hidden everywhere but kept in the database.
    db.exec('ALTER TABLE rulesets ADD COLUMN active INTEGER NOT NULL DEFAULT 1');
  }
  if (!hasColumn('rulesets', 'team_mode')) {
    // How Next Game assigns players: 'fixed_teams', 'fixed_roles' or 'random'.
    db.exec("ALTER TABLE rulesets ADD COLUMN team_mode TEXT NOT NULL DEFAULT 'random'");
  }
  if (!hasColumn('rulesets', 'warning_gong_seconds')) {
    // No longer used (replaced by custom sound files, ruleset_sounds); kept
    // because SQLite columns can't easily be dropped.
    db.exec('ALTER TABLE rulesets ADD COLUMN warning_gong_seconds REAL NOT NULL DEFAULT 7');
  }
  if (!hasColumn('users', 'phone')) {
    // Optional; set from the Start page's account popup, shown in the Waiting Room.
    db.exec('ALTER TABLE users ADD COLUMN phone TEXT');
  }
  // Volume of each timer sound for this game, 0 to 1 (B2 sliders).
  if (!hasColumn('rulesets', 'warning_volume')) {
    db.exec('ALTER TABLE rulesets ADD COLUMN warning_volume REAL NOT NULL DEFAULT 1');
    db.exec('ALTER TABLE rulesets ADD COLUMN end_volume REAL NOT NULL DEFAULT 1');
  }
  // Out of Time sound: repeat every end_repeat_seconds while the timer
  // stays at 0:00 (B2 "Repeat Sound").
  // Game page: highlight the logged-in player's own name (off by default).
  if (!hasColumn('rulesets', 'highlight_me')) {
    db.exec('ALTER TABLE rulesets ADD COLUMN highlight_me INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn('rulesets', 'end_repeat')) {
    db.exec('ALTER TABLE rulesets ADD COLUMN end_repeat INTEGER NOT NULL DEFAULT 0');
    db.exec('ALTER TABLE rulesets ADD COLUMN end_repeat_seconds INTEGER NOT NULL DEFAULT 10');
  }
  // Custom sounds uploaded in B2, replacing the default gongs for one game.
  // Invitations emailed to players with no account (Create/Modify Game),
  // by email: when the last one was sent and by whom.
  db.exec(`
    CREATE TABLE IF NOT EXISTS invites (
      email TEXT PRIMARY KEY COLLATE NOCASE,
      sent_at INTEGER NOT NULL,
      sent_by INTEGER REFERENCES users(id) ON DELETE SET NULL
    );
  `);
  // The code in the invitation's link (?invite=...), kept across resends.
  if (!hasColumn('invites', 'token')) db.exec('ALTER TABLE invites ADD COLUMN token TEXT');

  // Change Log for Modify Vocabulary: one row per word added or deleted.
  // The person is saved as their email and player name at the time.
  db.exec(`
    CREATE TABLE IF NOT EXISTS vocab_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ruleset_id INTEGER NOT NULL REFERENCES rulesets(id) ON DELETE CASCADE,
      changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      email TEXT NOT NULL,
      player_name TEXT,
      action TEXT NOT NULL, -- 'add' or 'delete'
      word TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS vocab_log_ruleset ON vocab_log (ruleset_id, id);
  `);

  // kind: 'warning' (30 seconds left) or 'end' (out of time).
  db.exec(`
    CREATE TABLE IF NOT EXISTS ruleset_sounds (
      ruleset_id INTEGER NOT NULL REFERENCES rulesets(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      filename TEXT NOT NULL,
      mime TEXT NOT NULL,
      data BLOB NOT NULL,
      uploaded_at INTEGER NOT NULL,
      PRIMARY KEY (ruleset_id, kind)
    );
  `);
  if (hasColumn('ruleset_members', 'user_id')) {
    // Members used to be keyed by account; now by email (see the table).
    db.exec(`
      BEGIN;
      CREATE TABLE ruleset_members_new (
        ruleset_id INTEGER NOT NULL REFERENCES rulesets(id) ON DELETE CASCADE,
        email TEXT NOT NULL COLLATE NOCASE,
        player_name TEXT NOT NULL COLLATE NOCASE,
        PRIMARY KEY (ruleset_id, email),
        UNIQUE (ruleset_id, player_name)
      );
      INSERT INTO ruleset_members_new (ruleset_id, email, player_name)
        SELECT m.ruleset_id, u.email, m.player_name
          FROM ruleset_members m JOIN users u ON u.id = m.user_id ORDER BY m.rowid;
      DROP TABLE ruleset_members;
      ALTER TABLE ruleset_members_new RENAME TO ruleset_members;
      COMMIT;
    `);
    console.log('Converted game memberships to email');
  }

  if (!hasColumn('users', 'is_admin')) {
    db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
  }
  // The first admin. Only applied while there is no admin at all, so admins
  // added later are left alone.
  if (!db.prepare('SELECT 1 FROM users WHERE is_admin = 1').get()) {
    const r = db.prepare("UPDATE users SET is_admin = 1 WHERE email = 'don8080@gmail.com' COLLATE NOCASE").run();
    if (r.changes) console.log('Admin: don8080@gmail.com');
  }

  seedWordlists(db);
}

// Load any standard list that isn't in the database yet. Existing lists are
// never touched: once seeded, the database is the source of truth.
function seedWordlists(db) {
  const json = JSON.parse(fs.readFileSync(path.join(ASSETS, 'words.json'), 'utf8'));
  const englishKeys = new Set(ENGLISH_LISTS.map((l) => l.key).filter(Boolean));

  const lists = ENGLISH_LISTS.map((l, i) => ({
    name: l.name,
    language: 'English',
    row: 1,
    order: i,
    words: l.file
      ? fs.readFileSync(path.join(ASSETS, l.file), 'utf8').split(/\r?\n/)
      : json[l.key],
  }));
  Object.keys(json)
    .filter((k) => !englishKeys.has(k))
    .sort()
    .forEach((k, i) => {
      lists.push({ name: k, language: k.replace(/\s*\(.*$/, ''), row: 2, order: i, words: json[k] });
    });

  const exists = db.prepare('SELECT id FROM wordlists WHERE name = ?');
  const addList = db.prepare(
    'INSERT INTO wordlists (name, language, picker_row, sort_order) VALUES (?, ?, ?, ?)'
  );
  const addWord = db.prepare('INSERT OR IGNORE INTO standard_words (wordlist_id, word) VALUES (?, ?)');

  db.exec('BEGIN');
  try {
    for (const l of lists) {
      if (exists.get(l.name)) continue;
      const { lastInsertRowid: id } = addList.run(l.name, l.language, l.row, l.order);
      for (const w of l.words) {
        const word = normalizeWord(w);
        if (word) addWord.run(id, word);
      }
      console.log(`Seeded word list "${l.name}"`);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// Retention: a RuleSet is deleted (with its players, vocabulary and
// history) one year after it was last used; a player's history is deleted
// one year after they last finished a board. Boards and session details
// are already gone when a session ends. Word-pair counts are kept.
function deleteExpired(db) {
  const rulesets = db
    .prepare(
      `DELETE FROM rulesets WHERE last_used_at < datetime('now', '-365 days')
         AND id NOT IN (SELECT ruleset_id FROM play_sessions)`
    )
    .run().changes;
  const history = db
    .prepare(
      `DELETE FROM player_history WHERE user_id IN (
         SELECT user_id FROM player_history GROUP BY user_id
         HAVING MAX(played_at) < datetime('now', '-365 days'))`
    )
    .run().changes;
  if (rulesets || history) console.log(`[retention] deleted ${rulesets} game(s), ${history} history row(s)`);
}

module.exports = { initDb, upgradeSchema, normalizeWord, deleteExpired, DB_PATH };

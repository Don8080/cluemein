# Clue Me In

This is a modification of the code from HorsePaste.com. It is available at ClueMeIn.net (https://cluemein.net).

Core differences from HorsePaste:
- Login is required (free).
- Team assignments and roles are known by the system and can be assigned by the system in several modes.
- This means, for example, a Blue team guesser can no longer guess when it is Red’s turn.
- Roles are Cluer, Guesser, and sometimes Floater (a floater helps both teams make guesses).
- When the system assigns roles, it distributes Cluer and Floater roles evenly.
- Floaters can not click guesses (unless overridden).
- Vocabulary changes and game settings are remembered, so no need to re-enter them every session.
- When using a timer, the first clue can get additional time.
- Audible timer with 30 second warning you can replace, modulate or turn off.
- A mouseover will temporarily highlight a word on the board.
- Guessers can mark a word for consideration without guessing outright.
- Clues can be recorded, and reviewed.
- A video chat url (eg Zoom address) can be associated with a game.
- Prev Board, Next Board and Next Game buttons are available.
- For a revealed (finished) board, the Assassin word is easier to locate (for Cluers).
- There are special arrangements for 2 and 3 player games.
- You can email invitations to players, eliminating the need for verification.
- Getting Started and How to Play information is on the Start page.

Clue Me In is a site for playing a Codenames-style word game online with friends. Two teams, Red and Blue, race to guess all of their own words on a board of 25, following clues from their team's Cluer.

## Credits

Based on [HorsePaste](https://github.com/jbowens/horsepaste) by jbowens, available at HorsePaste.com. The React front end grew out of HorsePaste's; its Go server was replaced with Node.

---

## For developers

You only need this section to run your own copy of the code. Alternatively, use [cluemein.net](https://cluemein.net).

### Running locally

Requires Node 24.

```
npm install
npm run build
npm start
```

Then open http://localhost:3003. Use `npm run watch` in a second terminal to rebuild the front end on every change.

Settings come from a `.env` file in this folder (not committed):

| Variable | Purpose |
|---|---|
| `BASE_URL` | Address used in emailed links, e.g. `http://localhost:3003` |
| `SESSION_SECRET` | Signs login cookies; required on Railway |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Amazon SES credentials |
| `FROM_EMAIL` | Sender address; its domain must be verified in SES |
| `DB_PATH` | Optional database location (default `cluemein.db` in this folder) |
| `PORT` | Optional; default 3003 |
| `PRESENCE_TIMEOUTS` | Optional; `on` marks silent players as absent. Off by default: players stay until they leave the session |
| `PRESENCE_GRACE_MS` | Optional; with the above, how long a silent player still counts as present (default 2 minutes) |

### Hosting

cluemein.net runs on [Railway](https://railway.com), which deploys each push to `master`. The database must be on an attached volume, with `DB_PATH` pointing to a file on it; the server refuses to start otherwise.

### Layout

- `server.js`: Express server; serves the single-page front end
- `game.js`: board rules (word dealing, turns, winning), ported from HorsePaste's `game.go`
- `session.js`: live play sessions: Waiting Room, presence, quorum, boards, turn-locked clicking
- `session_stats.js`: figures for the admins' Session Stats tab
- `roles.js`: automatic Cluer/guesser/Floater assignment with the fairness rules
- `rulesets.js`: games (RuleSets): create, copy, modify, invitations, vocabulary edits and export
- `sounds.js`: timer sounds, including a game's own files
- `auth.js`: accounts: login sessions, sign-up with email verification, forgot/change password
- `feedback.js`: emails players' feedback to the admins
- `mailer.js`: sends email through Amazon SES
- `admin.js`: Admin page: database backup and restore, statistics
- `db.js`: SQLite schema (Node's built-in `node:sqlite`); seeds the standard word lists on first run
- `build.js`: bundles `frontend/` into `frontend/dist` with esbuild
- `frontend/`: React UI
- `assets/`: seed data for the word lists (`words.json`, `roebuck.txt`)

Once a word list has been seeded, the database is its source of truth; the seed files are only read for lists that don't exist yet.

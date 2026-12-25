# Clue Me In

**Play it now at [cluemein.net](https://cluemein.net).** There is nothing to install: it runs in your browser.

Clue Me In is a site for playing a Codenames-style word game online with friends. Two teams, Red and Blue, race to guess all of their own words on a board of 25, following clues from their team's Cluer.

## Getting started

1. Go to [cluemein.net](https://cluemein.net) and click **Login** to create an account. You will be sent an email to verify your address. If a friend sent you an invitation, follow its link instead.
2. Choose a game that you have been added to, or click **Create Game** to set one up and invite your own group.
3. Click **Join Session**. Once enough players have joined, anyone can click **Begin Game**.

**Getting Started** and **How to Play** on the Start page explain the rest, and the **Feedback** button there (once you are logged in) sends us your comments and problem reports.

## Features

- **Automatic roles:** Cluers, guessers and Floaters (who help both teams) are assigned for you, with turns shared as evenly as possible. You can also keep fixed teams or fixed roles, or change roles by hand.
- **Groups of 2 or more:** there are special arrangements for 2 and 3 players.
- **Your choice of words:** standard word lists in English and many other languages, plus words of your own. Each game keeps its own vocabulary.
- **Saved games:** your group's players and settings are kept for next time, and a session in progress survives a server restart.
- **Extras:** a turn timer with sounds you can replace, session history, and a link to your group's video chat.

## Credits

Based on [HorsePaste](https://github.com/jbowens/horsepaste) by jbowens. The React front end grew out of HorsePaste's; its Go server was replaced with Node.

---

## For developers

You only need this section to run your own copy of the code. To play, use [cluemein.net](https://cluemein.net).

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

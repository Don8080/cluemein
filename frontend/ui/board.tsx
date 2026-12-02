import * as React from 'react';
import { Settings, SettingsButton, SettingsPanel } from '~/ui/settings';
import { Popup } from '~/ui/popup';
import { SessionHistory } from '~/ui/session_history';
import { setLastRuleset } from '~/ui/prefs';
import Timer from '~/ui/timer';
import { TurnLine, teamTurns, remainingAtTurnStart } from '~/ui/turn_line';
import { LateClueDialog } from '~/ui/late_clue';
import { ClueEntry } from '~/ui/clue_entry';
import { TEAM_MODES } from '~/ui/ruleset_form';
import { SoundPopup, myDeviceOn } from '~/ui/sound_popup';

const defaultFavicon =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAsTAAALEwEAmpwYAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAA8SURBVHgB7dHBDQAgCAPA1oVkBWdzPR84kW4AD0LCg36bXJqUcLL2eVY/EEwDFQBeEfPnqUpkLmigAvABK38Grs5TfaMAAAAASUVORK5CYII=';
const blueTurnFavicon =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAsTAAALEwEAmpwYAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAmSURBVHgB7cxBAQAABATBo5ls6ulEiPt47ASYqJ6VIWUiICD4Ehyi7wKv/xtOewAAAABJRU5ErkJggg==';
const redTurnFavicon =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAsTAAALEwEAmpwYAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAmSURBVHgB7cwxAQAACMOwgaL5d4EiELGHoxGQGnsVaIUICAi+BAci2gJQFUhklQAAAABJRU5ErkJggg==';

const MODE_NAMES = Object.fromEntries(TEAM_MODES);

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const roleText = (p) =>
  !p?.role
    ? 'Watching'
    : p.role === 'floater'
    ? 'Floater'
    : p.team === 'both'
    ? 'Single Cluer (both teams)'
    : `${cap(p.team)} ${p.role === 'cluer' ? 'Cluer' : 'Guesser'}`;

// A clickable player name; opens that player's actions.
const PlayerName = ({ p, me, onClick }) => (
  <button
    type="button"
    className={
      'player-name' + (p.role === 'cluer' ? ' cluer' : '') + (p.present ? '' : ' absent') + (p.user_id === me ? ' me' : '')
    }
    onClick={() => onClick(p)}
    title={(p.changed ? 'Role changed since this board was dealt. ' : '') + 'Click to change role or leave session.'}
  >
    {p.name}
    {p.changed ? '*' : ''}
  </button>
);

// This team's turns, one line per turn like Session History: the turn
// number (one sequence for the whole board, so the team that went first has
// the odd numbers), the posted clue (or ******) and the guesses as chips.
// A bold arrow for Prev Board / Next Board (text arrows are too thin).
const Arrow = ({ dir }) => (
  <svg className="board-arrow" viewBox="0 0 16 12" width="1.1em" height="0.85em" aria-hidden="true">
    <path
      d={dir === 'left' ? 'M15 6H3M7.5 1.5L2.5 6l5 4.5' : 'M1 6h12M8.5 1.5l5 4.5-5 4.5'}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const GuessList = ({ guesses, clues, team, onAddClue }) => {
  const turns = teamTurns(guesses, clues, team);
  if (!turns.length) return null;
  return (
    <div className="guess-list">
      <div className="section-label">Guesses</div>
      {turns.map((t, i) => (
        <TurnLine key={i} turn={t} onAddClue={onAddClue} stacked correctable />
      ))}
    </div>
  );
};

// One team's column: players (Cluer first), then the team's guesses.
const TeamList = ({ players, team, me, onName, guesses, clues, onAddClue }) => {
  // A Single Cluer heads both columns.
  const members = players
    .filter((p) => p.team === team || p.team === 'both')
    .sort((a, b) => (a.role === 'cluer' ? -1 : b.role === 'cluer' ? 1 : 0));
  return (
    <div className={`team-list ${team}`}>
      {members.map((p) => (
        <PlayerName key={p.user_id} p={p} me={me} onClick={onName} />
      ))}
      <GuessList guesses={guesses} clues={clues} team={team} onAddClue={onAddClue} />
    </div>
  );
};

// Corner triangles for a word marked by the Red (left) and/or Blue (right)
// team.
const Marks = ({ red, blue }) => (
  <>
    {red && <span className="mark red top" />}
    {red && <span className="mark red bottom" />}
    {blue && <span className="mark blue top" />}
    {blue && <span className="mark blue bottom" />}
  </>
);

// Actions for a player, opened by clicking their name. Any player may do
// these for any player: switch to Red/Blue/Float as appropriate (Cluers
// can't switch teams), take over the team's Cluer role, or leave.
const PlayerActions = ({ p, isMe, act, onClose, presentCount, singleActive }) => {
  const run = async (path, body, question = null) => {
    if (question && !confirm(question)) return;
    if (await act(path, { user_id: p.user_id, ...body })) onClose();
  };
  const setRole = (to) => run('set-role', { to });

  // With exactly 3 players: one Cluer for both teams, or back to two.
  const threeWay =
    presentCount === 3 ? (
      <>
        {p.team !== 'both' && (
          <button
            type="button"
            onClick={() =>
              run(
                'set-role',
                { to: 'single' },
                `Make ${p.name} the Single Cluer for both teams? The other two players guess, one for each team. This forces a new board.`
              )
            }
          >
            Single Cluer
          </button>
        )}
        {singleActive && (
          <button
            type="button"
            onClick={() => run('set-role', { to: 'double' }, 'Go back to two Cluers? This forces a new board.')}
          >
            Two Cluers
          </button>
        )}
      </>
    ) : null;

  let options = null;
  if (p.role === 'guesser') {
    const other = p.team === 'red' ? 'blue' : 'red';
    options = (
      <>
        <button type="button" className={`switch-${other}`} onClick={() => setRole(other)}>
          Switch to {cap(other)}
        </button>
        <button type="button" onClick={() => setRole('floater')}>
          Float
        </button>
        {/* With a Single Cluer, the Single Cluer button above does this. */}
        {!singleActive && (
          <button
            type="button"
            onClick={() =>
              run(
                'set-role',
                { to: 'cluer' },
                `Make ${p.name} the ${cap(p.team)} Cluer? This forces a new board, and the current Cluer becomes a guesser.`
              )
            }
          >
            Become {cap(p.team)} Cluer
          </button>
        )}
        {threeWay}
      </>
    );
  } else if (p.role === 'floater') {
    options = (
      <>
        <button type="button" className="switch-red" onClick={() => setRole('red')}>
          Switch to Red
        </button>
        <button type="button" className="switch-blue" onClick={() => setRole('blue')}>
          Switch to Blue
        </button>
        {threeWay}
      </>
    );
  } else if (p.role === 'cluer') {
    options = threeWay;
  }

  return (
    <Popup title={p.name} onClose={onClose}>
      <p className="hint">
        {roleText(p)}
        {p.role === 'cluer' && ' (Cluers can not switch teams)'}
      </p>
      <div className="button-row player-actions">
        {options}
        <button
          type="button"
          onClick={() =>
            run('log-off', {}, isMe ? 'Leave this session?' : `Remove ${p.name} from this session?`)
          }
        >
          Leave the Session
        </button>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
    </Popup>
  );
};

// (C1) Game Board. Roles come from the server: Cluers see the colors, and
// only the team whose turn it is (or Floaters, if allowed) can click a word
// or end the turn.
export const Board = ({ view, act }) => {
  const [settings, setSettings] = React.useState(Settings.load());
  const [showSettings, setShowSettings] = React.useState(false);
  const [menuFor, setMenuFor] = React.useState(null);
  const [showHistory, setShowHistory] = React.useState(false);
  const [lateClue, setLateClue] = React.useState(null); // a turn without a clue
  const [showSound, setShowSound] = React.useState(false);
  const [touchIdx, setTouchIdx] = React.useState(null); // word under a dragging finger
  const board = view.board;
  const me = view.players.find((p) => p.user_id === view.me);
  // Your own name is outlined only when the game's Highlight Player's Name is on.
  const highlightID = view.ruleset.highlight_me ? view.me : null;
  const isCluer = me?.role === 'cluer';
  const over = !!board.winning_team;
  const safeClick = !!settings.safeClick;

  React.useEffect(() => {
    document.body.classList.toggle('dark-mode', !!settings.darkMode);
  }, [settings.darkMode]);

  React.useEffect(() => {
    const icon = over ? defaultFavicon : board.current_team === 'blue' ? blueTurnFavicon : redTurnFavicon;
    document.getElementById('favicon')?.setAttribute('href', icon);
    return () => document.getElementById('favicon')?.setAttribute('href', defaultFavicon);
  }, [over, board.current_team]);

  const toggleSetting = (e, setting) => {
    e?.preventDefault();
    const vals = { ...settings, [setting]: !settings[setting] };
    setSettings(vals);
    Settings.save(vals);
  };

  if (showSettings) {
    return (
      <SettingsPanel
        toggleView={(e) => {
          e?.preventDefault();
          setShowSettings(false);
        }}
        toggle={toggleSetting}
        values={settings}
      />
    );
  }

  const guess = (idx) => {
    if (!board.can_click || board.revealed[idx] || over) return;
    act('guess', { index: idx });
  };

  // Right-click, or any click in Safe Click Mode, marks the word instead of
  // guessing it.
  const mark = (idx) => {
    if (!board.can_mark || board.revealed[idx]) return;
    act('mark', { index: idx });
  };
  const onCellClick = (idx) => (safeClick ? mark(idx) : guess(idx));

  // On touch screens, dragging a finger across the board enlarges the word
  // under it, like a mouseover.
  const onTouch = (e) => {
    const t = e.touches[0];
    const cell = t && document.elementFromPoint(t.clientX, t.clientY)?.closest('.cell');
    setTouchIdx(cell ? Number(cell.getAttribute('data-idx')) : null);
  };

  const openModifyGame = () => {
    setLastRuleset(view.ruleset.id); // the new tab finds the game through this cookie
    window.open('/modify?from=board', '_blank');
  };

  const graffito = (() => {
    const { graffito_message: text, graffito_url: url } = view.ruleset;
    if (!text && !url) return null;
    return (
      <div className="graffito">
        {url ? (
          <a href={url} target="_blank" rel="noopener noreferrer">
            {text || url}
          </a>
        ) : (
          text
        )}
      </div>
    );
  })();

  const endTurn = () => act('end-turn', { round: board.round });

  const next = (path) => act(path);

  const cellLabel = (idx) => {
    let label = board.words[idx].toLowerCase();
    const color = board.layout[idx];
    if (color !== 'hidden') label += ', ' + (color === 'black' ? 'assassin' : color);
    return label + (board.revealed[idx] ? ', revealed word.' : ', hidden word.');
  };

  // Turn banner on the current team's side (Red over column 2, Blue over
  // column 4). For players allowed to click, the banner is itself the
  // "End Red's Turn" button.
  const turnCell = (team) => {
    if (over) return team === board.winning_team ? <div className={`turn-banner ${team}`}>{cap(team)} wins!</div> : null;
    if (team !== board.current_team) return null;
    if (board.can_click) {
      return (
        <button
          type="button"
          onClick={endTurn}
          className={`turn-banner ${team} end-turn`}
          disabled={!board.guessed_this_turn}
          title={board.guessed_this_turn ? undefined : 'Make at least one guess before ending the turn'}
        >
          End {cap(team)}&#39;s Turn
        </button>
      );
    }
    return <div className={`turn-banner ${team}`}>{cap(team)}&#39;s Turn</div>;
  };

  const statusClass = over ? `${board.winning_team} win` : `${board.current_team}-turn`;
  const extraClasses = (settings.colorBlind ? ' color-blind' : '') + (settings.fullscreen ? ' full-screen' : '');
  const floaters = view.players.filter((p) => p.role === 'floater');

  // At the end of a game everyone sees the board as the Cluers do.
  const viewClass = isCluer || over ? 'cluegiver' : 'player';

  return (
    <div id="play-view" className={viewClass + extraClasses}>
      <TeamList players={view.players} team="red" me={highlightID} onName={setMenuFor} guesses={board.guesses} clues={board.clues} onAddClue={setLateClue} />

      {/* Subtitle under "Clue Me In". */}
      <div className="board-info">
        Game: {view.ruleset.name} - {MODE_NAMES[view.ruleset.team_mode] || 'Random'} Mode - Board {board.number}
      </div>

      <div id="game-view">
        {!!board.timer_duration_ms && (
          <div id="timer">
            <Timer
              roundStartedAt={board.round_started_at}
              timerDurationMs={board.timer_duration_ms}
              handleExpiration={() => board.enforce_timer && !board.last_guess && endTurn()}
              freezeTimer={over}
              warningSound={view.ruleset.sounds.warning}
              endSound={view.ruleset.sounds.end}
              muted={!myDeviceOn(view.sound)}
            />
            {board.last_guess && <div className="last-guess">Time's up: one guess, then the turn ends</div>}
          </div>
        )}

        <div className="board-toolbar">
          <label
            className="check"
            title="When on, clicking a word marks it for later consideration instead of guessing it. A right-click always marks a word; repeating the action clears the mark."
          >
            Safe Click Mode{' '}
            <input type="checkbox" checked={safeClick} onChange={(e) => toggleSetting(null, 'safeClick')} />
          </label>
          <label
            className="check"
            title="When on, Floaters can click words to guess for the active team. It turns on automatically when the active team has no other guessers."
          >
            Floaters Can Click{' '}
            <input
              type="checkbox"
              checked={view.floaters_can_click}
              disabled={view.floaters_forced}
              onChange={(e) => act('floaters-can-click', { on: e.target.checked })}
            />
          </label>
          {/* Shows this device's setting; opens the Sound popup. */}
          <button
            type="button"
            className={'sound-toggle' + (myDeviceOn(view.sound) ? '' : ' off')}
            onClick={() => setShowSound(true)}
          >
            Sound ({myDeviceOn(view.sound) ? 'On' : 'Off'})
          </button>
          <button type="button" className="btn-blue" onClick={openModifyGame}>
            Modify Game
          </button>
          <button type="button" className="btn-teal" onClick={() => setShowHistory(true)}>
            Session History
          </button>
          <SettingsButton onClick={() => setShowSettings(true)} />
        </div>

        <div className="status-grid">
          <div></div>
          <div>{turnCell('red')}</div>
          <div className="score">
            <span className="red-remaining">{board.remaining.red}</span>
            &nbsp;&ndash;&nbsp;
            <span className="blue-remaining">{board.remaining.blue}</span>
          </div>
          <div>{turnCell('blue')}</div>
          <div></div>
        </div>

        {!over && <ClueEntry board={board} me={me} act={act} />}

        <div
          className={'board ' + statusClass}
          onTouchStart={onTouch}
          onTouchMove={onTouch}
          onTouchEnd={() => setTouchIdx(null)}
        >
          {board.words.map((w, idx) => {
            const clickable = safeClick ? board.can_mark : board.can_click;
            // Off-turn guessers can't guess, but can still mark by right-clicking.
            const markOnly = !clickable && board.can_mark;
            return (
              <div
                key={idx}
                data-idx={idx}
                className={
                  'cell ' +
                  board.layout[idx] +
                  ' ' +
                  (clickable ? '' : markOnly ? 'mark-only ' : 'disabled ') +
                  (board.revealed[idx] ? 'revealed' : 'hidden-word') +
                  (touchIdx === idx ? ' touched' : '')
                }
                onClick={() => onCellClick(idx)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  mark(idx);
                }}
              >
                {!board.revealed[idx] && (
                  <Marks red={board.marks.red.includes(idx)} blue={board.marks.blue.includes(idx)} />
                )}
                <span
                  className="word"
                  role="button"
                  aria-disabled={!clickable || board.revealed[idx] || over}
                  aria-label={cellLabel(idx)}
                >
                  {w}
                </span>
              </div>
            );
          })}
        </div>

        <div className="board-bottom">
          {/* Middle: Floaters (the empty left column keeps them centered).
              Right: Prev Board and Next Board, with Next Game centered below
              the gap between them. */}
          <div className="board-buttons left" />
          <div className={'floater-list' + (over ? '' : ` turn-${board.current_team}`)}>
            <div className="section-label">Floaters</div>
            {floaters.length ? (
              floaters.map((p) => <PlayerName key={p.user_id} p={p} me={highlightID} onClick={setMenuFor} />)
            ) : (
              <div className="hint">none</div>
            )}
          </div>
          <div className="board-buttons right">
            <div className="board-nav">
              <div className="board-nav-row">
                <button type="button" className="btn-amber" disabled={!board.has_prev} onClick={() => act('prev-board')}>
                  <Arrow dir="left" /> Prev Board
                </button>
                {/* With Fixed Roles, Next Game keeps the roles too, so Next Board would be the same. */}
                {view.ruleset.team_mode !== 'fixed_roles' && (
                  <button type="button" className="btn-amber" title="25 new words only." onClick={() => next('next-board')}>
                    Next Board <Arrow dir="right" />
                  </button>
                )}
              </div>
              <button type="button" className="btn-red" title="New words and team assignments." onClick={() => next('next-game')}>
                Next Game
              </button>
            </div>
          </div>
        </div>

        {graffito}
      </div>

      <TeamList players={view.players} team="blue" me={highlightID} onName={setMenuFor} guesses={board.guesses} clues={board.clues} onAddClue={setLateClue} />

      {showSound && <SoundPopup view={view} act={act} onClose={() => setShowSound(false)} />}

      {lateClue && (
        <LateClueDialog
          turn={lateClue}
          max={remainingAtTurnStart(board.remaining[lateClue.team], board.guesses, lateClue.team, lateClue.round)}
          onPost={(word, number) => act('late-clue', { board: board.number - 1, round: lateClue.round, word, number })}
          onClose={() => setLateClue(null)}
        />
      )}

      {showHistory && <SessionHistory rulesetID={view.ruleset.id} sessionStarted={view.sound.session_started} onClose={() => setShowHistory(false)} />}

      {menuFor && (
        <PlayerActions
          p={view.players.find((p) => p.user_id === menuFor.user_id) || menuFor}
          isMe={menuFor.user_id === view.me}
          presentCount={view.players.filter((p) => p.present).length}
          singleActive={view.players.some((p) => p.team === 'both')}
          act={act}
          onClose={() => setMenuFor(null)}
        />
      )}
    </div>
  );
};

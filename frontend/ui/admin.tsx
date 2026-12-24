import * as React from 'react';
import axios from 'axios';

// Admin page (admins only; anyone else is sent to Start).
const TABS = [
  ['database', 'Database'],
  ['rulesets', 'Ruleset Stats'],
  ['sessions', 'Session Stats'],
  ['accounts', 'Account Stats'],
  ['vocabulary', 'Vocabulary Stats'],
];

const errorText = (err) => err.response?.data?.error || 'Something went wrong. Please try again.';

const kb = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`);

export const Admin = () => {
  const [tab, setTab] = React.useState('database');
  return (
    <div id="admin-screen">
      <h2 className="screen-heading">Admin</h2>
      <div className="admin-tabs" role="tablist">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={'admin-tab' + (tab === id ? ' active' : '')}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="admin-panel">
        {tab === 'database' ? (
          <DatabaseTab />
        ) : tab === 'rulesets' ? (
          <RulesetStatsTab />
        ) : tab === 'sessions' ? (
          <SessionStatsTab />
        ) : tab === 'accounts' ? (
          <AccountStatsTab />
        ) : (
          <VocabularyStatsTab />
        )}
      </div>
      <p>
        <a href="/">Back to Start</a>
      </p>
    </div>
  );
};

// Session Stats: one column per period; an asterisk marks a cell whose
// information is incomplete (see session_stats.js).
const PERIODS = { 7: 'Last 7 days', 30: 'Last 30 days', 91: 'Last 91 days', 365: 'Last year' };
const oneDecimal = (n) => n.toFixed(1);
const minutes = (ms) => String(Math.round(ms / 60000));
// "1 hour 36 minutes", the tooltip of a length.
const hoursMinutes = (ms) => {
  const min = Math.round(ms / 60000);
  const part = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  return min < 60 ? part(min, 'minute') : `${part(Math.floor(min / 60), 'hour')} ${part(min % 60, 'minute')}`;
};
const PLAYED_TIP = '2 or more guesses constitutes a played board.';
// [key, label, format, tooltip of the "?" after the label, tooltip of a value]
const SESSION_ROWS = [
  ['sessions', 'Sessions', String],
  ['players', 'Players', String],
  ['min_players', 'Min players in a session', String],
  ['avg_players', 'Avg players per session', oneDecimal],
  ['max_players', 'Max players in a session', String],
  ['max_concurrent', 'Max concurrent sessions', String],
  ['avg_length_ms', 'Avg length (minutes)', minutes, null, hoursMinutes],
  ['max_length_ms', 'Max length (minutes)', minutes, null, hoursMinutes],
  ['avg_boards', 'Avg boards', oneDecimal],
  ['avg_played', 'Avg played boards', oneDecimal, PLAYED_TIP],
  ['max_boards', 'Max boards', String],
  ['max_played', 'Max played boards', String, PLAYED_TIP],
];
const SessionStatsTab = () => {
  const [periods, setPeriods] = React.useState(null);
  const [error, setError] = React.useState(null);
  React.useEffect(() => {
    axios.get('/api/admin/session-stats').then(({ data }) => setPeriods(data)).catch((err) => setError(errorText(err)));
  }, []);
  if (error) return <div className="form-error">{error}</div>;
  if (!periods) return <p className="hint">Loading…</p>;
  return (
    <div>
      <table className="admin-deciles session-stats">
        <thead>
          <tr>
            <th />
            {periods.map((p) => (
              <th key={p.days}>{PERIODS[p.days]}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SESSION_ROWS.map(([key, label, format, help, tip]) => (
            <tr key={key}>
              <th>
                {label}
                {help && (
                  <span className="tip-mark" title={help}>
                    ?
                  </span>
                )}
              </th>
              {periods.map((p) => (
                <td key={p.days} title={tip && p[key].value !== null ? tip(p[key].value) : undefined}>
                  {p[key].value === null ? '—' : format(p[key].value)}
                  <span className="incomplete">{p[key].incomplete ? '*' : ''}</span>
                  {/* An unseen ".0" lines whole numbers up with the decimals. */}
                  {(p[key].value === null || format !== oneDecimal) && <span className="unseen">.0</span>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">* Incomplete information. Length runs from game start to the last click on a board.</p>
    </div>
  );
};

// Ruleset Stats: counts of games (Rulesets).
const RulesetStatsTab = () => {
  const [s, setS] = React.useState(null);
  const [error, setError] = React.useState(null);
  React.useEffect(() => {
    axios.get('/api/admin/ruleset-stats').then(({ data }) => setS(data)).catch((err) => setError(errorText(err)));
  }, []);
  if (error) return <div className="form-error">{error}</div>;
  if (!s) return <p className="hint">Loading…</p>;

  const rows = [
    ['Total number of Rulesets', <>{s.total}{s.deleted ? <span className="hint"> (plus {s.deleted} deleted)</span> : null}</>],
    [
      'Timer',
      <>
        <div>Off: {s.timer.off}</div>
        <div>On and enforced: {s.timer.enforced}</div>
        <div>On and not enforced: {s.timer.not_enforced}</div>
      </>,
    ],
    ['Played in the last 7 days / 30 days / year', `${s.played.days7} / ${s.played.days30} / ${s.played.year}`],
    ['Average number of accounts listed', s.avg_accounts ?? '—'],
    ['Average Vocabulary size', s.avg_vocab ?? '—'],
    ['Largest Vocabulary size', s.max_vocab ? `${s.max_vocab.words} (${s.max_vocab.name})` : '—'],
  ];
  return (
    <div>
      <table className="admin-stats">
        <tbody>
          {rows.map(([label, value], i) => (
            <tr key={i}>
              <td className="stat-number">{i + 1}.</td>
              <th>{label}</th>
              <td>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        "Played" counts each Ruleset's most recent session.
      </p>
    </div>
  );
};

// Account Stats: accounts, the games they're in, and sessions played.
const AccountStatsTab = () => {
  const [s, setS] = React.useState(null);
  const [error, setError] = React.useState(null);
  React.useEffect(() => {
    axios.get('/api/admin/account-stats').then(({ data }) => setS(data)).catch((err) => setError(errorText(err)));
  }, []);
  if (error) return <div className="form-error">{error}</div>;
  if (!s) return <p className="hint">Loading…</p>;

  const none = <span className="hint">no sessions logged yet</span>;
  const rows = [
    ['Number of Accounts', <>{s.total}<span className="hint"> ({s.verified} verified)</span></>],
    [
      'Accounts added',
      <>
        <div>Last 7 days: {s.added.days7}</div>
        <div>Last 30 days: {s.added.days30}</div>
        <div>Last year: {s.added.year}</div>
      </>,
    ],
    ['Average number of Rulesets', s.avg_rulesets ?? '—'],
    ['Maximum number of Rulesets', s.max_rulesets ? `${s.max_rulesets.rulesets} (${s.max_rulesets.email})` : '—'],
    ['Average number of Sessions played', s.sessions_logged ? s.avg_sessions : none],
    ['Maximum number of Sessions played', s.max_sessions ? `${s.max_sessions.sessions} (${s.max_sessions.email})` : none],
  ];
  return (
    <div>
      <table className="admin-stats">
        <tbody>
          {rows.map(([label, value], i) => (
            <tr key={i}>
              <td className="stat-number">{i + 1}.</td>
              <th>{label}</th>
              <td>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        Rulesets count the games an account is listed in (not deleted ones). Sessions (5–6) come from the session
        log, which began on 10/16/26; {s.sessions_logged} session{s.sessions_logged === 1 ? '' : 's'} logged so far.
      </p>
    </div>
  );
};

// Vocabulary Stats: word pairs guessed in the same turn, by decile.
const VocabularyStatsTab = () => {
  const [s, setS] = React.useState(null);
  const [error, setError] = React.useState(null);
  React.useEffect(() => {
    axios.get('/api/admin/vocabulary-stats').then(({ data }) => setS(data)).catch((err) => setError(errorText(err)));
  }, []);
  if (error) return <div className="form-error">{error}</div>;
  if (!s) return <p className="hint">Loading…</p>;

  const avg = (x) => (x === null ? '—' : x.toFixed(2));
  const row = (label, d, cls = '') => (
    <tr key={label} className={cls}>
      <th>{label}</th>
      <td>{avg(d.average)}</td>
      <td>{d.total}</td>
      <td>{d.percent.toFixed(1)}%</td>
    </tr>
  );
  return (
    <div>
      <p className="hint">
        Pairs of words guessed by the same team in the same turn, in all games, sorted by how often each pair was
        guessed together (most first) and split into ten equal groups. {s.totals.pairs} pair
        {s.totals.pairs === 1 ? '' : 's'} so far.
      </p>
      <table className="admin-deciles">
        <thead>
          <tr>
            <th>Decile</th>
            <th>Average count</th>
            <th>Total count</th>
            <th>Percent of total</th>
          </tr>
        </thead>
        <tbody>
          {s.deciles.map((d) => row(`${d.decile}`, d))}
          {row('Total', s.totals, 'totals')}
        </tbody>
      </table>
      {s.top && s.top.count > 1 && (
        <p className="hint">
          Most frequent pair: {s.top.word_a} + {s.top.word_b} ({s.top.count} times).
        </p>
      )}
    </div>
  );
};

const DatabaseTab = () => {
  const [info, setInfo] = React.useState(null);
  const [busy, setBusy] = React.useState(null); // which action is running
  const [message, setMessage] = React.useState(null);
  const [error, setError] = React.useState(null);
  const fileInput = React.useRef(null);

  React.useEffect(() => {
    axios.get('/api/admin/db-info').then(({ data }) => setInfo(data)).catch((err) => setError(errorText(err)));
  }, []);

  const start = (what) => {
    setBusy(what);
    setMessage(null);
    setError(null);
  };

  const condense = async () => {
    start('vacuum');
    try {
      const { data } = await axios.post('/api/admin/vacuum');
      setInfo(data.info);
      setMessage(`Condensed: ${kb(data.before)} → ${kb(data.after)}.`);
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(null);
  };

  // Fetch the backup here, so the page knows when it is done, then hand it
  // to the browser to save under the server's file name.
  const backup = async () => {
    start('backup');
    try {
      const res = await axios.get('/api/admin/backup', { responseType: 'blob' });
      const name =
        /filename="([^"]+)"/.exec(res.headers['content-disposition'] || '')?.[1] || 'cluemein-backup.db';
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setMessage(`Backup downloaded: ${name} (${kb(res.data.size)}). Keep it somewhere safe.`);
    } catch (err) {
      // An error arrives as a blob too; read its message.
      let text = 'The backup failed.';
      try {
        text = JSON.parse(await err.response.data.text()).error || text;
      } catch {
        // keep the general message
      }
      setError(text);
    }
    setBusy(null);
  };

  const restore = async (file) => {
    if (!file) return;
    const ok = window.confirm(
      `Restore the database from "${file.name}"?\n\n` +
        'This replaces ALL accounts, games and history with the backup. Running sessions are reloaded from it. ' +
        'The current database is saved first as a safety copy.'
    );
    if (!ok) return;
    start('restore');
    try {
      const { data } = await axios.post('/api/admin/restore', file, {
        headers: { 'Content-Type': 'application/octet-stream' },
        maxBodyLength: Infinity,
      });
      setInfo(data.info);
      setMessage(`Restored from "${file.name}". The previous database was saved as ${data.safety_copy}.`);
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(null);
  };

  return (
    <div className="admin-database">
      {info && (
        <table className="admin-info">
          <tbody>
            <tr>
              <th>Size</th>
              <td>
                {kb(info.bytes)} ({kb(info.unused_bytes)} unused)
              </td>
            </tr>
            <tr>
              <th>Accounts</th>
              <td>{info.counts.accounts}</td>
            </tr>
            <tr>
              <th>Games</th>
              <td>{info.counts.games}</td>
            </tr>
            <tr>
              <th>Player history rows</th>
              <td>{info.counts.player_history}</td>
            </tr>
            <tr>
              <th>Word pairs</th>
              <td>{info.counts.word_pairs}</td>
            </tr>
          </tbody>
        </table>
      )}

      <div className="admin-actions">
        <div>
          <button type="button" disabled={!!busy} onClick={condense}>
            {busy === 'vacuum' ? 'Condensing…' : 'Condense (Vacuum)'}
          </button>
          <span className="hint">Reclaims unused space in the database file.</span>
        </div>
        <div>
          <button type="button" disabled={!!busy} onClick={backup}>
            {busy === 'backup' ? 'Downloading…' : 'Backup'}
          </button>
          <span className="hint">Downloads a complete copy of the database.</span>
        </div>
        <div>
          <button type="button" className="danger" disabled={!!busy} onClick={() => fileInput.current.click()}>
            {busy === 'restore' ? 'Restoring…' : 'Restore'}
          </button>
          <span className="hint">Replaces the whole database with a backup file.</span>
          <input
            ref={fileInput}
            type="file"
            accept=".db,application/octet-stream"
            hidden
            onChange={(e) => {
              restore(e.target.files[0]);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {message && <div className="form-message">{message}</div>}
      {error && <div className="form-error">{error}</div>}
    </div>
  );
};

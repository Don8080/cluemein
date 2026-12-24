import * as React from 'react';
import axios from 'axios';
import { Popup } from '~/ui/popup';

const TITLE_MAX = 75;
const TEXT_MAX = 5000;

// Opened by the Start page's Feedback button: emails the admins.
export const FeedbackPopup = ({ email, onClose }) => {
  const [title, setTitle] = React.useState('');
  const [text, setText] = React.useState('');
  const [ccMe, setCcMe] = React.useState(true);
  const [error, setError] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [sent, setSent] = React.useState(false);

  const send = async (e) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await axios.post('/api/feedback', { title, text, ccMe });
      setSent(true);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not reach the server. Please try again later.');
    }
    setBusy(false);
  };

  if (sent) {
    return (
      <Popup title="Feedback" onClose={onClose}>
        <div className="login-form">
          <div className="form-message">Thanks — your feedback has been sent.</div>
          <div className="button-row close-row">
            <button type="button" autoFocus onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </Popup>
    );
  }

  return (
    <Popup title="Feedback" onClose={onClose}>
      <form className="login-form feedback-form" onSubmit={send}>
        <label>
          Email
          <input type="email" value={email} disabled />
        </label>
        <label>
          Subject{' '}
          <span className="field-count">
            {title.length}/{TITLE_MAX}
          </span>
          <input type="text" autoFocus maxLength={TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          Details
          <textarea rows={6} maxLength={TEXT_MAX} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <label className="check">
          CC me
          <input type="checkbox" checked={ccMe} onChange={(e) => setCcMe(e.target.checked)} />
        </label>
        {error && <div className="form-error">{error}</div>}
        <div className="button-row close-row">
          <button type="submit" disabled={busy || !(title.trim() || text.trim())}>
            Send
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Popup>
  );
};

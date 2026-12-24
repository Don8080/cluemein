// Feedback from the Start page, emailed to the admins (same as WitGang's).
const rateLimit = require('express-rate-limit');
const { sendEmail, FROM_FEEDBACK } = require('./mailer');

const TITLE_MAX = 75;
const TEXT_MAX = 5000;

// The player's own words go into HTML mail.
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function setupFeedback(app, db, requireAuth) {
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many attempts. Please try again later.' },
  });
  const listAdmins = db.prepare('SELECT email FROM users WHERE is_admin = 1');

  app.post('/api/feedback', limiter, requireAuth, async (req, res) => {
    const sender = req.session.email;
    const title = String(req.body.title || '').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);
    const text = String(req.body.text || '').trim().slice(0, TEXT_MAX);
    if (!title && !text) return res.status(400).json({ error: 'Enter a subject or some details.' });

    const admins = listAdmins.all().map((a) => a.email);
    if (!admins.length) return res.status(500).json({ error: 'No admins are set up to receive feedback.' });

    const message = {
      from: FROM_FEEDBACK,
      subject: `Clue Me In Feedback: ${title || '(no subject)'}`,
      text: `Submitted by: ${sender}\n\n${text}`,
      html: `<p><strong>Submitted by:</strong> ${esc(sender)}</p><p>${esc(text).replace(/\n/g, '<br>')}</p>`,
    };
    try {
      await sendEmail({ ...message, to: admins, replyTo: sender });
    } catch (err) {
      console.error('[feedback] email failed:', err.name, err.message);
      return res.status(502).json({ error: 'Could not send feedback. Please try again later.' });
    }
    // The sender's copy is a separate message, so it doesn't show the admins' addresses.
    if (req.body.ccMe === true) {
      try {
        await sendEmail({ ...message, to: sender });
      } catch (err) {
        // The admins already have it; reporting failure would invite a resend.
        console.error('[feedback] copy to sender failed:', err.name, err.message);
      }
    }
    res.json({ ok: true });
  });
}

module.exports = { setupFeedback };

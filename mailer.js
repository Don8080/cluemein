// Sends email through Amazon SES (same setup as WitGang).
// SES accepts "Name <address>" strings directly.
const { SESClient, SendEmailCommand } = require('@aws-sdk/client-ses');

const ses = new SESClient({
  region: process.env.AWS_REGION,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

const FROM_VERIFY = `Clue Me In Email Verification <${process.env.FROM_EMAIL}>`;
const FROM_RESET = `Clue Me In Password Reset <${process.env.FROM_EMAIL}>`;
const FROM_VIDEO = `Clue Me In Video Session <${process.env.FROM_EMAIL}>`;
const FROM_INVITE = `Clue Me In Invitation <${process.env.FROM_EMAIL}>`;
const FROM_FEEDBACK = `Clue Me In Feedback <${process.env.FROM_EMAIL}>`;

// `to` is one address or a list; replies go to `replyTo` when given.
async function sendEmail({ from, to, replyTo, subject, text, html }) {
  await ses.send(
    new SendEmailCommand({
      Source: from,
      Destination: { ToAddresses: [].concat(to) },
      ...(replyTo && { ReplyToAddresses: [replyTo] }),
      Message: {
        Subject: { Data: subject, Charset: 'UTF-8' },
        Body: {
          Text: { Data: text, Charset: 'UTF-8' },
          Html: { Data: html, Charset: 'UTF-8' },
        },
      },
    })
  );
}

module.exports = { sendEmail, FROM_VERIFY, FROM_RESET, FROM_VIDEO, FROM_INVITE, FROM_FEEDBACK };

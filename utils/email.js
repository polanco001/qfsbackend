
// Sends emails via Resend's HTTPS API.
// Images are referenced by URL, like real company emails.

const sendEmail = async (to, subject, html, text) => {
  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) {
    throw new Error('RESEND_API_KEY is not set in environment variables');
  }

  // Set EMAIL_FROM to a VERIFIED domain address.
  const from =
    process.env.EMAIL_FROM || 'QFS Wallet <onboarding@resend.dev>';

  // Replies will go to your Gmail address by default.
  const replyTo =
    process.env.EMAIL_REPLY_TO || 'Qfsquantumfinancialsystem1@gmail.com';

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to,
      subject,
      html,
      text,
      reply_to: replyTo,
    }),
    signal: AbortSignal.timeout(15000),
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    console.error('Resend error:', data);
    throw new Error(data.message || 'Failed to send email via Resend');
  }

  console.log('Email sent:', data.id);

  return data;
};

module.exports = { sendEmail };

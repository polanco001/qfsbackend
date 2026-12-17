// Coinbase-inspired transactional email templates. Table-based HTML with inline styles for Gmail, Outlook and Apple Mail.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const BRAND = process.env.BRAND_NAME || 'QFS Wallet';
const SUPPORT = process.env.SUPPORT_EMAIL || '';
const CURRENCY = process.env.CURRENCY || 'USD';

const FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "'SF Mono',Consolas,Menlo,'Courier New',monospace";
const INK = '#0A0B0D';
const BODY = '#5B616E';
const MUTED = '#7B818C';
const FAINT = '#8A919E';
const LINE = '#ECEFF1';
const PANEL = '#F7F8FA';
const ACCENT = '#0052FF';
const GREEN = '#098551';
const RED = '#CF202F';

const THEMES = {
  verify: { color: ACCENT, eyebrow: 'Email verification', subject: 'Verify your email', title: 'Verify your email address' },
  reset: { color: ACCENT, eyebrow: 'Password reset', subject: 'Reset your password', title: 'Reset your password' },
  welcome: { color: ACCENT, eyebrow: 'Welcome', subject: `Welcome to ${BRAND}`, title: `Welcome to ${BRAND}` },
  topup: { color: GREEN, eyebrow: 'Transaction receipt', subject: 'Payment received', title: 'Payment received' },
  deduct: { color: RED, eyebrow: 'Transaction receipt', subject: 'Debit confirmation', title: 'Debit confirmation' },
  sell: { color: GREEN, eyebrow: 'Trade confirmation', subject: 'Trade confirmation', title: 'Trade confirmation' },
  kyc_approved: { color: GREEN, eyebrow: 'Identity verification', subject: 'Identity verified', title: 'Identity verification approved' },
  kyc_rejected: { color: RED, eyebrow: 'Identity verification', subject: 'Action required: identity verification', title: 'Identity verification update' },
  promo: { color: ACCENT, eyebrow: 'Special offer', subject: 'A special offer for you', title: 'A special offer for you' },
  alert: { color: RED, eyebrow: 'Account notice', subject: 'Important notice', title: 'Important notice' },
  maint: { color: ACCENT, eyebrow: 'Service update', subject: 'Scheduled maintenance', title: 'Scheduled maintenance' },
  security: { color: RED, eyebrow: 'Security alert', subject: 'Security alert', title: 'Security alert' },
  update: { color: ACCENT, eyebrow: 'Product update', subject: 'Product update', title: "What's new" },
  custom: { color: ACCENT, eyebrow: 'Notification', subject: `A message from ${BRAND}`, title: 'A message for you' },
};

const formatMoney = (n) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: CURRENCY }).format(Number(n) || 0);

const formatUnits = (n) =>
  new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 }).format(Number(n) || 0);

const formatDate = (d) => {
  const date = d ? new Date(d) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
};

const safeLink = (u) => {
  try {
    const x = new URL(u);
    if (x.protocol === 'https:') return x.href;
    if (x.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(x.hostname)) return x.href;
    return '';
  } catch { return ''; }
};

const envUrl = (v) => {
  const s = String(v || '').trim();
  if (!s) return '';
  return safeLink(/^https?:\/\//i.test(s) ? s : `https://${s}`);
};

const WEBSITE = envUrl(process.env.WEBSITE_URL || 'https://qfsworldvault.site');
const SIGNAL = envUrl(process.env.SIGNAL_URL || 'https://signal.me/#eu/9SkBNzCpYPx1B1XC_jJkQnQ5zjtrjTH8EftKn8RsvY-Hc6OmPeNJ5oQtGggaHi5i');

// Logo is managed from the admin Email Center, so keep it in module memory.
let logoSetting = process.env.EMAIL_LOGO_URL || '';
let publicBase = process.env.BACKEND_URL || '';
const setLogo = (v) => { logoSetting = typeof v === 'string' ? v.trim() : ''; };
const setPublicBase = (b) => { publicBase = typeof b === 'string' ? b.trim().replace(/\/+$/, '') : ''; };
const resolveLogo = () => {
  if (!logoSetting) return '';
  if (logoSetting === 'uploaded') return publicBase ? `${publicBase}/api/email-logo` : '';
  return safeLink(logoSetting);
};

const brandLockup = (logo, small = false) => {
  if (logo) {
    return `<img src="${esc(logo)}" height="${small ? 22 : 26}" alt="${esc(BRAND)}" style="display:block;height:${small ? 22 : 26}px;max-height:${small ? 22 : 26}px;max-width:190px;width:auto;border:0;outline:none;text-decoration:none;">`;
  }
  const size = small ? 22 : 28;
  const initial = esc((BRAND.charAt(0) || 'Q').toUpperCase());
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
    <tr>
      <td valign="middle" style="padding-right:10px;">
        <div style="width:${size}px;height:${size}px;border-radius:${size / 2}px;background-color:${ACCENT};color:#FFFFFF;font-family:${FONT};font-size:${small ? 11 : 14}px;font-weight:700;line-height:${size}px;text-align:center;">${initial}</div>
      </td>
      <td valign="middle" style="font-family:${FONT};font-size:${small ? 14 : 19}px;font-weight:600;letter-spacing:-0.5px;color:${INK};">${esc(BRAND)}</td>
    </tr>
  </table>`;
};

const mono = (v) => `<span style="font-family:${MONO};font-size:12.5px;color:${BODY};letter-spacing:.2px;">${esc(v)}</span>`;

const detailRow = (label, value, isLast) => `<tr>
  <td style="padding:14px 0;vertical-align:top;font-family:${FONT};font-size:13.5px;line-height:1.45;color:${BODY};${isLast ? '' : `border-bottom:1px solid ${LINE};`}">${esc(label)}</td>
  <td align="right" style="padding:14px 0 14px 16px;vertical-align:top;font-family:${FONT};font-size:13.5px;line-height:1.45;font-weight:600;color:${INK};${isLast ? '' : `border-bottom:1px solid ${LINE};`}">${value}</td>
</tr>`;

function receiptHTML(d, color) {
  const rows = [];
  let heroLabel = '';
  let heroValue = '';

  if (d.type === 'topup') {
    heroLabel = 'Amount received';
    if (d.asset) {
      heroValue = `+${esc(formatUnits(d.amount))} ${esc(d.asset)}`;
      if (d.assetBalance !== undefined) rows.push([`New ${d.asset} balance`, esc(`${formatUnits(d.assetBalance)} ${d.asset}`)]);
    } else {
      heroValue = `+${esc(formatMoney(d.amount))}`;
      if (d.balance !== undefined) rows.push(['New balance', esc(formatMoney(d.balance))]);
    }
    if (d.method) rows.push(['Method', esc(d.method)]);
    if (d.reference) rows.push(['Reference', mono(d.reference)]);
    rows.push(['Date', esc(formatDate(d.date))]);
  } else if (d.type === 'deduct') {
    heroLabel = 'Amount debited';
    heroValue = `-${esc(formatMoney(d.amount))}`;
    if (d.balance !== undefined) rows.push(['New balance', esc(formatMoney(d.balance))]);
    if (d.reference) rows.push(['Reference', mono(d.reference)]);
    rows.push(['Date', esc(formatDate(d.date))]);
  } else if (d.type === 'sell') {
    heroLabel = 'Amount received';
    heroValue = esc(formatMoney(d.amount));
    if (d.asset) rows.push(['Asset sold', esc(d.asset)]);
    if (d.units !== undefined) rows.push(['Units sold', `${esc(d.units)} ${esc(d.asset || '')}`]);
    if (d.balance !== undefined) rows.push(['Cash balance', esc(formatMoney(d.balance))]);
    if (d.reference) rows.push(['Reference', mono(d.reference)]);
    rows.push(['Date', esc(formatDate(d.date))]);
  } else {
    return '';
  }

  const rowHTML = rows.map(([label, value], i) => detailRow(label, value, i === rows.length - 1)).join('');

  return `<div style="margin-top:28px;padding:24px;background-color:${PANEL};border-radius:12px;">
    <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation">
      <tr>
        <td valign="top" align="left">
          <div style="font-family:${FONT};font-size:13px;font-weight:500;line-height:1.4;color:${MUTED};">${esc(heroLabel)}</div>
          <div class="em-amount" style="margin-top:6px;font-family:${FONT};font-size:36px;font-weight:600;line-height:1.15;letter-spacing:-1.2px;color:${INK};font-variant-numeric:tabular-nums;">${heroValue}</div>
        </td>
        <td valign="top" align="right">
          <span style="display:inline-block;padding:6px 12px;border-radius:999px;background-color:#FFFFFF;border:1px solid ${LINE};color:${color};font-family:${FONT};font-size:11px;font-weight:600;line-height:1.4;white-space:nowrap;">Completed</span>
        </td>
      </tr>
    </table>
    <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="width:100%;border-collapse:collapse;margin-top:20px;">
      ${rowHTML}
    </table>
  </div>`;
}

function renderEmail(d = {}) {
  const t = THEMES[d.type] || THEMES.custom;
  const c = t.color;
  const title = d.title || t.title;
  const subject = d.subject || t.subject;
  const eyebrow = t.eyebrow || 'Notification';
  const message = esc(d.message).replace(/\r?\n/g, '<br>');
  const link = safeLink(d.link);
  const logo = resolveLogo();
  const year = new Date().getFullYear();

  let extra = '';
  if (d.type === 'verify') {
    extra = `<div style="margin-top:28px;padding:24px;background-color:${PANEL};border-radius:12px;text-align:center;">
      <div style="font-family:${FONT};font-size:12px;font-weight:500;line-height:1.4;color:${MUTED};">Your verification code</div>
      <div class="em-code" style="margin-top:10px;padding-left:10px;font-family:${MONO};font-size:34px;font-weight:600;line-height:1.2;letter-spacing:10px;color:${INK};">${esc(d.code)}</div>
      <div style="margin-top:12px;font-family:${FONT};font-size:12.5px;line-height:1.55;color:${MUTED};">Expires in 15 minutes. Never share this code with anyone.</div>
    </div>`;
  }
  if (d.type === 'reset') {
    extra = `<div style="margin-top:28px;padding:16px 18px;background-color:${PANEL};border-radius:12px;font-family:${FONT};font-size:13px;line-height:1.6;color:${BODY};">
      This link expires in 1 hour and can be used once. If you didn't request a password reset, you can safely ignore this email.
    </div>`;
  }
  if (d.type === 'security') {
    extra = `<div style="margin-top:28px;padding:16px 18px;background-color:${PANEL};border-radius:12px;font-family:${FONT};font-size:13px;line-height:1.6;color:${BODY};">
      If you don't recognise this activity, secure your account and contact support right away.
    </div>`;
  }
  if (d.type === 'kyc_approved' || d.type === 'kyc_rejected') {
    const approved = d.type === 'kyc_approved';
    const tint = approved ? '#F0FDF4' : '#FEF3F2';
    extra = `<div style="margin-top:28px;padding:20px;background-color:${tint};border-radius:12px;">
      <div style="font-family:${FONT};font-size:12px;font-weight:500;line-height:1.4;color:${MUTED};">Verification status</div>
      <div style="margin-top:6px;font-family:${FONT};font-size:16px;font-weight:600;line-height:1.3;color:${c};">
        <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background-color:${c};margin-right:8px;vertical-align:middle;"></span>${approved ? 'Approved' : 'Not approved'}
      </div>
    </div>`;
  }

  const receipt = receiptHTML(d, c);

  const btn = d.button && link
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px;"><tr>
        <td align="center" bgcolor="${ACCENT}" style="background-color:${ACCENT};border-radius:8px;">
          <a href="${esc(link)}" target="_blank" rel="noopener noreferrer" style="display:block;padding:15px 24px;font-family:${FONT};font-size:15px;font-weight:600;line-height:1.2;color:#FFFFFF;text-decoration:none;text-align:center;border-radius:8px;">${esc(d.button)}</a>
        </td>
      </tr></table>`
    : '';

  const preheader = String(d.message || title || subject).replace(/\s+/g, ' ').trim().slice(0, 140);

  const supportLine = SUPPORT
    ? `Questions? Contact <a href="mailto:${esc(SUPPORT)}" style="color:${ACCENT};font-weight:500;text-decoration:none;">${esc(SUPPORT)}</a>.`
    : 'Questions? Contact our support team from inside your account.';

  const websiteLine = WEBSITE
    ? `<a href="${esc(WEBSITE)}" target="_blank" rel="noopener noreferrer" style="color:${ACCENT};font-weight:500;text-decoration:none;">Visit ${esc(BRAND)}</a>`
    : '';
  const signalLine = SIGNAL
    ? `<a href="${esc(SIGNAL)}" target="_blank" rel="noopener noreferrer" style="color:${ACCENT};font-weight:500;text-decoration:none;">Message us on Signal</a>`
    : '';
  const footerLinks = [websiteLine, signalLine].filter(Boolean).join(` <span style="color:${FAINT};padding:0 6px;">&middot;</span> `);

  const html = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(subject)}</title>
<style>
  @media (max-width: 620px) {
    .em-pad { padding-left: 20px !important; padding-right: 20px !important; }
    .em-h1 { font-size: 26px !important; line-height: 1.25 !important; }
    .em-amount { font-size: 30px !important; }
    .em-code { font-size: 28px !important; letter-spacing: 7px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background-color:#FFFFFF;-webkit-font-smoothing:antialiased;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:#FFFFFF;">${esc(preheader)}</div>
<table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" bgcolor="#FFFFFF" style="background-color:#FFFFFF;">
  <tr>
    <td align="center" style="padding:0 12px 40px;">
      <table width="600" cellpadding="0" cellspacing="0" border="0" role="presentation" style="width:100%;max-width:600px;">
        <tr>
          <td class="em-pad" style="padding:28px 32px 0;">${brandLockup(logo)}</td>
        </tr>
        <tr>
          <td class="em-pad" style="padding:32px 32px 0;">
            <div style="font-family:${FONT};font-size:12px;font-weight:500;line-height:1.4;color:${MUTED};">${esc(eyebrow)}</div>
            <h1 class="em-h1" style="margin:10px 0 14px;font-family:${FONT};font-size:32px;font-weight:600;line-height:1.2;letter-spacing:-1px;color:${INK};text-align:left;">${esc(title)}</h1>
            <p style="margin:0;font-family:${FONT};font-size:15px;line-height:1.65;color:${BODY};text-align:left;max-width:480px;">${message}</p>
            ${extra}${receipt}${btn}
          </td>
        </tr>
        <tr>
          <td class="em-pad" style="padding:40px 32px 32px;">
            <div style="border-top:1px solid ${LINE};padding-top:24px;">
              <div>${brandLockup(logo, true)}</div>
              <div style="margin-top:14px;font-family:${FONT};font-size:13px;line-height:1.6;color:${BODY};">
                ${supportLine}
              </div>
              ${footerLinks ? `<div style="margin-top:6px;font-family:${FONT};font-size:13px;line-height:1.6;">${footerLinks}</div>` : ''}
              <div style="margin-top:18px;font-family:${FONT};font-size:11.5px;line-height:1.7;color:${FAINT};">
                This email was sent by ${esc(BRAND)} because you have an account with us.<br>
                &copy; ${year} ${esc(BRAND)}. All rights reserved.
              </div>
            </div>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

  // Plain-text version helps deliverability and looks clean in text-only clients.
  const lines = [title, '', d.message || ''];

  if (d.type === 'verify') {
    lines.push('', `Verification code: ${d.code}`, 'Expires in 15 minutes. Never share this code with anyone.');
  }
  if (d.type === 'reset') {
    lines.push('', 'This link expires in 1 hour and can be used once. If you did not request a password reset, you can safely ignore this email.');
  }
  if (d.type === 'security') {
    lines.push('', 'If you do not recognise this activity, secure your account and contact support right away.');
  }
  if (d.type === 'kyc_approved' || d.type === 'kyc_rejected') {
    lines.push('', `Verification status: ${d.type === 'kyc_approved' ? 'Approved' : 'Not approved'}`);
  }
  if (d.type === 'topup') {
    if (d.asset) {
      lines.push('', `Amount received: +${formatUnits(d.amount)} ${d.asset}`);
      if (d.assetBalance !== undefined) lines.push(`New ${d.asset} balance: ${formatUnits(d.assetBalance)} ${d.asset}`);
    } else {
      lines.push('', `Amount received: +${formatMoney(d.amount)}`);
      if (d.balance !== undefined) lines.push(`New balance: ${formatMoney(d.balance)}`);
    }
    if (d.method) lines.push(`Method: ${d.method}`);
    if (d.reference) lines.push(`Reference: ${d.reference}`);
    lines.push(`Date: ${formatDate(d.date)}`);
  }
  if (d.type === 'deduct') {
    lines.push('', `Amount debited: -${formatMoney(d.amount)}`);
    if (d.balance !== undefined) lines.push(`New balance: ${formatMoney(d.balance)}`);
    if (d.reference) lines.push(`Reference: ${d.reference}`);
    lines.push(`Date: ${formatDate(d.date)}`);
  }
  if (d.type === 'sell') {
    lines.push('', `Amount received: ${formatMoney(d.amount)}`);
    if (d.asset) lines.push(`Asset sold: ${d.asset}`);
    if (d.units !== undefined) lines.push(`Units sold: ${d.units} ${d.asset || ''}`);
    if (d.balance !== undefined) lines.push(`Cash balance: ${formatMoney(d.balance)}`);
    if (d.reference) lines.push(`Reference: ${d.reference}`);
    lines.push(`Date: ${formatDate(d.date)}`);
  }
  if (d.button && link) lines.push('', `${d.button}: ${link}`);

  lines.push('', SUPPORT ? `Questions? Contact ${SUPPORT}.` : 'Questions? Contact our support team from inside your account.');
  if (WEBSITE) lines.push(`Visit ${BRAND}: ${WEBSITE}`);
  if (SIGNAL) lines.push(`Message us on Signal: ${SIGNAL}`);
  lines.push('', `This email was sent by ${BRAND} because you have an account with us.`, `© ${year} ${BRAND}. All rights reserved.`);

  const text = lines.join('\n');

  return { subject, html, text };
}

module.exports = { renderEmail, formatMoney, THEMES, setLogo, setPublicBase, resolveLogo, safeLink };

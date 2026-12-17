// Admin-only: search users, preview a designed email, send it, manage logo.
const express = require('express');
const router = express.Router();
const multer = require('multer');
const User = require('../models/User');
const Settings = require('../models/settings');
const { protect, isAdmin } = require('./auth');
const { sendEmail } = require('../utils/email');
const { renderEmail, setLogo, resolveLogo, safeLink } = require('../utils/emailTemplates');

const MANUAL_TYPES = ['promo', 'alert', 'maint', 'security', 'welcome', 'update', 'custom'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024, files: 1 } });

const detectImage = (buf) => {
  if (!buf || buf.length < 12) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(buf.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return '';
};

const logoMode = (stored) => (stored === 'uploaded' ? 'uploaded' : stored ? 'url' : 'none');

router.use(protect, isAdmin);

// Branding logo shown at the top of every email (manual and automatic)
router.get('/logo', async (req, res) => {
  try {
    const s = await Settings.findOne().select('emailLogo');
    const stored = s?.emailLogo || '';
    res.json({ logo: resolveLogo(), mode: logoMode(stored) });
  } catch (err) {
    console.error('Get email logo error:', err);
    res.status(500).json({ error: 'Could not load the logo.' });
  }
});

// Upload a file, save an https image URL, or clear with { url: '' }
router.post('/logo', (req, res) => {
  upload.single('logo')(req, res, async (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Logo must be 1 MB or smaller.'
        : err.code === 'LIMIT_UNEXPECTED_FILE' ? 'Use the "logo" file field.' : 'Could not read the uploaded file.';
      return res.status(400).json({ error: msg });
    }
    try {
      let settings = await Settings.findOne();
      if (!settings) settings = new Settings();

      if (req.file) {
        const mime = detectImage(req.file.buffer);
        if (!mime) return res.status(400).json({ error: 'Upload a PNG, JPG, GIF or WEBP image.' });
        settings.emailLogo = 'uploaded';
        settings.emailLogoData = req.file.buffer;
        settings.emailLogoType = mime;
      } else if (req.is('multipart/form-data')) {
        return res.status(400).json({ error: 'Choose an image file to upload.' });
      } else {
        const raw = String(req.body?.url ?? '').trim();
        if (raw) {
          const safe = safeLink(raw);
          if (!safe || !/^https:\/\//i.test(safe)) return res.status(400).json({ error: 'Enter a public https:// image URL.' });
          settings.emailLogo = safe;
          settings.emailLogoData = null;
          settings.emailLogoType = '';
        } else {
          settings.emailLogo = '';
          settings.emailLogoData = null;
          settings.emailLogoType = '';
        }
      }

      await settings.save();
      setLogo(settings.emailLogo);
      res.json({ success: true, logo: resolveLogo(), mode: logoMode(settings.emailLogo) });
    } catch (e) {
      console.error('Save email logo error:', e);
      res.status(500).json({ error: 'Could not save the logo. Try again.' });
    }
  });
});

// Customer picker: /users?q=ade. Empty q returns the most recent customers.
router.get('/users', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const query = q
      ? { $or: [{ email: new RegExp(escapeRegex(q), 'i') }, { fullName: new RegExp(escapeRegex(q), 'i') }] }
      : {};
    const users = await User.find(query)
      .select('email fullName')
      .sort({ createdAt: -1 })
      .limit(8);
    res.json(users);
  } catch (err) {
    console.error('Admin email user search error:', err);
    res.status(500).json({ error: 'Search failed' });
  }
});

// Live preview (same template the real email uses)
router.post('/preview', (req, res) => {
  const { type, name, title, message, button, link } = req.body;
  if (!MANUAL_TYPES.includes(type)) return res.status(400).json({ error: 'Unknown design' });
  res.json({ html: renderEmail({ type, name, title, message, button, link }).html });
});

// Send
router.post('/send', async (req, res) => {
  try {
    const { type, to, name, title, message, button, link } = req.body;
    if (!MANUAL_TYPES.includes(type)) return res.status(400).json({ error: 'Unknown design' });
    if (!EMAIL_RE.test(String(to || ''))) return res.status(400).json({ error: 'Enter a valid email' });
    if (!String(message || '').trim()) return res.status(400).json({ error: 'Write a message first' });

    // Any valid email is allowed. If it belongs to a registered user, use their name automatically.
    const user = await User.findOne({ email: to }).select('fullName');

    const mail = renderEmail({ type, name: name || user?.fullName, title, message, button, link });
    await sendEmail(to, mail.subject, mail.html, mail.text);
    res.json({ success: true });
  } catch (err) {
    console.error('Admin send error:', err);
    res.status(500).json({ error: 'Could not send the email. Try again.' });
  }
});

module.exports = router;
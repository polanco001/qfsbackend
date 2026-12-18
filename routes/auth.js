const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const EmailVerification = require('../models/EmailVerification');
const { sendEmail } = require('../utils/email');
const { renderEmail } = require('../utils/emailTemplates');

const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MIN_PASSWORD_LENGTH = 8;
const RESET_EXPIRY_MS = 60 * 60 * 1000;

const generateCode = () => crypto.randomInt(100000, 1000000).toString();
const hashResetToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

// Base URL used in emailed links. Prefer FRONTEND_URL, otherwise use the
// browser origin that made the request (so it matches whatever domain is live).
const frontendBase = (req) => {
  const configured = (process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const origin = String(req.headers.origin || '').trim().replace(/\/+$/, '');
  return origin || 'http://localhost:5173';
};

const userPayload = (user) => ({
  id: user._id, email: user.email, fullName: user.fullName, role: user.role,
  balance: user.balance, kycCompleted: user.kycCompleted, hasPasscode: !!user.passcodeHash,
});

// Creates a fresh code, saves it, emails it. Returns true if the email was accepted.
async function issueCode(email, fullName, resend = false) {
  const code = generateCode();
  await EmailVerification.findOneAndUpdate(
    { email },
    { code, expiresAt: new Date(Date.now() + 15 * 60 * 1000), attempts: 0, lastSentAt: new Date() },
    { upsert: true, new: true }
  );
  try {
    const mail = renderEmail({
      type: 'verify', name: fullName, code,
      subject: resend ? 'Your new verification code' : 'Verify your email',
      message: 'Use the code below to finish setting up your account.',
    });
    await sendEmail(email, mail.subject, mail.html, mail.text);
    return true;
  } catch (err) {
    console.error('Verification email failed:', err.message);
    return false;
  }
}

// ─── Middleware (also exported for other routes) ──────────────────────
const protect = async (req, res, next) => {
  const token = req.header('Authorization')?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'No token' });
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id).select('-password');
    if (!user) return res.status(401).json({ error: 'User not found' });
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
};

const isAdmin = (req, res, next) => {
  if (!req.user || req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  next();
};

// ─── Register ─────────────────────────────────────────────────────────
router.post('/register', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim();
    const { fullName, password, phone, country } = req.body;
    if (!email || !fullName || !password) return res.status(400).json({ error: 'All fields are required' });
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    }

    let user = await User.findOne({ email });
    if (user && user.verified) return res.status(400).json({ error: 'User already exists' });

    if (!user) {
      user = new User({ email, fullName, password, phone, country, verified: false });
    } else {
      // Signed up before but never verified: let them try again instead of getting stuck.
      Object.assign(user, { fullName, password, phone, country });
    }
    await user.save();

    const emailSent = await issueCode(email, fullName);
    // The code is NEVER returned to the browser.
    res.status(201).json({ success: true, emailSent });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Server error. Please try again.' });
  }
});

// ─── Verify email ─────────────────────────────────────────────────────
router.post('/verify-email', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim();
    const code = String(req.body.code || '').trim();
    if (!email || !code) return res.status(400).json({ error: 'Email and code are required' });

    const v = await EmailVerification.findOne({ email });
    if (!v) return res.status(400).json({ error: 'No verification request found' });
    if (v.expiresAt < new Date()) return res.status(400).json({ error: 'Code has expired. Request a new one.' });
    if ((v.attempts || 0) >= MAX_ATTEMPTS) return res.status(429).json({ error: 'Too many wrong attempts. Request a new code.' });

    if (v.code !== code) {
      v.attempts = (v.attempts || 0) + 1;
      await v.save();
      return res.status(400).json({ error: 'Invalid code' });
    }

    const user = await User.findOneAndUpdate({ email }, { verified: true }, { new: true });
    if (!user) return res.status(404).json({ error: 'User not found' });
    await EmailVerification.deleteOne({ email });

    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: userPayload(user) });
  } catch (err) {
    console.error('Verify email error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ─── Resend code ──────────────────────────────────────────────────────
router.post('/resend-code', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const user = await User.findOne({ email });
    // Same answer whether or not the account exists, so nobody can probe for registered emails.
    if (!user || user.verified) return res.json({ success: true, message: 'If the account exists, a new code was sent' });

    const existing = await EmailVerification.findOne({ email });
    if (existing && existing.lastSentAt && Date.now() - new Date(existing.lastSentAt).getTime() < RESEND_COOLDOWN_MS) {
      return res.status(429).json({ error: 'Please wait a minute before requesting another code' });
    }

    const emailSent = await issueCode(email, user.fullName, true);
    res.json({ success: emailSent, message: emailSent ? 'New code sent' : 'Could not send email. Try again.' });
  } catch (err) {
    console.error('Resend code error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ─── Login ────────────────────────────────────────────────────────────
router.post('/login', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim();
    const password = req.body.password;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    const user = await User.findOne({ email });
    if (!user || !(await user.comparePassword(password))) return res.status(401).json({ error: 'Invalid credentials' });
    if (!user.verified) return res.status(401).json({ error: 'Email not verified' });

    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: userPayload(user) });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ─── Forgot password ──────────────────────────────────────────────────
router.post('/forgot-password', async (req, res) => {
  const generic = { success: true, message: 'If that email exists, a reset link has been sent.' };
  try {
    const email = String(req.body.email || '').trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const user = await User.findOne({ email });
    // Same response whether or not the account exists.
    if (!user) return res.json(generic);

    const rawToken = crypto.randomBytes(32).toString('hex');
    await User.findByIdAndUpdate(user._id, {
      $set: {
        resetPasswordTokenHash: hashResetToken(rawToken),
        resetPasswordExpires: new Date(Date.now() + RESET_EXPIRY_MS),
      },
    });

    const link = `${frontendBase(req)}/reset-password?email=${encodeURIComponent(email)}&token=${rawToken}`;
    try {
      const mail = renderEmail({
        type: 'reset',
        name: user.fullName,
        subject: 'Reset your password',
        message: 'We received a request to reset your password. Click the button below to choose a new password. This link expires in 1 hour. If you did not request this, you can safely ignore this email.',
        button: 'Reset password',
        link,
      });
      await sendEmail(email, mail.subject, mail.html, mail.text);
    } catch (emailErr) {
      console.error('Reset email failed:', emailErr.message);
    }
    res.json(generic);
  } catch (err) {
    console.error('Forgot password error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ─── Reset password with emailed token ────────────────────────────────
router.post('/reset-password', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim();
    const token = String(req.body.token || '').trim();
    const { newPassword } = req.body;
    if (!email || !token || !newPassword) {
      return res.status(400).json({ error: 'Email, token and new password are required' });
    }
    if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    }

    const user = await User.findOne({
      email,
      resetPasswordTokenHash: hashResetToken(token),
      resetPasswordExpires: { $gt: new Date() },
    });
    if (!user) return res.status(400).json({ error: 'Invalid or expired reset link. Please request a new one.' });

    user.password = newPassword;
    await user.save();
    await User.findByIdAndUpdate(user._id, { $unset: { resetPasswordTokenHash: 1, resetPasswordExpires: 1 } });
    res.json({ success: true, message: 'Password reset successfully' });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ─── Change password (logged in) ──────────────────────────────────────
router.post('/change-password', protect, async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body;
    if (!oldPassword || !newPassword) {
      return res.status(400).json({ error: 'Current and new password are required' });
    }
    if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    }

    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!(await user.comparePassword(oldPassword))) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    user.password = newPassword;
    await user.save();
    await User.findByIdAndUpdate(user._id, { $unset: { resetPasswordTokenHash: 1, resetPasswordExpires: 1 } });
    res.json({ success: true, message: 'Password changed successfully' });
  } catch (err) {
    console.error('Change password error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
module.exports.protect = protect;
module.exports.isAdmin = isAdmin;
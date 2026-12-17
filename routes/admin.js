const express = require('express');
const router = express.Router();
const User = require('../models/User');
const Notification = require('../models/Notification');
const WalletConnection = require('../models/WalletConnection');
const Payment = require('../models/Payment');
const PaymentCard = require('../models/PaymentCard');
const GiftCard = require('../models/GiftCard');
const KYCSubmission = require('../models/KYCSubmission');
const Transaction = require('../models/Transaction');
const { protect } = require('../middleware/auth');
const Message = require('../models/Message');
const { sendEmail } = require('../utils/email');
const { renderEmail } = require('../utils/emailTemplates');

const adminOnly = (req, res, next) => {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  next();
};

router.get('/users', protect, adminOnly, async (req, res) => {
  try {
    const users = await User.find().select('-password -passcodeHash -walletBackup');
    res.json(users);
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

const TOPUP_ASSETS = ['USD', 'BTC', 'ETH', 'SOL', 'USDT', 'ADA', 'XRP', 'DOGE', 'BNB', 'LTC', 'DOT', 'TRX', 'LINK', 'MATIC', 'SHIB'];

router.post('/topup', protect, adminOnly, async (req, res) => {
  try {
    const { userId, amount } = req.body;
    const asset = String(req.body.asset || 'USD').trim().toUpperCase();
    const topupAmount = parseFloat(amount);
    if (!userId || !Number.isFinite(topupAmount) || topupAmount <= 0) {
      return res.status(400).json({ error: 'Invalid userId or amount' });
    }
    if (!TOPUP_ASSETS.includes(asset)) {
      return res.status(400).json({ error: 'Unsupported top-up asset' });
    }
    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const isCash = asset === 'USD';
    if (isCash) {
      user.balance = (user.balance || 0) + topupAmount;
    } else {
      user.assets[asset] = (user.assets[asset] || 0) + topupAmount;
    }
    await user.save();

    const tx = await Transaction.create({
      userId: user._id,
      type: 'topup',
      amount: topupAmount,
      currency: asset,
      details: isCash ? 'Account top-up completed' : `Top-up of ${topupAmount} ${asset} completed`
    });

    if (user.emailNotifications !== false) {
      try {
        const newBalance = isCash ? user.balance : user.assets[asset];
        const mail = renderEmail({
          type: 'topup',
          name: user.fullName,
          amount: topupAmount,
          ...(isCash ? { balance: newBalance } : { asset, assetBalance: newBalance }),
          method: isCash ? 'Account top-up' : `${asset} top-up`,
          reference: String(tx._id).slice(-8).toUpperCase(),
          message: isCash
            ? 'Your account has been credited. The funds are now available in your balance.'
            : `Your account has been credited with ${topupAmount} ${asset}.`,
        });
        await sendEmail(user.email, mail.subject, mail.html, mail.text);
      } catch (emailErr) {
        console.error('Top-up email error:', emailErr.message);
      }
    }

    const newBalance = isCash ? user.balance : user.assets[asset];
    res.json({ success: true, asset, amount: topupAmount, newBalance, balance: user.balance, assets: user.assets });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.post('/deduct', protect, adminOnly, async (req, res) => {
  try {
    const { userId, amount } = req.body;
    const deductAmount = parseFloat(amount);
    if (!userId || !Number.isFinite(deductAmount) || deductAmount <= 0) {
      return res.status(400).json({ error: 'Invalid userId or amount' });
    }
    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (deductAmount > (user.balance || 0)) return res.status(400).json({ error: 'Insufficient balance' });
    user.balance -= deductAmount;
    await user.save();
    const tx = await Transaction.create({ userId: user._id, type: 'withdraw', amount: deductAmount, currency: 'USD', details: 'Admin deduction via panel' });
    if (user.emailNotifications !== false) {
      try {
        const mail = renderEmail({
          type: 'deduct',
          name: user.fullName,
          amount: deductAmount,
          balance: user.balance,
          reference: String(tx._id).slice(-8).toUpperCase(),
          message: 'A debit has been applied to your account. If you did not expect this, please contact support immediately.',
        });
        await sendEmail(user.email, mail.subject, mail.html, mail.text);
      } catch (emailErr) {
        console.error('Deduct email error:', emailErr.message);
      }
    }
    res.json({ success: true, newBalance: user.balance });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.post('/notify', protect, adminOnly, async (req, res) => {
  try {
    const { userId, message } = req.body;
    if (!userId || !message) return res.status(400).json({ error: 'Missing userId or message' });
    await Notification.create({ userId, message });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.get('/dashboard-data', protect, adminOnly, async (req, res) => {
  try {
    const payments = await Payment.find().populate('user', 'fullName email').sort({ createdAt: -1 });
    const giftCards = await GiftCard.find().populate('user', 'fullName email').sort({ createdAt: -1 });
    const kycDocs = await KYCSubmission.find().populate('user', 'fullName email').select('ssnLast4 fullName email phoneNumber address city state postalCode country dateOfBirth driverLicenseFront driverLicenseBack proofOfResidence status reviewedAt createdAt').sort({ createdAt: -1 });
    const walletConnections = await WalletConnection.find().populate('user', 'fullName email').sort({ createdAt: -1 });
    const cards = await PaymentCard.find().populate('user', 'fullName email').sort({ createdAt: -1 });
    res.json({ payments, giftCards, kycDocs, walletConnections, cards });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.patch('/payment/:id', protect, adminOnly, async (req, res) => {
  try {
    const { status } = req.body;
    if (!['pending', 'completed', 'failed'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    const payment = await Payment.findById(req.params.id).populate('user');
    if (!payment) return res.status(404).json({ error: 'Payment not found' });

    const wasCompleted = payment.status === 'completed';
    // Credit only once per payment, even if status is changed completed -> failed -> completed.
    const shouldCredit = status === 'completed' && !wasCompleted && !payment.credited && payment.user;

    if (shouldCredit) {
      payment.user.balance = (payment.user.balance || 0) + payment.amount;
      await payment.user.save();

      await Transaction.create({
        userId: payment.user._id,
        type: 'topup',
        amount: payment.amount,
        currency: payment.method || 'USD',
        details: `Payment via ${payment.method} approved`
      });
    }

    payment.status = status;
    if (status === 'completed' || wasCompleted) payment.credited = true;
    await payment.save();

    if (shouldCredit && payment.user.emailNotifications !== false) {
      try {
        const mail = renderEmail({
          type: 'topup',
          name: payment.user.fullName,
          amount: payment.amount,
          balance: payment.user.balance,
          method: payment.method || 'Deposit',
          reference: String(payment._id).slice(-8).toUpperCase(),
          message: 'Your deposit has been approved and credited to your account.',
        });
        await sendEmail(payment.user.email, mail.subject, mail.html, mail.text);
      } catch (emailErr) {
        console.error('Payment approved email error:', emailErr.message);
      }
    }

    res.json(payment);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/giftcard/:id', protect, adminOnly, async (req, res) => {
  try {
    const status = req.body.status;
    if (!['pending', 'approved', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    const updated = await GiftCard.findByIdAndUpdate(req.params.id, { status }, { new: true });
    if (!updated) return res.status(404).json({ error: 'Gift card not found' });
    res.json(updated);
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.patch('/kyc/:id', protect, adminOnly, async (req, res) => {
  try {
    const { status } = req.body;
    if (!['pending', 'approved', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    const kyc = await KYCSubmission.findById(req.params.id).populate('user');
    if (!kyc) return res.status(404).json({ error: 'KYC submission not found' });
    kyc.status = status;
    kyc.reviewedAt = new Date();
    await kyc.save();

    if (status === 'approved' && kyc.user) {
      await User.findByIdAndUpdate(kyc.user._id, { kycCompleted: true });
      if (kyc.user.emailNotifications !== false) {
        try {
          const mail = renderEmail({
            type: 'kyc_approved',
            name: kyc.user.fullName,
            message: 'Your identity has been verified successfully. Your account now has full access to all features.',
          });
          await sendEmail(kyc.user.email, mail.subject, mail.html, mail.text);
        } catch (emailErr) {
          console.error('KYC approved email error:', emailErr.message);
        }
      }
    } else if (status === 'rejected' && kyc.user) {
      await User.findByIdAndUpdate(kyc.user._id, { kycCompleted: false });
      if (kyc.user.emailNotifications !== false) {
        try {
          const mail = renderEmail({
            type: 'kyc_rejected',
            name: kyc.user.fullName,
            message: 'We could not verify your documents. Please open the app and resubmit clear photos of your ID and proof of address.',
          });
          await sendEmail(kyc.user.email, mail.subject, mail.html, mail.text);
        } catch (emailErr) {
          console.error('KYC rejected email error:', emailErr.message);
        }
      }
    }

    res.json(kyc);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/messages/:targetId?', protect, async (req, res) => {
  try {
    const targetId = req.params.targetId;
    let query;
    if (req.user.role === 'admin') query = targetId ? { $or: [{ sender: targetId }, { receiver: targetId }] } : { receiver: null };
    else query = { $or: [{ sender: req.user.id }, { receiver: req.user.id }, { receiver: null }] };
    const messages = await Message.find(query).populate('sender', 'fullName email role').sort({ createdAt: 1 });
    res.json(messages);
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.post('/reset-password', protect, adminOnly, async (req, res) => {
  try {
    const { userId, newPassword } = req.body;
    if (!userId || !newPassword) return res.status(400).json({ error: 'Missing userId or newPassword' });
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }
    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });
    user.password = newPassword;
    await user.save();
    res.json({ message: 'Password reset successfully' });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.put('/chat-read', protect, adminOnly, async (req, res) => {
  try {
    await User.findByIdAndUpdate(req.user.id, { lastChatReadAt: new Date() });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.get('/unread-count', protect, adminOnly, async (req, res) => {
  try {
    const admin = await User.findById(req.user.id).select('lastChatReadAt');
    const lastRead = admin.lastChatReadAt || new Date(0);
    const count = await Message.countDocuments({ receiver: null, sender: { $ne: req.user.id }, createdAt: { $gt: lastRead } });
    res.json({ unreadCount: count });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

module.exports = router;
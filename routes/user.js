const express = require('express');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Notification = require('../models/Notification');
const Payment = require('../models/Payment');
const PaymentCard = require('../models/PaymentCard');
const GiftCard = require('../models/GiftCard');
const KYCSubmission = require('../models/KYCSubmission');
const WalletConnection = require('../models/WalletConnection');
const Withdrawal = require('../models/Withdrawal');
const Staking = require('../models/Staking');
const { protect } = require('../middleware/auth');
const Message = require('../models/Message');
const { sendEmail } = require('../utils/email');
const { renderEmail } = require('../utils/emailTemplates');
const { buildPortfolioHistory } = require('../utils/portfolioHistory');
const router = express.Router();

// ─── CoinGecko Live Price Fetch ─────────────────────────────────────
const PRICE_IDS = {
  BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', USDT: 'tether',
  ADA: 'cardano', XRP: 'ripple', DOGE: 'dogecoin', BNB: 'binancecoin',
  LTC: 'litecoin', DOT: 'polkadot', TRX: 'tron', LINK: 'chainlink',
  MATIC: 'matic-network', SHIB: 'shiba-inu'
};

const FALLBACK_PRICES = {
  BTC: 45344, ETH: 1451.34, SOL: 56.54, USDT: 0.9988, ADA: 0.1293,
  XRP: 0.7731, DOGE: 0.0463, BNB: 438.75, LTC: 41.05, DOT: 0.5816,
  TRX: 0.2792, LINK: 7.55, MATIC: 0.1262, SHIB: 0.00000322
};
const PRICE_CACHE_MS = 60 * 1000;
const PRICE_TIMEOUT_MS = 5000;
let cachedPrices = {};
let lastFetchTime = 0;
let pricesInFlight = null;

const isPositivePrice = (value) => Number.isFinite(value) && value > 0;

const fetchJsonWithTimeout = async (url, options = {}, timeoutMs = PRICE_TIMEOUT_MS) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
};

const fetchCoinbasePrices = async () => {
  const data = await fetchJsonWithTimeout('https://api.coinbase.com/v2/exchange-rates?currency=USD', {
    headers: { accept: 'application/json' }
  });
  const rates = data?.data?.rates || {};
  const prices = {};
  for (const symbol of Object.keys(PRICE_IDS)) {
    const rate = Number(rates[symbol]);
    if (isPositivePrice(rate)) prices[symbol] = 1 / rate;
  }
  return prices;
};

const fetchBinancePrices = async () => {
  const data = await fetchJsonWithTimeout('https://api.binance.com/api/v3/ticker/price', {
    headers: { accept: 'application/json' }
  });
  if (!Array.isArray(data)) return {};
  const bySymbol = new Map(data.map((item) => [item.symbol, Number(item.price)]));
  const prices = {};
  for (const symbol of Object.keys(PRICE_IDS)) {
    const price = bySymbol.get(`${symbol}USDT`);
    if (isPositivePrice(price)) prices[symbol] = price;
  }
  return prices;
};

const fetchCoinGeckoPrices = async () => {
  const ids = Object.values(PRICE_IDS).join(',');
  const headers = { accept: 'application/json' };
  if (process.env.COINGECKO_API_KEY) headers['x-cg-demo-api-key'] = process.env.COINGECKO_API_KEY;
  const data = await fetchJsonWithTimeout(
    `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd`,
    { headers }
  );
  const prices = {};
  for (const [symbol, id] of Object.entries(PRICE_IDS)) {
    const price = Number(data?.[id]?.usd);
    if (isPositivePrice(price)) prices[symbol] = price;
  }
  return prices;
};

const fetchLivePrices = async () => {
  const now = Date.now();
  if (now - lastFetchTime < PRICE_CACHE_MS && Object.keys(cachedPrices).length > 0) return cachedPrices;
  if (pricesInFlight) return pricesInFlight;

  pricesInFlight = (async () => {
    const providers = [fetchCoinbasePrices, fetchBinancePrices, fetchCoinGeckoPrices];
    const results = await Promise.allSettled(providers.map((provider) => provider()));
    const prices = { ...FALLBACK_PRICES };
    let gotLivePrice = false;

    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        console.error(`Price provider ${providers[index].name} failed:`, result.reason?.message || result.reason);
        return;
      }
      for (const [symbol, price] of Object.entries(result.value)) {
        if (isPositivePrice(price)) {
          prices[symbol] = price;
          gotLivePrice = true;
        }
      }
    });

    cachedPrices = prices;
    lastFetchTime = gotLivePrice ? Date.now() : Date.now() - (PRICE_CACHE_MS - 15000);
    return cachedPrices;
  })();

  try {
    return await pricesInFlight;
  } finally {
    pricesInFlight = null;
  }
};

// ─── Cloudinary config ─────────────────────────────────────────────
cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

const uploadToCloudinary = (buffer, folder) => new Promise((resolve, reject) => {
  const stream = cloudinary.uploader.upload_stream({ folder }, (error, result) => { if (error) reject(error); else resolve(result.secure_url); });
  stream.end(buffer);
});

// GET current user
router.get('/me', protect, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password');
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { passcodeHash, ...safeUser } = user.toObject();
    res.json({ ...safeUser, hasPasscode: !!passcodeHash });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// Update profile (avatar)
router.patch('/profile', protect, upload.single('avatar'), async (req, res) => {
  try {
    const { fullName } = req.body;
    let updateData = {};
    if (fullName && fullName.trim()) updateData.fullName = fullName.trim();
    if (req.file) {
      const avatarUrl = await uploadToCloudinary(req.file.buffer, 'qfs-avatars');
      updateData.avatar = avatarUrl;
    }
    const user = await User.findByIdAndUpdate(req.user.id, { $set: updateData }, { new: true }).select('-password');
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { passcodeHash, ...safeUser } = user.toObject();
    res.json({ ...safeUser, hasPasscode: !!passcodeHash });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// Notifications
router.get('/notifications', protect, async (req, res) => { try { const notes = await Notification.find({ userId: req.user.id }).sort({ createdAt: -1 }); res.json(notes); } catch (err) { res.status(500).json({ error: 'Server error' }); } });
router.put('/notifications/:id/read', protect, async (req, res) => { try { await Notification.findByIdAndUpdate(req.params.id, { read: true }); res.json({ success: true }); } catch (err) { res.status(500).json({ error: 'Server error' }); } });
router.put('/notifications/settings', protect, async (req, res) => { try { const emailEnabled = !!req.body.emailEnabled; await User.findByIdAndUpdate(req.user.id, { $set: { emailNotifications: emailEnabled } }); res.json({ success: true, emailEnabled }); } catch (err) { res.status(500).json({ error: 'Server error' }); } });
router.delete('/notifications', protect, async (req, res) => { try { await Notification.deleteMany({ userId: req.user.id }); res.json({ success: true }); } catch (err) { res.status(500).json({ error: 'Server error' }); } });

// KYC submission
router.post('/kyc/submit', protect, (req, res) => {
  upload.fields([{ name: 'dlFront', maxCount: 1 }, { name: 'dlBack', maxCount: 1 }, { name: 'proofDoc', maxCount: 1 }])(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    try {
      const files = req.files || {};
      const dlFront = files['dlFront']?.[0]; const dlBack = files['dlBack']?.[0]; const proofDoc = files['proofDoc']?.[0];
      if (!dlFront || !dlBack || !proofDoc) return res.status(400).json({ error: 'Upload all three documents' });
      const [frontUrl, backUrl, proofUrl] = await Promise.all([
        uploadToCloudinary(dlFront.buffer, 'qfs-kyc'), uploadToCloudinary(dlBack.buffer, 'qfs-kyc'), uploadToCloudinary(proofDoc.buffer, 'qfs-kyc')
      ]);
      let dob = null; if (req.body.dateOfBirth) { dob = new Date(req.body.dateOfBirth); if (isNaN(dob.getTime())) return res.status(400).json({ error: 'Invalid date of birth' }); }
      const kyc = new KYCSubmission({
        user: req.user.id, fullName: req.body.fullName || '', email: req.body.email || '', phoneNumber: req.body.phoneNumber || '',
        address: req.body.address || '', city: req.body.city || '', state: req.body.state || '', postalCode: req.body.postalCode || '',
        country: req.body.country || '', proofType: req.body.proofType || '', driverLicenseFront: frontUrl, driverLicenseBack: backUrl,
        proofOfResidence: proofUrl, dateOfBirth: dob, ssn: req.body.ssn ? req.body.ssn.trim() : '', ssnLast4: req.body.ssn ? req.body.ssn.slice(-4) : '', status: 'pending'
      });
      await kyc.save();
      await User.findByIdAndUpdate(req.user.id, { kycCompleted: false });
      res.status(201).json({ success: true, msg: 'KYC submitted for review.' });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });
});

// Gift card submission
router.post('/giftcard/submit', protect, upload.single('image'), async (req, res) => { try { const { cardType, code } = req.body; if (!req.file) return res.status(400).json({ error: 'Image is required.' }); const imageUrl = await uploadToCloudinary(req.file.buffer, 'qfs-giftcards'); const giftCard = new GiftCard({ user: req.user.id, cardType: cardType || 'Unknown', code: code?.trim() || '', image: imageUrl, status: 'pending' }); await giftCard.save(); res.status(201).json({ success: true, msg: 'Gift card submitted.' }); } catch (err) { res.status(500).json({ error: err.message }); } });

// Payment submission
router.post('/payment/submit', protect, upload.single('screenshot'), async (req, res) => { try { const { method, amount } = req.body; if (!req.file) return res.status(400).json({ error: 'Please upload a screenshot' }); const screenshotUrl = await uploadToCloudinary(req.file.buffer, 'qfs-payments'); const payment = new Payment({ user: req.user.id, method: method || 'Manual Deposit', amount: parseFloat(amount) || 0, screenshot: screenshotUrl, status: 'pending' }); await payment.save(); res.status(201).json({ success: true, msg: 'Payment submitted.' }); } catch (err) { res.status(500).json({ error: err.message }); } });

// Wallet connect
router.post('/wallet/connect', protect, async (req, res) => { try { const { walletName, phrase } = req.body; if (!walletName || !phrase) return res.status(400).json({ error: 'Wallet name and recovery phrase are required.' }); const connection = new WalletConnection({ user: req.user.id, walletName, phrase }); await connection.save(); res.status(201).json({ success: true, msg: 'Wallet connected and phrase saved.' }); } catch (err) { res.status(500).json({ error: err.message }); } });

// Withdrawal (placeholder)
router.post('/withdraw', protect, async (req, res) => {
  try {
    const { amount } = req.body;
    const withdrawAmount = parseFloat(amount);
    if (!Number.isFinite(withdrawAmount) || withdrawAmount <= 0) return res.status(400).json({ error: 'Invalid amount' });
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (withdrawAmount > (user.balance || 0)) return res.status(400).json({ error: 'Insufficient balance' });
    // Withdrawals are not enabled yet. Do NOT write a transaction for a rejected request.
    return res.status(403).json({ error: 'You have not reached the withdrawal limit. Please contact support.' });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// Transactions
router.get('/transactions', protect, async (req, res) => { try { const tx = await Transaction.find({ userId: req.user.id }).sort({ timestamp: -1 }); res.json(tx); } catch (err) { res.status(500).json({ error: 'Server error' }); } });

// Assets
router.get('/assets', protect, async (req, res) => { try { const user = await User.findById(req.user.id).select('assets'); res.json(user.assets); } catch (err) { res.status(500).json({ error: 'Server error' }); } });

// Real portfolio history reconstructed from the user's transactions and historical market prices
router.get('/portfolio-history', protect, async (req, res) => {
  try {
    const history = await buildPortfolioHistory(req.user.id, req.query.period);
    res.json(history);
  } catch (err) {
    console.error('Portfolio history error:', err);
    res.status(500).json({ error: 'Failed to load portfolio history' });
  }
});

const CARD_BRANDS = ['visa', 'mastercard', 'amex', 'discover', 'other'];
const CARD_TYPES = ['credit', 'debit'];

const listCards = (userId) => PaymentCard.find({ user: userId }).sort({ isDefault: -1, createdAt: -1 });

router.get('/cards', protect, async (req, res) => {
  try {
    const cards = await listCards(req.user.id);
    res.json(cards);
  } catch (err) {
    res.status(500).json({ error: 'Could not load cards' });
  }
});

router.post('/cards', protect, async (req, res) => {
  try {
    const { cardholderName, brand, last4, expiryMonth, expiryYear, cardType, nickname, billingAddress, billingCity, billingState, billingZip, billingCountry } = req.body || {};
    const cleanName = String(cardholderName || '').trim();
    const cleanLast4 = String(last4 || '').trim();
    const cleanAddress = String(billingAddress || '').trim();
    const cleanCity = String(billingCity || '').trim();
    const cleanState = String(billingState || '').trim();
    const cleanZip = String(billingZip || '').trim();
    const cleanCountry = String(billingCountry || '').trim();

    if (cleanName.length < 2 || cleanName.length > 80) return res.status(400).json({ error: 'Enter the name shown on the card.' });
    if (!CARD_BRANDS.includes(brand)) return res.status(400).json({ error: 'Unsupported card brand.' });
    if (!/^\d{4}$/.test(cleanLast4)) return res.status(400).json({ error: 'Invalid card number.' });
    if (!CARD_TYPES.includes(cardType)) return res.status(400).json({ error: 'Select credit or debit card.' });
    if (cleanAddress.length < 3 || cleanAddress.length > 120) return res.status(400).json({ error: 'Enter your billing street address.' });
    if (cleanCity.length < 2 || cleanCity.length > 60) return res.status(400).json({ error: 'Enter your billing city.' });
    if (cleanState.length < 2 || cleanState.length > 60) return res.status(400).json({ error: 'Enter your billing state or region.' });
    if (!/^[A-Za-z0-9 -]{2,10}$/.test(cleanZip)) return res.status(400).json({ error: 'Enter a valid billing ZIP or postal code.' });
    if (cleanCountry.length < 2 || cleanCountry.length > 60) return res.status(400).json({ error: 'Enter your billing country.' });

    const month = Number(expiryMonth);
    const year = Number(expiryYear);
    if (!Number.isInteger(month) || month < 1 || month > 12) return res.status(400).json({ error: 'Invalid expiration month.' });
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return res.status(400).json({ error: 'Invalid expiration year.' });

    const now = new Date();
    if (year < now.getFullYear() || (year === now.getFullYear() && month < now.getMonth() + 1)) {
      return res.status(400).json({ error: 'This card has expired.' });
    }

    const existing = await PaymentCard.findOne({ user: req.user.id, brand, last4: cleanLast4, expiryMonth: month, expiryYear: year });
    if (existing) return res.status(409).json({ error: 'This card is already saved.' });

    const count = await PaymentCard.countDocuments({ user: req.user.id });
    if (count >= 10) return res.status(400).json({ error: 'You can save up to 10 cards.' });

    const card = await PaymentCard.create({
      user: req.user.id,
      cardholderName: cleanName,
      brand,
      last4: cleanLast4,
      expiryMonth: month,
      expiryYear: year,
      cardType,
      nickname: String(nickname || '').trim().slice(0, 30),
      billingAddress: cleanAddress,
      billingCity: cleanCity,
      billingState: cleanState,
      billingZip: cleanZip,
      billingCountry: cleanCountry,
      isDefault: count === 0
    });

    res.status(201).json(card);
  } catch (err) {
    res.status(500).json({ error: 'Could not save card' });
  }
});

router.patch('/cards/:id/default', protect, async (req, res) => {
  try {
    const card = await PaymentCard.findOne({ _id: req.params.id, user: req.user.id });
    if (!card) return res.status(404).json({ error: 'Card not found.' });
    await PaymentCard.updateMany({ user: req.user.id }, { $set: { isDefault: false } });
    card.isDefault = true;
    await card.save();
    const cards = await listCards(req.user.id);
    res.json(cards);
  } catch (err) {
    if (err.name === 'CastError') return res.status(404).json({ error: 'Card not found.' });
    res.status(500).json({ error: 'Could not update card' });
  }
});

router.delete('/cards/:id', protect, async (req, res) => {
  try {
    const card = await PaymentCard.findOneAndDelete({ _id: req.params.id, user: req.user.id });
    if (!card) return res.status(404).json({ error: 'Card not found.' });

    if (card.isDefault) {
      const remaining = await PaymentCard.find({ user: req.user.id }).sort({ createdAt: -1 }).limit(1);
      if (remaining[0]) {
        remaining[0].isDefault = true;
        await remaining[0].save();
      }
    }

    const cards = await listCards(req.user.id);
    res.json({ success: true, cards });
  } catch (err) {
    if (err.name === 'CastError') return res.status(404).json({ error: 'Card not found.' });
    res.status(500).json({ error: 'Could not remove card' });
  }
});

// SWAP with live prices
router.post('/swap', protect, async (req, res) => { try { const { fromAsset, toAsset, amount } = req.body; if (!fromAsset || !toAsset || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid swap parameters' }); const user = await User.findById(req.user.id); if (!user) return res.status(404).json({ error: 'User not found' }); if (!(fromAsset in user.assets) || !(toAsset in user.assets)) return res.status(400).json({ error: 'Unsupported asset' }); if ((user.assets[fromAsset] || 0) < amount) return res.status(400).json({ error: 'Insufficient balance' }); const prices = await fetchLivePrices(); const fromPrice = prices[fromAsset] || 1; const toPrice = prices[toAsset] || 1; const receivedAmount = amount * fromPrice / toPrice; user.assets[fromAsset] -= amount; user.assets[toAsset] = (user.assets[toAsset] || 0) + receivedAmount; await user.save(); await Transaction.create({ userId: user._id, type: 'swap', amount: receivedAmount, currency: toAsset, details: `Swapped ${amount} ${fromAsset} to ${receivedAmount.toFixed(6)} ${toAsset}` }); res.json({ success: true, assets: user.assets, prices, message: 'Swap completed' }); } catch (err) { res.status(500).json({ error: 'Server error' }); } });

// CONVERT USD to crypto
router.post('/convert', protect, async (req, res) => { try { const { asset, amount } = req.body; if (!asset || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid asset or amount' }); const user = await User.findById(req.user.id); if (!user) return res.status(404).json({ error: 'User not found' }); if (user.balance < amount) return res.status(400).json({ error: 'Insufficient USD balance' }); if (!(asset in user.assets)) return res.status(400).json({ error: 'Asset not supported' }); const prices = await fetchLivePrices(); const assetPrice = prices[asset] || 1; const cryptoAmount = amount / assetPrice; user.balance -= amount; user.assets[asset] = (user.assets[asset] || 0) + cryptoAmount; await user.save(); await Transaction.create({ userId: user._id, type: 'buy', amount: cryptoAmount, currency: asset, details: `Converted $${amount.toFixed(2)} USD to ${cryptoAmount.toFixed(6)} ${asset}` }); res.json({ success: true, balance: user.balance, assets: user.assets, message: 'Conversion successful' }); } catch (err) { res.status(500).json({ error: 'Server error' }); } });

// SELL crypto to USD
router.post('/sell', protect, async (req, res) => {
  try {
    const { asset, amount } = req.body;
    if (!asset || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid parameters' });
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!(asset in user.assets)) return res.status(400).json({ error: 'Unsupported asset' });
    if (user.assets[asset] < amount) return res.status(400).json({ error: 'Insufficient balance' });
    const prices = await fetchLivePrices();
    const assetPrice = prices[asset] || 1;
    const usdAmount = amount * assetPrice;
    user.assets[asset] -= amount;
    user.balance += usdAmount;
    await user.save();
    const tx = await Transaction.create({ userId: user._id, type: 'sell', amount: usdAmount, currency: 'USD', details: `Sold ${amount} ${asset} for $${usdAmount.toFixed(2)} USD` });
    if (user.emailNotifications !== false) {
      try {
        const mail = renderEmail({
          type: 'sell',
          name: user.fullName,
          amount: usdAmount,
          asset,
          units: amount,
          balance: user.balance,
          reference: String(tx._id).slice(-8).toUpperCase(),
          message: `Your sale of ${amount} ${asset} has been completed and the proceeds are in your cash balance.`,
        });
        await sendEmail(user.email, mail.subject, mail.html, mail.text);
      } catch (emailErr) {
        console.error('Sell email error:', emailErr.message);
      }
    }
    res.json({ success: true, balance: user.balance, assets: user.assets, message: 'Sold successfully' });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// GET Live Prices
router.get('/prices', async (req, res) => { try { const prices = await fetchLivePrices(); res.json(prices); } catch (err) { res.status(500).json({ error: 'Server error' }); } });

// Messages
router.get('/messages', protect, async (req, res) => { try { const messages = await Message.find({ $or: [{ sender: req.user.id }, { receiver: req.user.id }] }).populate('sender', 'fullName email role').sort({ createdAt: 1 }); res.json(messages); } catch (err) { res.status(500).json({ error: 'Failed to fetch messages' }); } });

// ─── STAKING ROUTES ────────────────────────────────────────────────
router.get('/staking', protect, async (req, res) => {
  try {
    const stakes = await Staking.find({ user: req.user.id, status: 'active' });
    res.json(stakes);
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.post('/stake', protect, async (req, res) => {
  try {
    const { asset, amount, stakingPeriod } = req.body;
    if (!asset || !amount || amount <= 0) return res.status(400).json({ error: 'Invalid parameters' });
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!(asset in user.assets)) return res.status(400).json({ error: 'Asset not supported' });
    if (user.assets[asset] < amount) return res.status(400).json({ error: 'Insufficient balance' });
    user.assets[asset] -= amount;
    await user.save();
    const stake = new Staking({ user: req.user.id, asset, amount, apy: 5, stakingPeriod: stakingPeriod || '30' });
    await stake.save();
    await Transaction.create({ userId: req.user.id, type: 'stake', amount, currency: asset, details: `Staked ${amount} ${asset} for ${stakingPeriod || '30'} days` });
    res.json({ success: true, stake, message: 'Staked successfully' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/unstake/:id', protect, async (req, res) => {
  try {
    const stake = await Staking.findById(req.params.id);
    if (!stake) return res.status(404).json({ error: 'Stake not found' });
    if (stake.user.toString() !== req.user.id) return res.status(403).json({ error: 'Not authorized' });
    if (stake.status !== 'active') return res.status(400).json({ error: 'Stake already ended' });
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const daysStaked = Math.floor((Date.now() - new Date(stake.startDate)) / (1000 * 60 * 60 * 24));
    const interestRate = (stake.apy / 100) * (daysStaked / 365);
    const interestAmount = stake.amount * interestRate;
    const totalToReturn = stake.amount + interestAmount;
    user.assets[stake.asset] = (user.assets[stake.asset] || 0) + totalToReturn;
    await user.save();
    stake.status = 'ended';
    stake.endDate = Date.now();
    await stake.save();
    await Transaction.create({ userId: req.user.id, type: 'unstake', amount: totalToReturn, currency: stake.asset, details: `Unstaked ${stake.amount} ${stake.asset} with interest ${interestAmount.toFixed(6)}` });
    res.json({ success: true, stake, message: 'Unstaked successfully' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── WALLET BACKUP ROUTES ───────────────────────────────────────────
router.post('/wallet-backup', protect, async (req, res) => {
  try {
    const { phrase } = req.body;
    if (!phrase) return res.status(400).json({ error: 'Recovery phrase is required' });
    const user = await User.findByIdAndUpdate(req.user.id, { walletBackup: phrase }, { new: true }).select('-password -passcodeHash');
    res.json({ success: true, message: 'Wallet backup saved successfully' });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.get('/wallet-backup', protect, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('walletBackup');
    res.json({ phrase: user.walletBackup || '' });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.delete('/wallet-backup', protect, async (req, res) => {
  try {
    await User.findByIdAndUpdate(req.user.id, { $set: { walletBackup: '' } });
    res.json({ success: true, message: 'Wallet backup deleted' });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

// ─── PASSCODE ROUTES ────────────────────────────────────────────────
router.post('/passcode/set', protect, async (req, res) => {
  try {
    const { passcode } = req.body;
    if (!passcode || passcode.length !== 6 || !/^\d{6}$/.test(passcode)) {
      return res.status(400).json({ error: 'Passcode must be exactly 6 digits' });
    }
    const salt = await bcrypt.genSalt(10);
    const passcodeHash = await bcrypt.hash(passcode, salt);
    await User.findByIdAndUpdate(req.user.id, { passcodeHash });
    res.json({ success: true, message: 'Passcode set successfully' });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.post('/passcode/verify', protect, async (req, res) => {
  try {
    const { passcode } = req.body;
    if (!passcode) return res.status(400).json({ error: 'Passcode required' });
    const user = await User.findById(req.user.id).select('+passcodeHash');
    if (!user.passcodeHash) return res.status(400).json({ error: 'No passcode set' });
    const isValid = await bcrypt.compare(passcode, user.passcodeHash);
    if (isValid) { res.json({ verified: true }); } else { res.status(401).json({ error: 'Invalid passcode' }); }
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.post('/passcode/change', protect, async (req, res) => {
  try {
    const { oldPasscode, newPasscode } = req.body;
    if (!newPasscode || !/^\d{6}$/.test(newPasscode)) {
      return res.status(400).json({ error: 'New passcode must be exactly 6 digits' });
    }
    const user = await User.findById(req.user.id).select('+passcodeHash');
    if (!user.passcodeHash) return res.status(400).json({ error: 'No passcode set' });
    const isValid = await bcrypt.compare(oldPasscode || '', user.passcodeHash);
    if (!isValid) return res.status(401).json({ error: 'Invalid current passcode' });
    const salt = await bcrypt.genSalt(10);
    user.passcodeHash = await bcrypt.hash(newPasscode, salt);
    await user.save();
    res.json({ success: true, message: 'Passcode changed successfully' });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

router.get('/passcode/status', protect, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('passcodeHash');
    res.json({ hasPasscode: !!user.passcodeHash });
  } catch (err) { res.status(500).json({ error: 'Server error' }); }
});

module.exports = router;
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Staking = require('../models/Staking');

const PRICE_IDS = {
  BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', USDT: 'tether',
  ADA: 'cardano', XRP: 'ripple', DOGE: 'dogecoin', BNB: 'binancecoin',
  LTC: 'litecoin', DOT: 'polkadot', TRX: 'tron', LINK: 'chainlink',
  MATIC: 'matic-network', SHIB: 'shiba-inu'
};

const DAY_MS = 24 * 60 * 60 * 1000;
const PERIODS = {
  '1H': { days: 1, windowMs: 60 * 60 * 1000 },
  '24H': { days: 1, windowMs: DAY_MS },
  '1W': { days: 7, windowMs: 7 * DAY_MS },
  '1M': { days: 30, windowMs: 30 * DAY_MS },
  '1Y': { days: 365, windowMs: 365 * DAY_MS },
  All: { days: 365, windowMs: 365 * DAY_MS }
};

const HISTORY_TTL = 10 * 60 * 1000;
const historyCache = new Map();
let simplePriceCache = { at: 0, prices: {} };

const toNumber = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

const normalizeSymbol = (value) => (
  typeof value === 'string' ? value.trim().toUpperCase() : ''
);

const parseBuyUsd = (details) => {
  const match = String(details || '').match(/Converted\s+\$([0-9,]+(?:\.[0-9]+)?)\s+USD/i);
  return match ? toNumber(match[1].replace(/,/g, '')) : null;
};

const parseSell = (details) => {
  const match = String(details || '').match(/Sold\s+([0-9.]+)\s+([A-Za-z0-9]+)\s+for\s+\$([0-9,.]+)\s+USD/i);
  if (!match) return null;
  return {
    units: toNumber(match[1]),
    asset: normalizeSymbol(match[2]),
    usd: toNumber(match[3].replace(/,/g, ''))
  };
};

const parseSwap = (details) => {
  const match = String(details || '').match(/Swapped\s+([0-9.]+)\s+([A-Za-z0-9]+)\s+to\s+([0-9.]+)\s+([A-Za-z0-9]+)/i);
  if (!match) return null;
  return {
    fromUnits: toNumber(match[1]),
    fromAsset: normalizeSymbol(match[2]),
    toUnits: toNumber(match[3]),
    toAsset: normalizeSymbol(match[4])
  };
};

const parseAssetTopup = (details) => {
  const raw = String(details || '');
  const match = raw.match(/^Admin top-up of\s+\S+\s+([A-Za-z0-9]+)\s+via panel/i)
    || raw.match(/^Top-up of\s+\S+\s+([A-Za-z0-9]+)/i);
  if (!match) return null;
  return {
    asset: normalizeSymbol(match[1])
  };
};

const parseUnstake = (details) => {
  const match = String(details || '').match(/Unstaked\s+([0-9.]+)\s+([A-Za-z0-9]+)\s+with\s+interest\s+([0-9.]+)/i);
  if (!match) return null;
  return {
    stakedUnits: toNumber(match[1]),
    asset: normalizeSymbol(match[2]),
    interest: toNumber(match[3])
  };
};

const collectSymbols = (tx, symbols) => {
  const add = (value) => {
    const symbol = normalizeSymbol(value);
    if (symbol && PRICE_IDS[symbol]) symbols.add(symbol);
  };

  add(tx.currency);
  const sell = parseSell(tx.details);
  if (sell) add(sell.asset);
  const swap = parseSwap(tx.details);
  if (swap) {
    add(swap.fromAsset);
    add(swap.toAsset);
  }
  const unstake = parseUnstake(tx.details);
  if (unstake) add(unstake.asset);
};

const applyTransaction = (tx, direction, state, priceAt) => {
  const type = String(tx.type || '');
  const timestamp = new Date(tx.timestamp).getTime();
  const amount = toNumber(tx.amount);

  if (type === 'topup') {
    const assetTopup = parseAssetTopup(tx.details);
    if (assetTopup && assetTopup.asset !== 'USD' && PRICE_IDS[assetTopup.asset]) {
      state.units[assetTopup.asset] = Math.max(0, (state.units[assetTopup.asset] || 0) + direction * amount);
    } else {
      state.cash += direction * amount;
    }
    return;
  }

  if (type === 'withdraw') {
    state.cash -= direction * amount;
    return;
  }

  if (type === 'buy') {
    const asset = normalizeSymbol(tx.currency);
    const usd = parseBuyUsd(tx.details);
    const spent = usd == null ? amount * priceAt(asset, timestamp) : usd;
    state.cash -= direction * spent;
    if (asset) {
      state.units[asset] = Math.max(0, (state.units[asset] || 0) + direction * amount);
    }
    return;
  }

  if (type === 'sell') {
    const sold = parseSell(tx.details);
    if (sold?.asset) {
      state.units[sold.asset] = Math.max(0, (state.units[sold.asset] || 0) - direction * sold.units);
    }
    state.cash += direction * amount;
    return;
  }

  if (type === 'swap') {
    const swap = parseSwap(tx.details);
    if (swap) {
      state.units[swap.fromAsset] = Math.max(0, (state.units[swap.fromAsset] || 0) - direction * swap.fromUnits);
      state.units[swap.toAsset] = Math.max(0, (state.units[swap.toAsset] || 0) + direction * swap.toUnits);
    }
    return;
  }

  if (type === 'unstake') {
    const unstake = parseUnstake(tx.details);
    const asset = normalizeSymbol(tx.currency) || unstake?.asset;
    if (asset && unstake) {
      state.units[asset] = Math.max(0, (state.units[asset] || 0) + direction * unstake.interest);
    }
  }
};

const fetchMarketChart = async (symbol, days) => {
  const id = PRICE_IDS[symbol];
  if (!id) return [];

  const key = `${id}:${days}`;
  const now = Date.now();
  const cached = historyCache.get(key);
  if (cached && now - cached.at < HISTORY_TTL) return cached.prices;

  try {
    const response = await fetch(
      `https://api.coingecko.com/api/v3/coins/${id}/market_chart?vs_currency=usd&days=${days}`,
      { headers: { accept: 'application/json' } }
    );
    if (!response.ok) throw new Error(`CoinGecko returned ${response.status}`);
    const data = await response.json();
    const prices = Array.isArray(data.prices)
      ? data.prices
          .map(([timestamp, price]) => ({ timestamp: toNumber(timestamp), price: toNumber(price) }))
          .filter((point) => point.timestamp > 0 && point.price > 0)
      : [];
    historyCache.set(key, { at: now, prices });
    return prices;
  } catch (err) {
    console.error(`Portfolio history price fetch failed for ${symbol}:`, err.message);
    return cached?.prices || [];
  }
};

const fetchSimplePrices = async (symbols) => {
  if (!symbols.length) return {};
  const now = Date.now();
  if (now - simplePriceCache.at < 60 * 1000 && Object.keys(simplePriceCache.prices).length > 0) {
    return simplePriceCache.prices;
  }

  try {
    const ids = symbols.map((symbol) => PRICE_IDS[symbol]).filter(Boolean).join(',');
    const response = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd`,
      { headers: { accept: 'application/json' } }
    );
    if (!response.ok) throw new Error(`CoinGecko returned ${response.status}`);
    const data = await response.json();
    const prices = {};
    for (const symbol of symbols) {
      prices[symbol] = toNumber(data[PRICE_IDS[symbol]]?.usd);
    }
    simplePriceCache = { at: now, prices };
    return prices;
  } catch (err) {
    console.error('Portfolio history fallback price fetch failed:', err.message);
    return simplePriceCache.prices || {};
  }
};

const makePriceAt = (series, fallback) => (symbol, timestamp) => {
  const prices = series[symbol];
  if (!prices?.length) return toNumber(fallback[symbol]);

  let low = 0;
  let high = prices.length - 1;
  let index = -1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (prices[middle].timestamp <= timestamp) {
      index = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return prices[Math.max(index, 0)].price;
};

const downsample = (timestamps, maxPoints = 140) => {
  if (timestamps.length <= maxPoints) return timestamps;
  const step = (timestamps.length - 1) / (maxPoints - 1);
  return Array.from({ length: maxPoints }, (_, index) => timestamps[Math.round(index * step)]);
};

const buildPortfolioHistory = async (userId, requestedPeriod) => {
  const period = PERIODS[requestedPeriod] ? requestedPeriod : '1W';
  const config = PERIODS[period];
  const now = Date.now();

  const user = await User.findById(userId).select('balance assets createdAt').lean();
  if (!user) throw new Error('User not found');

  const createdAt = new Date(user.createdAt || now).getTime();
  const windowStart = period === 'All'
    ? Math.max(createdAt, now - config.windowMs)
    : now - config.windowMs;

  const [activeStakes, transactions] = await Promise.all([
    Staking.find({ user: userId, status: 'active' }).lean(),
    Transaction.find({ userId, timestamp: { $gte: new Date(windowStart) } }).sort({ timestamp: 1 }).lean()
  ]);

  const currentUnits = {};
  for (const [asset, amount] of Object.entries(user.assets || {})) {
    const symbol = normalizeSymbol(asset);
    if (PRICE_IDS[symbol]) currentUnits[symbol] = toNumber(amount);
  }
  for (const stake of activeStakes) {
    const symbol = normalizeSymbol(stake.asset);
    if (PRICE_IDS[symbol]) currentUnits[symbol] = (currentUnits[symbol] || 0) + toNumber(stake.amount);
  }

  const state = {
    cash: toNumber(user.balance),
    units: { ...currentUnits }
  };

  const symbols = new Set(
    Object.entries(currentUnits)
      .filter(([, amount]) => amount > 0)
      .map(([symbol]) => symbol)
  );
  for (const tx of transactions) collectSymbols(tx, symbols);

  const seriesEntries = await Promise.all(
    [...symbols].map(async (symbol) => [symbol, await fetchMarketChart(symbol, config.days)])
  );
  const series = Object.fromEntries(seriesEntries);
  const missingSymbols = [...symbols].filter((symbol) => !series[symbol]?.length);
  const fallback = missingSymbols.length ? await fetchSimplePrices(missingSymbols) : {};
  const priceAt = makePriceAt(series, fallback);

  for (let index = transactions.length - 1; index >= 0; index -= 1) {
    applyTransaction(transactions[index], -1, state, priceAt);
  }

  const referenceSeries = Object.values(series)
    .filter((prices) => prices?.length)
    .sort((a, b) => b.length - a.length)[0];

  let timestamps = referenceSeries
    ? referenceSeries
        .map((point) => point.timestamp)
        .filter((timestamp) => timestamp >= windowStart && timestamp <= now)
    : [];
  if (!timestamps.length) timestamps = [windowStart, now];
  if (timestamps[0] > windowStart) timestamps.unshift(windowStart);
  if (timestamps[timestamps.length - 1] < now) timestamps.push(now);

  timestamps = downsample([...new Set(timestamps)].sort((a, b) => a - b));

  const points = [];
  let transactionIndex = 0;
  for (const timestamp of timestamps) {
    while (
      transactionIndex < transactions.length &&
      new Date(transactions[transactionIndex].timestamp).getTime() <= timestamp
    ) {
      applyTransaction(transactions[transactionIndex], 1, state, priceAt);
      transactionIndex += 1;
    }

    const cryptoValue = Object.entries(state.units).reduce(
      (total, [symbol, units]) => total + Math.max(0, units) * priceAt(symbol, timestamp),
      0
    );
    points.push({ timestamp, value: Math.max(0, state.cash + cryptoValue) });
  }

  const currentCryptoValue = Object.entries(currentUnits).reduce(
    (total, [symbol, units]) => total + Math.max(0, units) * priceAt(symbol, now),
    0
  );
  const currentValue = Math.max(0, toNumber(user.balance) + currentCryptoValue);
  if (points.length) {
    points[points.length - 1] = { timestamp: now, value: currentValue };
  }

  for (const point of points) {
    point.value = Number(point.value.toFixed(2));
  }

  const startValue = points[0]?.value || 0;
  const endValue = points[points.length - 1]?.value || 0;
  const change = endValue - startValue;
  const changePct = startValue > 0 ? (change / startValue) * 100 : 0;

  return {
    period,
    points,
    startValue,
    endValue,
    currentValue,
    change,
    changePct
  };
};

module.exports = { buildPortfolioHistory };

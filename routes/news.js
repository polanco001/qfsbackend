const express = require('express');
const router = express.Router();

const FEEDS = [
  { id: 'cointelegraph', name: 'CoinTelegraph', url: 'https://cointelegraph.com/rss' },
  { id: 'decrypt', name: 'Decrypt', url: 'https://decrypt.co/feed' },
  { id: 'theblock', name: 'The Block', url: 'https://www.theblock.co/rss.xml' },
  { id: 'cryptopotato', name: 'CryptoPotato', url: 'https://cryptopotato.com/feed/' },
  { id: 'utoday', name: 'U.Today', url: 'https://u.today/rss' },
  { id: 'bitcoinmagazine', name: 'Bitcoin Magazine', url: 'https://bitcoinmagazine.com/.rss/full/' },
  { id: 'newsbtc', name: 'NewsBTC', url: 'https://www.newsbtc.com/feed/' },
  { id: 'coinjournal', name: 'CoinJournal', url: 'https://coinjournal.net/feed/' }
];

const CACHE_MS = 3 * 60 * 1000;
const MAX_PER_FEED = 10;
const MAX_ITEMS = 60;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

let cache = { at: 0, items: [] };
let inFlight = null;

const decodeEntities = (value) => String(value || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(parseInt(num, 10)))
  .replace(/&nbsp;/gi, ' ')
  .replace(/&quot;/gi, '"')
  .replace(/&apos;|&#39;/gi, "'")
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/&amp;/gi, '&');

const stripHtml = (value) => decodeEntities(value)
  .replace(/<[^>]*>/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const extractTag = (block, tag) => {
  const match = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return match ? decodeEntities(match[1]).trim() : '';
};

const extractLink = (block) => {
  const text = stripHtml(extractTag(block, 'link'));
  if (/^https?:\/\//i.test(text)) return text;
  const href = block.match(/<link\b[^>]*\bhref=["']([^"']+)["']/i);
  if (href && /^https?:\/\//i.test(href[1])) return href[1];
  const guid = stripHtml(extractTag(block, 'guid'));
  return /^https?:\/\//i.test(guid) ? guid : '';
};

const parseDate = (block) => {
  const raw = extractTag(block, 'pubDate')
    || extractTag(block, 'dc:date')
    || extractTag(block, 'published')
    || extractTag(block, 'updated');
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
};

const parseFeed = (xml, feed) => {
  const blocks = xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
  const items = [];

  for (const block of blocks) {
    const title = stripHtml(extractTag(block, 'title'));
    const url = extractLink(block);
    if (!title || !url) continue;

    const description = stripHtml(extractTag(block, 'description') || extractTag(block, 'content:encoded')).slice(0, 220);
    const publishedAt = parseDate(block);

    items.push({
      id: `${feed.id}-${url.split('#')[0]}`,
      title,
      description,
      sourceId: feed.id,
      source: feed.name,
      url,
      publishedAt
    });
  }

  return items
    .sort((a, b) => new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime())
    .slice(0, MAX_PER_FEED);
};

const fetchFeed = async (feed) => {
  const response = await fetch(feed.url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8'
    },
    signal: AbortSignal.timeout(7000)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return parseFeed(await response.text(), feed);
};

const dedupeAndSort = (items) => {
  const seen = new Set();
  return items
    .filter((item) => {
      const key = item.title.toLowerCase().replace(/\s+/g, ' ').trim();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime())
    .slice(0, MAX_ITEMS);
};

const fetchNews = async () => {
  const results = await Promise.allSettled(FEEDS.map(fetchFeed));
  const items = [];

  results.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      items.push(...result.value);
    } else {
      console.error(`[news] ${FEEDS[index].id} failed:`, result.reason?.message || result.reason);
    }
  });

  return dedupeAndSort(items);
};

router.get('/', async (req, res) => {
  try {
    const now = Date.now();
    if (cache.items.length && now - cache.at < CACHE_MS) {
      return res.json({ items: cache.items, updatedAt: new Date(cache.at).toISOString() });
    }

    if (!inFlight) {
      inFlight = fetchNews().finally(() => { inFlight = null; });
    }
    const items = await inFlight;

    if (items.length > 0) {
      cache = { at: Date.now(), items };
      return res.json({ items, updatedAt: new Date(cache.at).toISOString() });
    }

    if (cache.items.length > 0) {
      return res.json({ items: cache.items, updatedAt: new Date(cache.at).toISOString(), stale: true });
    }

    return res.status(502).json({ error: 'Unable to fetch crypto news right now' });
  } catch (err) {
    console.error('[news] aggregation failed:', err.message);
    if (cache.items.length > 0) {
      return res.json({ items: cache.items, updatedAt: new Date(cache.at).toISOString(), stale: true });
    }
    return res.status(502).json({ error: 'Unable to fetch crypto news right now' });
  }
});

router.fetchNews = fetchNews;
router.parseFeed = parseFeed;

module.exports = router;

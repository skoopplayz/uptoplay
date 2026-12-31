'use strict';

// Fetches the UptoPlay app feed (catalog of Android games and cloud apps)
// and keeps a small on-disk cache so the launcher opens fast.

const fs = require('fs');
const path = require('path');

const ORIGIN = 'https://www.uptoplay.net';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CACHE_FILE = path.join(__dirname, 'feeds-cache.json');
const CACHE_MS = Number(process.env.UPTOPLAY_FEED_TTL_MS || 6 * 60 * 60 * 1000);
const FETCH_TIMEOUT_MS = 25000;

// Every page here lists apps as anchors to /<slug>-online-game/<package>.
const SOURCES = [
  { id: 'featured', name: 'Featured', url: ORIGIN + '/' },
  { id: 'action', name: 'Action', url: ORIGIN + '/action-games/' },
  { id: 'arcade', name: 'Arcade', url: ORIGIN + '/arcade-games/' },
  { id: 'board', name: 'Board', url: ORIGIN + '/board-games/' },
  { id: 'casual', name: 'Casual', url: ORIGIN + '/casual-games/' },
  { id: 'puzzle', name: 'Puzzle', url: ORIGIN + '/puzzle-games/' },
  { id: 'simulation', name: 'Simulation', url: ORIGIN + '/simulation-games/' },
  { id: 'sport', name: 'Sports', url: ORIGIN + '/sport-games/' },
  { id: 'strategy', name: 'Strategy', url: ORIGIN + '/strategy-games/' },
  { id: 'word', name: 'Word', url: ORIGIN + '/word-games/' },
  { id: 'unblocked', name: 'Unblocked', url: ORIGIN + '/unblocked-games/' },
];

// Demo apps are rendered by the streamer itself. They need no external site,
// so the WebRTC path can be shown even when UptoPlay or ApkOnline is down.
const DEMO_APPS = [
  {
    id: 'demo:pong',
    kind: 'demo',
    demo: 'pong',
    name: 'Neon Pong',
    package: 'cloud.demo.pong',
    slug: 'demo',
    icon: '/uptoplay/demo-pong.svg',
    categories: ['Demo'],
    platform: 'Demo',
    page: '',
    player: '',
  },
  {
    id: 'demo:bubbles',
    kind: 'demo',
    demo: 'bubbles',
    name: 'Bubble Pop',
    package: 'cloud.demo.bubbles',
    slug: 'demo',
    icon: '/uptoplay/demo-bubbles.svg',
    categories: ['Demo'],
    platform: 'Demo',
    page: '',
    player: '',
  },
];

let cache = null;
let cacheAt = 0;
let refreshing = null;

function absoluteIcon(src) {
  if (!src) return '';
  let s = String(src).trim().replace(/&amp;/g, '&');
  if (s.startsWith('//')) s = 'https:' + s;
  else if (s.startsWith('/')) s = ORIGIN + s;
  if (!/^https:\/\/(www\.)?uptoplay\.net\//i.test(s)) return '';
  return s;
}

function titleFromSlug(slug) {
  return String(slug)
    .replace(/-online-game$/, '')
    .split('-')
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

function parseApps(html, categoryName, apps) {
  const re = /<a\b[^>]*href="https?:\/\/www\.uptoplay\.net\/([a-z0-9-]+-online-game)\/([A-Za-z0-9_.]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const slug = m[1].toLowerCase();
    const pkg = m[2];
    const inner = m[3];
    if (!/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)+$/.test(pkg)) continue;

    let name = '';
    const title = inner.match(/gameThumbTitleContainer[^>]*>([^<]+)</i);
    if (title) name = title[1].trim();
    if (!name) {
      const alt = inner.match(/alt="Play online ([^"]+)"/i) || inner.match(/alt="Play ([^"]+?) APK"/i);
      if (alt) name = alt[1].trim();
    }
    if (!name) name = titleFromSlug(slug);
    name = name.replace(/\s+/g, ' ').slice(0, 80);

    const iconMatch =
      inner.match(/<img[^>]+(?:data-src|src)\s*=\s*"([^"]+)"/i) ||
      inner.match(/<img[^>]+(?:data-src|src)\s*=\s*'([^']+)'/i) ||
      inner.match(/<img[^>]+src=([^\s>]+)/i);
    const icon = iconMatch ? absoluteIcon(iconMatch[1]) : '';

    const known = apps.get(pkg);
    if (known) {
      if (!known.categories.includes(categoryName)) known.categories.push(categoryName);
      if (!known.icon && icon) known.icon = icon;
      if (known.name.startsWith('Game ') && name) known.name = name;
      continue;
    }

    apps.set(pkg, {
      id: pkg,
      kind: 'app',
      name: name || titleFromSlug(slug),
      package: pkg,
      slug,
      icon,
      categories: [categoryName],
      platform: 'Android',
      page: `${ORIGIN}/${slug}/${pkg}`,
      player: `https://www.apkonline.net/runapk/create-androidapk.html?app=android_6.0_blank&titleapp=${encodeURIComponent(pkg)}`,
    });
  }
}

async function fetchPage(url) {
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'user-agent': UA,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-language': 'en-US,en;q=0.9',
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error('Request failed');
}

function buildCategories(apps) {
  const order = ['Featured', 'Demo', ...SOURCES.map((s) => s.name).filter((n) => n !== 'Featured')];
  const counts = new Map();
  for (const app of apps) {
    for (const cat of app.categories || []) counts.set(cat, (counts.get(cat) || 0) + 1);
  }
  const categories = [{ id: 'all', name: 'All apps', count: apps.length }];
  for (const name of order) {
    if (!counts.has(name)) continue;
    categories.push({ id: name.toLowerCase(), name, count: counts.get(name) });
  }
  return categories;
}

function publicFeed() {
  const apps = [...DEMO_APPS, ...((cache && cache.apps) || [])];
  return {
    updated_at: cacheAt,
    source: ORIGIN,
    count: apps.length,
    categories: buildCategories(apps),
    apps,
  };
}

function readCache() {
  try {
    const data = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    if (data && Array.isArray(data.apps)) {
      cache = { apps: data.apps };
      cacheAt = Number(data.updated_at) || 0;
    }
  } catch {}
}

function writeCache() {
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify({ updated_at: cacheAt, apps: cache.apps }));
  } catch (error) {
    console.error('[feeds] cache write failed: ' + error.message);
  }
}

async function refreshFeed() {
  const apps = new Map();
  let ok = 0;
  let lastError = null;
  const results = await Promise.allSettled(
    SOURCES.map(async (source) => ({ source, html: await fetchPage(source.url) }))
  );
  for (const result of results) {
    if (result.status === 'fulfilled') {
      ok += 1;
      parseApps(result.value.html, result.value.source.name, apps);
    } else {
      lastError = result.reason;
    }
  }
  if (!ok) throw new Error('Could not load any UptoPlay feed' + (lastError ? ': ' + lastError.message : ''));
  cache = { apps: [...apps.values()] };
  cacheAt = Date.now();
  writeCache();
  console.log(`[feeds] refreshed: ${cache.apps.length} apps from ${ok}/${SOURCES.length} feeds`);
  return publicFeed();
}

async function getFeed(force = false) {
  if (!cache) readCache();
  const fresh = cache && Date.now() - cacheAt < CACHE_MS;
  if (!force && fresh) return publicFeed();
  if (!refreshing) {
    refreshing = refreshFeed().finally(() => {
      refreshing = null;
    });
  }
  try {
    return await refreshing;
  } catch (error) {
    if (cache) return publicFeed();
    // Still return the demo apps so the launcher is usable.
    const demoOnly = publicFeed();
    demoOnly.warning = error.message;
    return demoOnly;
  }
}

async function getApp(id) {
  if (!id || typeof id !== 'string') return null;
  const feed = await getFeed(false);
  const app = feed.apps.find((a) => a.id === id);
  if (!app) return null;
  if (app.kind === 'demo' || !app.page) return app;

  // Enrich from the app page when possible. Keep the feed entry on failure.
  try {
    const html = await fetchPage(app.page);
    const out = { ...app };
    const icon =
      html.match(/<img[^>]+src="([^"]+)"[^>]*width=128/i) ||
      html.match(/src="([^"]*icon128[^"]*)"/i);
    if (icon) {
      const abs = absoluteIcon(icon[1]);
      if (abs) out.icon = abs;
    }
    const desc = html.match(/<meta name="description" content="([^"]+)"/i);
    if (desc) out.description = desc[1].trim().slice(0, 400);
    const dev = html.match(/Developer:\s*(?:<\/[^>]+>\s*)*([^<]+)/i);
    if (dev) out.developer = dev[1].trim().slice(0, 80);
    const genre = html.match(/Genre:\s*(?:<\/[^>]+>\s*)*([^<]+)/i);
    if (genre) out.genre = genre[1].trim().slice(0, 60);
    const run =
      html.match(/href="(https:\/\/www\.apkonline\.net\/runapk\/[^"]+)"/i) ||
      html.match(/runonlineapk\w*\.href="([^"]+)"/i);
    if (run) out.player = run[1].replace(/&amp;/g, '&');
    return out;
  } catch {
    return app;
  }
}

module.exports = { getFeed, getApp, DEMO_APPS };

'use strict';

// Catalog for Polestar Play:
//  - Play Store search and app details (scraped from public Play Store pages)
//  - Pinned apps (Android Emulator, Roblox, social media)
//  - OffiDocs desktop apps (Chromium, Firefox)
//  - APK / app source resolution used by the Android runner

const fs = require('fs');
const path = require('path');

const PLAY = 'https://play.google.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CACHE_FILE = path.join(__dirname, 'play-cache.json');
const CACHE_MS = 6 * 60 * 60 * 1000;
const OFFDOCS = 'https://www.offidocs.com';
const LOCAL_PLAYER = '/polestar/android-player.html';

// Android sessions load in the clean local player page. If you have your own
// emulator embed, set POLESTAR_ANDROID_PLAYER to a URL template; {pkg} is
// replaced with the app package name (for example
// https://emulator.example/embed?apk={pkg}).
function playerUrl(pkg) {
  const tpl = process.env.POLESTAR_ANDROID_PLAYER || '';
  if (tpl) return tpl.replace('{pkg}', encodeURIComponent(pkg || ''));
  return `${LOCAL_PLAYER}?pkg=${encodeURIComponent(pkg || '')}`;
}

// kind:
//   'android'  blank Android emulator
//   'android-app' Android app, run through the cloud Android player (titleapp = package)
//   'web'      web desktop app (OffiDocs noVNC session)
const PINNED = [
  {
    id: 'pin:android',
    kind: 'android',
    name: 'Android Emulator',
    package: '',
    categories: ['Pinned', 'Tools'],
    icon: '/polestar/icon-android.svg',
    officialIcon: 'Android logo (official Android robot)',
    tagline: 'Blank Android emulator in your browser',
    about: 'Boots a clean Android tablet session in the cloud. Open the app drawer, settings and the built-in apps.',
    player: playerUrl(''),
    page: '',
  },
  {
    id: 'pin:roblox',
    kind: 'android-app',
    name: 'Roblox',
    package: 'com.roblox.client',
    categories: ['Pinned', 'Games'],
    icon: '/polestar/icon-roblox.svg',
    playIcon: true,
    tagline: 'Play Roblox in the cloud',
    about: 'Runs Roblox in the cloud Android player. Sign in with your Roblox account and join experiences.',
    player: playerUrl('com.roblox.client'),
    page: '',
  },
  { id: 'pin:whatsapp', kind: 'android-app', name: 'WhatsApp', package: 'com.whatsapp', categories: ['Pinned', 'Social'] },
  { id: 'pin:instagram', kind: 'android-app', name: 'Instagram', package: 'com.instagram.android', categories: ['Pinned', 'Social'] },
  { id: 'pin:tiktok', kind: 'android-app', name: 'TikTok', package: 'com.zhiliaoapp.musically', categories: ['Pinned', 'Social'] },
  { id: 'pin:facebook', kind: 'android-app', name: 'Facebook', package: 'com.facebook.katana', categories: ['Pinned', 'Social'] },
  { id: 'pin:youtube', kind: 'android-app', name: 'YouTube', package: 'com.google.android.youtube', categories: ['Pinned', 'Social'] },
  { id: 'pin:snapchat', kind: 'android-app', name: 'Snapchat', package: 'com.snapchat.android', categories: ['Pinned', 'Social'] },
  { id: 'pin:x', kind: 'android-app', name: 'X', package: 'com.twitter.android', categories: ['Pinned', 'Social'] },
  { id: 'pin:discord', kind: 'android-app', name: 'Discord', package: 'com.discord', categories: ['Pinned', 'Social'] },
  { id: 'pin:telegram', kind: 'android-app', name: 'Telegram', package: 'org.telegram.messenger', categories: ['Pinned', 'Social'] },
  {
    id: 'web:chromium',
    kind: 'web',
    name: 'Chromium',
    package: '',
    categories: ['Pinned', 'Desktop'],
    icon: '/polestar/icon-chromium.svg',
    tagline: 'Chromium web browser on your desktop',
    about: 'OffiDocs Chromium online web browser. A full desktop browser in the cloud: open tabs, browse, download and upload files.',
    page: `${OFFDOCS}/media/system/app/viewnovnc_ext_chromium.php?urlpathx=https:/www.offidocs.com`,
    player: '',
  },
  {
    id: 'web:firefox',
    kind: 'web',
    name: 'Firefox',
    package: '',
    categories: ['Pinned', 'Desktop'],
    icon: '/polestar/icon-firefox.svg',
    tagline: 'Firefox web browser on your desktop',
    about: 'OffiDocs Firefox online web browser. A full desktop browser in the cloud: open tabs, browse, download and upload files.',
    page: `${OFFDOCS}/media/system/app/viewnovnc_ext_firefox.php?urlpathx=https:/www.offidocs.com`,
    player: '',
  },
];

const SOCIAL_PACKAGES = new Set(
  PINNED.filter((p) => p.kind === 'android-app' && p.package).map((p) => p.package)
);

let cache = { details: {}, search: {}, icons: {} };
let cacheLoaded = false;
let cacheDirty = false;
let saveTimer = null;

function loadCache() {
  if (cacheLoaded) return;
  cacheLoaded = true;
  try {
    const data = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    if (data && typeof data === 'object') {
      cache = {
        details: data.details || {},
        search: data.search || {},
        icons: data.icons || {},
      };
    }
  } catch {}
}

function saveCacheSoon() {
  cacheDirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (!cacheDirty) return;
    cacheDirty = false;
    try {
      fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
    } catch {}
  }, 1500);
  saveTimer.unref?.();
}

function decode(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html) {
  return decode(String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s+/g, '\n')
    .trim();
}

function iconBase(url, size) {
  if (!url) return '';
  const base = String(url).split('=')[0];
  return `${base}=s${size || 128}`;
}

async function fetchText(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 20000);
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
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Play Store search ----------

function parseSearch(html) {
  const apps = [];
  const seen = new Set();
  const re = /<a[^>]+href="\/store\/apps\/details\?id=([A-Za-z0-9_.]+)"[^>]*>/g;
  const heads = [];
  let m;
  while ((m = re.exec(html))) heads.push({ pkg: m[1], start: m.index, end: m.index + m[0].length });
  for (let i = 0; i < heads.length && apps.length < 30; i += 1) {
    const { pkg, end } = heads[i];
    if (seen.has(pkg)) continue;
    seen.add(pkg);
    const stop = i + 1 < heads.length ? heads[i + 1].start : html.length;
    const chunk = html.slice(end, Math.min(stop, end + 5000));
    if (!/details|Rated|stars|Icon image|Thumbnail image/.test(chunk)) continue;
    const iconMatch =
      chunk.match(/<img[^>]+alt="(?:Icon|Thumbnail) image"[^>]*>/) ||
      chunk.match(/<img[^>]+src="(https:\/\/play-lh\.googleusercontent\.com\/[^"]+)"/);
    let icon = '';
    if (iconMatch) {
      const srcM = iconMatch[0].match(/src="(https:\/\/play-lh\.googleusercontent\.com\/[^"]+)"/);
      if (srcM) icon = iconBase(srcM[1], 128);
    }
    const name =
      (chunk.match(/<div class="vWM94c">([^<]+)<\/div>/) || [])[1] ||
      (chunk.match(/<span class="DdYX5">([^<]+)<\/span>/) || [])[1] ||
      '';
    const developer =
      (chunk.match(/<div class="LbQbAe">([^<]+)<\/div>/) || [])[1] ||
      (chunk.match(/<span class="wMUdtb">([^<]+)<\/span>/) || [])[1] ||
      '';
    const rating = (chunk.match(/aria-label="Rated ([0-9.]+) stars/) || [])[1] || '';
    if (!name) continue;
    apps.push({
      id: `ps:${pkg}`,
      kind: 'android-app',
      package: pkg,
      name: decode(name).trim(),
      developer: decode(developer).trim(),
      icon,
      rating: rating ? Number(rating) : 0,
      categories: ['Apps'],
      source: 'play',
    });
  }
  return apps;
}

async function searchApps(query) {
  loadCache();
  const q = String(query || '').trim().slice(0, 60);
  if (!q) return [];
  const key = q.toLowerCase();
  const hit = cache.search[key];
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.apps;
  const html = await fetchText(`${PLAY}/store/search?q=${encodeURIComponent(q)}&c=apps&hl=en&gl=US`);
  const apps = parseSearch(html);
  cache.search[key] = { at: Date.now(), apps };
  saveCacheSoon();
  return apps;
}

// ---------- Play Store details ----------

function parseDetails(html, pkg) {
  const titleRaw = (html.match(/<meta property="og:title" content="([^"]*)"/) || [])[1] || '';
  const name = decode(titleRaw).replace(/\s*-\s*Apps on Google Play\s*$/i, '').replace(/\s*-\s*Google Play\s*$/i, '').trim();
  const ogImage = (html.match(/<meta property="og:image" content="([^"]*)"/) || [])[1] || '';
  const icon = ogImage ? iconBase(decode(ogImage), 256) : '';
  const ogDesc = decode((html.match(/<meta name="description" property="og:description" content="([^"]*)"/) || [])[1] || '');
  const about =
    (html.match(/<div[^>]*data-g-id="description"[^>]*>([\s\S]*?)<\/div>/) || [])[1] ||
    (html.match(/<div[^>]*class="bARER"[^>]*>([\s\S]*?)<\/div>/) || [])[1] ||
    '';
  const description = stripTags(about).slice(0, 1800) || ogDesc;
  const developer =
    decode((html.match(/href="\/store\/apps\/dev\?id=[^"]*"[^>]*>\s*([^<]{1,80})</) || [])[1] || '').trim() ||
    decode((html.match(/<div[^>]*class="Vbfug auoIOc"[^>]*>[\s\S]{0,300}?>([^<]{2,60})</) || [])[1] || '').trim();
  const rating = Number((html.match(/aria-label="Rated ([0-9.]+) stars/) || [])[1] || 0);
  const ratingCount = decode((html.match(/([0-9.,]+[KMB]?)\s*reviews/i) || [])[1] || '');
  const downloads = decode(
    (html.match(/<div class="ClM7O">([^<]+)<\/div><div class="g1rdde">Downloads<\/div>/) || [])[1] || ''
  ).trim();
  const updated =
    decode((html.match(/Updated on<\/div><div[^>]*>([^<]+)<\/div>/) || [])[1] || '').trim();
  const version =
    decode((html.match(/>Version<\/div><div[^>]*>([^<]+)<\/div>/) || [])[1] || '').trim();
  // Screenshots: collect play-lh URLs that are wide/tall images (not the icon).
  const shots = [];
  const shotRe = /<img[^>]+alt="Screenshot image"[^>]*>/g;
  let sm;
  while ((sm = shotRe.exec(html)) && shots.length < 8) {
    const src = sm[0].match(/src="(https:\/\/play-lh\.googleusercontent\.com\/[^"]+)"/);
    if (src) shots.push(decode(src[1]));
  }
  if (!shots.length) {
    const all = html.match(/https:\/\/play-lh\.googleusercontent\.com\/[A-Za-z0-9_=-]+=w[0-9]+-h[0-9]+/g) || [];
    const unique = [...new Set(all)].filter((u) => !/=w(48|96)-h(16|32)/.test(u));
    for (const u of unique) {
      if (shots.length >= 8) break;
      if (!shots.includes(u)) shots.push(u);
    }
  }
  return {
    id: `ps:${pkg}`,
    kind: 'android-app',
    package: pkg,
    name: name || pkg,
    developer: developer || '',
    icon,
    rating,
    ratingCount,
    downloads,
    updated,
    version,
    description,
    tagline: ogDesc || '',
    screenshots: shots,
    categories: ['Apps'],
    source: 'play',
  };
}

async function fetchDetails(pkg) {
  loadCache();
  const key = String(pkg || '');
  if (!/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)+$/.test(key)) return null;
  const hit = cache.details[key];
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.app;
  const html = await fetchText(`${PLAY}/store/apps/details?id=${encodeURIComponent(key)}&hl=en&gl=US`);
  const app = parseDetails(html, key);
  cache.details[key] = { at: Date.now(), app };
  saveCacheSoon();
  return app;
}

async function getIcon(pkg) {
  loadCache();
  if (cache.icons[pkg]) return cache.icons[pkg];
  try {
    const d = await fetchDetails(pkg);
    if (d && d.icon) {
      cache.icons[pkg] = d.icon;
      saveCacheSoon();
      return d.icon;
    }
  } catch {}
  return '';
}

// Fill pinned app icons from the Play Store (official icons). Cached on disk.
async function warmPinned() {
  loadCache();
  const jobs = PINNED.filter((p) => p.kind === 'android-app' && p.package && (!p.icon || p.playIcon)).map(async (p) => {
    const icon = await getIcon(p.package);
    if (icon) p.icon = icon;
  });
  await Promise.allSettled(jobs);
}

function pinnedApps() {
  loadCache();
  return PINNED.map((p) => {
    const out = {
      id: p.id,
      kind: p.kind,
      name: p.name,
      package: p.package || '',
      categories: p.categories,
      icon: (p.playIcon && p.package && cache.icons[p.package]) || p.icon || (p.package && cache.icons[p.package]) || '',
      tagline: p.tagline || '',
      about: p.about || '',
      pinned: true,
    };
    return out;
  });
}

// Resolve an app id from any source (pinned, web, Play Store, feed).
async function resolveApp(id) {
  if (!id) return null;
  loadCache();
  const pin = PINNED.find((p) => p.id === id);
  if (pin) {
    const out = { ...pin };
    if (out.kind === 'android' || out.kind === 'android-app') {
      out.player = out.player || playerUrl(out.package || '');
      out.page = '';
    }
    return out;
  }
  if (id.startsWith('ps:')) {
    const pkg = id.slice(3);
    try {
      const d = await fetchDetails(pkg);
      if (d) return { ...d, ...privateRunnerFields(pkg) };
    } catch {}
    return { ...privateRunnerFields(pkg), id, kind: 'android-app', package: pkg, name: pkg, categories: ['Apps'] };
  }
  return null;
}

function privateRunnerFields(pkg) {
  return {
    page: '',
    player: playerUrl(pkg),
    apkSrc: apkSource(pkg),
  };
}

// Optional direct APK link. Set POLESTAR_APK_URL to a URL template with {pkg}.
function apkSource(pkg) {
  const tpl = process.env.POLESTAR_APK_URL || '';
  if (!tpl) return '';
  return tpl.replace('{pkg}', encodeURIComponent(pkg));
}

// Public view of an app: never expose internal page/player URLs of the sources.
function publicApp(app) {
  if (!app) return null;
  const {
    page,
    player,
    apkSrc,
    slug,
    platform,
    demo,
    _feed,
    ...rest
  } = app;
  return rest;
}

module.exports = {
  PINNED,
  pinnedApps,
  warmPinned,
  searchApps,
  fetchDetails,
  getIcon,
  resolveApp,
  publicApp,
  playerUrl,
  SOCIAL_PACKAGES,
  loadCache,
};

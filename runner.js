'use strict';

// Runs one app session:
//  - launches a headless Chromium ("sender browser") that loads /polestar/sender.html
//    (the WebRTC peer that streams a canvas to the viewer)
//  - for web desktop apps (OffiDocs), opens the app page in a second headless
//    Chromium, blocks ads, hides third-party branding, relays its screen to the
//    sender and forwards viewer input to that page
//  - for Android apps, opens the clean local session page (or the
//    POLESTAR_ANDROID_PLAYER embed when configured); no ad wrappers are loaded

const { chromium } = require('playwright-core');

const CHROME = process.env.UPTOPLAY_CHROME || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || '';
const PROXY = process.env.UPTOPLAY_PROXY || '';
const VIEW_W = 960;
const VIEW_H = 540;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Ads, trackers and ad banners on app pages waste CPU and bandwidth.
const TRACKER_RE =
  /^https?:\/\/([^/]+\.)?(googletagmanager\.com|google-analytics\.com|doubleclick\.net|googleadservices\.com|googlesyndication\.com|googleadservices\.com|adservice\.google\.[a-z.]+|amazon-adsystem\.com|taboola\.com|outbrain\.com|stpd\.cloud|facebook\.net|hotjar\.com|clarity\.ms)\//i;
const AD_URL_RE = /(pagead2\.googlesyndication\.com|\/pagead\/|getbnnr\.php|banner_[0-9]+x[0-9]+|\/ads?[/._-])/i;

// Keeps third-party pages clean: hides ad slots and ad frames, and replaces any
// third-party service branding with Polestar Play.
const HIDE_CSS =
  'ins.adsbygoogle,iframe[src*="doubleclick"],iframe[src*="googlesyndication"],iframe[src*="youtube"],iframe[src*="amazon-adsystem"],iframe[src*="pagead"],[id*="sticky-ad"],[id*="google_ads"],[class*="adsbygoogle"]{display:none!important}';
const SANITIZER_JS = `(function () {
  var CSS = '${HIDE_CSS}';
  var observer = null;
  var running = false;
  function watch(active) {
    if (!observer) return;
    try { if (active) observer.observe(document.documentElement, { childList: true, subtree: true }); else observer.disconnect(); } catch (e) {}
  }
  function clean() {
    if (running) return;
    running = true;
    watch(false);
    try {
      var body = document.body;
      if (!body) return;
      var title = String(document.title || '');
      if (/uptoplay/i.test(title)) {
        try { document.title = title.replace(/uptoplay/gi, 'Polestar Play'); } catch (e) {}
      }
      var walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, null);
      var node;
      while ((node = walker.nextNode())) {
        var value = node.nodeValue;
        if (value && /uptoplay/i.test(value)) {
          node.nodeValue = value.replace(/uptoplay(\.net)?/gi, 'Polestar Play');
        }
      }
      var nodes = Array.prototype.slice.call(body.querySelectorAll('img,iframe'));
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        var src = el.getAttribute('src') || '';
        var alt = el.getAttribute('alt') || '';
        if (el.tagName === 'IMG') {
          if (/uptoplay/i.test(src + ' ' + alt)) el.style.setProperty('display', 'none', 'important');
        } else if (/youtube\.com|youtube-nocookie\.com|doubleclick|googlesyndication|pagead|amazon-adsystem/i.test(src)) {
          el.remove();
        }
      }
    } finally {
      running = false;
      watch(true);
    }
  }
  function boot() {
    var style = document.createElement('style');
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
    observer = new MutationObserver(function () { clean(); });
    watch(true);
    clean();
    setInterval(clean, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function launchBrowser() {
  const options = {
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      // Send real host candidates; mDNS candidates do not work on servers.
      '--disable-features=WebRtcHideLocalIpsWithMdns',
    ],
  };
  if (CHROME) options.executablePath = CHROME;
  if (PROXY) options.proxy = { server: PROXY };
  return chromium.launch(options);
}

async function prepare(session, { baseUrl, log }) {
  // Sender browser: the WebRTC peer that streams to the viewer.
  const senderBrowser = await launchBrowser();
  session.senderBrowser = senderBrowser;
  const senderContext = await senderBrowser.newContext({
    viewport: { width: VIEW_W, height: VIEW_H },
    deviceScaleFactor: 1,
  });
  const senderPage = await senderContext.newPage();
  senderPage.on('pageerror', (error) => log(`sender page error: ${String(error.message || error).slice(0, 160)}`));
  senderPage.on('console', (message) => {
    if (message.type() === 'error' || process.env.UPTOPLAY_DEBUG === '1') {
      log(`sender console [${message.type()}]: ${message.text().slice(0, 200)}`);
    }
  });
  await senderPage.goto(
    `${baseUrl}/polestar/sender.html?session=${encodeURIComponent(session.uuid)}`,
    { waitUntil: 'domcontentloaded', timeout: 30000 }
  );
  session.senderPage = senderPage;

  if (session.kind === 'demo') {
    session.activePage = null;
    return;
  }

  // App browser: loads the web desktop app page or the Android player page.
  const appBrowser = await launchBrowser();
  session.appBrowser = appBrowser;
  const appContext = await appBrowser.newContext({
    viewport: { width: VIEW_W, height: VIEW_H },
    deviceScaleFactor: 1,
    userAgent: UA,
    locale: 'en-US',
    ignoreHTTPSErrors: true,
  });
  await appContext.route('**/*', (route) => {
    const url = route.request().url();
    return TRACKER_RE.test(url) || AD_URL_RE.test(url) ? route.abort() : route.continue();
  });
  await appContext.addInitScript({ content: SANITIZER_JS });
  session.appContext = appContext;

  async function loadTarget(url) {
    const page = await appContext.newPage();
    page.on('dialog', (dialog) => dialog.dismiss().catch(() => {}));
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.addStyleTag({ content: HIDE_CSS }).catch(() => {});
      await sleep(700);
      return page;
    } catch {
      await page.close().catch(() => {});
      return null;
    }
  }

  // Web desktop apps (OffiDocs Chromium and Firefox): load the page directly.
  if (session.kind === 'web' && session.app.page) {
    const page = await loadTarget(session.app.page);
    if (!page) throw new Error('This desktop app page did not load. Try again in a moment.');
    session.appPage = page;
    session.activePage = page;
    log(`app ready (web app): ${page.url().slice(0, 90)}`);
    return;
  }

  // Android apps and the blank emulator open in a clean player page: the local
  // Polestar session page, or the POLESTAR_ANDROID_PLAYER embed when one is set.
  const localUrl =
    `${baseUrl}/polestar/android-player.html?pkg=${encodeURIComponent(session.app.package || '')}` +
    `&name=${encodeURIComponent(session.app.name || '')}&kind=${encodeURIComponent(session.kind)}`;
  const rawTarget = String(session.app.player || '');
  let target = localUrl;
  if (/^https?:\/\//i.test(rawTarget) && !AD_URL_RE.test(rawTarget)) target = rawTarget;

  let page = await loadTarget(target);
  if (!page && target !== localUrl) {
    log('player embed did not load; using the local clean session page');
    page = await loadTarget(localUrl);
  }
  if (!page) throw new Error('The Android session page did not load. Try again in a moment.');
  session.appPage = page;
  session.playerPage = target !== localUrl ? page : null;
  session.activePage = page;
  log(
    `app ready (${session.playerPage ? 'android player embed' : 'clean android session'}): ` +
      `${page.url().slice(0, 90)}`
  );
}

function startScreenshotLoop(session, log) {
  if (session.shotBusy || session.closing) return;
  const tick = async () => {
    session.shotTimer = null;
    if (session.closing || !session.activePage) return;
    session.shotBusy = true;
    try {
      const buffer = await session.activePage.screenshot({ type: 'jpeg', quality: 70, timeout: 5000 });
      session.sendSender({ type: 'app_frame', data: Buffer.from(buffer).toString('base64') });
    } catch {}
    session.shotBusy = false;
    if (!session.closing) session.shotTimer = setTimeout(tick, 120);
  };
  log('screencast returned no frames; using screenshot loop');
  session.shotTimer = setTimeout(tick, 0);
}

async function startStream(session) {
  const page = session.activePage;
  if (!page || session.screencast) return;
  const log = session.log || (() => {});
  log('starting screencast: ' + page.url().slice(0, 80));
  const cdp = await page.context().newCDPSession(page);
  session.cdp = cdp;

  let lastSent = 0;
  let gotFrame = false;
  cdp.on('Page.screencastFrame', (event) => {
    if (session.closing) return;
    gotFrame = true;
    cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
    const now = Date.now();
    if (now - lastSent < 70) return; // cap near 14 fps
    lastSent = now;
    session.sendSender({ type: 'app_frame', data: event.data });
  });

  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 72,
    maxWidth: VIEW_W,
    maxHeight: VIEW_H,
    everyNthFrame: 1,
  });
  session.screencast = true;

  setTimeout(() => {
    if (!gotFrame && !session.closing) startScreenshotLoop(session, log);
  }, 2500).unref?.();
}

function keyName(ev) {
  const code = typeof ev.code === 'string' ? ev.code : '';
  if (
    /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2])|Arrow(Up|Down|Left|Right)|Enter|Escape|Tab|Backspace|Delete|Home|End|PageUp|PageDown|Insert|ShiftLeft|ShiftRight|ControlLeft|ControlRight|AltLeft|AltRight|MetaLeft|MetaRight|Space|Minus|Equal|Comma|Period|Slash|Semicolon|Quote|BracketLeft|BracketRight|Backslash|Backquote|CapsLock)$/.test(
      code
    )
  ) {
    return code;
  }
  return typeof ev.key === 'string' && ev.key ? ev.key : '';
}

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

async function applyInput(session, ev) {
  const page = session.activePage;
  if (!page || session.closing || !ev || typeof ev !== 'object') return;
  const x = clamp01(ev.x) * VIEW_W;
  const y = clamp01(ev.y) * VIEW_H;
  const button = Number(ev.b) === 2 ? 'right' : 'left';
  switch (ev.t) {
    case 'p':
      await page.mouse.move(x, y);
      break;
    case 'd':
      await page.mouse.move(x, y);
      await page.mouse.down({ button });
      break;
    case 'u':
      await page.mouse.move(x, y);
      await page.mouse.up({ button });
      break;
    case 'w':
      await page.mouse.wheel(0, Math.max(-2000, Math.min(2000, Number(ev.dy) || 0)));
      break;
    case 'k': {
      const key = keyName(ev);
      if (!key) break;
      if (ev.down) await page.keyboard.down(key);
      else await page.keyboard.up(key);
      break;
    }
    case 't':
      if (typeof ev.text === 'string' && ev.text) await page.keyboard.type(ev.text.slice(0, 64));
      break;
    default:
      break;
  }
}

function handleInput(session, ev) {
  session.inputChain = (session.inputChain || Promise.resolve())
    .then(() => applyInput(session, ev))
    .catch(() => {});
  return session.inputChain;
}

async function cleanup(session) {
  clearTimeout(session.shotTimer);
  clearInterval(session.repaintTimer);
  const browsers = [session.senderBrowser, session.appBrowser].filter(Boolean);
  // Close in parallel; never let a stuck browser block session cleanup.
  await Promise.race([
    Promise.allSettled(browsers.map((browser) => browser.close().catch(() => {}))),
    sleep(4000),
  ]);
  session.senderBrowser = null;
  session.appBrowser = null;
}

module.exports = { prepare, startStream, handleInput, cleanup, VIEW_W, VIEW_H };

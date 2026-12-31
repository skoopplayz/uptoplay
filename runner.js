'use strict';

// Runs one app session:
//  - launches a headless Chromium ("sender browser") that loads /uptoplay/sender.html
//    (the WebRTC peer that streams a canvas to the viewer)
//  - for UptoPlay feed apps, also opens the app page (and its Android player when
//    reachable) in a second headless Chromium, then relays screenshots to the sender
//    and forwards viewer input to that page
//  - for demo apps, the sender page draws the app itself

const { chromium } = require('playwright-core');

const CHROME = process.env.UPTOPLAY_CHROME || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || '';
const PROXY = process.env.UPTOPLAY_PROXY || '';
const VIEW_W = 960;
const VIEW_H = 540;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Ads and trackers on the app page waste CPU and bandwidth.
const TRACKER_RE =
  /^https?:\/\/([^/]+\.)?(googletagmanager\.com|google-analytics\.com|doubleclick\.net|googleadservices\.com|googlesyndication\.com|stpd\.cloud|facebook\.net|hotjar\.com|clarity\.ms)\//i;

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
    `${baseUrl}/uptoplay/sender.html?session=${encodeURIComponent(session.uuid)}`,
    { waitUntil: 'domcontentloaded', timeout: 30000 }
  );
  session.senderPage = senderPage;

  if (session.kind === 'demo') {
    session.activePage = null;
    return;
  }

  // App browser: loads the UptoPlay app feed page and the Android player.
  const appBrowser = await launchBrowser();
  session.appBrowser = appBrowser;
  const appContext = await appBrowser.newContext({
    viewport: { width: VIEW_W, height: VIEW_H },
    deviceScaleFactor: 1,
    userAgent: UA,
    locale: 'en-US',
    ignoreHTTPSErrors: true,
  });
  await appContext.route('**/*', (route) =>
    TRACKER_RE.test(route.request().url()) ? route.abort() : route.continue()
  );
  const appPage = await appContext.newPage();
  appPage.on('dialog', (dialog) => dialog.dismiss().catch(() => {}));
  session.appPage = appPage;
  session.appContext = appContext;

  try {
    await appPage.goto(session.app.page, { waitUntil: 'domcontentloaded', timeout: 45000 });
  } catch {
    throw new Error('The UptoPlay page for this app did not load. Try again or pick another app.');
  }
  await sleep(800);

  // The UptoPlay page carries a hidden link to the ApkOnline Android player
  // (/runapk/create-androidapk.html?...&titleapp=<package>). Click it and catch
  // the new tab. If the player cannot load, keep the UptoPlay app page instead.
  let playerPage = null;
  try {
    const popupPromise = appContext.waitForEvent('page', { timeout: 9000 }).catch(() => null);
    const clicked = await appPage
      .evaluate(() => {
        const link =
          document.querySelector('a[href*="apkonline.net/runapk"]') ||
          document.querySelector('a[href*="runapk/create-android"]');
        if (!link) return false;
        link.setAttribute('target', '_blank');
        link.click();
        return true;
      })
      .catch(() => false);
    if (clicked) playerPage = await popupPromise;
  } catch {}

  if (!playerPage && session.app.player) {
    const page = await appContext.newPage();
    try {
      await page.goto(session.app.player, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
        referer: session.app.page,
      });
      playerPage = page;
    } catch {
      await page.close().catch(() => {});
    }
  }

  if (playerPage) {
    await playerPage.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {});
    const url = playerPage.url() || '';
    if (/^chrome-error:/i.test(url) || !/apkonline\.net/i.test(url)) {
      // Player is unreachable from this host. Fall back to the UptoPlay app page.
      await playerPage.close().catch(() => {});
      playerPage = null;
    } else {
      session.playerPage = playerPage;
      playerPage.on('dialog', (dialog) => dialog.dismiss().catch(() => {}));
    }
  }

  session.activePage = playerPage || appPage;
  log(
    `app ready (${session.playerPage ? 'apkonline player' : 'uptoplay page'}): ` +
      `${session.activePage.url().slice(0, 90)}`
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

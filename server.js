'use strict';

// UptoPlay Cloud: a cloud app launcher for UptoPlay feeds.
// Node.js server: feed API, session manager, WebRTC signaling relay.

const express = require('express');
const crypto = require('crypto');
const http = require('http');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const feeds = require('./feeds');
const runner = require('./runner');

const PORT = Number(process.env.UPTOPLAY_PORT || process.env.PORT || 3000);
const HOST = process.env.UPTOPLAY_HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const PUBLIC_PREFIX = '/uptoplay';
const API = '/uptoplay/v1';

const MAX_SESSION_SECONDS = Number(process.env.UPTOPLAY_MAX_SESSION_SECONDS || 20 * 60);
const MAX_CONCURRENT_SESSIONS = Number(process.env.UPTOPLAY_MAX_SESSIONS || 3);
const PING_TIMEOUT_MS = 120000;

const QUALITY_GRADES = { 6: 'Speed', 7: 'Standard', 8: 'High', 9: 'Very-High', 10: 'Top' };
const DEFAULT_QUALITY = Number(process.env.UPTOPLAY_QUALITY || 7);
const DEBUG = process.env.UPTOPLAY_DEBUG === '1';

function normalizeQuality(value) {
  const grade = Number(value);
  if (Number.isInteger(grade) && QUALITY_GRADES[grade]) return grade;
  return QUALITY_GRADES[DEFAULT_QUALITY] ? DEFAULT_QUALITY : 7;
}

function iceServers() {
  const servers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  const turnUrl = process.env.UPTOPLAY_TURN_URL;
  if (turnUrl) {
    servers.push({
      urls: turnUrl
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      username: process.env.UPTOPLAY_TURN_USER || '',
      credential: process.env.UPTOPLAY_TURN_PASS || '',
    });
  }
  return servers;
}

const sessions = new Map();

function log(message) {
  console.log(`[uptoplay] ${new Date().toISOString()} ${message}`);
}

function friendlyError(error) {
  const message = String((error && error.message) || error || 'Unknown error');
  if (/Host system is missing dependencies|browserType\.launch|Executable doesn't exist|Failed to launch/i.test(message)) {
    return 'The cloud runner browser could not start. On a VPS, run "npx playwright-core install --with-deps chromium".';
  }
  if (/ERR_NAME_NOT_RESOLVED|net::ERR/i.test(message)) {
    return 'UptoPlay is not reachable from the server right now. Try again in a moment.';
  }
  return message;
}

// ---------- WebSocket delivery helpers ----------

function sendWs(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {}
  }
}

// Send to a peer; if it is not connected yet, keep it in that peer's outbox.
function deliver(session, role, payload) {
  const ws = role === 'viewer' ? session.viewerWs : session.senderWs;
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
      return;
    } catch {}
  }
  const outbox = session.outbox[role];
  if (outbox.length >= 80) outbox.shift();
  outbox.push(payload);
}

function attachTransport(session) {
  session.sendSender = (payload) => deliver(session, 'sender', payload);
  session.sendViewer = (payload) => deliver(session, 'viewer', payload);
}

// ---------- Session lifecycle ----------

function resetPingTimeout(uuid) {
  const session = sessions.get(uuid);
  if (!session) return;
  clearTimeout(session.ping_timeout);
  session.ping_timeout = setTimeout(
    () => killSession(uuid, 'ping_timeout', 'The session closed because the launcher stopped responding.'),
    PING_TIMEOUT_MS
  );
}

function killSession(uuid, reason = 'ended', message = '') {
  const session = sessions.get(uuid);
  if (!session || session.closing) return;
  session.closing = true;

  clearTimeout(session.ping_timeout);
  clearTimeout(session.session_timeout);
  clearInterval(session.repaintTimer);

  if (message) session.sendViewer({ type: 'session_end', message });

  try {
    session.viewerWs && session.viewerWs.close(1000, reason);
  } catch {}
  try {
    session.senderWs && session.senderWs.close(1000, reason);
  } catch {}

  sessions.delete(uuid);
  runner.cleanup(session).catch(() => {});
  log(`session ${uuid.slice(0, 8)} ended (${reason})`);
}

function failSession(session, reason, message) {
  session.sendViewer({ type: 'session_error', message });
  killSession(session.uuid, reason);
}

// ---------- Express app ----------

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.path.startsWith(API)) res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(PUBLIC_PREFIX, express.static(PUBLIC_DIR, { index: false, maxAge: 0 }));

app.get('/', (req, res) => res.redirect(`${PUBLIC_PREFIX}/launcher.html`));
app.get(PUBLIC_PREFIX, (req, res) => res.redirect(`${PUBLIC_PREFIX}/launcher.html`));
app.get(`${PUBLIC_PREFIX}/`, (req, res) => res.redirect(`${PUBLIC_PREFIX}/launcher.html`));

app.get(`${API}/health`, (req, res) => {
  res.json({
    ok: true,
    sessions: sessions.size,
    max_sessions: MAX_CONCURRENT_SESSIONS,
    uptime: process.uptime(),
  });
});

app.get(`${API}/feeds`, async (req, res) => {
  try {
    const feed = await feeds.getFeed(req.query.refresh === '1' || req.query.refresh === 'true');
    res.json(feed);
  } catch (error) {
    res.status(502).json({ error: friendlyError(error) });
  }
});

app.get(`${API}/app`, async (req, res) => {
  try {
    const entry = await feeds.getApp(String(req.query.id || ''));
    if (!entry) return res.status(404).json({ error: 'App not found in the UptoPlay feed.' });
    res.json(entry);
  } catch (error) {
    res.status(502).json({ error: friendlyError(error) });
  }
});

// Creates a runner for the app. Streams NDJSON progress lines, like Kyro Cloud.
app.post(`${API}/createSession`, async (req, res) => {
  const { app_id, quality } = req.body || {};
  if (!app_id || typeof app_id !== 'string') {
    return res.status(400).json({ error: 'Pick an app first.' });
  }
  if (sessions.size >= MAX_CONCURRENT_SESSIONS) {
    return res.status(429).json({ error: 'All cloud slots are busy right now. Wait a minute and try again.' });
  }

  let appEntry = null;
  try {
    appEntry = await feeds.getApp(app_id);
  } catch {}
  if (!appEntry) return res.status(404).json({ error: 'That app is not in the UptoPlay feed.' });
  if (appEntry.kind === 'app' && !appEntry.player && !appEntry.page) {
    return res.status(400).json({ error: 'This feed entry has no runnable app page.' });
  }

  res.setHeader('Content-Type', 'application/x-ndjson');
  res.setHeader('Cache-Control', 'no-cache');
  res.flushHeaders();
  req.setTimeout(0);

  const uuid = crypto.randomUUID();
  const wanted = normalizeQuality(quality);
  const session = {
    uuid,
    app: appEntry,
    kind: appEntry.kind === 'demo' ? 'demo' : 'app',
    demo: appEntry.demo || '',
    title: appEntry.name,
    quality: wanted,
    requested_quality: wanted,
    state: 'creating',
    created_at: Date.now(),
    max_session_seconds: MAX_SESSION_SECONDS,
    outbox: { viewer: [], sender: [] },
    viewerWs: null,
    senderWs: null,
    closing: false,
    client_closed: false,
    inputChain: Promise.resolve(),
  };
  attachTransport(session);
  session.log = (message) => log(`${uuid.slice(0, 8)} ${message}`);
  sessions.set(uuid, session);

  let done = false;
  res.on('close', () => {
    if (!done && !session.closing) {
      session.client_closed = true;
      log(`client left during creation of ${uuid.slice(0, 8)}`);
      killSession(uuid, 'client_closed');
    }
  });

  const push = (obj) => {
    if (done || session.client_closed) return;
    try {
      res.write(JSON.stringify(obj) + '\n');
    } catch {}
  };
  const keepalive = setInterval(() => {
    if (!done && !session.client_closed) {
      try {
        res.write('\n');
      } catch {}
    }
  }, 10000);

  try {
    push({ status: 'creating', uuid });
    push({ status: 'preparing_runner', uuid });

    const baseUrl = `http://127.0.0.1:${PORT}`;
    await runner.prepare(session, { baseUrl, log: session.log });
    if (!sessions.has(uuid) || session.closing) return;

    session.state = 'ready';
    session.ready_at = Date.now();
    push({ status: 'ready', uuid, kind: session.kind, title: session.title });
  } catch (error) {
    log(`prepare failed for ${uuid.slice(0, 8)}: ${error.message}`);
    push({ status: 'error', error: friendlyError(error) });
    killSession(uuid, 'prepare_error');
  } finally {
    done = true;
    clearInterval(keepalive);
    try {
      res.end();
    } catch {}
  }
});

// Opens the WebRTC stream for a prepared session.
app.post(`${API}/startSession`, (req, res) => {
  const { uuid } = req.body || {};
  if (!uuid) return res.status(400).json({ error: 'Missing session id.' });
  const session = sessions.get(uuid);
  if (!session) return res.status(404).json({ error: 'Session not found or expired.' });
  if (session.state !== 'ready') {
    return res.status(400).json({ error: `Session is not ready to start (state: ${session.state}).` });
  }

  session.state = 'active';
  session.started_at = Date.now();
  session.ends_at = session.started_at + session.max_session_seconds * 1000;
  resetPingTimeout(uuid);
  session.session_timeout = setTimeout(
    () => killSession(uuid, 'max_session_length', 'Your session time limit was reached.'),
    session.max_session_seconds * 1000
  );

  const proto = String(req.headers['x-forwarded-proto'] || req.protocol).split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host).split(',')[0].trim();
  const signalingWs = `${proto === 'https' ? 'wss' : 'ws'}://${host}${API}/rtc/${uuid}`;

  // The sender page gets its config before any offer arrives.
  session.sender_config = {
    type: 'config',
    kind: session.kind,
    demo: session.demo,
    app: { id: session.app.id, name: session.app.name },
    quality: session.quality,
    width: runner.VIEW_W,
    height: runner.VIEW_H,
    ice_servers: iceServers(),
  };
  if (session.senderWs && session.senderWs.readyState === WebSocket.OPEN) {
    sendWs(session.senderWs, session.sender_config);
  }

  runner.startStream(session).catch((error) => {
    log(`stream start failed on ${uuid.slice(0, 8)}: ${error.message}`);
    failSession(session, 'stream_error', 'The app screen could not start streaming. Try again.');
  });

  log(`startSession ${session.app.id} -> ${uuid.slice(0, 8)} (${session.max_session_seconds}s, quality=${session.quality})`);
  res.json({
    ice_servers: iceServers(),
    signaling_ws: signalingWs,
    max_seconds: session.max_session_seconds,
    quality: session.quality,
    requested_quality: session.requested_quality,
    quality_label: QUALITY_GRADES[session.quality] || '',
  });
});

app.post(`${API}/setQuality`, (req, res) => {
  const { uuid, quality } = req.body || {};
  const grade = Number(quality);
  if (!QUALITY_GRADES[grade]) {
    return res.status(400).json({ error: 'Pick a stream quality from Speed to Top.' });
  }
  const session = sessions.get(uuid);
  if (!session) return res.status(404).json({ error: 'Session not found or expired.' });
  if (session.state !== 'active') return res.status(409).json({ error: 'The stream is not ready yet.' });
  session.quality = grade;
  session.sendSender({ type: 'set_quality', quality: grade });
  res.json({ ok: true, quality: grade, label: QUALITY_GRADES[grade] });
});

app.post(`${API}/pingSession`, (req, res) => {
  const { uuid } = req.body || {};
  if (!uuid) return res.status(400).json({ error: 'Missing session id.' });
  const session = sessions.get(uuid);
  if (!session) return res.status(404).json({ error: 'Session ended.' });
  if (session.state !== 'active') return res.status(400).json({ error: 'Session is not active.' });
  resetPingTimeout(uuid);
  const used = Math.floor((Date.now() - session.started_at) / 1000);
  res.json({
    session_time_used_seconds: used,
    session_time_limit_seconds: session.max_session_seconds,
  });
});

app.post(`${API}/quitSession`, (req, res) => {
  const { uuid } = req.body || {};
  if (uuid) killSession(uuid, 'quit_requested');
  res.json({ status: 'ok' });
});

// ---------- HTTP + WebSocket signaling ----------

const server = http.createServer(app);
server.listen(PORT, HOST, () => log(`listening on ${HOST}:${PORT} (launcher: ${PUBLIC_PREFIX}/launcher.html)`));

const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

function relayTo(session, fromRole, payload) {
  const targetRole = fromRole === 'viewer' ? 'sender' : 'viewer';
  deliver(session, targetRole, payload);
}

function routeMessage(session, role, msg) {
  const type = msg && msg.type;
  if (DEBUG && type && type !== 'rtc_candidate' && type !== 'input' && type !== 'app_frame') {
    log(`${session.uuid.slice(0, 8)} ${role} -> ${type}`);
  }
  if (type === 'rtc_offer' || type === 'rtc_answer' || type === 'rtc_candidate') {
    relayTo(session, role, msg);
    return;
  }
  if (role === 'sender') {
    if (type === 'input') {
      runner.handleInput(session, msg.ev);
    } else if (type === 'stream_error') {
      failSession(session, 'sender_error', msg.message || 'The stream stopped. Try again.');
    } else if (type === 'sender_ready') {
      log(`sender connected on ${session.uuid.slice(0, 8)}`);
    }
  }
}

server.on('upgrade', (req, socket, head) => {
  let url = null;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return socket.destroy();
  }
  const match = url.pathname.match(/^\/uptoplay\/v1\/rtc\/([0-9a-f-]{36})$/i);
  if (!match) return socket.destroy();

  const session = sessions.get(match[1]);
  const role = url.searchParams.get('role') === 'sender' ? 'sender' : 'viewer';
  // The sender page connects while the session is still being prepared
  // ('creating'), stays connected in 'ready', and streams in 'active'.
  const allowed =
    session &&
    (role === 'sender'
      ? session.state === 'creating' || session.state === 'ready' || session.state === 'active'
      : session.state === 'active');
  if (!allowed) return socket.destroy();

  wss.handleUpgrade(req, socket, head, (ws) => {
    if (!sessions.has(session.uuid) || session.closing) {
      try {
        ws.close(1000, 'session_ended');
      } catch {}
      return;
    }

    const previous = role === 'viewer' ? session.viewerWs : session.senderWs;
    if (previous && previous.readyState === WebSocket.OPEN) {
      try {
        previous.close(1000, 'replaced');
      } catch {}
    }
    if (role === 'viewer') session.viewerWs = ws;
    else session.senderWs = ws;

    // Sender needs its config before anything else.
    if (role === 'sender' && session.sender_config) sendWs(ws, session.sender_config);
    for (const queued of session.outbox[role].splice(0)) sendWs(ws, queued);

    ws.on('message', (raw) => {
      let msg = null;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || session.closing) return;
      routeMessage(session, role, msg);
    });

    ws.on('close', () => {
      if (role === 'viewer' && session.viewerWs === ws && !session.closing) {
        killSession(session.uuid, 'viewer_closed');
      } else if (role === 'sender' && session.senderWs === ws && !session.closing) {
        killSession(session.uuid, 'sender_closed', 'The app stream stopped.');
      }
    });
    ws.on('error', () => {});
  });
});

// Reap sessions that were left behind.
setInterval(() => {
  const now = Date.now();
  for (const [uuid, session] of sessions) {
    if (session.state === 'creating' && now - session.created_at > 3 * 60 * 1000) {
      killSession(uuid, 'reaper:creating');
    } else if (session.state === 'ready' && session.ready_at && now - session.ready_at > 2 * 60 * 1000) {
      killSession(uuid, 'reaper:ready');
    } else if (session.state === 'active' && session.ends_at && now > session.ends_at + 2000) {
      killSession(uuid, 'reaper:max_session', 'Your session time limit was reached.');
    }
  }
}, 30000).unref?.();

function shutdown() {
  for (const uuid of sessions.keys()) killSession(uuid, 'shutdown');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref?.();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

(function () {
  'use strict';

  // Runs inside the headless "sender browser". It is the WebRTC peer that sends
  // the app picture to the viewer and receives mouse/keyboard input from it.

  const params = new URLSearchParams(location.search);
  const sessionId = params.get('session') || '';
  const canvas = document.getElementById('view');
  const ctx = canvas.getContext('2d', { alpha: false });
  const statusEl = document.getElementById('status');

  let W = canvas.width;
  let H = canvas.height;

  const QUALITY = {
    6: { bitrate: 900000, fps: 12 },
    7: { bitrate: 1800000, fps: 15 },
    8: { bitrate: 3200000, fps: 24 },
    9: { bitrate: 5000000, fps: 30 },
    10: { bitrate: 8000000, fps: 30 },
  };

  let ws = null;
  let pc = null;
  let stream = null;
  let track = null;
  let dc = null;
  let config = null;
  let demo = null;
  let remoteSet = false;
  let pendingCandidates = [];
  let quality = 7;
  let closed = false;
  let snap = null;
  let snapCtx = null;
  let hasAppFrame = false;
  let appRefreshTimer = null;
  // Relay fallback: frames go to the viewer over the WebSocket when WebRTC
  // cannot connect (strict NAT or a host with UDP blocked).
  let relay = false;
  let relayTimer = null;
  const RELAY_MAX_FPS = 10;
  const RELAY_JPEG = 0.5;

  function setStatus(text) {
    statusEl.textContent = text;
  }

  function send(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(obj));
      } catch {}
    }
  }

  function placeholder(title, sub) {
    const bg = ctx.createRadialGradient(W / 2, H / 2, 20, W / 2, H / 2, Math.max(W, H) * 0.7);
    bg.addColorStop(0, '#13233f');
    bg.addColorStop(1, '#05070d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#e5e7eb';
    ctx.font = '600 32px ui-sans-serif, system-ui, sans-serif';
    ctx.fillText(String(title || 'Polestar Play').slice(0, 42), W / 2, H / 2 - 6);
    ctx.fillStyle = '#7c8798';
    ctx.font = '16px ui-sans-serif, system-ui, sans-serif';
    ctx.fillText(String(sub || '').slice(0, 80), W / 2, H / 2 + 30);
  }

  function ensureTrack() {
    if (stream) return;
    // Continuous canvas capture: keeps sending frames even when the app screen
    // is static. Bitrate and frame rate are capped by the encoder parameters.
    stream = canvas.captureStream(30);
    track = stream.getVideoTracks()[0];
    if (track && 'contentHint' in track) track.contentHint = 'motion';
  }

  function pushFrame() {
    ensureTrack();
  }

  // Decode the latest app screenshot (JPEG base64) and paint it on the canvas.
  // While one frame decodes, only the newest pending frame is kept.
  const frameImg = new Image();
  let decoding = false;
  let queuedSrc = '';
  frameImg.onload = () => {
    if (!closed) {
      try {
        ctx.drawImage(frameImg, 0, 0, W, H);
        if (snapCtx) {
          snapCtx.drawImage(frameImg, 0, 0, W, H);
          hasAppFrame = true;
        }
        pushFrame();
      } catch {}
    }
    if (queuedSrc) {
      const next = queuedSrc;
      queuedSrc = '';
      frameImg.src = next;
    } else {
      decoding = false;
    }
  };
  frameImg.onerror = () => {
    if (queuedSrc) {
      const next = queuedSrc;
      queuedSrc = '';
      frameImg.src = next;
    } else {
      decoding = false;
    }
  };

  function onAppFrame(base64) {
    if (!base64 || closed) return;
    const src = 'data:image/jpeg;base64,' + base64;
    if (decoding) {
      queuedSrc = src;
      return;
    }
    decoding = true;
    frameImg.src = src;
  }

  function applyQuality(grade) {
    const q = QUALITY[grade] || QUALITY[7];
    if (!pc) return;
    for (const sender of pc.getSenders()) {
      if (!sender.track) continue;
      try {
        const params = sender.getParameters();
        if (!params.encodings || !params.encodings.length) params.encodings = [{}];
        params.encodings[0].maxBitrate = q.bitrate;
        params.encodings[0].maxFramerate = q.fps;
        try {
          params.degradationPreference = 'maintain-resolution';
        } catch {}
        sender.setParameters(params).catch(() => {});
      } catch {}
    }
  }

  function setup(cfg) {
    config = cfg;
    quality = Number(cfg.quality) || 7;
    if (cfg.width > 0 && cfg.height > 0) {
      canvas.width = cfg.width;
      canvas.height = cfg.height;
      W = canvas.width;
      H = canvas.height;
    }

    pc = new RTCPeerConnection({ iceServers: cfg.ice_servers || [] });
    pc.onicecandidate = (event) => {
      if (event.candidate) send({ type: 'rtc_candidate', candidate: event.candidate.toJSON() });
    };
    pc.ondatachannel = (event) => {
      if (event.channel && event.channel.label === 'input') {
        dc = event.channel;
        dc.onmessage = onControl;
      }
    };
    pc.onconnectionstatechange = () => {
      if (!pc || closed || relay) return;
      setStatus('Peer: ' + pc.connectionState);
      if (pc.connectionState === 'failed') {
        // Do not end the session: ask the server to switch to relay mode.
        send({ type: 'relay_request' });
      }
    };

    if (cfg.kind === 'demo' && window.UptoPlayDemos) {
      placeholder(cfg.app.name, 'Loading demo...');
      ensureTrack();
      demo = window.UptoPlayDemos.create(cfg.demo, { canvas: canvas, ctx: ctx, W: W, H: H, onFrame: pushFrame });
      demo.start();
      setStatus('Demo: ' + cfg.app.name);
    } else {
      // Chromium's canvas capture only emits frames when the canvas changes.
      // Re-blit the latest app picture on a short timer so a static app page
      // still produces a steady video track.
      snap = document.createElement('canvas');
      snap.width = W;
      snap.height = H;
      snapCtx = snap.getContext('2d');
      placeholder(cfg.app.name, 'Starting the app...');
      ensureTrack();
      setStatus('Waiting for ' + cfg.app.name + '...');
      appRefreshTimer = setInterval(() => {
        if (closed) return;
        try {
          if (hasAppFrame && snap) ctx.drawImage(snap, 0, 0, W, H);
          else placeholder(cfg.app.name, 'Starting the app...');
        } catch {}
      }, 70);
    }

    pc.addTrack(track, stream);
    applyQuality(quality);
  }

  function enableRelay() {
    if (closed) return;
    if (!relay) {
      relay = true;
      try {
        if (dc) dc.close();
      } catch {}
      try {
        if (pc) pc.close();
      } catch {}
      pc = null;
      dc = null;
      setStatus('Relay stream');
    }
    startRelayLoop();
  }

  function startRelayLoop() {
    if (relayTimer) return;
    const tick = () => {
      relayTimer = null;
      if (closed || !relay) return;
      try {
        const url = canvas.toDataURL('image/jpeg', RELAY_JPEG);
        const comma = url.indexOf(',');
        if (comma > 0) send({ type: 'relay_frame', data: url.slice(comma + 1), w: W, h: H });
      } catch {}
      const q = QUALITY[quality] || QUALITY[7];
      const fps = Math.max(2, Math.min(q.fps || RELAY_MAX_FPS, RELAY_MAX_FPS));
      relayTimer = setTimeout(tick, Math.round(1000 / fps));
    };
    relayTimer = setTimeout(tick, 0);
  }

  function onControl(event) {
    if (closed) return;
    let ev = null;
    try {
      const text = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data);
      ev = JSON.parse(text);
    } catch {
      return;
    }
    if (!ev || typeof ev !== 'object') return;
    if (config && config.kind === 'demo' && demo) {
      demo.input(ev);
    } else {
      send({ type: 'input', ev: ev });
    }
  }

  async function onOffer(msg) {
    if (!pc) return;
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
      remoteSet = true;
      for (const candidate of pendingCandidates.splice(0)) {
        pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
      }
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      send({ type: 'rtc_answer', sdp: { type: 'answer', sdp: answer.sdp } });
    } catch (error) {
      console.error('offer failed: ' + ((error && error.message) || error));
      send({ type: 'stream_error', message: 'The stream offer could not be answered.' });
    }
  }

  function shutdown() {
    if (closed) return;
    closed = true;
    clearInterval(appRefreshTimer);
    clearTimeout(relayTimer);
    relayTimer = null;
    try {
      if (demo) demo.stop();
    } catch {}
    try {
      if (dc) dc.close();
    } catch {}
    try {
      if (pc) pc.close();
    } catch {}
    try {
      if (ws) ws.close();
    } catch {}
  }

  let retries = 0;

  function connect() {
    if (closed) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const socket = new WebSocket(
      `${proto}://${location.host}/polestar/v1/rtc/${encodeURIComponent(sessionId)}?role=sender`
    );
    ws = socket;
    socket.onopen = () => {
      retries = 0;
      send({ type: 'sender_ready' });
      setStatus('Streamer connected');
    };
    socket.onmessage = (event) => {
      let msg = null;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'config') {
        setup(msg);
      } else if (msg.type === 'app_frame') {
        onAppFrame(msg.data);
      } else if (msg.type === 'set_quality') {
        quality = Number(msg.quality) || 7;
        applyQuality(quality);
      } else if (msg.type === 'relay_on') {
        enableRelay();
      } else if (msg.type === 'relay_input') {
        if (config && config.kind === 'demo' && demo && msg.ev) demo.input(msg.ev);
      } else if (msg.type === 'rtc_offer') {
        if (!relay) onOffer(msg);
      } else if (msg.type === 'rtc_candidate' && msg.candidate) {
        const candidate = typeof msg.candidate === 'string' ? { candidate: msg.candidate } : msg.candidate;
        if (!remoteSet) pendingCandidates.push(candidate);
        else if (pc) pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
      } else if (msg.type === 'session_end') {
        shutdown();
      }
    };
    socket.onclose = () => {
      if (closed) return;
      setStatus('Streamer disconnected; reconnecting...');
      if (retries < 12) {
        retries += 1;
        setTimeout(connect, 400);
      } else {
        shutdown();
      }
    };
    socket.onerror = () => {};
  }

  window.addEventListener('pagehide', shutdown);
  connect();
})();

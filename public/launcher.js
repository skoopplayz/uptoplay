(function () {
  'use strict';

  const API = '/uptoplay/v1';
  const $ = (id) => document.getElementById(id);

  const qInput = $('q');
  const chipsEl = $('chips');
  const metaEl = $('meta');
  const gridEl = $('grid');
  const overlay = $('overlay');
  const sessionCover = $('sessionCover');
  const sessionTitleEl = $('sessionTitle');
  const sessionSubEl = $('sessionSub');
  const timerEl = $('timer');
  const qualitySel = $('qualitySel');
  const toastEl = $('toast');
  const exitBtn = $('exitBtn');
  const launchPanel = $('launchPanel');
  const launchSpinner = $('launchSpinner');
  const launchTitle = $('launchTitle');
  const launchText = $('launchText');
  const launchSub = $('launchSub');
  const launchActions = $('launchActions');
  const retryBtn = $('retryBtn');
  const backBtn = $('backBtn');
  const streamWrap = $('streamWrap');
  const streamEl = $('stream');
  const connecting = $('connecting');
  const connectingText = $('connectingText');
  const focusHint = $('focusHint');
  const endedPanel = $('endedPanel');
  const endedTitle = $('endedTitle');
  const endedText = $('endedText');
  const endedBackBtn = $('endedBackBtn');

  const QUALITY_LABELS = { 6: 'Speed', 7: 'Standard', 8: 'High', 9: 'Very-High', 10: 'Top' };

  let apps = [];
  let categories = [];
  let activeCat = 'all';
  let query = '';
  let feedsAt = 0;
  let current = null;

  let tickTimer = null;
  let pingTimer = null;
  let hintTimer = null;
  let connectTimer = null;
  let disconnectTimer = null;
  let toastTimer = null;
  let moveRaf = 0;
  let movePending = false;
  let lastMove = null;

  let pc = null;
  let sigWs = null;
  let pendingCandidates = [];
  let remoteSet = false;
  let _dc = null;
  let intentionalClose = false;
  let streamFocused = false;

  let preferredQuality = 7;
  try {
    const saved = Number(localStorage.getItem('uptoplayQuality'));
    if (QUALITY_LABELS[saved]) preferredQuality = saved;
  } catch {}

  // ---------- Helpers ----------

  function showToast(text) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 4500);
  }

  function fmt(seconds) {
    const s = Math.max(0, Math.round(seconds));
    const m = Math.floor(s / 60);
    return String(m).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }

  function timeAgo(ts) {
    if (!ts) return '';
    const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    const hours = Math.round(mins / 60);
    if (hours < 48) return hours + 'h ago';
    return Math.round(hours / 24) + 'd ago';
  }

  function categoryText(app) {
    const cats = (app.categories || []).filter((c) => c !== 'Featured').slice(0, 2);
    const platform = app.kind === 'demo' ? 'Demo app' : 'Android';
    return platform + (cats.length ? ' · ' + cats.join(' · ') : '');
  }

  // ---------- Feed + grid ----------

  function matches(app) {
    if (activeCat !== 'all') {
      if (activeCat === 'demo') {
        if (app.kind !== 'demo') return false;
      } else if (!(app.categories || []).some((c) => c.toLowerCase() === activeCat)) {
        return false;
      }
    }
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (app.name + ' ' + (app.package || '') + ' ' + (app.categories || []).join(' ')).toLowerCase().includes(q);
  }

  function renderChips() {
    chipsEl.textContent = '';
    for (const cat of categories) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip' + (cat.id === activeCat ? ' active' : '');
      btn.textContent = cat.name;
      const count = document.createElement('span');
      count.className = 'chip-count';
      count.textContent = String(cat.count);
      btn.appendChild(count);
      btn.addEventListener('click', () => {
        activeCat = cat.id;
        renderChips();
        render();
      });
      chipsEl.appendChild(btn);
    }
  }

  function setMeta(text, withRefresh, warning) {
    metaEl.textContent = '';
    const span = document.createElement('span');
    span.textContent = text + (warning ? ' · ' + warning : '');
    metaEl.appendChild(span);
    if (withRefresh) {
      const refresh = document.createElement('button');
      refresh.type = 'button';
      refresh.className = 'btn btn-ghost';
      refresh.textContent = 'Refresh feed';
      refresh.addEventListener('click', () => loadFeeds(true));
      metaEl.appendChild(refresh);
    }
  }

  function renderMeta(warning) {
    const shown = apps.filter(matches).length;
    const cat = categories.find((c) => c.id === activeCat);
    const where = cat && cat.id !== 'all' ? ' in ' + cat.name : '';
    const when = feedsAt ? 'updated ' + timeAgo(feedsAt) : 'not loaded';
    setMeta(`${shown} app${shown === 1 ? '' : 's'}${where} · UptoPlay feed ${when}`, true, warning);
  }

  function render() {
    const shown = apps.filter(matches);
    gridEl.textContent = '';
    const frag = document.createDocumentFragment();

    for (const app of shown) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'card';
      card.title = app.name;
      card.setAttribute('aria-label', 'Launch ' + app.name);

      const tile = document.createElement('div');
      tile.className = 'card-tile';

      if (app.icon) {
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.alt = '';
        img.src = app.icon;
        img.addEventListener('error', () => {
          img.remove();
          tile.classList.add('no-icon');
          const ph = document.createElement('span');
          ph.textContent = (app.name || '?').slice(0, 1).toUpperCase();
          tile.appendChild(ph);
        });
        tile.appendChild(img);
      } else {
        tile.classList.add('no-icon');
        const ph = document.createElement('span');
        ph.textContent = (app.name || '?').slice(0, 1).toUpperCase();
        tile.appendChild(ph);
      }

      const badge = document.createElement('span');
      badge.className = 'badge' + (app.kind === 'demo' ? ' badge-demo' : '');
      badge.textContent = app.kind === 'demo' ? 'Demo' : 'Android';
      tile.appendChild(badge);

      const name = document.createElement('div');
      name.className = 'card-name';
      name.textContent = app.name;

      const tag = document.createElement('div');
      tag.className = 'card-tag';
      tag.textContent = categoryText(app);

      card.append(tile, name, tag);
      card.addEventListener('click', () => startLaunch(app));
      frag.appendChild(card);
    }

    if (!shown.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = apps.length
        ? 'No app matches your search or category.'
        : 'No apps loaded yet. Use "Refresh feed" to load UptoPlay.';
      frag.appendChild(empty);
    }

    gridEl.appendChild(frag);
    renderMeta();
  }

  async function loadFeeds(force) {
    if (force) setMeta('Refreshing the UptoPlay feed...', false);
    try {
      const res = await fetch(API + '/feeds' + (force ? '?refresh=1' : ''), { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !Array.isArray(data.apps)) {
        throw new Error((data && data.error) || 'HTTP ' + res.status);
      }
      apps = data.apps;
      categories = Array.isArray(data.categories) && data.categories.length
        ? data.categories
        : [{ id: 'all', name: 'All apps', count: apps.length }];
      feedsAt = Number(data.updated_at) || 0;
      if (!categories.some((c) => c.id === activeCat)) activeCat = 'all';
      renderChips();
      render();
      if (data.warning) showToast('Feed warning: ' + data.warning);
    } catch (error) {
      setMeta('Could not load the feed: ' + ((error && error.message) || String(error)), true);
    }
  }

  // ---------- Peer / signaling ----------

  function resetPeer() {
    intentionalClose = true;
    if (sigWs) {
      try {
        sigWs.onmessage = null;
        sigWs.onclose = null;
        sigWs.onerror = null;
        sigWs.close();
      } catch {}
      sigWs = null;
    }
    if (pc) {
      try {
        pc.oniceconnectionstatechange = null;
        pc.close();
      } catch {}
      pc = null;
    }
    _dc = null;
    pendingCandidates = [];
    remoteSet = false;
    streamFocused = false;
    if (disconnectTimer) {
      clearTimeout(disconnectTimer);
      disconnectTimer = null;
    }
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    if (moveRaf) {
      cancelAnimationFrame(moveRaf);
      moveRaf = 0;
    }
    movePending = false;
    if (hintTimer) {
      clearTimeout(hintTimer);
      hintTimer = null;
    }
    try {
      streamEl.pause();
    } catch {}
    streamEl.srcObject = null;
    streamEl.classList.remove('visible');
    focusHint.hidden = true;
    connecting.hidden = false;
  }

  function quitRemote(uuid) {
    if (!uuid) return;
    try {
      fetch(API + '/quitSession', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uuid }),
        keepalive: true,
      }).catch(() => {});
    } catch {}
  }

  function sendSig(obj) {
    if (sigWs && sigWs.readyState === WebSocket.OPEN) sigWs.send(JSON.stringify(obj));
  }

  function sendInput(obj) {
    if (_dc && _dc.readyState === 'open') {
      try {
        _dc.send(JSON.stringify(obj));
      } catch {}
    }
  }

  function onLive(sess) {
    if (current !== sess || sess.ended) return;
    if (streamEl.classList.contains('visible')) return;
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }

    connecting.hidden = true;
    streamEl.classList.add('visible');
    streamEl.play().catch(() => {});
  }

  function inputReady(sess) {
    if (current !== sess || sess.ended) return;
    focusHint.hidden = false;
    focusHint.textContent = 'Click the stream to control the app. Press Esc to release.';
  }

  // ---------- Input (viewer -> data channel -> runner) ----------

  function videoPoint(event) {
    const rect = streamEl.getBoundingClientRect();
    const vw = streamEl.videoWidth || 16;
    const vh = streamEl.videoHeight || 9;
    if (!rect.width || !rect.height) return { x: 0.5, y: 0.5 };
    const scale = Math.min(rect.width / vw, rect.height / vh);
    const rw = vw * scale;
    const rh = vh * scale;
    const left = rect.left + (rect.width - rw) / 2;
    const top = rect.top + (rect.height - rh) / 2;
    return {
      x: Math.max(0, Math.min(1, (event.clientX - left) / rw)),
      y: Math.max(0, Math.min(1, (event.clientY - top) / rh)),
    };
  }

  function queueMove(pt) {
    lastMove = pt;
    if (movePending) return;
    movePending = true;
    moveRaf = requestAnimationFrame(() => {
      movePending = false;
      if (lastMove) sendInput({ t: 'p', x: lastMove.x, y: lastMove.y });
    });
  }

  function releaseControl() {
    streamFocused = false;
    focusHint.hidden = true;
    try {
      if (document.pointerLockElement) document.exitPointerLock();
    } catch {}
  }

  streamEl.addEventListener('pointermove', (event) => {
    if (!streamFocused) return;
    queueMove(videoPoint(event));
  });

  streamEl.addEventListener('pointerdown', (event) => {
    if (!_dc || _dc.readyState !== 'open') return;
    event.preventDefault();
    try {
      streamEl.focus({ preventScroll: true });
    } catch {}
    if (!streamFocused) {
      streamFocused = true;
      focusHint.hidden = false;
      focusHint.textContent = 'Control active. Press Esc to release the pointer.';
      if (hintTimer) clearTimeout(hintTimer);
      hintTimer = setTimeout(() => {
        focusHint.hidden = true;
      }, 2600);
    }
    const pt = videoPoint(event);
    sendInput({ t: 'd', x: pt.x, y: pt.y, b: event.button === 2 ? 2 : 0 });
  });

  streamEl.addEventListener('pointerup', (event) => {
    if (!streamFocused) return;
    const pt = videoPoint(event);
    sendInput({ t: 'u', x: pt.x, y: pt.y, b: event.button === 2 ? 2 : 0 });
  });

  streamEl.addEventListener('pointercancel', (event) => {
    if (!streamFocused) return;
    const pt = videoPoint(event);
    sendInput({ t: 'u', x: pt.x, y: pt.y, b: 0 });
  });

  streamEl.addEventListener('contextmenu', (event) => event.preventDefault());

  streamEl.addEventListener(
    'wheel',
    (event) => {
      if (!streamFocused) return;
      event.preventDefault();
      sendInput({ t: 'w', dy: event.deltaY > 0 ? 120 : -120 });
    },
    { passive: false }
  );

  document.addEventListener(
    'keydown',
    (event) => {
      if (!streamFocused || !current || current.ended) return;
      if (!_dc || _dc.readyState !== 'open') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.code === 'Escape') {
        releaseControl();
        return;
      }
      if (event.repeat) return;
      sendInput({ t: 'k', code: event.code, key: event.key, down: true });
    },
    { capture: true }
  );

  document.addEventListener(
    'keyup',
    (event) => {
      if (!streamFocused || !current || current.ended) return;
      if (!_dc || _dc.readyState !== 'open') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.code === 'Escape') return;
      sendInput({ t: 'k', code: event.code, key: event.key, down: false });
    },
    { capture: true }
  );

  streamEl.addEventListener('playing', () => {
    if (current && !current.ended) onLive(current);
  });

  // ---------- Overlay / session state ----------

  function openOverlay(app) {
    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    sessionTitleEl.textContent = app.name;
    sessionSubEl.textContent = app.kind === 'demo' ? 'Built-in demo app' : 'UptoPlay · Android';
    sessionCover.style.visibility = '';
    sessionCover.onerror = () => {
      sessionCover.style.visibility = 'hidden';
    };
    sessionCover.src = app.icon || '';
    launchPanel.hidden = false;
    streamWrap.hidden = true;
    endedPanel.hidden = true;
    launchActions.hidden = true;
    launchSpinner.hidden = false;
    launchTitle.textContent = 'Starting the cloud runner...';
    launchText.textContent = app.kind === 'demo' ? 'Preparing the WebRTC streamer.' : 'Loading the UptoPlay page and Android player.';
    launchSub.textContent = '';
    timerEl.textContent = '20:00';
    timerEl.classList.remove('warn');
    qualitySel.value = String(preferredQuality);
    qualitySel.disabled = true;
    if (toastEl) toastEl.hidden = true;
  }

  function showLaunchError(title, text) {
    if (!current) return;
    launchPanel.hidden = false;
    streamWrap.hidden = true;
    endedPanel.hidden = true;
    launchSpinner.hidden = true;
    launchActions.hidden = false;
    launchTitle.textContent = title || 'Could not start';
    launchText.textContent = text || 'Try again.';
    launchSub.textContent = '';
  }

  function closeOverlay() {
    const sess = current;
    if (sess) {
      sess.ended = true;
      try {
        if (sess.abort) sess.abort.abort();
      } catch {}
      const uuid = sess.uuid;
      sess.uuid = null;
      if (uuid) quitRemote(uuid);
    }
    current = null;
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    resetPeer();
    qualitySel.disabled = true;
    overlay.hidden = true;
    document.body.style.overflow = '';
  }

  function showEnded(title, text) {
    const sess = current;
    if (!sess || sess.ended) return;
    sess.ended = true;
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    const uuid = sess.uuid;
    sess.uuid = null;
    try {
      if (sess.abort) sess.abort.abort();
    } catch {}
    resetPeer();
    if (uuid) quitRemote(uuid);
    launchPanel.hidden = true;
    streamWrap.hidden = true;
    endedPanel.hidden = false;
    endedTitle.textContent = title || 'Session ended';
    endedText.textContent = text || 'Pick an app to start a new session.';
    timerEl.textContent = '00:00';
    timerEl.classList.remove('warn');
    qualitySel.disabled = true;
  }

  function timerTick(sess) {
    if (current !== sess || sess.ended) return;
    const left = Math.max(0, Math.ceil((sess.endsAt - Date.now()) / 1000));
    timerEl.textContent = fmt(left);
    timerEl.classList.toggle('warn', left > 0 && left <= 60);
    if (left <= 0) {
      showEnded('Time limit reached.', 'Your session is over. Pick an app to start a new one.');
    }
  }

  function startTimers(sess) {
    if (tickTimer) clearInterval(tickTimer);
    if (pingTimer) clearInterval(pingTimer);
    timerTick(sess);
    tickTimer = setInterval(() => timerTick(sess), 250);
    pingTimer = setInterval(async () => {
      if (current !== sess || sess.ended || !sess.active) return;
      try {
        const res = await fetch(API + '/pingSession', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uuid: sess.uuid }),
        });
        if (res.status === 404 || res.status === 410) {
          if (current === sess && !sess.ended) {
            showEnded('Session ended.', 'The app session closed on the server. Pick an app to start again.');
          }
          return;
        }
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        if (
          data &&
          Number.isFinite(data.session_time_limit_seconds) &&
          Number.isFinite(data.session_time_used_seconds)
        ) {
          const left = Math.max(0, data.session_time_limit_seconds - data.session_time_used_seconds);
          const localLeft = Math.max(0, (sess.endsAt - Date.now()) / 1000);
          if (Math.abs(left - localLeft) > 3) sess.endsAt = Date.now() + left * 1000;
        }
      } catch {}
    }, 15000);
  }

  // The server builds the signaling URL from its own view of the host. Behind a
  // proxy or preview host that differs from the address in the browser, so keep
  // the path and connect through the page's own origin.
  function sameOriginUrl(raw) {
    if (!raw) return raw;
    try {
      const parsed = new URL(raw, location.href);
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      return proto + '//' + location.host + parsed.pathname + parsed.search;
    } catch {
      return raw;
    }
  }

  function setupStream(sess, iceServers, signalingWs) {
    const ws = new WebSocket(signalingWs);
    sigWs = ws;
    intentionalClose = false;

    if (connectTimer) clearTimeout(connectTimer);
    connectTimer = setTimeout(() => {
      if (current !== sess || sess.ended || streamEl.classList.contains('visible')) return;
      showEnded(
        'The stream did not connect in time.',
        'The runner is not responding right now. Try again or pick another app.'
      );
    }, 60000);

    ws.onopen = async () => {
      if (current !== sess || sess.ended) return;
      try {
        pc = new RTCPeerConnection({ iceServers });
        pendingCandidates = [];
        remoteSet = false;
        pc.addTransceiver('video', { direction: 'recvonly' });

        const dc = pc.createDataChannel('input', { ordered: true });
        dc.onopen = () => {
          _dc = dc;
          sess.dc = dc;
          inputReady(sess);
        };
        dc.onclose = () => {
          if (_dc === dc) _dc = null;
        };

        pc.ontrack = (event) => {
          if (!streamEl.srcObject) streamEl.srcObject = new MediaStream();
          streamEl.srcObject.addTrack(event.track);
          streamEl.play().catch(() => {});
        };
        pc.onicecandidate = (event) => {
          if (event.candidate) sendSig({ type: 'rtc_candidate', candidate: event.candidate.toJSON() });
        };
        pc.oniceconnectionstatechange = () => {
          if (!pc || current !== sess || sess.ended) return;
          const state = pc.iceConnectionState;
          if (state === 'connected' || state === 'completed') {
            if (disconnectTimer) {
              clearTimeout(disconnectTimer);
              disconnectTimer = null;
            }
            onLive(sess);
          } else if (state === 'failed') {
            showEnded('Connection failed.', 'The app stream could not connect. Pick an app to try again.');
          } else if (state === 'disconnected') {
            if (disconnectTimer) clearTimeout(disconnectTimer);
            disconnectTimer = setTimeout(() => {
              if (pc && pc.iceConnectionState === 'disconnected' && current === sess && !sess.ended) {
                showEnded('Connection lost.', 'The app stream disconnected. Pick an app to start again.');
              }
            }, 4000);
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        sendSig({ type: 'rtc_offer', sdp: { type: 'offer', sdp: offer.sdp } });
      } catch {
        showEnded('Connection failed.', 'Could not create the WebRTC connection.');
      }
    };

    ws.onmessage = async (event) => {
      if (current !== sess || sess.ended) return;
      let msg = null;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg) return;

      if (msg.type === 'session_error') {
        sess.ended = true;
        sess.uuid = null;
        resetPeer();
        streamWrap.hidden = true;
        showLaunchError('Could not connect to the app.', msg.message || 'The app did not start. Try again or pick another app.');
        return;
      }
      if (msg.type === 'session_end') {
        showEnded('Session ended', msg.message || 'The app session ended.');
        return;
      }
      if (msg.type === 'rtc_answer') {
        if (!pc) return;
        const answer = msg.sdp && msg.sdp.sdp ? msg.sdp : { type: 'answer', sdp: msg.sdp };
        const currentPc = pc;
        try {
          await currentPc.setRemoteDescription(new RTCSessionDescription(answer));
          if (pc !== currentPc) return;
          remoteSet = true;
          for (const candidate of pendingCandidates.splice(0)) {
            currentPc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
          }
        } catch {}
      } else if (msg.type === 'rtc_candidate' && msg.candidate) {
        if (!pc) return;
        const candidate = typeof msg.candidate === 'string' ? { candidate: msg.candidate } : msg.candidate;
        if (!remoteSet) pendingCandidates.push(candidate);
        else pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
      }
    };

    ws.onclose = () => {
      if (current === sess && !sess.ended && !intentionalClose) {
        showEnded('Connection closed.', 'The app stream closed. Pick an app to start again.');
      }
    };
    ws.onerror = () => {
      if (current === sess && !sess.ended && !intentionalClose) {
        showEnded('Connection error.', 'The app stream could not connect. Pick an app to try again.');
      }
    };
  }

  async function beginStream(sess) {
    if (current !== sess || sess.ended) return;
    let res = null;
    let data = null;
    try {
      res = await fetch(API + '/startSession', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uuid: sess.uuid }),
        signal: sess.abort.signal,
      });
      data = await res.json().catch(() => null);
    } catch (error) {
      if (current !== sess || sess.ended) return;
      return showLaunchError('Could not open the stream.', (error && error.message) || String(error));
    }
    if (current !== sess || sess.ended) return;
    if (!res.ok || !data) {
      return showLaunchError('Could not open the stream.', (data && data.error) || 'HTTP ' + res.status);
    }

    sess.active = true;
    sess.maxSeconds = Number(data.max_seconds) || 1200;
    sess.endsAt = Date.now() + sess.maxSeconds * 1000;

    const requested = Number(data.requested_quality) || sess.quality;
    if (data.quality && QUALITY_LABELS[data.quality]) sess.quality = Number(data.quality);
    qualitySel.value = String(sess.quality);
    qualitySel.disabled = false;
    if (sess.quality !== requested) {
      showToast(
        (QUALITY_LABELS[requested] || 'That') +
          ' quality is not available; using ' +
          (QUALITY_LABELS[sess.quality] || sess.quality) +
          '.'
      );
    }

    launchPanel.hidden = true;
    endedPanel.hidden = true;
    streamWrap.hidden = false;
    connecting.hidden = false;
    connectingText.textContent = 'Connecting to the runner...';
    resetPeer();
    startTimers(sess);
    setupStream(sess, data.ice_servers || [], sameOriginUrl(data.signaling_ws));
  }

  async function startLaunch(app) {
    if (current) closeOverlay();
    const sess = {
      app,
      uuid: null,
      abort: new AbortController(),
      active: false,
      ended: false,
      maxSeconds: 1200,
      endsAt: 0,
      quality: preferredQuality,
      dc: null,
    };
    current = sess;
    openOverlay(app);

    let res = null;
    try {
      res = await fetch(API + '/createSession', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: app.id, quality: sess.quality }),
        signal: sess.abort.signal,
      });
    } catch (error) {
      if (current !== sess || sess.ended) return;
      return showLaunchError('Could not reach the launcher service.', (error && error.message) || String(error));
    }
    if (current !== sess || sess.ended) return;

    if (!res.ok || !res.body) {
      let msg = 'HTTP ' + res.status;
      try {
        const json = await res.json();
        if (json && json.error) msg = json.error;
      } catch {}
      if (current !== sess) return;
      return showLaunchError('Could not start the runner.', msg);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let finished = false;
    let errored = false;

    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (current !== sess || sess.ended) {
          try {
            reader.cancel();
          } catch {}
          return;
        }
        buf += decoder.decode(chunk.value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;

          let msg = null;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.uuid) sess.uuid = msg.uuid;

          if (msg.status === 'creating') {
            launchTitle.textContent = 'Starting the cloud runner...';
            launchText.textContent = 'Booting a private runner for ' + app.name + '.';
            launchSub.textContent = '';
          } else if (msg.status === 'preparing_runner') {
            launchTitle.textContent = app.kind === 'demo' ? 'Preparing the demo...' : 'Opening the app...';
            launchText.textContent =
              app.kind === 'demo'
                ? 'Starting the WebRTC streamer.'
                : 'Loading the UptoPlay page and the Android player.';
            launchSub.textContent = 'You do not need to enter anything.';
          } else if (msg.status === 'ready') {
            finished = true;
            launchTitle.textContent = 'Runner ready';
            launchText.textContent = 'Opening the WebRTC stream...';
            await beginStream(sess);
          } else if (msg.status === 'error') {
            errored = true;
            if (current === sess) showLaunchError('Could not start the app.', msg.error || 'Unknown error');
          }
        }
      }
    } catch (error) {
      if (current !== sess || sess.ended) return;
      if (error && error.name === 'AbortError') return;
      return showLaunchError('Launch stopped.', (error && error.message) || String(error));
    }

    if (current !== sess || sess.ended) return;
    if (!finished && !errored) {
      showLaunchError('Launch stopped.', 'The runner closed before the app was ready. Try again.');
    }
  }

  // ---------- UI wiring ----------

  qInput.addEventListener('input', () => {
    query = qInput.value || '';
    render();
  });

  qualitySel.addEventListener('change', async () => {
    const sess = current;
    const grade = Number(qualitySel.value);
    if (!sess || !sess.uuid || !sess.active || sess.ended) return;
    if (grade === sess.quality) return;
    const previous = sess.quality;
    qualitySel.disabled = true;
    try {
      const res = await fetch(API + '/setQuality', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uuid: sess.uuid, quality: grade }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok) {
        throw new Error((data && data.error) || 'HTTP ' + res.status);
      }
      sess.quality = Number(data.quality) || grade;
      qualitySel.value = String(sess.quality);
      try {
        localStorage.setItem('uptoplayQuality', String(sess.quality));
      } catch {}
      showToast('Stream quality: ' + (data.label || QUALITY_LABELS[sess.quality] || sess.quality) + '.');
    } catch (error) {
      if (current === sess && !sess.ended) qualitySel.value = String(previous);
      showToast((error && error.message) || 'Could not change the stream quality.');
    } finally {
      if (current === sess && !sess.ended) qualitySel.disabled = false;
    }
  });

  exitBtn.addEventListener('click', closeOverlay);
  backBtn.addEventListener('click', closeOverlay);
  endedBackBtn.addEventListener('click', closeOverlay);
  retryBtn.addEventListener('click', () => {
    const app = current && current.app;
    closeOverlay();
    if (app) startLaunch(app);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !current || !current.active || current.ended) return;
    const left = Math.max(0, Math.ceil((current.endsAt - Date.now()) / 1000));
    timerEl.textContent = fmt(left);
  });

  window.addEventListener('pagehide', () => {
    if (!current || !current.uuid) return;
    try {
      fetch(API + '/quitSession', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uuid: current.uuid }),
        keepalive: true,
      }).catch(() => {});
    } catch {}
  });

  loadFeeds(false);
})();

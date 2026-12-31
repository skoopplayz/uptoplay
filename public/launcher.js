(function () {
  'use strict';

  const API = '/polestar/v1';
  const $ = (id) => document.getElementById(id);
  const STORE_KEY = 'polestar:installed';

  const qInput = $('q');
  const clearQ = $('clearQ');
  const homeBtn = $('homeBtn');
  const topbar = document.querySelector('.topbar');
  const homeView = $('home');
  const searchView = $('searchView');
  const detailView = $('detailView');
  const pinnedRow = $('pinnedRow');
  const installedSection = $('installedSection');
  const installedRow = $('installedRow');
  const installedCount = $('installedCount');
  const gridEl = $('grid');
  const metaEl = $('meta');
  const refreshBtn = $('refreshBtn');
  const resultsEl = $('results');
  const searchTitle = $('searchTitle');
  const detailEl = $('detail');

  const overlay = $('overlay');
  const sessionCover = $('sessionCover');
  const sessionTitle = $('sessionTitle');
  const sessionSub = $('sessionSub');
  const timerEl = $('timer');
  const timerText = $('timerText');
  const exitBtn = $('exitBtn');
  const backFromSession = $('backFromSession');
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
  const relayView = $('relayView');
  const connecting = $('connecting');
  const connectingText = $('connectingText');
  const focusHint = $('focusHint');
  const endedPanel = $('endedPanel');
  const endedTitle = $('endedTitle');
  const endedText = $('endedText');
  const endedBackBtn = $('endedBackBtn');
  const toastEl = $('toast');

  const RELAY_AFTER_MS = 5000;

  let apps = [];
  let pinned = [];
  let installed = loadInstalled();
  let view = 'home';
  let currentDetail = null;
  let searchTimer = null;
  let searchSeq = 0;
  let toastTimer = null;

  let current = null;
  let tickTimer = null;
  let pingTimer = null;
  let connectTimer = null;
  let relayTimer = null;
  let disconnectTimer = null;
  let hintTimer = null;
  let pc = null;
  let sigWs = null;
  let pendingCandidates = [];
  let remoteSet = false;
  let _dc = null;
  let intentionalClose = false;
  let streamFocused = false;
  let moveRaf = 0;
  let movePending = false;
  let lastMove = null;

  // ---------- Helpers ----------

  function loadInstalled() {
    try {
      const data = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
      return Array.isArray(data) ? data.filter((a) => a && a.id) : [];
    } catch {
      return [];
    }
  }

  function saveInstalled() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(installed));
    } catch {}
  }

  function isInstalled(id) {
    return installed.some((a) => a.id === id);
  }

  function install(app) {
    if (isInstalled(app.id)) return;
    const { screenshots, description, ...keep } = app;
    installed.push({
      id: keep.id,
      kind: keep.kind,
      package: keep.package,
      name: keep.name,
      developer: keep.developer || '',
      icon: keep.icon || '',
      rating: keep.rating || 0,
      categories: keep.categories || [],
      installedAt: Date.now(),
    });
    saveInstalled();
    showToast(app.name + ' installed.');
  }

  function uninstall(id) {
    installed = installed.filter((a) => a.id !== id);
    saveInstalled();
  }

  function showToast(text) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 3500);
  }

  function fmt(seconds) {
    const s = Math.max(0, Math.round(seconds));
    const m = Math.floor(s / 60);
    return String(m).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }

  function h(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function iconEl(app, cls) {
    if (app.icon) {
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.alt = '';
      img.src = app.icon;
      img.className = cls || '';
      img.addEventListener('error', () => {
        img.replaceWith(placeholderIcon(app, cls));
      });
      return img;
    }
    return placeholderIcon(app, cls);
  }

  function placeholderIcon(app, cls) {
    const ph = h('span', (cls ? cls + ' ' : '') + 'icon-ph', (app.name || '?').slice(0, 1).toUpperCase());
    return ph;
  }

  function svgIcon(id, cls) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    if (cls) svg.setAttribute('class', cls);
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#' + id);
    svg.appendChild(use);
    return svg;
  }

  function kindLabel(app) {
    if (app.kind === 'web') return 'Desktop app';
    if (app.kind === 'android') return 'Android emulator';
    if (app.pinned) return 'Cloud app';
    if (app.developer) return app.developer;
    return (app.categories || []).filter((c) => !['Apps', 'Games', 'Featured', 'Pinned'].includes(c))[0] || 'App';
  }

  function installLabel(app) {
    return isInstalled(app.id) || app.pinned ? 'Open' : 'Install';
  }

  function makeActionButton(app, small) {
    const btn = h('button', 'btn ' + (installLabel(app) === 'Open' ? 'btn-outlined' : 'btn-primary'), installLabel(app));
    btn.type = 'button';
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (installLabel(app) === 'Open') {
        launch(app);
      } else {
        install(app);
        btn.textContent = 'Open';
        btn.className = 'btn btn-outlined';
        renderInstalled();
        if (view === 'search') renderSearchResults(lastResults, lastQuery);
        if (view === 'detail' && currentDetail && currentDetail.id === app.id) renderDetail(currentDetail);
      }
    });
    return btn;
  }

  // ---------- Views ----------

  function show(viewName, opts) {
    view = viewName;
    homeView.hidden = viewName !== 'home';
    searchView.hidden = viewName !== 'search';
    detailView.hidden = viewName !== 'detail';
    if (viewName === 'home') renderInstalled();
    window.scrollTo({ top: 0 });
    void opts;
  }

  function renderPinned() {
    pinnedRow.textContent = '';
    for (const app of pinned) {
      const btn = h('button', 'tile');
      btn.type = 'button';
      btn.setAttribute('aria-label', app.name);
      btn.appendChild(iconEl(app));
      btn.appendChild(h('div', 'tile-name', app.name));
      btn.appendChild(h('div', 'tile-tag', app.kind === 'web' ? 'Desktop' : app.kind === 'android' ? 'Emulator' : 'Android'));
      btn.addEventListener('click', () => openDetail(app.id, app));
      pinnedRow.appendChild(btn);
    }
  }

  function renderInstalled() {
    installedSection.hidden = installed.length === 0;
    installedCount.textContent = installed.length ? installed.length + ' app' + (installed.length === 1 ? '' : 's') : '';
    installedRow.textContent = '';
    for (const app of installed) {
      const btn = h('button', 'tile');
      btn.type = 'button';
      btn.setAttribute('aria-label', app.name);
      btn.appendChild(iconEl(app));
      btn.appendChild(h('div', 'tile-name', app.name));
      btn.appendChild(h('div', 'tile-tag', 'Tap to open'));
      btn.addEventListener('click', () => openDetail(app.id, app));
      installedRow.appendChild(btn);
    }
  }

  function renderGrid() {
    gridEl.textContent = '';
    const feed = apps.filter((a) => !a.pinned);
    if (!feed.length) {
      gridEl.appendChild(h('div', 'empty', 'No apps to show right now. Use search to find apps on Google Play.'));
      return;
    }
    for (const app of feed) {
      const card = h('button', 'gcard');
      card.type = 'button';
      card.setAttribute('aria-label', app.name);
      card.appendChild(iconEl(app));
      card.appendChild(h('div', 'gcard-name', app.name));
      const sub = h('div', 'gcard-sub');
      if (app.rating) {
        sub.appendChild(svgIcon('i-star', 'star'));
        sub.appendChild(h('span', null, app.rating.toFixed(1) + ' · ' + kindLabel(app)));
      } else {
        sub.appendChild(h('span', null, kindLabel(app)));
      }
      card.appendChild(sub);
      card.addEventListener('click', () => openDetail(app.id, app));
      gridEl.appendChild(card);
    }
  }

  async function loadFeed(force) {
    if (force) metaEl.textContent = 'Refreshing apps...';
    try {
      const res = await fetch(API + '/feeds' + (force ? '?refresh=1' : ''), { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !Array.isArray(data.apps)) throw new Error((data && data.error) || 'HTTP ' + res.status);
      apps = data.apps;
      pinned = apps.filter((a) => a.pinned);
      renderPinned();
      renderInstalled();
      renderGrid();
      metaEl.textContent = data.count + ' apps · ' + apps.filter((a) => !a.pinned).length + ' top apps and games' + (data.warning ? ' · ' + data.warning : '');
    } catch (error) {
      metaEl.textContent = 'Could not load apps: ' + ((error && error.message) || String(error));
    }
  }

  // ---------- Search (Google Play) ----------

  let lastResults = [];
  let lastQuery = '';

  function renderSearchResults(list, query) {
    lastResults = list;
    lastQuery = query;
    resultsEl.textContent = '';
    searchTitle.textContent = query ? 'Results for "' + query + '"' : 'Search results';
    if (!list.length) {
      resultsEl.appendChild(h('div', 'empty', 'No apps found on Google Play for "' + query + '".'));
      return;
    }
    for (const app of list) {
      const row = h('div', 'lrow');
      const main = h('button', 'lrow-main');
      main.type = 'button';
      main.appendChild(iconEl(app));
      const text = h('div');
      text.style.minWidth = '0';
      text.appendChild(h('div', 'lrow-name', app.name));
      text.appendChild(h('div', 'lrow-sub', (app.developer || '') + (app.developer ? ' · ' : '') + 'Google Play'));
      const meta = h('div', 'lrow-meta');
      if (app.rating) {
        meta.appendChild(svgIcon('i-star', 'star'));
        meta.appendChild(h('span', null, app.rating.toFixed(1)));
      }
      if (isInstalled(app.id)) meta.appendChild(h('span', null, '· Installed'));
      text.appendChild(meta);
      main.appendChild(text);
      main.addEventListener('click', () => openDetail(app.id, app));
      row.appendChild(main);
      row.appendChild(makeActionButton(app));
      resultsEl.appendChild(row);
    }
  }

  function onSearchInput() {
    const q = qInput.value.trim();
    clearQ.hidden = !q;
    if (searchTimer) clearTimeout(searchTimer);
    if (!q) {
      show('home');
      return;
    }
    searchTimer = setTimeout(() => runSearch(q), 420);
  }

  async function runSearch(q) {
    const seq = ++searchSeq;
    show('search');
    searchTitle.textContent = 'Searching Google Play for "' + q + '"...';
    resultsEl.textContent = '';
    const spin = h('div', 'empty');
    spin.textContent = 'Searching Google Play...';
    resultsEl.appendChild(spin);
    try {
      const res = await fetch(API + '/search?q=' + encodeURIComponent(q));
      const data = await res.json().catch(() => null);
      if (seq !== searchSeq) return;
      if (!res.ok || !data || !Array.isArray(data.apps)) throw new Error((data && data.error) || 'HTTP ' + res.status);
      renderSearchResults(data.apps, q);
    } catch (error) {
      if (seq !== searchSeq) return;
      resultsEl.textContent = '';
      resultsEl.appendChild(h('div', 'empty', 'Search failed: ' + ((error && error.message) || String(error))));
    }
  }

  // ---------- App detail page ----------

  async function openDetail(id, seed) {
    const base = seed || apps.find((a) => a.id === id) || installed.find((a) => a.id === id) || { id, name: 'App' };
    currentDetail = base;
    show('detail');
    renderDetail(base, true);
    try {
      const res = await fetch(API + '/details?id=' + encodeURIComponent(id));
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.app) return;
      if (!currentDetail || currentDetail.id !== id) return;
      currentDetail = { ...base, ...data.app };
      renderDetail(currentDetail, false);
    } catch {}
  }

  function stat(value, label, star) {
    const s = h('div', 'stat');
    const b = h('b');
    if (star) b.appendChild(svgIcon('i-star', 'star'));
    b.appendChild(document.createTextNode(value || '—'));
    s.appendChild(b);
    s.appendChild(document.createTextNode(label));
    return s;
  }

  function renderDetail(app, loading) {
    detailEl.textContent = '';

    const top = h('div', 'detail-top');
    const back = h('button', 'icon-btn');
    back.type = 'button';
    back.setAttribute('aria-label', 'Back');
    back.appendChild(svgIcon('i-back'));
    back.addEventListener('click', () => {
      if (qInput.value.trim() && lastResults.length) show('search');
      else show('home');
      if (view === 'search') renderSearchResults(lastResults, lastQuery);
    });
    top.appendChild(back);
    top.appendChild(h('span', 'section-sub', 'App details'));
    detailEl.appendChild(top);

    const head = h('div', 'detail-app');
    head.appendChild(iconEl(app, 'detail-icon'));
    const info = h('div', 'detail-head');
    info.appendChild(h('h1', 'detail-name', app.name));
    if (app.developer) info.appendChild(h('div', 'detail-dev', app.developer));
    else if (app.pinned) info.appendChild(h('div', 'detail-dev', 'Polestar Play'));
    if (app.tagline) info.appendChild(h('div', 'detail-tag', app.tagline));

    const stats = h('div', 'detail-stats');
    stats.appendChild(stat(app.rating ? Number(app.rating).toFixed(1) : '', 'stars', true));
    stats.appendChild(stat(app.downloads || '', 'Downloads'));
    stats.appendChild(stat((app.categories || []).filter((c) => c !== 'Pinned')[0] || kindLabel(app), 'Category'));
    info.appendChild(stats);

    const installRow = h('div', 'detail-install');
    const mainBtn = h('button', 'btn ' + (installLabel(app) === 'Open' ? 'btn-primary' : 'btn-primary'), installLabel(app));
    mainBtn.type = 'button';
    mainBtn.addEventListener('click', () => {
      if (installLabel(app) === 'Open') {
        launch(app);
      } else {
        install(app);
        renderInstalled();
        renderDetail(app, false);
        showToast(app.name + ' installed. Tap Open to launch it.');
      }
    });
    installRow.appendChild(mainBtn);
    if (isInstalled(app.id) && !app.pinned) {
      const rm = h('button', 'text-btn', 'Uninstall');
      rm.type = 'button';
      rm.addEventListener('click', () => {
        uninstall(app.id);
        renderInstalled();
        renderDetail(app, false);
      });
      installRow.appendChild(rm);
    }
    const note = h('div', 'install-note', app.kind === 'web'
      ? 'Runs in a cloud desktop session.'
      : app.kind === 'android'
        ? 'Boots a blank Android emulator in the cloud.'
        : isInstalled(app.id) || app.pinned
          ? 'Runs in the cloud. No download to your device.'
          : 'Installs to your Polestar Play library and runs in the cloud.');
    installRow.appendChild(note);
    info.appendChild(installRow);
    head.appendChild(info);
    detailEl.appendChild(head);

    if (loading) {
      const l = h('div', 'detail-section');
      l.appendChild(h('div', 'detail-about', 'Loading details...'));
      detailEl.appendChild(l);
      return;
    }

    const shots = app.screenshots || [];
    if (shots.length) {
      const wrap = h('div', 'shots');
      for (const src of shots) {
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.alt = app.name + ' screenshot';
        img.src = src;
        img.addEventListener('error', () => img.remove());
        wrap.appendChild(img);
      }
      detailEl.appendChild(wrap);
    } else if (app.kind === 'web' || app.kind === 'android') {
      const intro = h('div', 'detail-section');
      intro.appendChild(h('h3', null, 'About this app'));
      intro.appendChild(h('div', 'detail-about', app.about || app.tagline || ''));
      detailEl.appendChild(intro);
    }

    const aboutText = app.description || app.about || '';
    if (aboutText) {
      const sec = h('div', 'detail-section');
      sec.appendChild(h('h3', null, 'About this app'));
      sec.appendChild(h('div', 'detail-about', aboutText));
      detailEl.appendChild(sec);
    }

    const sec = h('div', 'detail-section');
    sec.appendChild(h('h3', null, 'App info'));
    const grid = h('div', 'info-grid');
    const rows = [];
    if (app.developer) rows.push(['Developer', app.developer]);
    if (app.updated) rows.push(['Updated on', app.updated]);
    if (app.version) rows.push(['Version', app.version]);
    if (app.downloads) rows.push(['Downloads', app.downloads]);
    if (app.rating) rows.push(['Rating', Number(app.rating).toFixed(1) + ' / 5' + (app.ratingCount ? ' · ' + app.ratingCount + ' reviews' : '')]);
    if (app.package) rows.push(['Package', app.package]);
    rows.push(['Type', kindLabel(app)]);
    rows.push(['Source', app.kind === 'web' ? 'OffiDocs desktop' : app.source === 'play' || !app.pinned ? 'Google Play' : 'Polestar Play']);
    for (const [k, v] of rows) {
      const item = h('div', 'info-item');
      item.appendChild(h('div', 'k', k));
      item.appendChild(h('div', 'v', String(v)));
      grid.appendChild(item);
    }
    sec.appendChild(grid);
    detailEl.appendChild(sec);
  }

  // ---------- Session stream ----------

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
    [disconnectTimer, connectTimer, relayTimer, hintTimer].forEach((t) => t && clearTimeout(t));
    disconnectTimer = connectTimer = relayTimer = hintTimer = null;
    if (moveRaf) cancelAnimationFrame(moveRaf);
    moveRaf = 0;
    movePending = false;
    try {
      streamEl.pause();
    } catch {}
    streamEl.srcObject = null;
    streamEl.classList.remove('visible');
    if (relayView) {
      relayView.removeAttribute('src');
      relayView.hidden = true;
      relayView.classList.remove('visible');
    }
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
    if (current && current.relay) {
      sendSig({ type: 'input', ev: obj });
      return;
    }
    if (_dc && _dc.readyState === 'open') {
      try {
        _dc.send(JSON.stringify(obj));
      } catch {}
    }
  }

  function onLive(sess) {
    if (current !== sess || sess.ended) return;
    if (sess.live && streamEl.classList.contains('visible')) return;
    sess.live = true;
    clearTimeout(connectTimer);
    clearTimeout(relayTimer);
    connectTimer = relayTimer = null;
    connecting.hidden = true;
    if (sess.relay && relayView) {
      streamEl.classList.remove('visible');
      relayView.hidden = false;
      relayView.classList.add('visible');
    } else {
      if (relayView) relayView.classList.remove('visible');
      streamEl.classList.add('visible');
      streamEl.play().catch(() => {});
    }
  }

  function switchToRelay(sess) {
    if (!sess || sess.relay) return;
    sess.relay = true;
    if (pc) {
      try {
        pc.onicecandidate = null;
        pc.ontrack = null;
        pc.oniceconnectionstatechange = null;
        pc.close();
      } catch {}
      pc = null;
    }
    _dc = null;
    pendingCandidates = [];
    remoteSet = false;
    clearTimeout(disconnectTimer);
    clearTimeout(relayTimer);
    disconnectTimer = relayTimer = null;
    connecting.hidden = false;
    connectingText.textContent = 'Opening the relay stream...';
  }

  function requestRelay(sess) {
    if (!sess || sess.ended || sess.relay) return;
    sendSig({ type: 'relay_request' });
  }

  function videoPoint(el, event) {
    const rect = el.getBoundingClientRect();
    const vw = el.videoWidth || el.naturalWidth || 16;
    const vh = el.videoHeight || el.naturalHeight || 9;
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
  }

  function bindSurface(el) {
    if (!el) return;
    el.addEventListener('pointermove', (event) => {
      if (!streamFocused) return;
      queueMove(videoPoint(el, event));
    });
    el.addEventListener('pointerdown', (event) => {
      if (current && !current.relay && (!_dc || _dc.readyState !== 'open')) return;
      if (current && current.relay && !sigWs) return;
      event.preventDefault();
      if (!streamFocused) {
        streamFocused = true;
        focusHint.hidden = false;
        focusHint.textContent = 'Control active. Press Esc to release the pointer.';
        clearTimeout(hintTimer);
        hintTimer = setTimeout(() => {
          focusHint.hidden = true;
        }, 2600);
      }
      const pt = videoPoint(el, event);
      sendInput({ t: 'd', x: pt.x, y: pt.y, b: event.button === 2 ? 2 : 0 });
    });
    el.addEventListener('pointerup', (event) => {
      if (!streamFocused) return;
      const pt = videoPoint(el, event);
      sendInput({ t: 'u', x: pt.x, y: pt.y, b: event.button === 2 ? 2 : 0 });
    });
    el.addEventListener('pointercancel', (event) => {
      if (!streamFocused) return;
      const pt = videoPoint(el, event);
      sendInput({ t: 'u', x: pt.x, y: pt.y, b: 0 });
    });
    el.addEventListener('contextmenu', (event) => event.preventDefault());
    el.addEventListener(
      'wheel',
      (event) => {
        if (!streamFocused) return;
        event.preventDefault();
        sendInput({ t: 'w', dy: event.deltaY > 0 ? 120 : -120 });
      },
      { passive: false }
    );
  }

  bindSurface(streamEl);
  bindSurface(relayView);

  document.addEventListener(
    'keydown',
    (event) => {
      if (!streamFocused || !current || current.ended) return;
      if (!current.relay && (!_dc || _dc.readyState !== 'open')) return;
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
      if (!current.relay && (!_dc || _dc.readyState !== 'open')) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.code === 'Escape') return;
      sendInput({ t: 'k', code: event.code, key: event.key, down: false });
    },
    { capture: true }
  );

  streamEl.addEventListener('playing', () => {
    if (current && !current.ended && !current.relay) onLive(current);
  });

  function timerTick(sess) {
    if (current !== sess || sess.ended) return;
    if (sess.maxSeconds > 0) {
      const left = Math.max(0, Math.ceil((sess.endsAt - Date.now()) / 1000));
      timerText.textContent = fmt(left);
      timerEl.classList.toggle('warn', left > 0 && left <= 60);
      if (left <= 0) showEnded('Time limit reached.', 'Your session is over. Tap the app again to start a new one.');
    } else {
      timerText.textContent = fmt((Date.now() - sess.startedAt) / 1000);
    }
  }

  function startTimers(sess) {
    clearInterval(tickTimer);
    clearInterval(pingTimer);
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
          if (current === sess && !sess.ended) showEnded('Session ended.', 'The app session closed on the server.');
        }
      } catch {}
    }, 15000);
  }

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

    clearTimeout(connectTimer);
    connectTimer = setTimeout(() => {
      if (current !== sess || sess.ended || sess.live) return;
      showEnded('The stream did not connect in time.', 'The runner is not responding right now. Try again.');
    }, 60000);

    clearTimeout(relayTimer);
    relayTimer = setTimeout(() => {
      if (current === sess && !sess.ended && !sess.live) requestRelay(sess);
    }, RELAY_AFTER_MS);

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
          focusHint.hidden = false;
          focusHint.textContent = 'Click the stream to control the app. Press Esc to release.';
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
          if (!pc || current !== sess || sess.ended || sess.relay || sess.live) return;
          const state = pc.iceConnectionState;
          if (state === 'connected' || state === 'completed') {
            clearTimeout(disconnectTimer);
            disconnectTimer = null;
            onLive(sess);
          } else if (state === 'failed') {
            requestRelay(sess);
          } else if (state === 'disconnected') {
            clearTimeout(disconnectTimer);
            disconnectTimer = setTimeout(() => {
              if (pc && pc.iceConnectionState === 'disconnected' && current === sess && !sess.ended && !sess.relay) requestRelay(sess);
            }, 4000);
          }
        };
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        sendSig({ type: 'rtc_offer', sdp: { type: 'offer', sdp: offer.sdp } });
      } catch {
        requestRelay(sess);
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
      if (msg.type === 'relay_on') {
        switchToRelay(sess);
        return;
      }
      if (msg.type === 'relay_frame' && msg.data) {
        if (!sess.relay) switchToRelay(sess);
        if (relayView) relayView.src = 'data:image/jpeg;base64,' + msg.data;
        onLive(sess);
        return;
      }
      if (msg.type === 'session_error') {
        sess.ended = true;
        sess.uuid = null;
        resetPeer();
        streamWrap.hidden = true;
        showLaunchError('Could not open the app.', msg.message || 'The app did not start. Try again.');
        return;
      }
      if (msg.type === 'session_end') {
        showEnded('Session ended', msg.message || 'The app session ended.');
        return;
      }
      if (msg.type === 'rtc_answer') {
        if (!pc || sess.relay) return;
        const answer = msg.sdp && msg.sdp.sdp ? msg.sdp : { type: 'answer', sdp: msg.sdp };
        const currentPc = pc;
        try {
          await currentPc.setRemoteDescription(new RTCSessionDescription(answer));
          if (pc !== currentPc) return;
          remoteSet = true;
          for (const candidate of pendingCandidates.splice(0)) currentPc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
        } catch {}
      } else if (msg.type === 'rtc_candidate' && msg.candidate) {
        if (!pc || sess.relay) return;
        const candidate = typeof msg.candidate === 'string' ? { candidate: msg.candidate } : msg.candidate;
        if (!remoteSet) pendingCandidates.push(candidate);
        else pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
      }
    };

    ws.onclose = () => {
      if (current === sess && !sess.ended && !intentionalClose) showEnded('Connection closed.', 'The app stream closed. Open the app again to start a new session.');
    };
    ws.onerror = () => {
      if (current === sess && !sess.ended && !intentionalClose) showEnded('Connection error.', 'The app stream could not connect. Try again.');
    };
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

  function closeSession() {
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
    clearInterval(tickTimer);
    clearInterval(pingTimer);
    tickTimer = pingTimer = null;
    resetPeer();
    overlay.hidden = true;
    document.body.style.overflow = '';
  }

  function showEnded(title, text) {
    const sess = current;
    if (!sess || sess.ended) return;
    sess.ended = true;
    clearInterval(tickTimer);
    clearInterval(pingTimer);
    tickTimer = pingTimer = null;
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
    endedText.textContent = text || 'Open the app again to start a new session.';
    timerText.textContent = '00:00';
    timerEl.classList.remove('warn');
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
    if (!res.ok || !data) return showLaunchError('Could not open the stream.', (data && data.error) || 'HTTP ' + res.status);

    sess.active = true;
    sess.maxSeconds = Number(data.max_seconds) || 0;
    sess.startedAt = Date.now();
    sess.endsAt = sess.maxSeconds > 0 ? sess.startedAt + sess.maxSeconds * 1000 : 0;

    launchPanel.hidden = true;
    endedPanel.hidden = true;
    streamWrap.hidden = false;
    connecting.hidden = false;
    connectingText.textContent = 'Connecting to the runner...';
    resetPeer();
    startTimers(sess);
    setupStream(sess, data.ice_servers || [], sameOriginUrl(data.signaling_ws));
  }

  async function launch(app) {
    if (current) closeSession();
    const sess = {
      app,
      uuid: null,
      abort: new AbortController(),
      active: false,
      ended: false,
      live: false,
      relay: false,
      maxSeconds: 0,
      startedAt: Date.now(),
      endsAt: 0,
      dc: null,
    };
    current = sess;

    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    sessionCover.src = app.icon || '';
    sessionCover.style.visibility = app.icon ? '' : 'hidden';
    sessionTitle.textContent = app.name;
    sessionSub.textContent = app.kind === 'web' ? 'Cloud desktop' : app.kind === 'android' ? 'Android emulator' : 'Android in the cloud';
    timerText.textContent = '00:00';
    timerEl.classList.remove('warn');
    launchPanel.hidden = false;
    launchSpinner.hidden = false;
    launchActions.hidden = true;
    streamWrap.hidden = true;
    endedPanel.hidden = true;
    launchTitle.textContent = 'Starting your cloud session...';
    launchText.textContent = app.kind === 'web' ? 'Booting the desktop app.' : app.kind === 'android' ? 'Booting Android.' : 'Preparing the Android player for ' + app.name + '.';
    launchSub.textContent = 'You do not need to enter anything.';

    let res = null;
    try {
      res = await fetch(API + '/createSession', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: app.id }),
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
          if (msg.status === 'ready') {
            finished = true;
            launchTitle.textContent = 'Ready';
            launchText.textContent = 'Opening the stream...';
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
    if (!finished && !errored) showLaunchError('Launch stopped.', 'The runner closed before the app was ready. Try again.');
  }

  // ---------- UI wiring ----------

  qInput.addEventListener('input', onSearchInput);
  qInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      qInput.value = '';
      clearQ.hidden = true;
      show('home');
    } else if (event.key === 'Enter') {
      const q = qInput.value.trim();
      if (q) {
        if (searchTimer) clearTimeout(searchTimer);
        runSearch(q);
      }
    }
  });
  clearQ.addEventListener('click', () => {
    qInput.value = '';
    clearQ.hidden = true;
    lastResults = [];
    show('home');
    qInput.focus();
  });
  homeBtn.addEventListener('click', () => {
    qInput.value = '';
    clearQ.hidden = true;
    lastResults = [];
    show('home');
  });
  refreshBtn.addEventListener('click', () => loadFeed(true));

  exitBtn.addEventListener('click', closeSession);
  backFromSession.addEventListener('click', closeSession);
  backBtn.addEventListener('click', closeSession);
  endedBackBtn.addEventListener('click', () => {
    const app = current && current.app;
    closeSession();
    if (app) openDetail(app.id, app);
  });
  retryBtn.addEventListener('click', () => {
    const app = current && current.app;
    closeSession();
    if (app) launch(app);
  });

  window.addEventListener('scroll', () => {
    topbar.classList.toggle('scrolled', window.scrollY > 2);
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

  loadFeed(false);
})();

(function () {
  'use strict';
  if (window.__ttMultibox) return;

  const STATES = { connected: 'live', connecting: 'connecting', reconnecting: 'connecting', stalled: 'connecting', netblocked: 'connecting',
    signin: 'needs-signin', trust: 'needs-trust', contended: 'down', blocked: 'down' };
  const base = () => String(window.__TT_SIGNAL_HOST || '').toLowerCase().replace(/^signal\./, '');
  const framed = () => { try { return !!window.parent && window.parent !== window; } catch (e) { return false; } };
  const tunnel = () => window.__ttTunnel || null;

  let fg = window.__TT_FG !== false;
  let bgAt = fg ? 0 : Date.now();
  let waiters = [];
  let pending = null;
  let lastSent = '';
  const st = { switches: 0, switchWarm: 0, switchCold: 0, lastSwitchMs: null, lastBgMs: null, bgLease: null };
  const PHASE_KEYS = ['resolve', 'doc', 'ice', 'gather', 'answer', 'icedc', 'verify', 'auth', 'app', 'term', 'byte'];
  const PHASE_MAX = 600000;
  let phases = null;
  function notePhase(name, ms) {
    if (PHASE_KEYS.indexOf(name) < 0 || typeof ms !== 'number' || !Number.isFinite(ms)) return false;
    const n = Math.round(ms);
    if (n < 0 || n > PHASE_MAX) return false;
    if (!phases) phases = {};
    phases[name] = n;
    try {
      const bag = window.__ttPhases || (window.__ttPhases = {});
      bag[name] = n;
    } catch (e) {}
    return true;
  }
  try {
    const bag = window.__ttPhases;
    if (bag && typeof bag === 'object' && !Array.isArray(bag)) {
      for (let i = 0; i < PHASE_KEYS.length; i++) {
        const k = PHASE_KEYS[i];
        if (bag[k] !== undefined) notePhase(k, bag[k]);
      }
    }
  } catch (e) {}

  const WAKE_MIN_MS = 1000, WAKE_JITTER_MS = 2000, WAKE_GAP_MS = 30000, LEASE_MARGIN_MS = 60000;
  const LEASE_MAX_MS = 30 * 60 * 1000;
  let leaseUntil = 0;
  let wakeT = null, lastWake = -Infinity;
  let passing = false;
  const keptPeer = () => { try { const t = tunnel(); return !!(t && t.parked && t.parked()); } catch (e) { return false; } };
  function cancelWake() { if (wakeT) { try { clearTimeout(wakeT); } catch (e) {} wakeT = null; } }
  function bgWake() {
    if (fg || wakeT || !waiters.length || keptPeer()) return false;
    const now = Date.now();
    if (!leaseUntil || now > leaseUntil - LEASE_MARGIN_MS || now - lastWake < WAKE_GAP_MS) return false;
    const ms = WAKE_MIN_MS + Math.floor(Math.random() * WAKE_JITTER_MS);
    wakeT = setTimeout(() => {
      wakeT = null;
      if (fg || !waiters.length || keptPeer()) return;
      lastWake = Date.now();
      const run = waiters; waiters = [];
      passing = true;
      try { for (const f of run) { try { f(); } catch (e) {} } } finally { passing = false; }
    }, ms);
    return true;
  }
  const onWake = () => { try { if (window.document && window.document.hidden) return; bgWake(); } catch (e) {} };
  try {
    window.addEventListener('online', onWake);
    window.addEventListener('pageshow', (e) => { if (e && e.persisted) onWake(); });
    if (window.document && window.document.addEventListener) window.document.addEventListener('visibilitychange', onWake);
  } catch (e) {}

  const COUNT_MAX = 99999;
  const okCount = (n) => Number.isSafeInteger(n) && n >= 0 && n <= COUNT_MAX;
  function readAlerts(m) {
    if (!m || typeof m !== 'object' || Array.isArray(m) || m.type !== 'alerts') return null;
    if (!okCount(m.needsYou) || !okCount(m.working)) return null;
    if (!Object.prototype.hasOwnProperty.call(m, 'total')) return { needsYou: m.needsYou, working: m.working };
    if (!okCount(m.total)) return null;
    return { needsYou: m.needsYou, working: m.working, total: m.total };
  }
  const copyAlerts = (a) => (a.total === undefined ? { needsYou: a.needsYou, working: a.working } : { needsYou: a.needsYou, working: a.working, total: a.total });
  let counts = null;
  const hear = [];
  const subbed = typeof WeakSet === 'function' ? new WeakSet() : null;
  function ctrlReady(ctrl) {
    if (!ctrl || typeof ctrl.send !== 'function' || !subbed || subbed.has(ctrl)) return false;
    subbed.add(ctrl);
    try { ctrl.send(JSON.stringify({ type: 'sub', topic: 'alerts' })); } catch (e) { return false; }
    try { ctrl.send(JSON.stringify({ type: 'sub', topic: 'events' })); } catch (e) {}
    return true;
  }
  function alerts(m) {
    const a = readAlerts(m);
    if (!a) return false;
    if (counts && counts.needsYou === a.needsYou && counts.working === a.working && counts.total === a.total) return true;
    counts = a;
    if (framed() && base()) {
      try { window.parent.postMessage({ type: 'tt-alerts', ...copyAlerts(a) }, 'https://sh.' + base()); } catch (e) {}
    }
    for (const f of hear.slice()) { try { f(copyAlerts(a)); } catch (e) {} }
    return true;
  }
  const PATH_MAX = 4096, SESSION_MAX = 200;
  function readBoxEvent(m) {
    if (!m || typeof m !== 'object' || Array.isArray(m) || m.type !== 'box-event') return null;
    if (m.what === 'event') return { what: 'event' };
    if (m.what === 'chat') {
      if (m.kind === 'message') {
        if (!(m.from > 0 && Number.isSafeInteger(m.from)) || typeof m.id !== 'string' || !/^[0-9A-Za-z]{1,64}$/.test(m.id)) return null;
        return { what: 'chat', kind: 'message', from: m.from, id: m.id };
      }
      return m.kind === 'presence' || m.kind === 'delivered' || m.kind === 'switch' ? { what: 'chat', kind: m.kind } : null;
    }
    if (m.what !== 'openfiles') return partEvent(m);
    if (typeof m.path !== 'string' || m.path.charAt(0) !== '/' || m.path.length > PATH_MAX || m.path.indexOf('\0') >= 0) return null;
    const session = typeof m.session === 'string' && m.session.length <= SESSION_MAX ? m.session : '';
    return { what: 'openfiles', path: m.path, session: session };
  }
  const PART_RESERVED = ['event', 'openfiles', 'chat', 'part-event'];
  function partEvent(m) {
    if (typeof m.what !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(m.what) || PART_RESERVED.indexOf(m.what) >= 0) return null;
    const keys = Object.keys(m).filter((k) => k !== 'type' && k !== 'what');
    if (keys.length > 24) return null;
    const f = {};
    for (const k of keys) {
      const v = m[k];
      if (!/^[a-z][A-Za-z0-9_]{0,31}$/.test(k)) return null;
      if (!(v === null || typeof v === 'boolean' || (typeof v === 'number' && isFinite(v)) || (typeof v === 'string' && v.length <= 128))) return null;
      f[k] = v;
    }
    return { what: m.what, part: f };
  }
  const evHear = [];
  function boxEvent(m) {
    const ev = readBoxEvent(m);
    if (!ev) return false;
    for (const f of evHear.slice()) { try { f(Object.assign({}, ev)); } catch (e) {} }
    return true;
  }
  function listenEvents(f) {
    if (typeof f !== 'function') return () => {};
    evHear.push(f);
    return () => { const i = evHear.indexOf(f); if (i >= 0) evHear.splice(i, 1); };
  }
  function listenAlerts(f) {
    if (typeof f !== 'function') return () => {};
    hear.push(f);
    if (counts) { try { f(copyAlerts(counts)); } catch (e) {} }
    return () => { const i = hear.indexOf(f); if (i >= 0) hear.splice(i, 1); };
  }

  let lastTitle = null;
  function title(name) {
    const n = typeof name === 'string' ? name.slice(0, 256) : '';
    if (!framed() || !base() || n === lastTitle) return false;
    lastTitle = n;
    try { window.parent.postMessage({ type: 'tt-title', name: n }, 'https://sh.' + base()); } catch (e) { lastTitle = null; return false; }
    return true;
  }
  function followTitle(store, model, myWs) {
    if (!store || typeof store.onData !== 'function' || !model) return () => {};
    return store.onData((d) => {
      let w = null;
      try { w = model.currentWin(model.buildTree(d, { myWs: typeof myWs === 'function' ? myWs() : '' })); } catch (e) {}
      title(w ? (w.name || (w.session + ':' + w.index)) : '');
    });
  }

  function tell(state) {
    if (!framed() || !base() || state === lastSent) return false;
    lastSent = state;
    try { window.parent.postMessage({ type: 'tt-state', state: state }, 'https://sh.' + base()); } catch (e) { return false; }
    return true;
  }

  const signedIn = () => { try { const f = window.__ttHoldsSignIn; return typeof f !== 'function' || f() !== false; } catch (e) { return true; } };
  let authDown = false;
  function backLive() {
    authDown = !signedIn();
    return tell(authDown ? 'needs-signin' : keptPeer() ? 'live' : 'down');
  }
  function recheck() {
    if (fg) return;
    if (lastSent === 'live' || (lastSent === 'needs-signin' && authDown)) backLive();
  }
  try { window.addEventListener('storage', () => { try { recheck(); } catch (e) {} }); } catch (e) {}
  try { if (window.document && window.document.addEventListener) window.document.addEventListener('visibilitychange', () => { try { recheck(); } catch (e) {} }); } catch (e) {}

  function toBack() {
    if (!fg) return;
    fg = false; bgAt = Date.now(); leaseUntil = 0;
    const t = tunnel();
    try { if (t && t.background) t.background(); } catch (e) {}
    try { recheck(); } catch (e) {}
  }
  function toFront(at) {
    if (fg) return;
    const now = Date.now();
    fg = true; leaseUntil = 0; cancelWake();
    const t0 = (typeof at === 'number' && Number.isFinite(at) && Math.abs(now - at) < 60000) ? at : now;
    let kept = false;
    try { const t = tunnel(); kept = !!(t && t.parked && t.parked()); } catch (e) {}
    pending = { at: t0, bgMs: bgAt ? now - bgAt : null, kind: kept ? null : 'cold' };
    bgAt = 0;
    const run = waiters; waiters = [];
    for (const f of run) { try { f(); } catch (e) {} }
  }
  function apply(d) { if (d && d.fg === true) toFront(d.at); else if (d && d.fg === false) toBack(); }

  window.addEventListener('tt-fg', (e) => { try { apply(e && e.detail); } catch (er) {} });

  let watching = false;
  function watch() {
    if (watching) return true;
    const c = window.__termtetherConn;
    if (!c || typeof c.subscribe !== 'function') return false;
    watching = true;
    c.subscribe((s) => {
      const phase = s && s.phase;
      if (phase === 'connected' && !fg) { try { const t = tunnel(); if (t && t.background) t.background(); } catch (e) {} backLive(); return; }
      const w = STATES[phase];
      if (!w || (!fg && w !== 'needs-signin' && w !== 'needs-trust')) return;
      authDown = false;
      tell(w);
    });
    return true;
  }
  if (!watch()) {
    try { setTimeout(watch, 0); } catch (e) {}
    try { window.addEventListener('tt-conn-ready', () => { try { watch(); } catch (e) {} }); } catch (e) {}
  }

  window.__ttMultibox = {
    isBg: () => !fg,
    held: () => !fg && !passing,
    onFg: (f) => { if (typeof f !== 'function') return; if (fg) { try { f(); } catch (e) {} return; } waiters.push(f); },
    lease: (ok, ms) => {
      st.bgLease = ok ? 'ok' : 'denied';
      if (ok && !fg && !leaseUntil && typeof ms === 'number' && Number.isFinite(ms) && ms > 0) leaseUntil = Date.now() + Math.min(ms, LEASE_MAX_MS);
    },
    resumed: (kind) => { if (pending && !pending.kind && (kind === 'warm' || kind === 'cold')) pending.kind = kind; },
    parkedLost: () => { tell('down'); bgWake(); },
    firstByte: () => {
      if (!pending || !fg) return null;
      const p = pending; pending = null;
      const ms = Math.max(0, Math.round(Date.now() - p.at));
      st.switches++;
      if (p.kind === 'warm') st.switchWarm++; else st.switchCold++;
      st.lastSwitchMs = ms; st.lastBgMs = p.bgMs;
      tell('live');
      return ms;
    },
    stats: () => {
      const out = (st.switches || st.bgLease) ? Object.assign({}, st) : {};
      if (phases) out.phases = Object.assign({}, phases);
      return (st.switches || st.bgLease || phases) ? out : {};
    },
    notePhase: notePhase,
    ctrlReady: ctrlReady,
    alerts: alerts,
    listenAlerts: listenAlerts,
    boxEvent: boxEvent,
    listenEvents: listenEvents,
    signedOut: () => {
      if (!framed() || !base()) return false;
      try { window.parent.postMessage({ type: 'tt-signout' }, 'https://sh.' + base()); } catch (e) { return false; }
      return true;
    },
    tell: tell,
    title: title,
    followTitle: followTitle,
  };
})();

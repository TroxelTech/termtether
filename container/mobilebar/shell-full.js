(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const S = window.__ttShell = window.__ttShell || {};
  if (S.mountFull) return;
  const D = () => window.__ttShellDom, VIEWS = () => window.__ttShellViews || {};
  const KEY = 'termtetherUi', TERM = 'terminal', NAME_RE = /^[a-z][a-z0-9-]{0,39}$/, WANT_MS = 60000;
  const lsGet = () => { try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; } };
  const lsSet = (v) => { try { localStorage.setItem(KEY, v); } catch (e) {} };
  const FULL_CSS = `
#ttfull{position:fixed;left:0;right:0;top:0;height:100%;z-index:2147483001;display:flex;flex-direction:column;background:var(--ttside);box-sizing:border-box}
#ttfull[hidden]{display:none}
html.tt-desk #ttfull{left:var(--tt-left,44px);bottom:24px;height:auto!important}
#ttfull .ttsideh{height:40px;display:flex;align-items:center;gap:2px;padding:0 6px 0 14px;font:600 11px system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:var(--ttmute);flex:none}
#ttfull .ttsideh .ttt{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ttfull .ttsideacts{display:flex;gap:2px}
#ttfull .ttsideb{display:flex;flex-direction:column;flex:1;min-height:0}
html.tt-full.tt-full.tt-full #termtetherbar .c7ess{display:none!important}
html.tt-desk.tt-full.tt-full.tt-full #termtetherbar{display:none!important}
html.tt-full:not(.tt-desk) #termtetherbar.collapsed{transform:translateY(calc(100% - var(--c7griph) - env(safe-area-inset-bottom,0px)))}
html.tt-full:not(.tt-desk) #termtetherbar.collapsed .c7row{visibility:hidden}
html.tt-full #termtetherbar.collapsed.c7locked .c7grip::after{background:var(--ttwarn)}
`;

  function fromUrl(search) {
    try {
      const p = new URLSearchParams(search || '');
      const name = p.get('view') || '';
      if (!NAME_RE.test(name) || name === TERM) return null;
      const vp = p.get('vp');
      return { name, param: vp == null ? null : vp.slice(0, 500) };
    } catch (e) { return null; }
  }
  function stripUrl() {
    try {
      const L = window.location, p = new URLSearchParams(L.search);
      p.delete('view'); p.delete('vp');
      const q = p.toString();
      window.history.replaceState(window.history.state, '', L.pathname + (q ? '?' + q : '') + (L.hash || ''));
    } catch (e) {}
  }

  const SETTLE_MS = 3000, RENEW_MS = 2 * 60 * 1000;
  function fullLease(ui, up) {
    let t = null, iv = null;
    const stop = () => { clearTimeout(t); clearInterval(iv); t = iv = null; };
    const ask = () => { if (up()) { try { ui.ask(); } catch (e) {} } };
    try { ui.onLease((ok) => { if (!up()) return; try { if (ok) ui.park(); else ui.unpark(); } catch (e) {} }); } catch (e) {}
    return {
      arm() { stop(); if (!up()) return; t = setTimeout(() => { t = null; ask(); iv = setInterval(ask, RENEW_MS); }, SETTLE_MS); },
      pause: stop,
      drop() { stop(); let was = false; try { was = !!(ui.parked && ui.parked()); ui.unpark(); } catch (e) {} return was; },
    };
  }

  function mountFull(api, store) {
    const { h, clear } = D();
    if (!document.getElementById('ttfullcss')) {
      const st = document.createElement('style'); st.id = 'ttfullcss'; st.textContent = FULL_CSS; document.head.appendChild(st);
    }
    const root = document.documentElement, barEl = () => document.getElementById('termtetherbar');
    const owner = () => !!(api.isOwner && api.isOwner());
    let offered = [], on = '', layer = null, title = null, acts = null, body = null, m = null, mName = '';
    const search = (window.location && window.location.search) || '';
    const link = fromUrl(search);
    if (/[?&](view|vp)=/.test(search)) stripUrl();
    let want = link ? Object.assign({ link: true }, link) : (lsGet() && lsGet() !== TERM ? { name: lsGet(), param: null } : null);
    const dropKept = () => { if (want && !want.link) want = null; if (kept) { kept = ''; ssWin(''); } };
    const wantBy = Date.now() + WANT_MS;
    const subs = [];
    const tell = () => subs.slice().forEach((f) => { try { f(on); } catch (e) {} });
    const term = () => document.getElementById('terminal-container');
    const BACK_MS = 8000;
    let holds = 0, backAt = 0, from = null, kb = false;
    const helper = () => document.querySelector('.xterm-helper-textarea');
    const lock = () => {
      const t = term();
      if (!t) return;
      if (!on && !holds) { t.removeAttribute('inert'); return; }
      t.setAttribute('inert', ''); try { if (t.contains(document.activeElement)) document.activeElement.blur(); } catch (e) {}
    };
    const refocus = () => { if (api.refocus) { try { api.refocus(); } catch (e) {} } };
    function hold() {
      if (!on && !holds && !(backAt && Date.now() - backAt < BACK_MS)) return null;
      from = document.activeElement;
      const ta = helper();
      if (ta && ta === from && ta.__termtetherKbOn) kb = true;
      holds++; lock();
      let held = true;
      return () => {
        if (!held) return;
        held = false; holds--; lock();
        if (holds) return;
        const a = document.activeElement, t = kb && helper();
        kb = false;
        const same = a === from || !!(from && !from.isConnected && a && a.dataset && from.dataset && from.dataset.key && a.dataset.key === from.dataset.key);
        if (on || (a && a !== document.body && (!same || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable))) return;
        if (t) { t.__termtetherKbOn = true; t.setAttribute('inputmode', 'text'); }
        refocus();
        if (t && document.activeElement !== t) { t.__termtetherKbOn = false; t.setAttribute('inputmode', 'none'); }
      };
    }
    let lease = null, phase = '';
    const inBack = () => { try { const m = window.__ttMultibox; return !!(m && m.isBg && m.isBg()); } catch (e) { return false; } };
    const shown = () => !!on && !document.hidden && !inBack();
    const getLease = () => {
      if (lease) return lease;
      const ui = window.__ttUiTerm;
      if (!ui || typeof ui.ask !== 'function') return null;
      lease = fullLease(ui, shown);
      const conn = window.__termtetherConn;
      if (conn && typeof conn.subscribe === 'function') {
        try { conn.subscribe((x) => { const p = (x && x.phase) || ''; if (p === 'connected' && phase !== p && on) lease.arm(); phase = p; }); } catch (e) {}
      }
      document.addEventListener('visibilitychange', () => { if (document.hidden) lease.pause(); else if (on) lease.arm(); });
      window.addEventListener('tt-fg', (e) => { const d = e && e.detail; if (d && d.fg === true && on) setTimeout(() => { if (on) lease.arm(); }, 0); });
      return lease;
    };

    let raf = 0, watched = null;
    const place = () => {
      raf = 0;
      if (!layer || !on) return;
      if (root.classList.contains('tt-desk')) { layer.style.height = ''; return; }
      const bar = barEl();
      if (bar && bar !== watched) {
        watched = bar;
        bar.addEventListener('transitionend', soon);
        if (window.ResizeObserver) new window.ResizeObserver(soon).observe(bar);
      }
      const r = bar && bar.getBoundingClientRect ? bar.getBoundingClientRect() : null;
      const ih = window.innerHeight || 0;
      const edge = r && r.height && r.top > 0 && r.top <= ih ? r.top : ih;
      layer.style.height = Math.max(0, Math.round(edge)) + 'px';
    };
    const soon = () => { if (!raf) raf = (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : setTimeout)(place); };
    const listen = (add) => {
      const f = add ? 'addEventListener' : 'removeEventListener', vv = window.visualViewport;
      window[f]('resize', soon); window[f]('tt-kb', soon);
      if (vv) { vv[f]('resize', soon); vv[f]('scroll', soon); }
      if (add) soon();
    };

    function ensure() {
      if (layer) return;
      title = h('span', { class: 'ttt' });
      acts = h('span', { class: 'ttsideacts' });
      body = h('div', { class: 'ttsideb' });
      layer = h('div', { class: 'ttui', attrs: { id: 'ttfull', role: 'main', hidden: '' } }, h('div', { class: 'ttsideh' }, title, acts), body);
      document.body.insertBefore(layer, barEl());
    }
    function unmount() {
      try { if (m && m.unmount) m.unmount(); } catch (e) {}
      m = null; mName = '';
      if (layer) { clear(body); clear(acts); title.textContent = ''; }
    }
    const WIN = 'ttFullWin';
    const ssWin = (v) => { try { const s = window.sessionStorage; if (v) s.setItem(WIN, v); else if (v === '') s.removeItem(WIN); else return s.getItem(WIN) || ''; } catch (e) {} return ''; };
    let behind = '', seq = 0, kept = ssWin();
    const tellView = (t, own) => { try { m.follow(t, own); } catch (e) {} };
    function follow(target) {
      if (!on || !m || typeof m.follow !== 'function' || !target) return false;
      dropKept(); seq++; behind = target; ssWin(target);
      if (store && store.pin) store.pin(target);
      tellView(target);
      return true;
    }
    const here = () => { try { const Mo = window.__ttShellModel; return Mo.currentWin(Mo.buildTree(store.data(), { myWs: api.myWs() })).key; } catch (e) { return ''; } };
    function followHere() {
      if (!m || typeof m.follow !== 'function' || !store || !store.onData) return;
      const was = kept;
      kept = '';
      if (was && follow(was)) return;
      const my = ++seq, k = store.wanted && store.wanted() ? here() : '';
      tellView(k, true);
      if (k) return;
      const end = store.onData(() => { const t = my === seq && here(); if (my !== seq || t) end(); if (t) tellView(t, true); });
      store.reload();
    }
    const isOffered = (name) => offered.some((v) => v.name === name);

    function show(name, o) {
      o = o || {};
      name = String(name);
      const V = VIEWS()[name];
      if (!owner() || !V || typeof V.mount !== 'function' || !isOffered(name)) return false;
      ensure();
      if (mName !== name) {
        unmount();
        const ctx = { api, mode: 'full', param: o.param == null ? null : o.param, done: () => hide({ focus: true }) };
        try { m = V.mount({ body, acts, setTitle: (t) => { title.textContent = t; } }, ctx); mName = name; } catch (e) { unmount(); return false; }
      } else if (o.param != null && m && typeof m.open === 'function') {
        try { m.open(o.param); } catch (e) {}
      }
      const was = on;
      if (!on) listen(true);
      on = name;
      layer.removeAttribute('hidden');
      root.classList.add('tt-full');
      lock();
      if (!o.keep) lsSet(name);
      place();
      if (!was) { const L = getLease(); if (L) L.arm(); followHere(); }
      tell();
      return true;
    }
    function hide(o) {
      if (!on) return;
      o = o || {};
      on = '';
      listen(false);
      if (layer) layer.setAttribute('hidden', '');
      root.classList.remove('tt-full');
      lock();
      if (lease && lease.drop()) backAt = Date.now();
      seq++;
      if (store && store.pin) store.pin('');
      const t = behind;
      behind = ''; ssWin('');
      if (t && api.switchWin) api.switchWin(t, t.slice(0, t.lastIndexOf(':')), null, m && m.pane ? m.pane() : null);
      if (!o.keep) lsSet(TERM);
      if (o.focus && !holds) refocus();
      tell();
    }
    const toggle = (name) => (on === name ? (hide({ focus: true }), true) : show(name));

    let saidAt = 0;
    window.__ttTermHidden = (quiet) => {
      if (!on && !holds) return false;
      if (quiet === true) return true;
      const now = Date.now();
      if (now - saidAt > 4000 && api.toast) { saidAt = now; try { api.toast(on ? 'Not typed: the terminal is hidden. Tap Terminal to type there.' : 'Not typed: still switching windows.'); } catch (e) {} }
      return true;
    };
    if (store && typeof store.switched === 'function') {
      const sw = store.switched;
      store.switched = function (target, o) {
        if (!(o && o.link)) { dropKept(); behind = ''; ssWin(''); hide({ focus: true }); }
        const r = sw.apply(this, arguments);
        if (o && o.link && target && !follow(target)) { kept = ''; ssWin(''); }
        return r;
      };
    }
    const inTerm = (e) => {
      const t = e && e.target, c = term(), bar = barEl();
      return !!(t && ((c && c.contains(t)) || (bar && bar.contains(t))));
    };
    ['keydown', 'pointerdown'].forEach((k) => document.addEventListener(k, (e) => { if (inTerm(e)) dropKept(); }, true));

    if (typeof api.onPartViews === 'function') api.onPartViews((list) => {
      offered = list.filter((v) => v && v.full);
      if (mName && !isOffered(mName)) { if (on === mName) hide(); unmount(); }
      if (want && Date.now() > wantBy) want = null;
      if (want && isOffered(want.name)) { const w = want; want = null; show(w.name, { param: w.param, keep: !link }); }
      tell();
    });
    if (typeof api.onRole === 'function') api.onRole(() => { if (on && !owner()) hide({ keep: true }); });
    try {
      new MutationObserver(() => {
        const sh = document.getElementById('termtethersheet');
        if (sh || document.getElementById('termtethercompose')) dropKept();
        if (!on) return;
        if (document.getElementById('termtethercompose') || (sh && sh.dataset && sh.dataset.pane)) hide();
      }).observe(document.body, { childList: true });
    } catch (e) {}

    const back = () => {
      if (!on || !m || typeof m.back !== 'function') return false;
      try { return m.back() === true; } catch (e) { return false; }
    };
    const handle = {
      show, hide, toggle, back, hold, follow,
      on: () => on,
      offered: () => offered.slice(),
      subscribe(f) { if (typeof f !== 'function') return () => {}; subs.push(f); try { f(on); } catch (e) {} return () => { const i = subs.indexOf(f); if (i >= 0) subs.splice(i, 1); }; },
    };
    S.full = handle;
    return handle;
  }

  S.mountFull = mountFull;
  S.fullLease = fullLease;
  S.fullFromUrl = fromUrl;
})();

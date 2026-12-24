(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttOriginRekey) return;

  const MIN_GAP_MS = 30 * 1000;
  const FETCH_MS = 6000;
  const GO_MS = 1500;
  const HASH_RE = /^[0-9a-f]{32}$/;
  const HANDLE_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
  const BASE_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
  const LOOP_MAX = 2, LOOP_MS = 60 * 1000, LOOP_KEY = 'tt-rekey-loop';

  function ownHash(hostname, base) {
    const host = String(hostname || '').toLowerCase(), b = String(base || '').toLowerCase();
    if (!BASE_RE.test(b) || !host.endsWith('.' + b)) return '';
    const m = /^sec-([0-9a-f]{32})$/.exec(host.slice(0, -(b.length + 1)));
    return m ? m[1] : '';
  }
  function lookupUrl(base, handle) {
    const b = String(base || '').toLowerCase(), h = String(handle || '').toLowerCase();
    return BASE_RE.test(b) && HANDLE_RE.test(h) ? 'https://auth.' + b + '/__origin-hash?h=' + encodeURIComponent(h) : '';
  }
  function verdict(own, status, body) {
    if (!HASH_RE.test(own) || status !== 200 || !body || typeof body !== 'object') return '';
    const h = typeof body.originHash === 'string' ? body.originHash : '';
    if (!HASH_RE.test(h)) return '';
    return h === own ? 'same' : 'rotated';
  }
  function plan(st, now, force) {
    if (st.rotated || st.inflight) return 'skip';
    if (force) return 'ask';
    return (st.at && now >= st.at && now - st.at < MIN_GAP_MS) ? 'skip' : 'ask';
  }
  function loopStep(rec, now) {
    const live = !!rec && typeof rec.n === 'number' && rec.n > 0 && rec.at <= now && now - rec.at < LOOP_MS;
    if (live && rec.n >= LOOP_MAX) return { go: false };
    return { go: true, rec: live ? { n: rec.n + 1, at: rec.at } : { n: 1, at: now } };
  }

  const base = () => String(window.__TT_SIGNAL_HOST || '').toLowerCase().replace(/^wss?:\/\//, '').replace(/^https?:\/\//, '').replace(/\/+$/, '').replace(/^signal\./, '');
  const handle = () => { try { const k = window.__ttKeys; return String((k && typeof k.handle === 'function' && k.handle()) || '').toLowerCase(); } catch (e) { return ''; } };
  const framed = () => { try { return !!window.parent && window.parent !== window; } catch (e) { return false; } };
  const later = (f, ms) => { try { return setTimeout(f, ms); } catch (e) { return null; } };
  const st = { at: 0, inflight: null, rotated: false, why: '' };

  async function ask(deps) {
    const own = ownHash(window.location && window.location.hostname, base());
    const url = lookupUrl(base(), handle());
    if (!own || !url) return '';
    const f = (deps && deps.fetch) || window.fetch;
    try {
      const opts = { method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' };
      try { if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) opts.signal = AbortSignal.timeout(FETCH_MS); } catch (e) {}
      const r = await f(url, opts);
      if (!r) return '';
      let body = null;
      if (r.status === 200) { try { body = await r.json(); } catch (e) {} }
      return verdict(own, r.status, body);
    } catch (e) { return ''; }
  }

  const shUrl = () => 'https://sh.' + base() + '/' + encodeURIComponent(handle());
  function go() {
    if (framed()) {
      try { window.parent.postMessage({ type: 'tt-signout' }, 'https://sh.' + base()); } catch (e) {}
      return;
    }
    try { window.location.replace(shUrl()); } catch (e) {}
  }
  function goWhenFront() {
    if (window.__TT_FG !== false) { later(go, GO_MS); return; }
    const on = (e) => {
      const d = e && e.detail;
      if (!(d && d.fg === true)) return;
      try { window.removeEventListener('tt-fg', on); } catch (er) {}
      later(go, GO_MS);
    };
    try { window.addEventListener('tt-fg', on); } catch (e) {}
  }
  function mayReload(now) {
    let raw, rec = null;
    try { raw = window.sessionStorage.getItem(LOOP_KEY); } catch (e) { return false; }
    try { rec = JSON.parse(raw); } catch (e) {}
    const s = loopStep(rec, now);
    if (!s.go) return false;
    try { window.sessionStorage.setItem(LOOP_KEY, JSON.stringify(s.rec)); return true; } catch (e) { return false; }
  }
  const loopReset = () => { try { window.sessionStorage.removeItem(LOOP_KEY); } catch (e) {} };
  function banner(auto) {
    const d = window.document;
    if (!d || !d.body || d.getElementById('tt-rekeyed')) return;
    const b = d.createElement('div');
    b.id = 'tt-rekeyed';
    b.setAttribute('role', 'alert');
    b.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:2147483647;padding:12px 16px;background:#5c1d1d;color:#fff;font:14px/1.4 system-ui,sans-serif;text-align:center';
    b.textContent = 'This box was re-keyed (a device was revoked), so this page\'s sign-in no longer works. ' +
      (auto ? 'Reloading to sign in again… ' : 'Stopped reloading to avoid a loop. ');
    const a = d.createElement('a');
    a.href = shUrl();
    a.textContent = auto ? 'Reload now' : 'Reload / Sign in again';
    a.style.cssText = 'color:#a8c7fa;font-weight:700';
    a.addEventListener('click', (ev) => {
      try { ev.preventDefault(); } catch (e) {}
      go();
      if (framed()) later(() => { try { window.top.location.href = shUrl(); } catch (e) {} }, 800);
    });
    b.appendChild(a);
    d.body.appendChild(b);
  }
  function rekeyed(now) {
    if (st.rotated) return;
    st.rotated = true;
    const auto = mayReload(now);
    try { console.log('[termtether] this box\'s origin was rotated (' + st.why + ')' + (auto ? '' : ', loop guard: no auto-reload')); } catch (e) {}
    try { window.__ttDiag = Object.assign(window.__ttDiag || {}, { rekeyed: st.why, rekeyAuto: auto }); } catch (e) {}
    try { banner(auto); } catch (e) {}
    if (auto) goWhenFront();
  }

  async function check(why, force, deps) {
    const now = ((deps && deps.now) || Date.now)();
    if (st.inflight) return st.inflight;
    if (plan(st, now, !!force) === 'skip') return st.rotated;
    st.at = now;
    st.why = String(why || '');
    st.inflight = ask(deps).then((v) => { if (v === 'rotated') rekeyed(now); return v === 'rotated'; }, () => false);
    try { return await st.inflight; } finally { st.inflight = null; }
  }

  let watching = false;
  function watch() {
    if (watching) return true;
    const c = window.__termtetherConn;
    if (!c || typeof c.subscribe !== 'function') return false;
    watching = true;
    c.subscribe((s) => {
      if (s && s.phase === 'connected') loopReset();
      else if (s && s.phase === 'signin') check('signin', false);
    });
    return true;
  }
  if (!watch()) {
    later(watch, 0);
    try { window.addEventListener('tt-conn-ready', () => { try { watch(); } catch (e) {} }); } catch (e) {}
  }

  window.__ttOriginRekey = { check };
  window.__ttOriginRekeyCore = { ownHash, lookupUrl, verdict, plan, loopStep, MIN_GAP_MS, GO_MS, LOOP_MAX, LOOP_MS };
})();

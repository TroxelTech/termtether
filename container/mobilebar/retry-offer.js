(function () {
  'use strict';
  const MAX = 4096;
  const QUIET_MS = 400;
  const SETTLE_MAX_MS = 2000;
  const KEEP_MS = 60000;
  const SHOW_MS = 10000;
  const CHECK_MS = 250;

  const dec = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const REPORTS = /\x1b\[<\d*;\d*;\d*[Mm]|\x1b\[M[\s\S]{3}|\x1b\[\d+;\d+;\d+M|\x1b\[[IO]|\x1b\[[?>=][\d;]*c|\x1b\[\??\d+(?:;\d+)*[Rn]|\x1b\[[?]?[\d;]*\$y|\x1b\[\d+(?:;\d+)*t|\x1b\[\?[\d;]*u|\x1b[\]P_^][\s\S]*?(?:\x07|\x1b\\)/g;
  const KEY_SHAPED = /\x1b\[1;(?:[2-9]|1[0-6])R/;
  const KEYS = /^\x1b(?:\[[A-DHF]|O[A-DHFP-S]|\[(?:[1-6]|1[5789]|2[0134])~|[ -NQ-Z`-~])$/;
  const PASTE_ON = '\x1b[200~', PASTE_OFF = '\x1b[201~';
  const REPORT = 'report', UNKNOWN = 'unknown';
  function classify(frame) {
    const s = inputText(frame);
    if (s === null || s === '') return null;
    if (s === undefined) return UNKNOWN;
    if (s.indexOf('\x1b') < 0) return { t: s, plain: true };
    if (KEYS.test(s)) return { t: s };
    if (s.startsWith(PASTE_ON) && s.indexOf(PASTE_ON, 1) < 0 && s.indexOf(PASTE_OFF) === s.length - PASTE_OFF.length) return { t: s };
    if (!s.replace(REPORTS, '') && !KEY_SHAPED.test(s)) return REPORT;
    return UNKNOWN;
  }
  function inputText(frame) {
    if (typeof frame === 'string') return frame.charCodeAt(0) === 0x30 ? frame.slice(1) : null;
    const u8 = frame instanceof ArrayBuffer ? new Uint8Array(frame) : (ArrayBuffer.isView(frame) ? new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength) : null);
    if (!u8 || !u8.length || u8[0] !== 0x30) return null;
    try { return dec.decode(u8.subarray(1)); } catch (e) { return undefined; }
  }

  function create(env) {
    let text = null;
    let over = false;
    let dirty = false;
    let shown = false;
    let born = 0, mborn = 0, life = 0;
    let first = null, quiet = null, keep = null, showT = null, check = null, gen = 0;
    const clear = (t) => { try { if (t) env.clearTimeout(t); } catch (e) {} };
    const unsettle = () => { clear(quiet); quiet = null; first = null; gen++; };
    function forget() {
      text = null; over = false; unsettle();
      clear(keep); keep = null; clear(showT); showT = null; clear(check); check = null;
      if (shown) { shown = false; try { env.hide(); } catch (e) {} }
    }
    const age = (ms) => { life = 0; born = env.now(); mborn = env.mono(); life = ms; };
    const fresh = () => { try { const w = env.now() - born; return w >= 0 && w < life && env.mono() - mborn < life; } catch (e) { return false; } };
    const ok = () => { try { return !!(fresh() && env.live() && env.inView()); } catch (e) { return false; } };
    function lapse() { if (shown && !ok()) forget(); }
    function tick() { check = null; lapse(); if (shown) check = env.setTimeout(tick, CHECK_MS); }
    function see(frame) {
      let c = classify(frame);
      if (c && c.plain && dirty) c = UNKNOWN;
      if (c) dirty = c === UNKNOWN;
      return c;
    }
    function drop(frame) {
      const c = see(frame);
      if (!c || c === REPORT) return;
      if (shown || !fresh()) forget();
      unsettle();
      if (!over) {
        if (c === UNKNOWN || (text || '').length + c.t.length > MAX) { text = null; over = true; }
        else text = (text || '') + c.t;
      }
      age(KEEP_MS);
      clear(keep); keep = env.setTimeout(forget, KEEP_MS);
    }
    function sent(frame) {
      const c = see(frame);
      if (c && c !== REPORT && (text !== null || over)) forget();
    }
    function settle() {
      quiet = null;
      if (text === null || shown) return;
      if (!ok()) { unsettle(); return; }
      const g = gen;
      env.painted(() => {
        if (g !== gen || text === null || shown || !ok()) return;
        shown = true;
        clear(keep); keep = null;
        age(SHOW_MS);
        showT = env.setTimeout(forget, SHOW_MS);
        check = env.setTimeout(tick, CHECK_MS);
        try { env.show(); } catch (e) {}
      });
    }
    function output() {
      if (text === null || shown || !env.live()) return;
      gen++;
      const at = env.now();
      if (first === null) first = at;
      clear(quiet);
      quiet = env.setTimeout(settle, Math.max(0, Math.min(QUIET_MS, first + SETTLE_MAX_MS - at)));
    }
    function confirmed() { output(); }
    function retry() {
      if (!shown || text === null) return false;
      if (!ok()) { forget(); return false; }
      const t = text;
      forget();
      try { return env.send('0' + t) !== false; } catch (e) { return false; }
    }
    return { drop, sent, output, confirmed, retry, lapse, dismiss: forget, state: () => ({ text, over, shown }), MAX, QUIET_MS, SETTLE_MAX_MS, KEEP_MS, SHOW_MS, CHECK_MS };
  }

  if (typeof window === 'undefined') return;

  const sock = () => window.__termtetherSock;
  const live = () => {
    const s = sock();
    if (!s || s._wakeHold || s._wakeDoubt) return false;
    return typeof s.ttSendable === 'function' ? !!s.ttSendable() : s.readyState === 1;
  };
  const inView = () => {
    try { if (document.visibilityState !== 'visible') return false; } catch (e) { return false; }
    try { const m = window.__ttMultibox; if (m && typeof m.isBg === 'function' && m.isBg()) return false; } catch (e) {}
    try { if (window.__ttTermHidden && window.__ttTermHidden(true)) return false; } catch (e) {}
    return true;
  };
  const raf = (cb) => { try { requestAnimationFrame(cb); } catch (e) { setTimeout(cb, 16); } };
  const painted = (cb) => {
    const then = () => raf(() => raf(cb));
    try { const xt = window.term; if (xt && typeof xt.write === 'function') { xt.write('', then); return; } } catch (e) {}
    then();
  };
  let el = null;
  let R = null;
  const show = () => {
    if (!el) {
      el = document.createElement('div');
      el.id = 'ttretry';
      el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:2147483647;display:flex;gap:8px;align-items:center;padding:6px 8px 6px 14px;border-radius:18px;font:14px system-ui,sans-serif;background:var(--ttpri,#333);color:var(--ttonpri,#fff);box-shadow:0 2px 8px rgba(0,0,0,.35)';
      const b = (label, fn, aria) => {
        const x = document.createElement('button');
        x.type = 'button'; x.textContent = label;
        if (aria) x.setAttribute('aria-label', aria);
        x.style.cssText = 'font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:14px;padding:4px 12px;cursor:pointer';
        x.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
        return x;
      };
      const m = document.createElement('span');
      m.textContent = 'Not sent.';
      el.append(m, b('Retry', () => R.retry()), b('✕', () => R.dismiss(), 'Dismiss'));
    }
    if (!el.isConnected) document.body.appendChild(el);
  };
  const hide = () => { try { if (el) el.remove(); } catch (e) {} };
  R = create({
    now: () => Date.now(), mono: () => performance.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t),
    live, inView, painted, show, hide,
    send: (frame) => { const s = sock(); return s ? s.send(new TextEncoder().encode(frame)) : false; },
  });
  R.create = create;
  R.classify = classify;
  try { document.addEventListener('visibilitychange', () => R.lapse()); } catch (e) {}
  try { window.addEventListener('pageshow', (e) => { if (e.persisted) R.dismiss(); }); } catch (e) {}
  try { document.addEventListener('resume', () => R.dismiss()); } catch (e) {}
  window.__ttRetry = R;
})();

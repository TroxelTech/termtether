(function () {
  'use strict';
  const G = typeof globalThis !== 'undefined' ? globalThis : window;
  if (!G || G.__ttChatPresence) return;

  const AWAY_MS = 10 * 60_000;
  const REFRESH_MS = 5 * 60_000;
  const INPUTS = ['keydown', 'pointerdown', 'touchstart'];

  function sessionId(rand) {
    const bytes = rand(new Uint8Array(12));
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'[bytes[i] & 63];
    return s;
  }

  function create(deps) {
    const d = deps || {};
    const doc = d.doc || document;
    const win = d.win || window;
    const now = d.now || (() => Date.now());
    const setTimer = d.setTimer || ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = d.clearTimer || ((t) => clearTimeout(t));
    const post = d.post || ((body, keepalive) => {
      const f = (typeof win.fetch === 'function') ? win.fetch : fetch;
      return f('/__termtether/chat', {
        method: 'POST', cache: 'no-store', keepalive: !!keepalive,
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      }).then((r) => r.json()).catch(() => null);
    });
    const sid = sessionId(d.rand || ((b) => G.crypto.getRandomValues(b)));
    let awayMs = AWAY_MS;
    let refreshMs = REFRESH_MS;
    let lastInput = now();
    let told = '';
    let toldAt = 0;
    let off = false;
    let started = false;
    let timer = null;

    const hidden = () => doc.visibilityState === 'hidden';
    const current = () => (hidden() || now() - lastInput >= awayMs ? 'away' : 'active');

    function tell(state, keepalive) {
      if (off) return;
      told = state;
      toldAt = now();
      const p = post({ op: 'presence', session: sid, state }, keepalive);
      if (!p || typeof p.then !== 'function') return;
      p.then((r) => {
        if (!r) return;
        if (r.on === false) { off = true; told = ''; return; }
        if (Number.isFinite(r.awayMs) && r.awayMs > 0) awayMs = r.awayMs;
        if (Number.isFinite(r.refreshMs) && r.refreshMs > 0) refreshMs = r.refreshMs;
      });
    }

    function arm() {
      if (timer != null) clearTimer(timer);
      timer = null;
      if (off || told === 'gone') return;
      const t = now();
      const toAway = told === 'active' ? Math.max(0, lastInput + awayMs - t) : Infinity;
      const toRefresh = Math.max(0, toldAt + refreshMs - t);
      timer = setTimer(onTimer, Math.min(toAway, toRefresh));
    }

    function settle() {
      const s = current();
      if (s !== told || now() - toldAt >= refreshMs) tell(s);
      arm();
    }

    function onTimer() { timer = null; settle(); }

    function onInput() {
      const t = now();
      const wasAway = told === 'away' && !hidden();
      lastInput = t;
      if (wasAway) settle();
    }

    function onVisibility() { if (hidden()) settle(); else { lastInput = now(); settle(); } }
    function onHide() { if (told && told !== 'gone') tell('gone', true); if (timer != null) clearTimer(timer); timer = null; }
    function onShow() { if (told === 'gone') told = ''; settle(); }

    return {
      sid,
      start() {
        if (started) return;
        started = true;
        for (const name of INPUTS) doc.addEventListener(name, onInput, { capture: true, passive: true });
        doc.addEventListener('visibilitychange', onVisibility);
        win.addEventListener('pagehide', onHide);
        win.addEventListener('pageshow', onShow);
        settle();
      },
      kick() { if (!started) return; off = false; told = ''; settle(); },
    };
  }

  let one = null;
  G.__ttChatPresence = {
    create,
    start() { if (!one) one = create(); one.start(); return one; },
    kick() { if (one) one.kick(); },
  };
})();

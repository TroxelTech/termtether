(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttShellRetry) return;

  const DELAYS = Object.freeze([2000, 5000, 15000, 30000]);
  const delayFor = (n) => DELAYS[Math.max(0, Math.min(n | 0, DELAYS.length - 1))];

  function causeText(err) {
    const st = (err && typeof err === 'object') ? (err.status | 0) : 0;
    if (st === 401 || st === 403) return 'not signed in';
    if (st === 502 || st === 503 || st === 504) return 'box unreachable (' + st + ')';
    if (st) return 'HTTP ' + st;
    return 'connection down';
  }

  function isLinkErr(err) {
    const st = (err && err.status) | 0;
    return !st || (st > 501 && st < 505);
  }

  const cardConn = (fn) => { const c = window.__termtetherConn; return c && c.subscribe ? c.subscribe(fn) : null; };
  function watch(onConn, fn) {
    let off = null, gone = false;
    const w = { kind: '', text: '', stop() { gone = true; if (off) { try { off(); } catch (e) {} } off = null; } };
    const u = (onConn || cardConn)((s) => {
      const kind = s && s.connected ? 'up' : s && s.connecting ? 'wait' : 'down', was = w.kind;
      const text = kind === 'wait' ? s.title || 'Reconnecting…' : '';
      if (gone || (kind === was && text === w.text)) return;
      w.kind = kind; w.text = text;
      fn(kind, was, text);
    });
    if (typeof u === 'function') off = u;
    return w;
  }

  function note(text) {
    const n = document.createElement('div');
    n.className = 'ttnote ttreconn';
    n.setAttribute('role', 'status');
    n.textContent = text;
    return n;
  }

  function retext(root, text) {
    const all = text ? root.querySelectorAll('.ttreconn') : [];
    for (const n of all) n.textContent = text;
    return all.length > 0;
  }

  function make(opts) {
    opts = opts || {};
    const attempt = typeof opts.attempt === 'function' ? opts.attempt : () => {};
    const onLink = opts.onLink || (() => {});
    const st = opts.setTimeout || setTimeout, ct = opts.clearTimeout || clearTimeout;
    let fails = 0, timer = null, stopped = false, held = false, last = null;
    const clear = () => { held = false; if (timer != null) { ct(timer); timer = null; } };
    const run = () => { if (stopped) return; try { attempt(); } catch (e) {} };
    const r = {
      failed(err) {
        const ms = delayFor(fails), wait = link.kind === 'wait' && isLinkErr(err);
        const out = { status: (err && err.status) | 0, cause: causeText(err), ms, secs: Math.round(ms / 1000), attempt: fails + 1, stopped, wait, text: wait ? link.text : '' };
        if (stopped) return out;
        clear();
        last = err; held = wait;
        if (!wait) { fails++; timer = st(() => { timer = null; run(); }, ms); }
        return out;
      },
      ok() { fails = 0; clear(); },
      retryNow() { clear(); run(); },
      pending: () => timer != null,
      stop() { stopped = true; clear(); link.stop(); },
    };
    const link = watch(opts.onConn, (kind, was) => {
      if (!held && timer == null) return;
      if (kind === 'up') { if (was) { fails = 0; r.retryNow(); } }
      else if (held || (kind === 'wait' && isLinkErr(last))) onLink(r.failed(last));
    });
    return r;
  }

  window.__ttShellRetry = { make, watch, note, retext, isLinkErr, causeText, delayFor, DELAYS };
})();

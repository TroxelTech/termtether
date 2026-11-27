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

  function make(opts) {
    opts = opts || {};
    const attempt = typeof opts.attempt === 'function' ? opts.attempt : () => {};
    const st = opts.setTimeout || setTimeout, ct = opts.clearTimeout || clearTimeout;
    let fails = 0, timer = null, stopped = false, up = null, unsub = null;
    const clear = () => { if (timer != null) { ct(timer); timer = null; } };
    const run = () => { if (stopped) return; try { attempt(); } catch (e) {} };
    const r = {
      failed(err) {
        const ms = delayFor(fails);
        const out = { status: (err && err.status) | 0, cause: causeText(err), ms, secs: Math.round(ms / 1000), attempt: fails + 1, stopped };
        if (stopped) return out;
        fails++;
        clear();
        timer = st(() => { timer = null; run(); }, ms);
        return out;
      },
      ok() { fails = 0; clear(); },
      retryNow() { clear(); run(); },
      pending: () => timer != null,
      stop() {
        stopped = true; clear();
        const u = unsub; unsub = null;
        if (u) { try { u(); } catch (e) {} }
      },
    };
    if (typeof opts.onConn === 'function') {
      const u = opts.onConn((s) => {
        const now = !!(s && s.connected), was = up;
        up = now;
        if (now && was === false && timer != null && !stopped) { fails = 0; r.retryNow(); }
      });
      if (typeof u === 'function') { if (stopped) { try { u(); } catch (e) {} } else unsub = u; }
    }
    return r;
  }

  window.__ttShellRetry = { make, causeText, delayFor, DELAYS };
})();

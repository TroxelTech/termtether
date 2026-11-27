(function () {
  'use strict';
  if (typeof window === 'undefined') return;

  function ttTabCid(env) {
    const STALE_MS = 8000, RENEW_MS = 3000, SWEEP_MS = 3600000;
    const CID_KEY = 'termtetherCid', PREV_KEY = 'termtetherCidPrev', LIVE = 'tt_cid_live:';
    const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
    const mint = (p) => (p + env.rand().toString(36).slice(2) + env.now().toString(36)).replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
    const inst = mint('i');
    let cid = '', prev = '', kept = false, timer = null;
    const subs = [];
    const lease = (c) => { try { const o = JSON.parse(env.ls().getItem(LIVE + c) || 'null'); return (o && typeof o.inst === 'string') ? o : null; } catch (e) { return null; } };
    const liveElsewhere = (c) => { const o = lease(c); return !!o && o.inst !== inst && Math.abs(env.now() - Number(o.at)) < STALE_MS; };
    const take = () => env.ls().setItem(LIVE + cid, JSON.stringify({ inst: inst, at: env.now() }));
    const drop = (c) => { try { const o = lease(c); if (o && o.inst === inst) env.ls().removeItem(LIVE + c); } catch (e) {} };
    const sweep = () => {
      try {
        const ls = env.ls(), dead = [];
        for (let i = 0; i < ls.length; i++) {
          const k = ls.key(i);
          if (!k || k.indexOf(LIVE) !== 0) continue;
          const o = lease(k.slice(LIVE.length));
          if (!o || !(env.now() - Number(o.at) <= SWEEP_MS)) dead.push(k);
        }
        dead.forEach((k) => ls.removeItem(k));
      } catch (e) {}
    };
    function claim() {
      try {
        const ss = env.ss();
        let c = ss.getItem(CID_KEY) || '';
        prev = ss.getItem(PREV_KEY) || '';
        if (!ID_RE.test(c) || liveElsewhere(c)) { c = mint('c'); prev = ''; }
        cid = c; take(); ss.setItem(CID_KEY, c); kept = true;
      } catch (e) { cid = mint('c'); prev = ''; kept = false; }
      if (!ID_RE.test(prev)) prev = '';
    }
    function remint(why) {
      const old = cid;
      if (kept) drop(old);
      cid = mint('c'); prev = '';
      if (kept) { try { take(); env.ss().setItem(CID_KEY, cid); } catch (e) { kept = false; } }
      for (const f of subs) { try { f(cid, old, why); } catch (e) {} }
    }
    function renew() { if (kept && timer) { try { take(); } catch (e) {} } }
    function onHide() {
      if (timer) { env.clearInterval(timer); timer = null; }
      if (!kept) return;
      drop(cid);
      try { env.ss().setItem(PREV_KEY, inst); } catch (e) {}
    }
    function onShow(e) {
      if (!e || !e.persisted || timer || !kept) return;
      timer = env.setInterval(renew, RENEW_MS);
      if (liveElsewhere(cid)) remint('restored'); else renew();
    }
    return {
      v: 1,
      inst: inst,
      cid: () => cid,
      instArgs: () => '&inst=' + inst + (prev ? '&prev=' + prev : ''),
      conflict: (c) => { if (!c || String(c) !== cid) return false; remint('conflict'); return true; },
      onChange: (f) => { if (typeof f === 'function') subs.push(f); },
      start: () => {
        claim(); sweep();
        if (kept) timer = env.setInterval(renew, RENEW_MS);
        try { env.on('pagehide', onHide); env.on('pageshow', onShow); env.on('visibilitychange', renew); } catch (e) {}
      },
    };
  }
  function ttTabCidInstall() {
    if (window.__ttTabCid) return window.__ttTabCid;
    const tc = ttTabCid({
      ss: () => window.sessionStorage, ls: () => window.localStorage,
      now: () => Date.now(), rand: () => Math.random(),
      setInterval: (f, ms) => window.setInterval(f, ms), clearInterval: (t) => window.clearInterval(t),
      on: (t, f) => (t === 'visibilitychange' ? document : window).addEventListener(t, f),
    });
    tc.start();
    window.__ttTabCid = tc;
    return tc;
  }

  try { ttTabCidInstall(); } catch (e) {}
})();

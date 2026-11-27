(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  let P = window.__ttCtParts;
  const wd = Object.getOwnPropertyDescriptor(window, '__ttCtParts');
  const proto = P && Object.getPrototypeOf(P);
  const plain = !!P && (proto === null || Object.getPrototypeOf(proto) === null);
  const locked = !!(wd && wd.writable === false && wd.configurable === false && plain);
  if (!locked) {
    if (wd && wd.writable === false && wd.configurable === false) throw new Error('ct parts refused');
    P = {};
    Object.defineProperty(window, '__ttCtParts', { value: P, writable: false, configurable: false, enumerable: false });
  }
  const next = (_ct) => {
    const { _dead, _tun } = _ct;
    {
      function _ttPlatform() {
        try {
          const d = navigator.userAgentData;
          if (d && typeof d.mobile === 'boolean') return d.mobile ? 'mobile' : 'desktop';
        } catch (e) {}
        try {
          const ua = String(navigator.userAgent || '');
          if (ua) return /\bMobile\b|Android|iPhone|iPad|iPod/i.test(ua) ? 'mobile' : 'desktop';
        } catch (e) {}
        return 'unknown';
      }
      function _ttNet() {
        try {
          const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
          if (!c) return null;
          return { type: c.type || null, eff: c.effectiveType || null };
        } catch (e) { return null; }
      }
      const _churn = { stalls: 0, recovered: 0, escalated: 0, cls: 0, net: 0, phase: null, klass: null,
        raced: 0, racesWon: 0, racesLost: 0, resume: null, stallAt: 0, lastStallMs: null, since: Date.now() };
      function _churnFold(c, s) {
        if (!s) return c;
        const p = s.phase, k = s.cls || null, r = s.resume || null;
        if (p !== c.phase) {
          const from = c.phase;
          c.phase = p;
          if (p === 'stalled') { c.stalls++; c.stallAt = Date.now(); }
          else if (from === 'stalled') {
            if (c.stallAt) { c.lastStallMs = Date.now() - c.stallAt; c.stallAt = 0; }
            if (p === 'connected') c.recovered++; else c.escalated++;
          }
        }
        if (r !== c.resume) {
          c.resume = r;
          if (r === 'racing') c.raced++;
          else if (r === 'won') c.racesWon++;
          else if (r === 'recovered' || r === 'failed') c.racesLost++;
        }
        if (k && k !== c.klass) { if (c.klass) c.cls++; c.klass = k; }
        return c;
      }
      const WAKE_RELOAD_KEY = 'tt_wake_reload', WAKE_RELOAD_MAX_MS = 120000;
      function _wakeReloadTake(store, now) {
        let v = null;
        try { v = store.getItem(WAKE_RELOAD_KEY); store.removeItem(WAKE_RELOAD_KEY); } catch (e) { return 0; }
        const at = Number(v);
        if (v == null || !Number.isFinite(at)) return 0;
        const age = now - at;
        return (age >= 0 && age <= WAKE_RELOAD_MAX_MS) ? 1 : 0;
      }
      function _wakeReloadMark(store, now) { try { store.setItem(WAKE_RELOAD_KEY, String(now)); } catch (e) {} }
      const BUNDLE_WHY = ['first', 'changed', 'evicted', 'no-attest'];
      function _bundleOutcome(b) {
        if (!b || typeof b !== 'object') return { bundle: null, bundleWhy: null };
        if (b.hit === true) return { bundle: 'hit', bundleWhy: null };
        return { bundle: 'miss', bundleWhy: BUNDLE_WHY.indexOf(b.why) >= 0 ? b.why : null };
      }
      function _authSettleMs(at, now) {
        if (typeof at !== 'number' || !Number.isFinite(at) || !(now >= at)) return null;
        return Math.round(now - at);
      }
      const _load = { reload: 0, authAt: null, ctrlAuthToSettleMs: null, gatherMs: null };
      try { _load.reload = _wakeReloadTake(sessionStorage, Date.now()); } catch (e) {}
      try { window.__termtetherMarkWakeReload = () => { try { _wakeReloadMark(sessionStorage, Date.now()); } catch (e) {} }; } catch (e) {}
      function _bundleNow() { try { return _bundleOutcome(window.__ttBundle); } catch (e) { return _bundleOutcome(null); } }
      function _churnReport() {
        const bo = _bundleNow();
        return { reload: _load.reload, bundle: bo.bundle, bundleWhy: bo.bundleWhy, ctrlAuthToSettleMs: _load.ctrlAuthToSettleMs,
          gatherMs: _load.gatherMs,
          stalls: _churn.stalls, recovered: _churn.recovered, escalated: _churn.escalated,
          raced: _churn.raced, racesWon: _churn.racesWon, racesLost: _churn.racesLost,
          lastStallMs: _churn.lastStallMs,
          tunReqs: _tun.reqs, tunOk: _tun.ok, tunSlow: _tun.slow,
          tunTimeout: _tun.timeout, tunAborted: _tun.aborted, tunMaxMs: _tun.maxMs,
          transportChanges: _churn.cls, netChanges: _churn.net, upMin: Math.round((Date.now() - _churn.since) / 60000),
          deadStreak: _dead.streak, lastDead: _dead.last || undefined, pair: _dead.pair, sameNat: _dead.sameNat,
          netBlocked: _dead.nb || undefined,
          ..._switchStats() };
      }
      function _switchStats() {
        try { const x = globalThis.__ttMultibox; return (x && x.stats) ? x.stats() : {}; } catch (e) { return {}; }
      }
      function _switchByte() {
        try {
          const x = globalThis.__ttMultibox;
          const ms = x && x.firstByte ? x.firstByte() : null;
          if (typeof ms !== 'number') return;
          fetch('/__termtether/rtc/diag', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ phase: 'switch', dev: _ttPlatform(), net: _ttNet(), churn: _churnReport() }) });
        } catch (e) {}
      }
      try {
        const _cc = window.__termtetherConn;
        if (_cc && typeof _cc.subscribe === 'function') {
          _cc.subscribe((s) => {
            try {
              const from = _churn.phase;
              _churnFold(_churn, s);
              if (from === 'stalled' && _churn.phase === 'connected' && _ct._qSampler) _ct._qSampler.healed();
            } catch (e) {}
          });
        }
        const _nc = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        if (_nc && typeof _nc.addEventListener === 'function') {
          _nc.addEventListener('change', () => {
            _churn.net++;
            try {
              fetch('/__termtether/rtc/diag', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ phase: 'netchange', dev: _ttPlatform(), net: _ttNet(), churn: _churnReport() }) });
            } catch (e) {}
            try { if (_ct._qsSock && _ct._qsSock._qsRetype) _ct._qsSock._qsRetype(); } catch (e) {}
          });
        }
      } catch (e) { /* empty */ }
      return { _authSettleMs, _churn, _churnReport, _load, _switchByte, _ttNet, _ttPlatform };
    }
  };
  const slot = Object.getOwnPropertyDescriptor(P, 'report');
  const same = slot && slot.writable === false && slot.configurable === false && typeof slot.value === 'function' && Function.prototype.toString.call(slot.value) === Function.prototype.toString.call(next);
  if (same) return;
  if (slot && slot.configurable === false) throw new Error('ct parts refused');
  Object.defineProperty(P, 'report', { value: next, writable: false, configurable: false, enumerable: true });
})();

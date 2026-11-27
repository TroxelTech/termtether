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
    {
      const ICE_RELAY_KEY = 'termtether.iceRelayOnly';
      function _iceCapture(search) {
        try {
          const v = new URLSearchParams(search || '').get('ttice');
          if (v === 'relay') localStorage.setItem(ICE_RELAY_KEY, '1');
          else if (v === 'auto') localStorage.removeItem(ICE_RELAY_KEY);
        } catch (e) {}
      }
      function _iceRetried() { try { return window.__ttIceRetry === 1; } catch (e) { return false; } }
      function _iceOptIn() { try { return localStorage.getItem(ICE_RELAY_KEY) === '1'; } catch (e) { return false; } }
      function _iceRelayOnly() { return _iceOptIn() || _iceRetried(); }
      function _iceCfg(cfg) {
        const iceServers = cfg && cfg.iceServers;
        const on = _iceOptIn() || _iceRetried() && (iceServers || []).some((s) => [].concat(s.urls || []).some((u) => /^turns?:/i.test(String(u))));
        return on ? { iceServers, iceTransportPolicy: 'relay' } : { iceServers };
      }
      function _pcRelay(pc) { try { return !!pc && pc.getConfiguration().iceTransportPolicy === 'relay'; } catch (e) { return false; } }
      function _icePol(relayOnly) { return relayOnly ? (_iceOptIn() || !_iceRetried() ? 'relay' : 'retry') : 'all'; }
      function _linkKey(pc) {
        try {
          if (!pc.__ttLk) {
            const m = /^a=fingerprint:sha-256 ((?:[0-9A-F]{2}:){7}[0-9A-F]{2})/im.exec(String((pc.localDescription || {}).sdp || ''));
            if (m) pc.__ttLk = m[1].replace(/:/g, '').toLowerCase();
          }
          return pc.__ttLk || undefined;
        } catch (e) { return undefined; }
      }
      try { _iceCapture(location.search); } catch (e) {}
      return { _iceCfg, _icePol, _iceRelayOnly, _linkKey, _pcRelay };
    }
  };
  const slot = Object.getOwnPropertyDescriptor(P, 'ice');
  const same = slot && slot.writable === false && slot.configurable === false && typeof slot.value === 'function' && Function.prototype.toString.call(slot.value) === Function.prototype.toString.call(next);
  if (same) return;
  if (slot && slot.configurable === false) throw new Error('ct parts refused');
  Object.defineProperty(P, 'ice', { value: next, writable: false, configurable: false, enumerable: true });
})();

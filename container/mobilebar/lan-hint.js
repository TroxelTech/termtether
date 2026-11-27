(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  if (window.__ttLanHint) return;

  function lanBlockedLikely(o) {
    const x = o || {};
    if (x.cellular) return null;
    if (x.ttlna === '0') return 'certain';
    if (x.ttlna === '1') return null;
    if (x.lnaPerm === 'granted') return null;
    if (x.android && (x.androidMajor == null || x.androidMajor >= 17) && x.sameNat === true && x.remotePrivateHost && x.succNonRelay === false) return 'likely';
    return null;
  }
  function privateV4(a) {
    const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(String(a || ''));
    if (!m) return false;
    const a1 = Number(m[1]), a2 = Number(m[2]);
    return a1 === 10 || (a1 === 172 && a2 >= 16 && a2 <= 31) || (a1 === 192 && a2 === 168);
  }
  const BRANDS = ['Brave', 'Samsung Internet', 'Microsoft Edge', 'Google Chrome'];
  function browserName(brands) {
    const have = [].concat(brands || []).map((b) => b && b.brand);
    for (const n of BRANDS) if (have.indexOf(n) >= 0) return n;
    return 'this browser';
  }
  function browser() { try { return browserName(window.navigator.userAgentData.brands); } catch (e) { return 'this browser'; } }

  async function facts() {
    const nav = window.navigator || {}, ua = nav.userAgentData;
    const f = { android: !!(ua ? ua.platform === 'Android' : /Android/i.test(String(nav.userAgent || ''))) };
    if (f.android && ua && typeof ua.getHighEntropyValues === 'function') {
      try { const n = parseInt((await ua.getHighEntropyValues(['platformVersion'])).platformVersion, 10); if (Number.isInteger(n)) f.androidMajor = n; } catch (e) {}
    }
    try { if (nav.connection.type === 'cellular') f.cellular = true; } catch (e) {}
    try { const v = window.sessionStorage.getItem('termtether.ttlna'); if (/^(0|1|na)$/.test(v || '')) f.ttlna = v; } catch (e) {}
    for (const name of ['local-network-access', 'local-network']) {
      try { f.lnaPerm = (await nav.permissions.query({ name })).state; break; } catch (e) {}
    }
    return f;
  }
  async function judge(link) {
    try { return lanBlockedLikely(Object.assign(await facts(), link)); } catch (e) { return null; }
  }

  window.__ttLanHint = { lanBlockedLikely, privateV4, browserName, browser, facts, judge };
})();

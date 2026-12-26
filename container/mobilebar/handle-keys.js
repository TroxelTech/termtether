(function () {
  if (window.__ttKeys && window.__ttKeys.dropKept) return;
  const _TT_RESERVED = { sh: 1, t: 1, www: 1, auth: 1, signal: 1, id: 1, app: 1, get: 1, registry: 1, install: 1, assets: 1, __termtether: 1, token: 1, 'favicon.ico': 1, 'index.html': 1, 'manifest.webmanifest': 1, 'sw.js': 1, '.well-known': 1, 'share-target': 1 };
  const _ttValidHandle = (h) => { h = String(h || '').toLowerCase(); return (/^[a-z0-9-]+$/.test(h) && !_TT_RESERVED[h]) ? h : ''; };
  const ttHandle = () => {
    if (window.__TT_HANDLE) return _ttValidHandle(window.__TT_HANDLE);
    const seg = _ttValidHandle(location.pathname.split('/')[1] || '');
    if (seg) return seg;
    return _ttValidHandle(new URLSearchParams(location.search).get('h') || '');
  };
  const _ttSecLabel = /^sec-[0-9a-f]{32}$/;
  const _ttOnBoxOrigin = () => _ttSecLabel.test(String((location.hostname || '').split('.')[0] || '').toLowerCase());
  const _ttBaseOk = (b) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(b) ? b : '';
  const ttTierBase = () => {
    const b = _ttBaseOk(String(window.__TT_SIGNAL_HOST || '').trim().toLowerCase()
      .replace(/^wss?:\/\//, '').replace(/^https?:\/\//, '').replace(/[/:].*$/, '').replace(/^signal\./, ''));
    if (b) return b;
    if (!_ttOnBoxOrigin()) return '';
    return _ttBaseOk(String(location.hostname || '').toLowerCase().split('.').slice(1).join('.'));
  };
  const ttBoxUrl = (query, handle) => {
    if (handle !== undefined && !_ttValidHandle(handle)) return '';
    const h = handle !== undefined ? _ttValidHandle(handle) : ttHandle();
    const q = query ? (String(query).charAt(0) === '?' ? query : '?' + query) : '';
    const path = (h ? '/' + encodeURIComponent(h) : '') + q;
    if (!_ttOnBoxOrigin()) return path;
    const base = ttTierBase();
    return base ? 'https://sh.' + base + (path.charAt(0) === '/' ? path : '/' + path) : path;
  };
  if (!_ttOnBoxOrigin()) {
    try { const _h = ttHandle(); if (_h) localStorage.setItem('tt_handle', _h); } catch (e) {}
  }
  if (!ttHandle()) {
    try {
      const last = _ttValidHandle(localStorage.getItem('tt_handle') || '');
      if (last) {
        if (_ttOnBoxOrigin()) {
          const base = String(window.__TT_SIGNAL_HOST || '').toLowerCase().replace(/^signal\./, '');
          if (base) {
            const dest = 'https://sh.' + base + '/' + last + location.search + location.hash;
            try { (window.top || window).location.replace(dest); } catch (e2) { location.replace(dest); }
          }
        } else {
          location.replace('/' + last + location.search + location.hash);
        }
      }
    } catch (e) {}
  }
  const ttAtKey = () => 'tt_at:' + (ttHandle() || '?');
  const ttRelayKey = () => 'tt_relay:' + (ttHandle() || '?');
  const ttOwnerKey = (h) => 'tt_owner:' + (_ttValidHandle(h) || ttHandle() || '?');
  const ttBoxKey = (h) => 'ttbox:' + (_ttValidHandle(h) || ttHandle() || '?');
  const ttLastOkKey = (h) => 'tt_lastok:' + (_ttValidHandle(h) || ttHandle() || '?');
  const ttConnHistKey = (h) => 'tt_connhist:' + (_ttValidHandle(h) || ttHandle() || '?');
  const ttLastConnKey = (h) => 'tt_lastconn:' + (_ttValidHandle(h) || ttHandle() || '?');
  function rememberOwner(login, h) {
    const handle = _ttValidHandle(h) || ttHandle();
    const o = String(login || '').trim().toLowerCase();
    if (!handle || !o) return;
    try { localStorage.setItem(ttOwnerKey(handle), o); } catch (e) {}
    window.__TT_OWNER = o;
  }
  const KEPT_OWNER = 'termtetherOwnerSeen', KEPT_PARTS = 'termtetherPartsSeen', KEPT_CACHE = 'tt-parts-v1', KEPT_PRE = 'tt-part-', KEPT_OK = 'tt_bundle_ok:', KEPT_OWED = 'termtetherDropOwed';
  function ttWhoOf(token) {
    try {
      const p = String(token).split('.')[1];
      const sub = JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(p.length / 4) * 4, '='))).sub;
      return typeof sub === 'string' && sub ? 's:' + encodeURIComponent(sub) : '';
    } catch (e) { return ''; }
  }
  function ttEmptyDb(idb, name) {
    return new Promise((ok) => {
      const r = idb.open(name);
      r.onupgradeneeded = () => r.transaction.abort();
      r.onerror = () => ok('');
      r.onsuccess = () => {
        const d = r.result, end = (n) => { d.close(); ok(n); };
        try {
          const all = Array.from(d.objectStoreNames);
          if (!all.length) return end(name);
          const t = d.transaction(all, 'readwrite');
          t.oncomplete = () => end(name); t.onabort = () => end('');
          all.forEach((n) => t.objectStore(n).clear());
        } catch (e) { end(''); }
      };
    });
  }
  async function ttEmptyDbs(goes, all) {
    try { if (all) localStorage.setItem(KEPT_OWED, '1'); } catch (e) {}
    const idb = window.indexedDB, list = idb && typeof idb.databases === 'function' ? await idb.databases() : [];
    const done = await Promise.all((list || []).map((d) => String(d && d.name)).filter(goes).map((n) => ttEmptyDb(idb, n).catch(() => '')));
    try { if (all && done.every(Boolean)) localStorage.removeItem(KEPT_OWED); } catch (e) {}
    return done.filter(Boolean);
  }
  try { if (localStorage.getItem(KEPT_OWED)) ttEmptyDbs((n) => n.indexOf(KEPT_PRE) === 0, true).catch(() => {}); } catch (e) {}
  function ttDropKept(keep) {
    const all = !Array.isArray(keep), stays = (n) => !all && keep.indexOf(n.slice(KEPT_PRE.length).split(':')[0]) >= 0;
    const goes = (n) => String(n).indexOf(KEPT_PRE) === 0 && !stays(String(n));
    const jobs = [];
    try { if (all) Object.keys(localStorage).filter((k) => k === KEPT_OWNER || k === KEPT_PARTS || k.indexOf(KEPT_OK) === 0).forEach((k) => localStorage.removeItem(k)); } catch (e) {}
    try { Object.keys(sessionStorage).filter(goes).forEach((k) => sessionStorage.removeItem(k)); } catch (e) {}
    try { if (all) jobs.push(caches.delete(KEPT_CACHE).catch(() => {})); } catch (e) {}
    const dbs = ttEmptyDbs(goes, all).catch(() => []);
    let t = null;
    return Promise.race([Promise.all([dbs].concat(jobs)).then((x) => x[0]), new Promise((ok) => { t = setTimeout(() => ok([]), 3000); })])
      .then((ns) => { clearTimeout(t); return ns; });
  }
  function ttKeptFor(token) {
    let seen = null;
    try { seen = localStorage.getItem(KEPT_OWNER); } catch (e) {}
    const who = ttWhoOf(token);
    return who && seen === who ? null : ttDropKept();
  }
  let _who = '';
  const ttWho = () => {
    let now = '';
    try { now = !String(window.__TT_ID_HOST || '').trim() ? 's:' : ttWhoOf(window.__TT_AT || localStorage.getItem(ttAtKey()) || ''); } catch (e) {}
    if (!_who) _who = now;
    return !now || now === _who ? _who : '';
  };
  const KEPT_AGE = 7 * 864e5, KEPT_SKEW = 6e4;
  const ttPinsOf = (h) => {
    try {
      const o = localStorage.getItem(ttOwnerKey(h)) || '', b = localStorage.getItem(ttBoxKey(h)) || '', w = localStorage.getItem(KEPT_OWNER) || '';
      return o && b && w ? JSON.stringify([h, o, b, w]) : '';
    } catch (e) { return ''; }
  };
  function ttStaleDb(idb, name, h, pins, want) {
    return new Promise((ok) => {
      const r = idb.open(name);
      r.onupgradeneeded = () => r.transaction.abort();
      r.onerror = () => ok('');
      r.onsuccess = () => {
        const d = r.result;
        let out = '';
        const end = () => { d.close(); ok(out); };
        try {
          const all = Array.from(d.objectStoreNames), rows = [];
          if (!all.length) return end();
          const t = d.transaction(all, 'readwrite');
          let left = all.length;
          t.oncomplete = end; t.onabort = () => { out = ''; end(); };
          const decide = () => {
            if (ttPinsOf(h) !== pins) { out = null; return; }
            if (!rows.length) return;
            const now = Date.now(), old = (v) => !!v && typeof v.at === 'number' && !(now - v.at < KEPT_AGE && v.at - now < KEPT_SKEW);
            const key = rows.find((x) => x[1] === 'key'), aged = rows.filter((x) => x[1] !== 'key' && old(x[2]));
            const other = want !== null && !(key && key[2] && key[2].scope === want);
            if (other || (aged.length && rows.every((x) => x[1] === 'key' || old(x[2])))) { all.forEach((s) => t.objectStore(s).clear()); out = name; }
            else aged.forEach((x) => t.objectStore(x[0]).delete(x[1]));
          };
          all.forEach((s) => {
            const c = t.objectStore(s).openCursor();
            c.onsuccess = () => {
              const cur = c.result;
              if (cur) { rows.push([s, cur.key, cur.value]); return cur.continue(); }
              if (!--left) decide();
            };
          });
        } catch (e) { out = ''; end(); }
      };
    });
  }
  function ttDropStale(tries = 3) {
    return Promise.resolve().then(() => {
      const idb = window.indexedDB, h = ttHandle(), sub = window.crypto && window.crypto.subtle;
      if (!h || !idb || typeof idb.databases !== 'function') return [];
      const pins = ttPinsOf(h), hex = (x) => Array.from(new Uint8Array(x), (b) => b.toString(16).padStart(2, '0')).join('');
      const want = !pins ? '' : sub ? sub.digest('SHA-256', new TextEncoder().encode(pins)).then(hex) : null;
      return Promise.all([want, idb.databases()]).then(([w, list]) => Promise.all((list || []).map((x) => String(x && x.name))
        .filter((n) => n.indexOf(KEPT_PRE) === 0 && n.slice(-h.length - 1) === ':' + h).map((n) => ttStaleDb(idb, n, h, pins, w))))
        .then((done) => Promise.resolve(done.includes(null) && tries > 1 ? ttDropStale(tries - 1) : []).then((more) => done.filter(Boolean).concat(more)));
    }).catch(() => []);
  }
  const ttStale = ttDropStale();
  try { localStorage.removeItem('tt_at'); localStorage.removeItem('tt_relay'); } catch (e) {}
  try { if (!window.__TT_OWNER) window.__TT_OWNER = localStorage.getItem(ttOwnerKey()) || ''; } catch (e) {}

  const _TT_KNOWN_PREFIXES = ['tt_owner:', 'ttbox:'];
  const TT_KNOWN_MAX = 20;
  const ttKnownHandles = () => {
    const seen = Object.create(null);
    try {
      const ls = localStorage;
      const n = Number(ls.length) || 0;
      for (let i = 0; i < n; i++) {
        const k = String(ls.key(i) || '');
        for (const p of _TT_KNOWN_PREFIXES) {
          if (k.slice(0, p.length) !== p) continue;
          const h = _ttValidHandle(k.slice(p.length));
          if (h) seen[h] = 1;
        }
      }
    } catch (e) {}
    const cur = ttHandle();
    if (cur) delete seen[cur];
    return Object.keys(seen).sort().slice(0, TT_KNOWN_MAX);
  };

  window.__ttKeys = {
    validHandle: _ttValidHandle, handle: ttHandle, boxUrl: ttBoxUrl,
    atKey: ttAtKey, relayKey: ttRelayKey, ownerKey: ttOwnerKey, boxKey: ttBoxKey, lastOkKey: ttLastOkKey,
    connHistKey: ttConnHistKey, lastConnKey: ttLastConnKey,
    who: ttWho, dropKept: ttDropKept, keptFor: ttKeptFor, dropStale: ttDropStale, stale: ttStale,
    rememberOwner, knownHandles: ttKnownHandles, KNOWN_MAX: TT_KNOWN_MAX,
  };
})();

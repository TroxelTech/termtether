(function () {
  if (window.__ttKeys) return;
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
    rememberOwner, knownHandles: ttKnownHandles, KNOWN_MAX: TT_KNOWN_MAX,
  };
})();

(function () {
  'use strict';

  const _K = () => window.__ttKeys || {};
  const _ttValidHandle = (...a) => _K().validHandle(...a), ttHandle = (...a) => _K().handle(...a);
  const ttAtKey = (...a) => _K().atKey(...a), ttRelayKey = (...a) => _K().relayKey(...a);
  const ttBoxKey = (...a) => _K().boxKey(...a);
  const ttOwnerKey = (...a) => _K().ownerKey(...a);
  const rememberOwner = (...a) => _K().rememberOwner(...a);
  const _PUB = { ghApi: 'https://api.github.com', ghRaw: 'https://gist.githubusercontent.com', stun: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] };
  const _tierEp = (e) => !!e && [e.ghApi, e.ghRaw].every((u) => /^https:\/\/[a-z0-9.-]+\.termtether\.test$/.test(u))
    && Array.isArray(e.stun) && e.stun.length > 0 && e.stun.every((u) => /^stun:[a-z0-9.-]+\.termtether\.test(:\d{1,5})?$/.test(u));
  const _endpoints = () => {
    const sig = String(window.__TT_SIGNAL_HOST || '').trim().toLowerCase();
    if (!sig) { const e = window.__TT_ENDPOINTS; return _tierEp(e) ? e : _PUB; }
    return sig.replace(/^signal\./, '') === 'termtether.test' ? { ghApi: 'https://api.github.termtether.test', ghRaw: 'https://gist.github.termtether.test', stun: ['stun:turn.termtether.test:3478'] } : _PUB;
  };
  const _ghApi = () => _endpoints().ghApi;
  const _ghRaw = () => _endpoints().ghRaw;

  const _relayNote = (state, text) => { try { const R = window.__ttRelayRemint; if (R) R.note(state, text); } catch (e) {} };

  function _accessToken() {
    try { if (typeof window.__TT_AT === 'string' && window.__TT_AT) return window.__TT_AT; } catch (e) {}
    try {
      const k = ttAtKey();
      const t = localStorage.getItem(k);
      if (!t) return '';
      const p = t.split('.'); if (p.length !== 3) return '';
      const pl = JSON.parse(atob(p[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(p[1].length / 4) * 4, '=')));
      if (pl.exp && (Date.now() / 1000) > pl.exp - 60) { localStorage.removeItem(k); return ''; }
      return t;
    } catch (e) { return ''; }
  }

  let _ctrlSlot = null;
  let _bgApi = null;

  const _linkMode = (() => {
    try {
      const L = window.ttLink;
      return window.parent !== window && /(?:^\?|&)ttlink=[0-9a-f]{32}(?:&|$)/.test(location.search) && !!L && typeof L.postMessage === 'function';
    } catch (e) { return false; }
  })();
  try { Object.defineProperty(window, '__ttLinkMode', { value: _linkMode, writable: false, configurable: false, enumerable: false }); } catch (e) {}
  if (_linkMode) {
    try {
      const n = /(?:^\?|&)ttlink=([0-9a-f]{32})(?:&|$)/.exec(location.search)[1];
      Object.defineProperty(window, '__ttLinkNonce', { value: n, writable: false, configurable: false, enumerable: false });
    } catch (e) {}
  }

  function identity() {
    let via = 'fetch';
    try { if (_ctrlSlot && _ctrlSlot.dc && _ctrlSlot.dc.readyState === 'open') via = 'ctrl'; } catch (e) {}
    let token = '';
    try { token = _accessToken(); } catch (e) {}
    return { via: via, token: token, authed: via === 'ctrl' && !!token, handle: (() => { try { return ttHandle() || ''; } catch (e) { return ''; } })() };
  }

  function _gatherWait(pc, cands, longMs, shortMs) {
    return new Promise((res) => {
      if (pc.iceGatheringState === 'complete') return res('complete');
      let turn = false, relayOnly = false;
      try {
        const cfg = pc.getConfiguration() || {};
        relayOnly = cfg.iceTransportPolicy === 'relay';
        for (const s of cfg.iceServers || []) for (const u of [].concat(s.urls || s.url || [])) if (/^turns?:/i.test(String(u))) turn = true;
      } catch (e) {}
      const have = new Set();
      const typ = (c) => { const m = /\btyp\s+(\w+)/i.exec(String(c || '')); return m ? m[1].toLowerCase() : ''; };
      const ready = () => (relayOnly || have.has('host') || have.has('srflx')) && (!turn || have.has('relay'));
      let t = 0, cut = false;
      const done = (why) => {
        clearTimeout(t);
        try { pc.removeEventListener('icecandidate', onCand); pc.removeEventListener('icegatheringstatechange', onState); } catch (e) {}
        res(why);
      };
      const check = () => { if (!cut && ready()) { cut = true; clearTimeout(t); t = setTimeout(() => done('cut'), shortMs); } };
      const onCand = (e) => { if (e && e.candidate) { have.add(typ(e.candidate.candidate)); check(); } };
      const onState = () => { if (pc.iceGatheringState === 'complete') done('complete'); };
      t = setTimeout(() => done('timeout'), longMs);
      for (const c of cands || []) have.add(typ(c && c.candidate));
      pc.addEventListener('icecandidate', onCand);
      pc.addEventListener('icegatheringstatechange', onState);
      check();
    });
  }

  function install(host) {
    const _hostCid = () => { try { const c = host && host.cid; const v = (typeof c === 'function') ? c() : c; return v ? String(v) : ''; } catch (e) { return ''; } };
    const _hostCidArgs = () => { try { const f = host && host.cidArgs; const v = String((typeof f === 'function' ? f() : '') || ''); return /^(&[a-z]{1,8}=[A-Za-z0-9._-]{1,64})*$/.test(v) ? v : ''; } catch (e) { return ''; } };
    const _hostCidConflict = (c) => { try { if (host && typeof host.cidConflict === 'function') host.cidConflict(c); } catch (e) {} };
  if (!window.__termtetherPatched) {
    window.__termtetherPatched = true;
    const Orig = window.WebSocket;
    const conn = (m, a, b) => { try { const c = window.__termtetherConn; if (c && c[m]) c[m](a, b); } catch (e) {} };
    let _qsSock = null;
    const captureTerm = (sock, url) => {
      try {
        if (String(url).indexOf('/ws') >= 0) {
          window.__termtetherSock = sock;
          window.__termtetherDown = false;
          sock.addEventListener('open', () => { window.__termtetherDown = false; try { window.dispatchEvent(new Event('tt-term-open')); } catch (e) {} });
          sock.addEventListener('close', () => { window.__termtetherDown = true; });
        }
      } catch (e) {}
    };

    const _revokedReload = (sock, url) => {
      try {
        if (String(url).indexOf('/ws') < 0) return;
        const reload = () => { try { location.reload(); } catch (er) {} };
        sock.addEventListener('close', (e) => {
          if (!e || e.code !== 4403) return;
          const R = window.__ttOriginRekey;
          if (!R || typeof R.check !== 'function') { reload(); return; }
          R.check('ws-4403', true).then((moved) => { if (!moved) reload(); }, reload);
        });
      } catch (e) {}
    };

    if (!window.__TT_RTC) {
      class C7WS extends Orig {
        constructor(url, protocols) { super(url, protocols); captureTerm(this, url); _revokedReload(this, url); }
      }
      window.WebSocket = C7WS;
    } else {
      const _ctrl = { dc: null, pc: null, pend: new Map(), seq: 0, revoked: false };
      _ctrlSlot = _ctrl;
      const _ownCtrl = (ctrl, opts, pc) => {
        if (opts && opts.install === false) return false;
        if (_ctrl.offHold) return false;
        _ctrl.dc = ctrl;
        _ctrl.pc = pc || null;
        try { ctrl.send('{"type":"caps"}'); } catch (e) {}
        try { if (_ctrl.beatProbe) _ctrl.beatProbe(); } catch (e) {}
        try { _voiceSignalReady(); } catch (e) {}
        try { window.dispatchEvent(new Event('tt-ctrl-owned')); } catch (e) {}
        _ctrlReadyFire();
        try { const x = globalThis.__ttMultibox; if (x && x.ctrlReady) x.ctrlReady(ctrl); } catch (e) {}
        try { const s = globalThis.__ttLoadStrip; if (s && s.ctrlUp) s.ctrlUp(); } catch (e) {}
        return true;
      };
      const _ctrlFailAll = (why) => {
        for (const p of [..._ctrl.pend.values()]) { try { p.fail(new Error(why)); } catch (e) {} }
      };
      const _releaseCtrl = (ctrl) => {
        if (!ctrl || _ctrl.dc !== ctrl) return;
        _ctrl.dc = null;
        _ctrl.pc = null;
        _ctrlFailAll('control tunnel closed');
      };
      let _ctrlReadyRes = null;
      window.__ttCtrlReady = new Promise((r) => { _ctrlReadyRes = r; });
      const _ctrlReadyFire = () => { if (_ctrlReadyRes) { const r = _ctrlReadyRes; _ctrlReadyRes = null; try { r(); } catch (e) {} } };
      window.__ttVoiceLink = {
        send: (o) => {
          if (!_ctrl.dc || !_ctrlSendable()) return false;
          try { _ctrl.dc.send(JSON.stringify(o)); return true; } catch (e) { return false; }
        },
        iceServers: () => { try { return (_ctrl.pc && _ctrl.pc.getConfiguration().iceServers) || []; } catch (e) { return []; } },
      };
      window.__ttMetricsLink = {
        send: (o) => {
          if (!_ctrl.dc || !_ctrlSendable()) return false;
          try { _ctrl.dc.send(JSON.stringify(o)); return true; } catch (e) { return false; }
        },
      };
      window.__ttBoxLink = {
        fetch: (path, init) => {
          const p = String(path || '');
          if (!_tunnelable(p.split('?')[0]) || !_ctrl.dc || !_ctrlSendable()) return Promise.reject(new Error('box link down'));
          return _ctrlFetch(p, init || {});
        },
      };
      const _b64 = (u8) => { let s = ''; const C = 0x8000; for (let i = 0; i < u8.length; i += C) s += String.fromCharCode.apply(null, u8.subarray(i, i + C)); return btoa(s); };
      const _unb64 = (b) => { const s = atob(b); const u8 = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i); return u8; };
      const _ctrlParse = (data) => {
        try { return JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data)); } catch (e) { return null; }
      };
      const _ctrlReply = (m) => {
        if (_ctrl.beat && m) {
          _ctrl.beat.heard = true;
          if (m.type === 'pong') {
            _ctrl.beat.heardPong = true;
            try {
              const ms = noteBeatPong(_ctrl.beat, (typeof _perfNow === 'function' ? _perfNow() : Date.now()));
              const Q = typeof window !== 'undefined' ? window.__ttLinkQ : null;
              if (Q && ms != null && Q.noteBeat) Q.noteBeat(ms);
              if (Q && ms != null && ms < 30000 && Q.noteSlow) Q.noteSlow({ rttMs: ms }, (typeof _perfNow === 'function' ? _perfNow() : Date.now()));
              if (ms != null && ms < 30000) {
                const sock = _qsSock;
                const q = sock && typeof sock._qs === 'function' ? sock._qs() : null;
                if (q && q.noteBeat && !(sock && sock._challenger)) {
                  const action = q.noteBeat(ms, Date.now());
                  if (action) { const p = sock._qsRun(action); if (p && p.catch) p.catch(() => {}); }
                }
              }
            } catch (e) {}
          }
        }
        if (m && _ctrl.wakeNote) { try { _ctrl.wakeNote('pong'); } catch (e) {} }
        if (m && m.type === 'revoked') {
          _ctrl.revoked = true;
          try { if (_ctrl.pc) _ctrl.pc.__ttReopens = Infinity; } catch (e) {}
          try { localStorage.removeItem(ttAtKey()); localStorage.setItem(ttAtKey() + ':reissue', String(Date.now())); } catch (e) {}
          try { if (globalThis.__ttContention && globalThis.__ttContention.revoked) globalThis.__ttContention.revoked(); } catch (e) {}
          try { console.log('[termtether/rtc] box revoked this session (' + String(m.reason || 'revoked') + ') — sign-in required'); } catch (e) {}
          return true;
        }
        if (m && m.type === 'pong') return true;
        if (m && m.type === 'caps') {
          const c = [].concat(m.caps), p = _ctrl.pc;
          if (p && c.indexOf('tack') >= 0) p.__ttAck = 1;
          if (p && c.indexOf('tz') >= 0) try { new DecompressionStream('deflate-raw'); p.__ttZ = 1; } catch (e) {}
          return true;
        }
        if (m && m.type === 'lease' && m.app === true) { try { if (typeof _linkHold !== 'undefined' && _linkHold.cb) _linkHold.cb(!!m.ok, m.ms); } catch (e) {} return true; }
        if (m && m.type === 'lease' && m.ui === true) { try { if (typeof _uiHold !== 'undefined' && _uiHold.cb) _uiHold.cb(!!m.ok, m.ms); } catch (e) {} return true; }
        if (m && m.type === 'lease') { try { const x = globalThis.__ttMultibox; if (x && x.lease) x.lease(!!m.ok, m.ms); } catch (e) {} return true; }
        if (m && m.type === 'alerts') { try { const x = globalThis.__ttMultibox; if (x && x.alerts) x.alerts(m); } catch (e) {} return true; }
        if (m && m.type === 'box-event') { try { const x = globalThis.__ttMultibox; if (x && x.boxEvent) x.boxEvent(m); } catch (e) {} return true; }
        if (m && m.type === 'metrics') { try { const s = globalThis.__ttLoadStrip; if (s && s.onFrame) s.onFrame(m); } catch (e) {} return true; }
        if (m && m.type === 'voice') { try { const v = globalThis.__ttVoiceCall; if (v && v.onFrame) v.onFrame(m); } catch (e) {} return true; }
        if (m && m.type === 'cid-conflict') {
          _hostCidConflict(String(m.cid || ''));
          try { console.log('[termtether/rtc] box refused this terminal: another window holds its tab id'); } catch (e) {}
          return true;
        }
        if (!m || !m.id) return false;
        const p = _ctrl.pend.get(m.id);
        if (!p) return true;
        if (m.room > 0) { p.grant(m.room); return true; }
        if (m.chunked) { p.status = m.status || 502; p.headers = m.headers || {}; p.touch(); return true; }
        if (m.c != null) { try { p.chunks.push(_unb64(m.c)); } catch (e) {} p.touch(); return true; }
        if (m.fin) { p.settle({ status: p.status, headers: p.headers, chunks: p.chunks }); return true; }
        p.settle({ status: m.status, headers: m.headers, body: m.body });
        return true;
      };
      const _off = { hash: '' };
      try { const o = window.__ttOffline; if (o && /^[a-f0-9]{64}$/.test(o.hash)) { _off.hash = o.hash; _ctrl.offHold = true; } } catch (e) {}
      const _offCheck = (hash, bundle, parts, running) => {
        if (!bundle || String(bundle.hash || '').toLowerCase() !== hash) return 'reload';
        const listed = new Set();
        ((parts && Array.isArray(parts.parts)) ? parts.parts : []).forEach((p) => (p && Array.isArray(p.pages) ? p.pages : []).forEach((g) => listed.add(String(p.name) + ' ' + String(g && g.sri))));
        return (running || []).every((r) => r && listed.has(String(r.name) + ' ' + String(r.sri))) ? 'ok' : 'reload';
      };
      const _offGet = (ctrl, path) => new Promise((resolve, reject) => {
        const id = 'o' + (++_ctrl.seq) + Date.now().toString(36);
        const rec = { chunks: [], status: 0, headers: null, done: false, wake: null, touch() {},
          fail(e) { if (rec.done) return; rec.done = true; clearTimeout(to); _ctrl.pend.delete(id); reject(e); },
          settle(r) {
            if (rec.done) return; rec.done = true; clearTimeout(to); _ctrl.pend.delete(id);
            try {
              let u8;
              if (r.chunks) { let n = 0; for (const c of r.chunks) n += c.length; u8 = new Uint8Array(n); let o = 0; for (const c of r.chunks) { u8.set(c, o); o += c.length; } }
              else u8 = r.body ? _unb64(r.body) : new Uint8Array();
              if (r.status !== 200) { resolve({ status: r.status }); return; }
              resolve(JSON.parse(new TextDecoder().decode(u8)));
            } catch (e) { resolve({ status: r.status }); }
          } };
        const to = setTimeout(() => rec.fail(new Error('timeout')), 15000);
        _ctrl.pend.set(id, rec);
        try { ctrl.send(JSON.stringify({ id, method: 'GET', path, headers: {}, body: null })); } catch (e) { rec.fail(e); }
      });
      const _offAttest = (ctrl, go, fail) => {
        if (!_ctrl.offHold) return go();
        let running = [];
        try { running = (window.__ttOfflineParts || []).slice(); } catch (e) {}
        Promise.all([_offGet(ctrl, '/__termtether/bundle-hash'), _offGet(ctrl, '/__termtether/parts')]).then(([b, p]) => {
          if (_offCheck(_off.hash, b, p, running) === 'ok') { _ctrl.offHold = false; go(); return; }
          try { localStorage.removeItem('tt_bundle_ok:' + (ttHandle() || '?')); } catch (e) {}
          let keep = false;
          try { keep = !window.dispatchEvent(new CustomEvent('tt-code-changed', { cancelable: true })); } catch (e) {}
          if (keep) { fail('code-changed'); return; }
          try { location.reload(); } catch (e) {}
        }, (e) => fail(String((e && e.message) || e)));
      };
      const _CT_SLOW_MS = 5000;
      const _tun = { reqs: 0, ok: 0, slow: 0, timeout: 0, aborted: 0, maxMs: 0 };
      const _ctApi = {
        _CT_SLOW_MS, _tun, ttHandle,
        _b64, _unb64, conn,
        get _dead() { return _dead; },
        get _deadNote() { return _deadNote; },
        get _tunFold() { return _tunFold; },
        get _pubV4() { return _pubV4; },
        get _failQFlush() { return _failQFlush; },
        get _iceRelayOnly() { return _iceRelayOnly; },
        get _perfNow() { return _perfNow; },
        get _ttPlatform() { return _ttPlatform; },
        get _ttNet() { return _ttNet; },
        get _churnReport() { return _churnReport; },
        get HEARTBEAT_MS() { return HEARTBEAT_MS; },
        get _qSampler() { return _qSampler; },
        get _qsSock() { return _qsSock; },
      };
      const _ctCtrl = Object.create(_ctApi);
      Object.defineProperty(_ctCtrl, '_ctrl', { value: _ctrl, enumerable: true });
      const { _dead, _deadNote, _lanFacts, _netBlocked, _pairTag, _pubV4, _tunFold, NET_BLOCK_K } = window.__ttCtParts.util(_ctApi);
      window.__ttNetRetry = () => { _deadNote('reset'); const r = window.__termtetherRetryNow; return !!(r && r()); };
      const _netKick = (e) => {
        try { const t = navigator.connection.type || ''; if (e && e.type === 'change' && t === _netKick.t) return; _netKick.t = t; } catch (x) {}
        if (_dead.run || _dead.nb) window.__ttNetRetry();
      };
      try { _netKick.t = navigator.connection.type || ''; } catch (e) {}
      try { window.addEventListener('online', _netKick); navigator.connection.addEventListener('change', _netKick); } catch (e) {}
      const { _ctrlFetch } = window.__ttCtParts.fetch(_ctCtrl);
      const TT_NO_TUNNEL = ['/__termtether/rtc/offer', '/__termtether/rtc/ice'];
      function _tunnelable(pathname) {
        const p = String(pathname || '');
        if (p.indexOf('/__termtether/') !== 0) return false;
        return TT_NO_TUNNEL.indexOf(p) < 0;
      }
      const _origFetch = window.fetch.bind(window);
      const _hosted = !!window.__TT_SIGNAL_HOST;
      window.fetch = function (input, init) {
        let u = null;
        const q = input && typeof input === 'object' && typeof input.url === 'string' ? input : null;
        if (_hosted || typeof input === 'string') { try { u = new URL(q ? q.url : String(input), location.href); } catch (e) {} }
        if (u && u.origin === location.origin && u.pathname.indexOf('/__termtether/') === 0) {
          const t = _tunnelable(u.pathname);
          if (t && _ctrl.dc && _ctrlSendable()) {
            if (!q) return _ctrlFetch(u.pathname + u.search, init || {});
            return Promise.resolve().then(() => new Request(q, init)).then((r) => r.arrayBuffer()
              .then((body) => window.fetch(r.url, { method: r.method, headers: r.headers, body })));
          }
          if (_hosted || (t && _ctrl.dc)) {
            return Promise.resolve(new Response(
              JSON.stringify({ ok: false, error: 'unreachable' }),
              { status: 503, headers: { 'content-type': 'application/json' } },
            ));
          }
        }
        return _origFetch(input, init);
      };
      let _voiceReadyResolve = null;
      const _voiceReady = ((typeof window.__TT_AT === 'string' && window.__TT_AT) || _linkMode)
        ? new Promise((res) => { _voiceReadyResolve = res; })
        : null;
      function _voiceSignalReady() {
        if (!_voiceReadyResolve) return;
        const r = _voiceReadyResolve; _voiceReadyResolve = null;
        try { r(true); } catch (e) {}
        try { window.dispatchEvent(new Event('ttvoice-ready')); } catch (e) {}
      }
      if (_voiceReady) {
        window.__ttVoice = {
          ready: _voiceReady,
          async call(method, path, bodyObj) {
            await _voiceReady;
            const p = String(path || '');
            if (p.indexOf('/__termtether/') !== 0 || p.indexOf('/__termtether/rtc/') === 0) {
              throw new Error('ttvoice: path must be a non-signaling /__termtether/* control path');
            }
            const init = { method: String(method || 'GET').toUpperCase() };
            if (bodyObj != null && init.method !== 'GET' && init.method !== 'HEAD') {
              init.headers = { 'content-type': 'application/json' };
              init.body = (typeof bodyObj === 'string') ? bodyObj : JSON.stringify(bodyObj);
            }
            const resp = await _ctrlFetch(p, init);
            const text = await resp.text();
            if (!resp.ok) throw Object.assign(new Error('ttvoice: HTTP ' + resp.status + (text ? ' ' + text.slice(0, 200) : '')), { status: resp.status });
            return text ? JSON.parse(text) : null;
          },
        };
      }
      const _parseCand = (s) => {
        const m = String(s || '').match(/candidate:\S+ \d+ (\S+) \d+ (\S+) (\d+) typ (\S+)/i);
        if (!m) return null;
        const c = { proto: m[1].toLowerCase(), addr: m[2], port: m[3], type: m[4].toLowerCase() };
        const ra = /\braddr (\S+)/i.exec(String(s));
        if (ra) c.raddr = ra[1];
        return c;
      };
      const _candTypes = (list) => {
        const out = [];
        if (!Array.isArray(list)) return out;
        for (const c of list) {
          let t = '';
          if (typeof c === 'string') { const m = /\btyp\s+([a-z]+)/i.exec(c); t = m ? m[1] : c; }
          else if (c && typeof c === 'object' && typeof c.type === 'string') t = c.type;
          t = String(t || '').toLowerCase();
          if (!/^[a-z]{2,12}$/.test(t)) continue;
          if (out.indexOf(t) < 0) out.push(t);
          if (out.length >= 8) break;
        }
        return out;
      };
      const FAILQ_MAX = 10;
      const _failQKey = () => { try { return 'tt.failq.' + (ttHandle() || '-'); } catch (e) { return 'tt.failq.-'; } };
      let _failQ = [];
      try { const raw = sessionStorage.getItem(_failQKey()); const a = raw ? JSON.parse(raw) : null; if (Array.isArray(a)) _failQ = a.slice(-FAILQ_MAX); } catch (e) {}
      const _failQSave = () => { try { sessionStorage.setItem(_failQKey(), JSON.stringify(_failQ)); } catch (e) {} };
      const _failQPush = (rec) => { try { _failQ.push(rec); while (_failQ.length > FAILQ_MAX) _failQ.shift(); _failQSave(); } catch (e) {} };
      const _failPost = (rec) => {
        try {
          const p = fetch('/__termtether/rtc/diag', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(rec) });
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (e) {}
      };
      let _failQFlushing = false;
      const _failQFlush = () => {
        if (_failQFlushing || !_failQ.length) return 0;
        if (!_ctrlSendable()) return 0;
        _failQFlushing = true;
        let sent = 0;
        try {
          const batch = _failQ.splice(0, _failQ.length);
          _failQSave();
          for (const rec of batch) { _failPost(rec); sent++; }
        } catch (e) {} finally { _failQFlushing = false; }
        return sent;
      };
      const { _iceCfg, _icePol, _iceRelayOnly, _linkKey, _pcRelay } = window.__ttCtParts.ice(_ctApi);
      const _STUN_ONLY = [{ urls: _endpoints().stun }];
      const CHALLENGER_MS = 12000;
      const RETRY_MS = [500, 1000, 2000, 4000, 8000, 15000];
      const NET_BLOCK_RETRY_MS = [30000, 60000];
      const ATTEMPT_MS = 12000;
      const FIRST_BYTE_MS = 3000;
      const REOPEN_MS = 3000;
      const REOPEN_MAX = 3;
      const _ttInitFrame = (captured, cols, rows) => {
        let o = null;
        try { o = captured ? JSON.parse(captured) : null; } catch (e) { o = null; }
        if (!o || typeof o !== 'object') o = { AuthToken: '' };
        if (Number.isInteger(cols) && cols > 0) o.columns = cols;
        if (Number.isInteger(rows) && rows > 0) o.rows = rows;
        return JSON.stringify(o);
      };
      function _ttInputFrame(data) {
        try {
          if (typeof data === 'string') return data.length > 0 && data.charCodeAt(0) === 0x30;
          const u8 = data instanceof ArrayBuffer ? new Uint8Array(data) : (ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null);
          return !!(u8 && u8.length && u8[0] === 0x30);
        } catch (e) { return false; }
      }
      function _stampInputEcho(data) {
        try {
          if (!_ttInputFrame(data)) return;
          const Q = window.__ttLinkQ;
          if (Q && Q.stampEcho) Q.stampEcho(_perfNow());
        } catch (e) {}
      }
      const _ttInitText = (data) => {
        try {
          if (typeof data === 'string') return data.charAt(0) === '{' ? data : null;
          const u8 = data instanceof ArrayBuffer ? new Uint8Array(data) : (ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null);
          if (!u8 || !u8.length || u8[0] !== 0x7b) return null;
          return new TextDecoder().decode(u8);
        } catch (e) { return null; }
      };
      const REPAINT_MS = 60;
      let _repaintT = null;
      const _ttRepaint = () => {
        if (_repaintT) return false;
        _repaintT = setTimeout(() => {
          _repaintT = null;
          const t = window.term;
          if (!t) return;
          try { if (t.fit) t.fit(); } catch (e) {}
          try { if (t.refresh && t.rows > 0) t.refresh(0, t.rows - 1); } catch (e) {}
        }, REPAINT_MS);
        return true;
      };
      const _transportUp = (pc) => {
        try {
          const cs = pc && pc.connectionState;
          if (cs) return cs === 'connected';
          const ice = pc && pc.iceConnectionState;
          return ice === 'connected' || ice === 'completed';
        } catch (e) { return false; }
      };
      let _parked = null;
      const _linkHold = { on: false, resume: null, cb: null, ended: false };
      const _uiHold = { on: false, resume: null, cb: null, relink: false, bg: false, wait: 0, again: false };
      const _mb = () => globalThis.__ttMultibox || null;
      const _q = (v) => { try { window.__ttParkQuiet = v; } catch (e) {} };
      const _back = () => { const m = _mb(); return m && m.isBg && m.isBg(); };
      const _beg = () => { try { const c = window.__termtetherConn; if (c && c.begin) c.begin(); } catch (e) {} };
      const _frontBeg = () => { if (_back()) return; _q(0); _beg(); };
      const _keepPeer = (pc, ctrl) => {
        const p = { pc, ctrl, at: Date.now() };
        _parked = p;
        try {
          pc.addEventListener('connectionstatechange', () => {
            const cs = pc.connectionState;
            if ((cs === 'failed' || cs === 'closed') && _parked === p) {
              _parked = null; const m = _mb(); if (m && m.parkedLost) m.parkedLost();
              if (_linkHold.on && !_linkHold.ended) _linkUnpark();
              if (_uiHold.on) _uiRelink();
            }
          });
        } catch (e) {}
        return p;
      };
      const _parkTerm = (sock, askBg) => {
        if (!sock || !sock._isTerm || sock.readyState !== 1 || _parked) return false;
        const pc = sock._pc, ctrl = sock._ctrlDc, term = sock._dc;
        if (!pc || !ctrl || ctrl.readyState !== 'open' || !_transportUp(pc)) return false;
        if (askBg !== false) { try { ctrl.send(JSON.stringify({ type: 'bg' })); } catch (e) { return false; } }
        if (sock._disarmLiveness) { try { sock._disarmLiveness(); } catch (e) {} }
        if (sock._challenger) sock._challenger.abandoned = true;
        try { clearTimeout(sock._iceGrace); } catch (e) {}
        _keepPeer(pc, ctrl);
        sock._pc = null; sock._dc = null; sock._ctrlDc = null; sock._bootRtcClaimed = false;
        if (term) { try { term.onclose = null; term.onmessage = null; term.close(); } catch (e) {} }
        try { window.__termtetherRetryNow = () => true; } catch (e) {}
        try { sock._qsAbort(); } catch (e) {}
        _q(1);
        sock.readyState = 3; sock._emit('close', { code: 1006, reason: 'parked' });
        return true;
      };
      const _unparkInto = (sock) => {
        const p = _parked; _parked = null;
        if (!p) { if (window.__ttParkQuiet === 1) _frontBeg(); return false; }
        const m = _mb();
        const pc = p.pc, ctrl = p.ctrl;
        const cold = () => {
          try { sock._abandonPeer(pc, null, ctrl, true); } catch (e) {}
          if (m && m.resumed) m.resumed('cold');
          _frontBeg();
        };
        if (!ctrl || ctrl.readyState !== 'open' || !_transportUp(pc)) { cold(); return false; }
        try { ctrl.send(JSON.stringify({ type: 'fg' })); } catch (e) {}
        pc.__ttReopens = 0;
        let term;
        try { term = pc.createDataChannel(sock._termLabel()); term.binaryType = 'arraybuffer'; } catch (e) { cold(); return false; }
        const b = { pc, term, ctrl, pending: [], reopened: true };
        term.onmessage = (e) => { b.pending.push(e.data); };
        let settled = false;
        const giveUp = () => {
          if (settled) return; settled = true; clearTimeout(t);
          try { term.close(); } catch (e) {}
          cold();
          if (sock.readyState === 0) sock._attempt();
        };
        const t = setTimeout(giveUp, REOPEN_MS);
        term.onclose = giveUp;
        if (!_back()) _q(Date.now() + 800);
        term.onopen = () => {
          if (settled) return; settled = true; clearTimeout(t);
          term.onclose = null;
          if (sock.readyState !== 0) { _q(0); try { term.close(); } catch (e) {} return; }
          try { window.__ttBootRtc = b; } catch (e) {}
          if (m && m.resumed) m.resumed('warm');
          _q(0);
          if (!sock._attachBootRtc()) {
            try { if (window.__ttBootRtc === b) window.__ttBootRtc = null; } catch (e) {}
            _frontBeg();
            sock._attempt();
          }
        };
        return true;
      };
      const _APP_HOLD_MAX = 30 * 60 * 1000;
      const _appHold = { on: false, ms: 0, resume: null };
      const _appPark = (ms) => {
        _appHold.on = true; _appHold.ms = ms;
        if (!_parked) _parkTerm(window.__termtetherSock);
        return !!_parked;
      };
      const _appRelease = () => {
        _appHold.on = true; _appHold.ms = 0;
        try { window.__termtetherRetryNow = () => true; } catch (e) {}
        const s = window.__termtetherSock;
        if (!_parked) { try { _parkTerm(s, false); } catch (e) {} }
        if (!_parked && s && s._pc) { try { if (s._dc) s._dc.close(); } catch (e) {} try { s._pc.close(); } catch (e) {} }
        const p = _parked; _parked = null;
        if (p) {
          try { p.ctrl.close(); } catch (e) {} try { p.pc.close(); } catch (e) {}
          const m = _mb(); if (m && m.parkedLost) m.parkedLost();
        }
      };
      const _appUnhold = () => {
        if (!_appHold.on) return false;
        _appHold.on = false; _appHold.ms = 0;
        const r = _appHold.resume; _appHold.resume = null;
        if (r) { try { r(); } catch (e) {} }
        if (_uiHold.on && !_parked && !_uiHold.relink) _uiRelink();
        return true;
      };
      const _appHoldMsg = (raw, hidden) => {
        let j = null;
        try { if (typeof raw === 'string' && raw.length <= 256) j = JSON.parse(raw); } catch (e) { return null; }
        if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
        const keys = Object.keys(j).sort().join(',');
        if (j.op === 'hold' && keys === 'ms,op' && Number.isInteger(j.ms) && j.ms > 0 && j.ms <= _APP_HOLD_MAX) {
          return { ev: 'parked', ok: !!hidden && _appPark(j.ms) };
        }
        if (j.op === 'release' && keys === 'op') {
          if (!hidden) return null;
          _appRelease();
          return { ev: 'released' };
        }
        return null;
      };
      function _uiUnpark() {
        _uiHold.on = false; _uiHold.relink = false; _uiHold.bg = false;
        const r = _uiHold.resume; _uiHold.resume = null;
        if (r) { try { r(); } catch (e) {} }
      }
      let _uiShowWait = false;
      function _uiRelink() {
        _uiHold.relink = true; _uiHold.bg = false;
        if (typeof document !== 'undefined' && document.hidden) {
          if (!_uiShowWait) {
            _uiShowWait = true;
            const shown = () => {
              document.removeEventListener('visibilitychange', shown); _uiShowWait = false;
              if (_uiHold.on && _uiHold.relink) _uiRelink();
            };
            try { document.addEventListener('visibilitychange', shown); } catch (e) { _uiShowWait = false; }
          }
          return;
        }
        const r = _uiHold.resume; _uiHold.resume = null;
        if (r) { try { r(); } catch (e) {} }
      }
      if (!_linkMode) {
        const ask = () => {
          if (_uiHold.wait) { _uiHold.again = true; return false; }
          const L = window.__ttVoiceLink;
          if (!L || typeof L.send !== 'function') return false;
          if (_uiHold.bg) { _uiHold.bg = false; try { L.send({ type: 'fg' }); } catch (e) {} }
          return L.send({ type: 'bg', app: true, ui: true }) === true;
        };
        try {
          Object.defineProperty(window, '__ttUiTerm', { configurable: false, enumerable: false, writable: false, value: Object.freeze({
            onLease: (fn) => { _uiHold.cb = typeof fn === 'function' ? fn : null; },
            ask,
            park: () => {
              if (_uiHold.wait) { _uiHold.again = true; return false; }
              if (_uiHold.on) return true;
              _uiHold.on = true;
              if (!_parkTerm(window.__termtetherSock, false)) { _uiHold.on = false; return false; }
              return true;
            },
            unpark: () => { _uiHold.again = false; _uiUnpark(); },
            parked: () => _uiHold.on || _uiHold.again,
            linkUp: () => (_uiHold.on ? !!_parked && _parked.ctrl.readyState === 'open' && _transportUp(_parked.pc) : _ctrlSendable()),
            pause: () => {
              _uiHold.wait++;
              if (_uiHold.on) { _uiHold.again = true; _uiUnpark(); }
              let held = true;
              return () => {
                if (!held) return;
                held = false;
                if (--_uiHold.wait || !_uiHold.again) return;
                _uiHold.again = false;
                if (!document.hidden && !_back()) ask();
              };
            },
          }) });
        } catch (e) {}
      }
      _bgApi = {
        park: () => {
          const s = window.__termtetherSock;
          if (_uiHold.on && _parked && !_uiHold.bg) {
            const c = _parked.ctrl;
            if (c && c.readyState === 'open') {
              try { c.send(JSON.stringify({ type: 'fg' })); c.send(JSON.stringify({ type: 'bg' })); _uiHold.bg = true; return 'parked'; } catch (e) {}
            }
          }
          if (_parkTerm(s)) return 'parked';
          if (s && s._isTerm && s.readyState === 1) { try { s.close(1006, 'background'); } catch (e) {} return 'closed'; }
          return 'idle';
        },
        parked: () => !!_parked,
      };
      function _linkUnpark() {
        if (_linkHold.ended) return;
        _linkHold.on = false;
        const r = _linkHold.resume; _linkHold.resume = null;
        if (r) { try { r(); } catch (e) {} }
      }
      if (_linkMode) {
        try {
          Object.defineProperty(window, '__ttLinkTerm', { configurable: false, enumerable: false, writable: false, value: Object.freeze({
            onLease: (fn) => { _linkHold.cb = typeof fn === 'function' ? fn : null; },
            park: () => {
              if (_linkHold.on) return true;
              _linkHold.on = true;
              if (!_parkTerm(window.__termtetherSock, false)) { _linkHold.on = false; return false; }
              return true;
            },
            unpark: _linkUnpark,
            parked: () => _linkHold.on,
            end: () => {
              _linkHold.ended = true; _linkHold.on = true; _linkHold.resume = null;
              try { window.__termtetherRetryNow = () => true; } catch (e) {}
              const s = window.__termtetherSock;
              let parked = false;
              try { parked = _parkTerm(s, false); } catch (e) {}
              if (!parked && s && s._pc) { try { if (s._dc) s._dc.close(); } catch (e) {} try { s._pc.close(); } catch (e) {} }
              const p = _parked; _parked = null;
              if (p) { try { p.ctrl.close(); } catch (e) {} try { p.pc.close(); } catch (e) {} }
            },
          }) });
        } catch (e) {}
      }
      const _appHoldPage = (() => {
        try { const H = window.ttHold; return !_linkMode && window.parent !== window && !!H && typeof H.postMessage === 'function'; } catch (e) { return false; }
      })();
      if (_appHoldPage) {
        try {
          const H = window.ttHold;
          const say = (o) => { try { H.postMessage(JSON.stringify(o)); } catch (e) {} };
          Object.defineProperty(window, '__ttAppHold', { configurable: false, enumerable: false, writable: false,
            value: Object.freeze({ ms: () => (_appHold.on ? _appHold.ms : 0) }) });
          H.onmessage = (e) => {
            const a = _appHoldMsg(e && e.data, typeof document !== 'undefined' && !!document.hidden);
            if (a) say(a);
          };
          document.addEventListener('visibilitychange', () => {
            if (!document.hidden && _appUnhold()) say({ ev: 'unparked' });
          });
          say({ ev: 'hi' });
        } catch (e) {}
      }
      const _ctrlSendable = () => {
        try {
          const dc = _ctrl.dc;
          if (!dc || dc.readyState !== 'open') return false;
          return !_ctrl.pc || _transportUp(_ctrl.pc);
        } catch (e) { return false; }
      };
      const _perfNow = () => { try { return performance.now(); } catch (e) { return Date.now(); } };
      let _liveSock = null, _qSampler = null;
      function _qPageVisible() {
        return typeof document === 'undefined' || !document.hidden;
      }
      function _qGateOn() {
        try { const G = window.__ttLinkQ && window.__ttLinkQ.gate; return !!(G && G.on()); } catch (e) { return false; }
      }
      function _qRun() {
        try { if (_qGateOn() && _liveSock && _liveSock.readyState === 1 && _liveSock._reportConn) _liveSock._reportConn('q'); } catch (e) {}
      }
      function _qSample() {
        try {
          const Q = window.__ttLinkQ;
          if (Q && Q.longRecent && Q.longRecent(_perfNow())) {
            if (typeof requestIdleCallback === 'function') requestIdleCallback(() => _qRun(), { timeout: 10000 });
            else setTimeout(_qRun, 0);
            return;
          }
        } catch (e) {}
        _qRun();
      }
      function _qSetLive(sock) {
        _liveSock = sock || null;
        try { if (_qSampler) _qSampler.connected(!!(_liveSock && _liveSock.readyState === 1)); } catch (e) {}
      }
      try {
        const Q = window.__ttLinkQ;
        if (Q && typeof Q.createQualitySampler === 'function') {
          _qSampler = Q.createQualitySampler({ every: (fn, ms) => setInterval(fn, ms), stop: (id) => clearInterval(id), onSample: _qSample });
          _qSampler.visible(_qPageVisible());
          if (Q.gate && Q.gate.sub) Q.gate.sub((on) => { try { _qSampler.enabled(on); } catch (e) {} });
          else _qSampler.enabled(false);
          if (typeof document !== 'undefined' && document.addEventListener) {
            document.addEventListener('visibilitychange', () => {
              try { _qSampler.visible(_qPageVisible()); } catch (e) {}
              try { if (Q.brk) { if (_qPageVisible()) Q.brk.check(); else Q.brk.hidden(); } } catch (e) {}
            });
          }
        }
        if (Q && Q.brk) {
          const _brkH = () => { try { return ttHandle() || '-'; } catch (e) { return '-'; } };
          Q.brk.start({
            store: {
              get: (k) => JSON.parse(localStorage.getItem(k + _brkH()) || 'null'),
              set: (k, v) => localStorage.setItem(k + _brkH(), JSON.stringify(v)),
              del: (k) => localStorage.removeItem(k + _brkH()),
            },
            post: (rep) => fetch('/__termtether/rtc/diag', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(rep) })
              .then((r) => !!(r && r.ok)),
            idle: (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 10000 }) : setTimeout(fn, 0)),
            wall: () => Date.now(),
            dev: () => _ttPlatform(),
          });
        }
      } catch (e) {}
      const { _authSettleMs, _churn, _churnReport, _load, _switchByte, _ttNet, _ttPlatform } = window.__ttCtParts.report(_ctApi);

      class RtcOrWs extends EventTarget {
        constructor(url, protocols) {
          super();
          this.url = String(url); this.protocol = ''; this.extensions = ''; this.binaryType = 'blob'; this.bufferedAmount = 0;
          this.readyState = 0;
          this._t = null; this._ws = null; this._pc = null; this._dc = null; this._settled = false; this._timer = null; this._iceGrace = null; this._protocols = protocols;
          this._isTerm = this.url.indexOf('/ws') >= 0;
          if (this._isTerm) {
            if (_qsSock && _qsSock !== this) { try { _qsSock._qsAbort(); } catch (e) {} }
            _qsSock = this; this._race(protocols);
          }
          else this._useWs(new Orig(url, protocols));
        }
        ttSendable() {
          if (this.readyState !== 1 || !this._t) return false;
          if (this._t === this._ws) return !!(this._ws && this._ws.readyState === 1);
          if (this._t === this._dc) return !!(this._dc && this._dc.readyState === 'open') && !this._keyGate;
          return false;
        }
        send(data) {
          const no = () => { if (this._isTerm) { try { window.__ttRetry.drop(data); } catch (e) {} } return false; };
          if (this._isTerm && !this._initFrame) { const s = _ttInitText(data); if (s) this._initFrame = s; }
          if (this._isTerm && (this._wakeHold || this._wakeDoubt) && _ttInputFrame(data)) {
            if (this._wakeHold && typeof this._wakeHold.drop === 'function') { try { this._wakeHold.drop(); } catch (e) {} }
            return no();
          }
          const g = this._keyGate;
          if (g && _ttInputFrame(data)) {
            if (!g.shown) { g.shown = 1; conn('stall', 'terminal starting · typing is not sent'); }
            return no();
          }
          if (this._t && this._t === this._ws) {
            if (!this._ws || this._ws.readyState !== 1) return no();
            try { this._ws.send(data); } catch (e) { return no(); }
          } else if (this._t && this._t === this._dc && this._dc.readyState === 'open') {
            try { this._dc.send((data instanceof ArrayBuffer || ArrayBuffer.isView(data)) ? data : String(data)); } catch (e) { return no(); }
          } else return no();
          if (this._isTerm) { try { _stampInputEcho(data); } catch (e) {} try { window.__ttRetry.sent(data); } catch (e) {} }
          return true;
        }
        close(code, reason) {
          try { this._qsAbort(); } catch (e) {}
          if (_qsSock === this) _qsSock = null;
          try { if (this._isTerm && _liveSock === this) _qSetLive(null); } catch (e) {}
          this.readyState = 2;
          try { clearTimeout(this._iceGrace); } catch (e) {}
          try { clearTimeout(this._retry); } catch (e) {}
          try { clearTimeout(this._timer); } catch (e) {}
          try { clearTimeout(this._doa); } catch (e) {}
          if (typeof this._clearReportTimers === 'function') this._clearReportTimers();
          try { if (window.__termtetherRetryNow) window.__termtetherRetryNow = null; } catch (e) {}
          if (this._disarmLiveness) { try { this._disarmLiveness(); } catch (e) {} }
          if (this._challenger) this._challenger.abandoned = true;
          try { this._ws && this._ws.close(code, reason); } catch (e) {}
          try { this._dc && this._dc.close(); } catch (e) {}
          try { this._pc && this._pc.close(); } catch (e) {}
          this.readyState = 3; this._emit('close', { code: code || 1000, reason: reason || '' });
        }
        _emit(type, extra, inflated) {
          const d = this._dc, x = !inflated && type === 'message' && d && this._t === d ? extra.data : null;
          let f;
          if (x) {
            d.__ttRx = (d.__ttRx || 0) + (typeof x === 'string' ? new TextEncoder().encode(x).length : x.byteLength || 0);
            if (!d.__ttAckT && this._pc && this._pc.__ttAck) d.__ttAckT = setTimeout(() => { d.__ttAckT = 0; if (d.readyState === 'open') try { d.send('\x06' + d.__ttRx); } catch (e) {} }, 100);
            if (!d.__ttZ && this._pc && this._pc.__ttZ) try { d.send('\x06z'); d.__ttZ = 1; } catch (e) {}
            if (d.__ttZ && x instanceof ArrayBuffer && new Uint8Array(x)[0] === 122) f = async () => {
              const u = new Uint8Array(x, 1);
              let i = 0;
              const r = new ReadableStream({ pull(c) { if (i < u.length) c.enqueue(u.subarray(i, i += 1024)); else c.close(); } }, { highWaterMark: 0 }).pipeThrough(new DecompressionStream('deflate-raw')).getReader(), parts = [];
              for (let n = 0, c; !(c = await r.read()).done; parts.push(c.value)) if ((n += c.value.byteLength) > 1048576) { r.cancel().catch(() => {}); throw new Error('z: over cap'); }
              return { data: await new Blob(parts).arrayBuffer() };
            };
          }
          if (f || (this._zq && !inflated)) {
            if ((this._zqN | 0) >= 256) return;
            this._zqN = (this._zqN | 0) + 1;
            const t = this._t;
            const q = this._zq = Promise.resolve(this._zq).then(f || (() => extra)).then((e) => { if (type !== 'message' || this._t === t) this._emit(type, e, 1); }).catch(() => {}).then(() => {
              this._zqN = (this._zqN | 0) > 0 ? (this._zqN | 0) - 1 : 0;
              if (this._zq === q) this._zq = null;
            });
            return;
          }
          if (type === 'message') { this._rx = (this._rx | 0) + 1; window.__ttDoaN = 0; }
          if (type === 'message' && this._isTerm) { try { const Q = window.__ttLinkQ; if (Q && Q.closeEcho) Q.closeEcho(_perfNow()); } catch (e) {} }
          if (type === 'message' && this._replayQuiet) this._replayQuiet = false;
          if (type === 'message' && this._keyGate) {
            if (this._keyGate.shown && !this._wakeDoubt) { conn('unstall'); if (this._wakeHold) this._wakeHold.shown = false; }
            this._keyGate = null;
          }
          if (type === 'message' && this._resetDue) {
            this._resetDue = false;
            try { const xt = window.term; if (xt && xt.reset) xt.reset(); } catch (e) {}
          }
          if (type === 'message' && !this._gotByte) { this._gotByte = true; conn('firstByte'); _switchByte(); }
          if (type === 'message' && this._isTerm && typeof _deadNote === 'function') _deadNote('byte');
          if (type === 'message' && this._repaintDue) { this._repaintDue = false; _ttRepaint(); }
          const ev = type === 'message' ? new MessageEvent('message', { data: extra.data }) : Object.assign(new Event(type), extra || {});
          if (typeof this['on' + type] === 'function') { try { this['on' + type](ev); } catch (e) {} }
          this.dispatchEvent(ev);
          if (type === 'message' && this._isTerm) { try { window.__ttRetry.output(); } catch (e) {} }
        }
        _keepCtrl(pc) {
          const ctrl = this._ctrlDc;
          if (this._pc !== pc || !ctrl) return;
          clearTimeout(this._timer); clearTimeout(this._retry);
          this._gen = (this._gen || 0) + 1;
          this._tries = 0;
          this._pc = null; this._dc = null; this._ctrlDc = null;
          if (_parked) this._abandonPeer(pc, null, ctrl, true);
          else _keepPeer(pc, ctrl);
          _uiHold.relink = false;
          _q(1);
          conn('up', { cls: (typeof _pcRelay === 'function' && _pcRelay(pc)) ? 'turn' : 'direct' });
          this._attempt();
        }
        _win() {
          if (this._settled) return; this._settled = true; clearTimeout(this._timer);
          if (typeof _linkHold !== 'undefined' && _linkHold.ended) { try { if (this._pc) this._pc.close(); } catch (e) {} return; }
          clearTimeout(this._retry); try { if (window.__termtetherRetryNow) window.__termtetherRetryNow = null; } catch (e) {}
          this._t = this._dc;
          this.readyState = 1; this.protocol = 'tty';
          try { if (this._isTerm) _qSetLive(this); } catch (e) {}
          _load.ctrlAuthToSettleMs = _authSettleMs(_load.authAt, _perfNow()); _load.authAt = null;
          if (typeof _deadNote === 'function') _deadNote('win');
          try { console.log('[termtether/rtc] terminal transport = WebRTC direct'); } catch (e) {}
          try { const xt = window.term; if (xt && xt.fit) xt.fit(); } catch (e) {}
          this._repaintDue = true;
          this._emit('open');
          try { if (globalThis.__ttContention) globalThis.__ttContention.up(); } catch (e) {}
          try { this._qsSettled(); } catch (e) {}
          this._reportConn('open');
          _failQFlush();
          if (typeof this._clearReportTimers === 'function') this._clearReportTimers();
          this._reportTimers = [
            setTimeout(() => this._reportConn('late'), 2000),
            setTimeout(() => this._reportConn('late'), 5000),
            setTimeout(() => this._reportConn('settle'), 9000),
          ];
          clearTimeout(this._doa);
          const doaMs = FIRST_BYTE_MS << Math.min(window.__ttDoaN | 0, 2);
          this._doa = setTimeout(() => {
            if (this._gotByte || this.readyState !== 1 || this._t !== this._dc) return;
            try { console.log('[termtether/rtc] settled but no terminal byte in ' + doaMs + 'ms — dead on arrival'); } catch (e) {}
            window.__ttDoaN = (window.__ttDoaN | 0) + 1;
            this._rtcDead('no-first-byte');
          }, doaMs);
        }
        _iceSnap(pc) {
          const p = pc || this._pc;
          try { return { ice: (p && p.iceConnectionState) || '', gather: (p && p.iceGatheringState) || '' }; } catch (e) { return { ice: '', gather: '' }; }
        }
        _reportFail(reason, snap) {
          try {
            const d = window.__ttDiag || {};
            const r = String(reason || 'unknown').slice(0, 80);
            if (typeof _deadNote === 'function') _deadNote('end', r);
            let s = snap;
            if (!s) { const live = this._iceSnap(); s = (live.ice === 'closed' && this._lastIce) ? this._lastIce : live; }
            const body = {
              phase: 'failed',
              reason: r,
              sel: d.sel || '',
              remoteTypes: _candTypes(d.remoteTypes),
              succNonRelay: !!d.succNonRelay,
              turnAllocated: !!d.turnAllocated,
              localCands: _candTypes(d.localCands),
              relay: d.relayCapState || undefined,
              lk: (typeof _linkKey === 'function' && this._pc) ? _linkKey(this._pc) : undefined,
              icePol: typeof _pcRelay === 'function' ? _icePol(this._pc ? _pcRelay(this._pc) : _iceRelayOnly()) : undefined,
              ice: s.ice,
              gather: s.gather,
              pairs: d.pairs,
              dev: _ttPlatform(),
              net: _ttNet(),
              churn: _churnReport(),
            };
            try {
              const dd = (window.__ttDiag = window.__ttDiag || {});
              (dd.fails = dd.fails || []).push({ at: Date.now(), reason: r, ice: s.ice, gather: s.gather });
              while (dd.fails.length > FAILQ_MAX) dd.fails.shift();
            } catch (e) {}
            if (r === 'sign-in') return;
            if (_ctrlSendable()) { _failQFlush(); _failPost(body); return; }
            _failQPush(body);
          } catch (e) {}
        }
        async _reportConn(phase) {
          if (phase === 'q') { try { const G = window.__ttLinkQ && window.__ttLinkQ.gate; if (!G || !G.on()) return; } catch (e) { return; } }
          let info = null;
          let diag = null;
          let ctype = '';
          let lanHost = false;
          let statsReport = null;
          let selfAt = null;
          const LH = window.__ttLanHint;
          const onDc = !!(this._pc && this._dc && this._t === this._dc);
          if (onDc) {
            const statPc = this._pc;
            try {
              const s = await statPc.getStats();
              if (phase === 'q') selfAt = _perfNow();
              statsReport = s;
              const byId = {}; s.forEach((r) => { byId[r.id] = r; });
              let selId = null; s.forEach((r) => { if (r.type === 'transport' && r.selectedCandidatePairId) selId = r.selectedCandidatePairId; });
              const rank = (t) => (t === 'relay' ? 2 : (t === 'host' ? 0 : 1));
              const pairs = []; const remoteTypes = []; let best = null; let bestPair;
              s.forEach((r) => {
                if (r.type === 'candidate-pair') {
                  const l = byId[r.localCandidateId], rem = byId[r.remoteCandidateId];
                  const lt = l && l.candidateType;
                  pairs.push({ st: r.state, nom: !!r.nominated, sel: !!r.selected || r.id === selId, lt, rt: rem && rem.candidateType, pr: l && l.protocol,
                    bs: r.bytesSent, br: r.bytesReceived, rq: r.requestsSent, rs: r.responsesReceived });
                  const active = selId ? (r.id === selId) : (r.selected || (r.nominated && r.state === 'succeeded'));
                  const rt = rem && rem.candidateType, eff = rt === 'relay' ? 'relay' : lt;
                  if (active && lt && (best === null || rank(eff) < rank(best))) {
                    best = eff;
                    if (typeof _pairTag === 'function') bestPair = _pairTag(lt, rt, (lt === 'relay' && l.relayProtocol) || l.protocol);
                  }
                }
                if (r.type === 'remote-candidate' && remoteTypes.indexOf(r.candidateType) < 0) remoteTypes.push(r.candidateType);
                if (r.type === 'remote-candidate' && r.candidateType === 'host' && LH && LH.privateV4(r.address || r.ip)) lanHost = true;
              });
              ctype = best || '';
              if (ctype && this._pc === statPc && this._t === this._dc && typeof this._qsLive === 'function') { try { this._qsLive(ctype === 'relay' ? 'relay' : 'direct'); } catch (e) {} }
              if (this.readyState !== 3 && typeof _deadNote === 'function') { _deadNote('pair', bestPair); _deadNote('stats', s); }
              const succNonRelay = pairs.some((p) => p.st === 'succeeded' && p.lt && p.lt !== 'relay' && p.rt !== 'relay');
              if (this.readyState !== 3 && typeof _deadNote === 'function') { if (succNonRelay) _deadNote('direct'); if (lanHost) _deadNote('lan'); }
              diag = { remoteTypes, succNonRelay, active: ctype, pairs: pairs.slice(0, 24) };
              if (typeof _linkKey === 'function') { diag.lk = _linkKey(this._pc); diag.icePol = _icePol(_pcRelay(this._pc)); }
            } catch (e) {}
            info = (ctype === 'relay')
              ? { cls: 'turn', direct: false, title: 'Proxied via TURN relay (end-to-end encrypted)' }
              : { cls: 'direct', direct: true, title: 'Direct peer-to-peer' + (ctype ? ' (' + ctype + ')' : '') };
            if (ctype) this._lastSel = info.cls;
          }
          if (phase === 'q') {
            try {
              if (selfAt == null) selfAt = _perfNow();
              const Q = window.__ttLinkQ;
              let q = {};
              if (Q) {
                const snap = (statsReport && Q.readPairStats) ? Q.readPairStats(statsReport) : null;
                if (Q.deltaStats) q = Q.deltaStats(this._qPrev, snap) || {};
                if (snap) this._qPrev = snap;
                const now = _perfNow();
                const echo = Q.takeEcho ? Q.takeEcho(now) : null;
                if (echo) { q.echoP50 = echo.p50; q.echoP95 = echo.p95; q.echoMax = echo.max; }
                const lg = Q.takeLong ? Q.takeLong() : null;
                if (lg && lg.n) { q.longN = lg.n; if (lg.max != null) q.longMax = lg.max; }
                const wr = Q.takeWrite ? Q.takeWrite() : null;
                if (wr && wr.max != null) q.writeMs = wr.max;
                const bt = Q.takeBeat ? Q.takeBeat() : null;
                if (bt && bt.ms != null) q.beatMs = bt.ms;
                if (typeof _churn.lastStallMs === 'number' && _churn.lastStallMs !== this._qStallSeen) {
                  this._qStallSeen = _churn.lastStallMs;
                  q.stallMs = _churn.lastStallMs;
                }
              }
              try {
                const origin = (typeof performance !== 'undefined' && typeof performance.timeOrigin === 'number' && performance.timeOrigin > 0)
                  ? performance.timeOrigin
                  : (typeof _churn.since === 'number' ? _churn.since : null);
                if (origin != null) {
                  const age = (Date.now() - origin) / 60000;
                  if (age >= 0 && age <= 1e9) q.pageAgeMin = Math.round(age);
                }
              } catch (e) {}
              if (Q) {
                const self = _perfNow() - selfAt;
                if (self >= 0 && self <= 1e9) q.selfMs = Math.round(self * 10) / 10;
                if (Q.noteSelf) Q.noteSelf(self);
                if (Q.brk) Q.brk.q(q);
              }
              if (!diag && onDc) diag = { remoteTypes: [], succNonRelay: false, pairs: [] };
              if (diag) diag.q = q;
            } catch (e) {}
          }
          if (info && this.readyState !== 3 && phase !== 'q') conn('up', info);
          if (info) { try { window.__ttDiag = Object.assign(window.__ttDiag || {}, { sel: info.cls, title: info.title }, diag || {}); } catch (e) {} }
          if (phase === 'settle' && diag && this.readyState === 1 && LH) {
            const lf = typeof _lanFacts === 'function' ? _lanFacts() : {};
            if (ctype === 'relay' && this._gotByte && lf.delivered) {
              const lh = await LH.judge({ sameNat: lf.sameNat, remotePrivateHost: lanHost, succNonRelay: diag.succNonRelay });
              if (lh && this.readyState === 1 && this._t === this._dc) { diag.lanHint = lh; conn('lanHint', { browser: LH.browser(), sure: lh === 'certain' }); }
            } else if (ctype && ctype !== 'relay') conn('lanHint', null);
          }
          let qBeacon = null;
          try {
            if (typeof this._qs === 'function') {
              const qq = this._qs();
              const b = qq && qq.beacon ? qq.beacon() : null;
              if (b && (b.qswitch === 'relay' || b.qswitch === 'direct')) qBeacon = { qswitch: b.qswitch, qreason: b.qreason };
            }
          } catch (e) {}
          try { if (diag) fetch('/__termtether/rtc/diag', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ sel: (info && info.cls) || '', phase, dev: _ttPlatform(), net: _ttNet(), churn: _churnReport(), relay: (window.__ttDiag || {}).relayCapState }, diag, qBeacon || {})) }); } catch (e) {}
          if (phase !== 'q' && !this._beaconed && (phase === 'settle' || this._beaconDue)) {
            const cls = onDc ? (ctype ? info.cls : this._lastSel) : null;
            if (cls) {
              this._beaconed = true; this._beaconDue = false;
              try { fetch('/__termtether/rtc/stat', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ transport: cls, dev: _ttPlatform() }) }); } catch (e) {}
            } else if (this._pc && this.readyState !== 3) this._beaconDue = true;
            else { this._beaconed = true; this._beaconDue = false; }
          }
        }
        _useWs(ws) {
          this._ws = ws; ws.binaryType = 'arraybuffer';
          ws.onopen = () => { if (this._settled) return; this._settled = true; this._t = ws; this.readyState = 1; this._emit('open'); };
          ws.onmessage = (e) => { if (this._t === ws) this._emit('message', { data: e.data }); };
          ws.onclose = (e) => { if (this._t === ws && this.readyState !== 3) { this.readyState = 3; this._emit('close', { code: e.code, reason: e.reason }); } };
          ws.onerror = () => {};
        }
        _attachBootRtc() {
          if (typeof _ctrl !== 'undefined' && _ctrl.offHold) return false;
          const b = window.__ttBootRtc;
          if (!b || !b.term || b.term.readyState !== 'open') return false;
          try { const st = b.pc && b.pc.iceConnectionState; if (st === 'failed' || st === 'closed') return false; } catch (e) { return false; }
          if (typeof _iceRelayOnly === 'function' && _iceRelayOnly() && !_pcRelay(b.pc)) {
            try { if (window.__ttBootRtc === b) window.__ttBootRtc = null; } catch (e) {}
            this._abandonPeer(b.pc, b.term, b.ctrl, true);
            return false;
          }
          try { if (window.__ttBootRtc === b) window.__ttBootRtc = null; } catch (e) {}
          try { const at = window.__ttCtrlAuthAt; window.__ttCtrlAuthAt = null; if (typeof at === 'number') _load.authAt = at; } catch (e) {}
          this._pc = b.pc;
          this._dc = b.term;
          this._keyGate = b.reopened ? {} : null;
          const pending = (b.pending || []).splice(0);
          if (b.ctrl) {
            const ctrl = b.ctrl;
            _ownCtrl(ctrl, null, b.pc);
            ctrl.onclose = () => _releaseCtrl(ctrl);
            ctrl.onmessage = (e) => { _ctrlReply(_ctrlParse(e.data)); };
            this._ctrlDc = ctrl;
          }
          this._dc.onmessage = (e) => {
            if (!this._settled) { pending.push(e.data); return; }
            if (this._t === this._dc) this._emit('message', { data: e.data });
          };
          const term = this._dc;
          term.onclose = () => this._termClosed(term);
          this._termReady = true;
          this._armLiveness(b.pc, b.term);
          this._bootRtcClaimed = true;
          setTimeout(() => {
            if (this.readyState === 2 || this.readyState === 3) return;
            this._win();
            while (pending.length) this._emit('message', { data: pending.shift() });
          }, 0);
          return true;
        }
        _race(protocols) {
          if (this._attachBootRtc()) return;
          conn('begin');
          const ds = typeof _netBlocked === 'function' ? _dead.run | 0 : 0, nb = ds && _netBlocked(_dead);
          const ladder = nb ? RETRY_MS.concat(NET_BLOCK_RETRY_MS) : RETRY_MS;
          this._tries = Math.max(window.__ttDoaN | 0, ds, nb ? RETRY_MS.length + ds - NET_BLOCK_K : 0);
          if (!this._tries) { this._attempt(); return; }
          window.__termtetherRetryNow = () => { clearTimeout(this._retry); this._attempt(); return true; };
          const wait = nextDelay(ladder[Math.min(this._tries, ladder.length) - 1], Math.random());
          conn('stall', 'reconnecting in ' + Math.round(wait / 1000) + 's');
          this._retry = setTimeout(() => this._attempt(), wait);
        }
        _attempt() {
          if ((globalThis.__ttContention && globalThis.__ttContention.isHeld())) {
            const handled = () => true;
            window.__termtetherRetryNow = handled;
            globalThis.__ttContention.onRelease(() => { this._tries = 0; this._attempt(); });
            return;
          }
          if (typeof _linkHold !== 'undefined' && _linkHold.on) {
            const held = () => true;
            window.__termtetherRetryNow = held;
            _linkHold.resume = () => { if (this.readyState !== 0) return; this._tries = 0; this._attempt(); };
            return;
          }
          if (typeof _uiHold !== 'undefined' && _uiHold.on && !_uiHold.relink) {
            const held = () => true;
            window.__termtetherRetryNow = held;
            _uiHold.resume = () => { if (this.readyState !== 0) return; this._tries = 0; this._attempt(); };
            return;
          }
          if (typeof _appHold !== 'undefined' && _appHold.on) {
            const held = () => true;
            window.__termtetherRetryNow = held;
            _appHold.resume = () => { if (this.readyState !== 0) return; this._tries = 0; this._attempt(); };
            return;
          }
          const mbx = globalThis.__ttMultibox;
          if (mbx && (mbx.held ? mbx.held() : (mbx.isBg && mbx.isBg()))) {
            const held = () => true;
            window.__termtetherRetryNow = held;
            mbx.onFg(() => { if (this.readyState !== 0) return; this._tries = 0; this._attempt(); });
            return;
          }
          if (typeof _parked !== 'undefined' && _unparkInto(this)) return;
          const gen = this._gen = (this._gen || 0) + 1;
          window.__termtetherRetryNow = () => { if (this._settled || this.readyState === 3) return false; clearTimeout(this._retry); this._tries = 0; this._attempt(); return true; };
          clearTimeout(this._timer);
          this._timer = setTimeout(() => {
            if (gen !== this._gen || this._settled || this.readyState === 3) return;
            if (this._needsTrust || this._gistDown || this._secBlocked || this._signingIn === gen) return;
            const snap = this._iceSnap(this._pc);
            this._abandonPeer(this._pc, this._dc, this._ctrlDc);
            this._fail(gen, snap);
          }, ATTEMPT_MS);
          this._startRtc().catch(() => this._fail(gen));
        }
        _missAuth() {
          try {
            if (this._idHost() && this._k === 5 && !this._secBlocked && (window.__ttDiag || {}).turnAllocated) window.__ttIceRetry = 1;
          } catch (e) {}
        }
        _fail(gen, snap) {
          if (gen !== this._gen) return;
          this._gen++;
          clearTimeout(this._timer);
          if (this._settled || this.readyState === 3) return;
          if (typeof this._clearReportTimers === 'function') this._clearReportTimers();
          if (this._pc && typeof this._abandonPeer === 'function') {
            try { this._abandonPeer(this._pc, this._dc, this._ctrlDc); } catch (e) {}
          }
          if (this._needsTrust) { this._reportFail('needs-trust', snap); conn('trustBox', this._trustInfo || {}); return; }
          if (this._gistDown) { this._reportFail('gist-unreachable', snap); conn('gistDown', this._gistDownInfo || {}); return; }
          if (this._secBlocked) { this._reportFail('sign-in', snap); conn('signIn', this._signInUrl()); return; }
          this._reportFail('attempt-failed', snap);
          this._missAuth?.();
          if ((globalThis.__ttContention && globalThis.__ttContention.isHeld())) { this._attempt(); return; }
          conn('step', 'direct', 'failed');
          const wait = nextDelay(RETRY_MS[Math.min(this._tries++, RETRY_MS.length - 1)], Math.random());
          conn('stall', 'reconnecting in ' + Math.round(wait / 1000) + 's');
          clearTimeout(this._retry);
          this._retry = setTimeout(() => this._attempt(), wait);
        }
        _idHost() {
          return String(window.__TT_ID_HOST || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
        }
        _accessToken() { return _accessToken(); }
        _relayCap() {
          try {
            const k = ttRelayKey();
            const c = localStorage.getItem(k);
            if (!c) return '';
            const exp = Number(String(c).split('.')[0]);
            if (!exp || (Date.now() / 1000) > exp - 30) { localStorage.removeItem(k); return ''; }
            return c;
          } catch (e) { return ''; }
        }
        async _remintRelay(why) {
          const R = window.__ttRelayRemint;
          if (!R) return '';
          const r = await R.remint({ why, idHost: this._idHost(), storeKey: ttRelayKey() });
          if (r && r.next === 'use') return r.cap;
          if (r && r.next === 'signin') { this._secBlocked = true; clearTimeout(this._timer); conn('signIn', this._signInUrl()); throw new Error('sign-in required'); }
          if (r && r.next === 'retry') throw new Error('relay re-mint: offline');
          return '';
        }
        async _signInAgain(gen) {
          const S = window.__ttSignInAgain;
          if (!S || typeof S.run !== 'function') return false;
          this._signingIn = gen;
          let ok = false;
          let cap = null;
          try { ok = (await Promise.race([S.run(), new Promise((r) => { cap = setTimeout(() => r(false), 30e3); })])) === true; } catch (e) {}
          clearTimeout(cap);
          if (this._signingIn === gen) this._signingIn = 0;
          if (gen !== this._gen || this._settled || this.readyState === 3) return true;
          if (!ok || !this._accessToken()) return false;
          this._tries = 0;
          this._attempt();
          return true;
        }
        _signInUrl() {
          const host = this._idHost();
          if (host) {
            const h = ttHandle() || '';
            let re = false;
            try { const at = Number(localStorage.getItem(ttAtKey() + ':reissue')) || 0; re = at > 0 && Date.now() - at < 7 * 864e5 && Date.now() >= at; } catch (e) {}
            return 'https://' + host + '/bridge2?origin=' + encodeURIComponent(location.origin) + (h ? '&h=' + encodeURIComponent(h) : '') + (re ? '&fresh=1' : '');
          }
          const hn = location.hostname;
          const base = /^(sh|t)\./i.test(hn) ? hn.split('.').slice(1).join('.') : hn;
          return 'https://' + (base || hn) + '/__auth/start?ret=' + encodeURIComponent(location.href);
        }
        _termClosed(dc) {
          if (this._t !== dc || this.readyState === 3) return;
          if (this.readyState === 1 && this._reopenTerm()) return;
          try { this._qsAbort(); } catch (e) {}
          this.readyState = 3;
          this._abandonPeer(this._pc, this._dc, this._ctrlDc);
          this._emit('close', { code: 1006, reason: 'dc closed' });
        }
        _reopenTerm() {
          if ((globalThis.__ttContention && globalThis.__ttContention.lost('term-closed'))) return false;
          const pc = this._pc, ctrl = this._ctrlDc;
          if (!pc || !ctrl || ctrl.readyState !== 'open' || !_transportUp(pc)) return false;
          const n = (pc.__ttReopens || 0) + 1;
          if (n > REOPEN_MAX) return false;
          pc.__ttReopens = n;
          let term;
          try { term = pc.createDataChannel(this._termLabel()); term.binaryType = 'arraybuffer'; } catch (e) { return false; }
          try { console.log('[termtether/rtc] terminal channel closed, transport up — re-opening on the same peer (' + n + '/' + REOPEN_MAX + ')'); } catch (e) {}
          conn('stall', 'terminal channel closed');
          const b = { pc, term, ctrl, pending: [], reopened: true };
          term.onmessage = (e) => { b.pending.push(e.data); };
          let settled = false;
          const giveUp = (why) => {
            if (settled) return; settled = true; clearTimeout(t);
            try { term.close(); } catch (e) {}
            if (this.readyState !== 1) return;
            this._rtcDead(why);
            this._abandonPeer(pc, this._dc, ctrl);
          };
          const t = setTimeout(() => giveUp('reopen-timeout'), REOPEN_MS);
          term.onclose = () => giveUp('reopen-closed');
          term.onopen = () => {
            if (settled) return; settled = true; clearTimeout(t);
            if (this.readyState !== 1) { try { term.close(); } catch (e) {} return; }
            term.onclose = null;
            if (this._disarmLiveness) { try { this._disarmLiveness(); } catch (e) {} }
            this._pc = null; this._dc = null; this._ctrlDc = null; this._bootRtcClaimed = false;
            try { window.__ttBootRtc = b; } catch (e) {}
            const standDown = () => true;
            try { window.__termtetherRetryNow = standDown; } catch (e) {}
            setTimeout(() => {
              try {
                if (window.__termtetherRetryNow === standDown) window.__termtetherRetryNow = null;
                if (window.__ttBootRtc === b) { window.__ttBootRtc = null; term.close(); }
              } catch (e) {}
            }, REOPEN_MS);
            try { this._qsAbort(); } catch (e) {}
            try { if (_liveSock === this) _qSetLive(null); } catch (e) {}
            this.readyState = 3; this._emit('close', { code: 1006, reason: 'dc closed' });
          };
          return true;
        }
        _rtcDead(reason) {
          clearTimeout(this._iceGrace);
          clearTimeout(this._doa);
          if (typeof this._clearReportTimers === 'function') this._clearReportTimers();
          if (this._bootRtcClaimed) { try { window.__ttBootRtc = null; } catch (e) {} this._bootRtcClaimed = false; }
          if (this._t === this._dc) {
            if (this.readyState === 3) return;
            try { this._qsAbort(); } catch (e) {}
            try { console.log('[termtether/rtc] data channel dead (' + reason + ') — reconnecting'); } catch (e) {}
            this._reportFail(reason || 'ice-dead');
            (globalThis.__ttContention && globalThis.__ttContention.lost(reason || 'ice-dead'));
            conn('down');
            try { if (_liveSock === this) _qSetLive(null); } catch (e) {}
            this.readyState = 3; this._dropPeer(); this._emit('close', { code: 1006, reason });
          } else if (!this._settled && this.readyState !== 3) {
            try { this._qsAbort(); } catch (e) {}
            this._reportFail(reason || 'ice-dead');
            this._missAuth?.();
            (globalThis.__ttContention && globalThis.__ttContention.lost(reason || 'ice-dead'));
            conn('down');
            try { if (_liveSock === this) _qSetLive(null); } catch (e) {}
            this.readyState = 3; this._dropPeer(); this._emit('close', { code: 1006, reason });
          }
        }
        _dropPeer() {
          if (this._pc) this._abandonPeer(this._pc, this._dc, this._ctrlDc);
        }
        _clearReportTimers() {
          const t = this._reportTimers;
          if (!t) return;
          for (let i = 0; i < t.length; i++) clearTimeout(t[i]);
          this._reportTimers = null;
        }
        _abandonPeer(pc, dc, ctrl, keepLiveness) {
          if (pc) {
            try {
              const snap = this._iceSnap(pc);
              if (!(snap && snap.ice === 'closed' && this._lastIce && this._lastIce.ice && this._lastIce.ice !== 'closed')) this._lastIce = snap;
            } catch (e) {}
            try { pc.onicecandidate = null; } catch (e) {}
            try { pc.oniceconnectionstatechange = null; } catch (e) {}
          }
          if (!keepLiveness && this._disarmLiveness) { try { this._disarmLiveness(); } catch (e) {} }
          _releaseCtrl(ctrl);
          try { ctrl && ctrl.close(); } catch (e) {}
          try { dc && dc.close(); } catch (e) {}
          try { pc && pc.close(); } catch (e) {}
        }
        async _startRtc() {
          this._k = 0;
          const rtcGen = this._gen;
          conn('step', 'direct', 'signaling');
          const oidc = !!this._idHost();
          const STUN_ONLY = _STUN_ONLY;
          if (_ctrl.revoked) { this._secBlocked = true; clearTimeout(this._timer); conn('signIn', this._signInUrl()); throw new Error('sign-in required'); }
          let accessToken = '', relayCap = '';
          if (oidc) {
            accessToken = this._accessToken();
            relayCap = this._relayCap();
            if (!accessToken && typeof this._signInAgain === 'function' && await this._signInAgain(rtcGen)) throw new Error('sign-in: handed on');
            if (!accessToken) { this._secBlocked = true; clearTimeout(this._timer); conn('signIn', this._signInUrl()); throw new Error('sign-in required'); }
            if (!relayCap) relayCap = await this._remintRelay('missing');
            else _relayNote('stored', 'stored');
          }
          const iceT = this._sig('ice');
          let cfg = null;
          let iceProviders = null;
          let iceSignal = 'ok';
          const iceOpts = iceT.cross ? { cache: 'no-store', credentials: 'include' } : { cache: 'no-store' };
          const iceGet = (cap) => fetch(iceT.url, (oidc && cap) ? Object.assign({}, iceOpts, { headers: { 'x-tt-relay': cap } }) : iceOpts);
          let iceResp = null;
          try { iceResp = await iceGet(relayCap); } catch (e) { if (!oidc) throw e; }
          if (oidc && iceResp && iceResp.status === 401) {
            const fresh = await this._remintRelay('refused');
            if (fresh) {
              relayCap = fresh;
              try { iceResp = await iceGet(fresh); } catch (e) { iceResp = null; }
              if (iceResp && iceResp.status === 401) _relayNote('rejected', 'refused after re-mint → STUN only');
            }
          }
          try {
            if (!iceResp) throw new Error('/ice fetch failed');
            if (iceResp.status === 401 && !oidc) { this._secBlocked = true; clearTimeout(this._timer); conn('signIn', this._signInUrl()); throw new Error('sign-in required'); }
            if (iceResp.ok) {
              const raw = await iceResp.json();
              const qs = window.__ttQSwitch;
              iceProviders = (raw && raw.providers) || null;
              cfg = qs && qs.sanitizeIce ? qs.sanitizeIce(raw) : null;
            }
            else iceSignal = 'http-' + iceResp.status;
          } catch (e) { if (!oidc) throw e; iceSignal = 'error'; }
          if (rtcGen !== this._gen) return;
          if (!cfg) {
            cfg = { iceServers: STUN_ONLY };
            if (iceSignal === 'ok') iceSignal = 'stun-fallback';
          }
          this._hadTurn = (cfg.iceServers || []).some((s) => [].concat(s.urls || []).some((u) => /^turns?:/i.test(String(u))));
          this._k = this._hadTurn ? 1 : 0;
          this._qsBase = cfg;
          if (typeof _iceCfg === 'function') cfg = _iceCfg(cfg);
          try {
            const turnServers = [];
            (cfg.iceServers || []).forEach((s) => [].concat(s.urls || []).forEach((u) => { if (/^turns?:/i.test(String(u))) turnServers.push(String(u)); }));
            window.__ttDiag = Object.assign(window.__ttDiag || {}, { turnServers, localCands: [], turnAllocated: false, iceProviders, iceSignal });
          } catch (e) {}
          if (typeof _deadNote === 'function') _deadNote('begin');
          const pc = new RTCPeerConnection(cfg);
          if (this._pc && !this._settled) {
            try { this._abandonPeer(this._pc, this._dc, this._ctrlDc); } catch (e) {}
          }
          this._pc = pc;
          const termLabel = this._termLabel();
          const ctrlOnly = typeof _uiHold !== 'undefined' && _uiHold.on && _uiHold.relink;
          const dc = ctrlOnly ? null : pc.createDataChannel(termLabel); this._dc = dc;
          if (dc) { dc.binaryType = 'arraybuffer'; this._armLiveness(pc, dc); }
          let authOk = !oidc;
          const winIfReady = () => {
            if (!authOk || _ctrl.offHold || this._settled) return;
            if (ctrlOnly) this._keepCtrl(pc); else if (this._termReady) this._win();
          };
          try {
            const ctrl = pc.createDataChannel('ctrl'); ctrl.binaryType = 'arraybuffer';
            ctrl.onopen = () => {
              if (oidc) { _load.authAt = _perfNow(); try { ctrl.send(JSON.stringify({ type: 'auth', token: accessToken })); } catch (e) {} }
              else _offAttest(ctrl, () => { _ownCtrl(ctrl, null, pc); if (ctrlOnly) winIfReady(); }, () => this._abandonPeer(pc, dc, ctrl));
            };
            ctrl.onclose = () => _releaseCtrl(ctrl);
            ctrl.onmessage = (e) => {
              const m = _ctrlParse(e.data);
              if (m && m.type === 'auth') {
                if (m.ok) { authOk = true; try { const S = window.__ttSignInAgain; if (S && S.rearm) S.rearm(); } catch (er) {} try { localStorage.removeItem(ttAtKey() + ':reissue'); } catch (er) {} this._k |= 2; _offAttest(ctrl, () => { _ownCtrl(ctrl, null, pc); winIfReady(); _voiceSignalReady(); }, () => this._abandonPeer(pc, dc, ctrl)); }
                else {
                  this._secBlocked = true;
                  try { localStorage.removeItem(ttAtKey()); if (m.why === 'revoked-before' || typeof m.why !== 'string') localStorage.setItem(ttAtKey() + ':reissue', String(Date.now())); } catch (er) {}
                  clearTimeout(this._timer); conn('signIn', this._signInUrl()); this._abandonPeer(pc, dc, ctrl);
                }
                return;
              }
              _ctrlReply(m);
            };
            this._ctrlDc = ctrl;
          } catch (e) {}
          if (dc) dc.onopen = () => { this._termReady = true; winIfReady(); };
          if (dc) {
            dc.onmessage = (e) => { if (this._t === dc) this._emit('message', { data: e.data }); };
            dc.onclose = () => this._termClosed(dc);
          }
          const cands = [];
          pc.onicecandidate = (e) => {
            if (!e.candidate) return;
            cands.push({ candidate: e.candidate.candidate, mid: e.candidate.sdpMid });
            try {
              const c = _parseCand(e.candidate.candidate);
              if (c) { const d = (window.__ttDiag = window.__ttDiag || {}); (d.localCands = d.localCands || []).push(c); if (c.type === 'relay') d.turnAllocated = true;
                if (c.type === 'srflx' && typeof _pubV4 === 'function' && _pubV4(c.addr)) { try { this._qsSrflx(c.addr); } catch (e2) {} } }
            } catch (_e) {}
          };
          await this._offerAndVerify(pc, cands, { oidc, dc, ctrlDc: this._ctrlDc });
          if (rtcGen === this._gen) this._k |= 4;
        }

        async _startChallenger() {
          const iceCfg = this._qsIce || { iceServers: _STUN_ONLY };
          this._qsIce = null;
          const waitMs = this._qsWait || CHALLENGER_MS;
          this._qsWait = 0;
          const quietRace = !!this._qsQuiet;
          this._qsQuiet = false;
          const pc = new RTCPeerConnection(iceCfg);
          const oidc = !!this._idHost();
          let ctrl = null;
          const proven = new Promise((res, rej) => {
            const t = setTimeout(() => rej(new Error('challenger timeout')), waitMs);
            const ok = () => { clearTimeout(t); res(); };
            const no = (why) => { clearTimeout(t); rej(new Error(why)); };
            ctrl = pc.createDataChannel('ctrl'); ctrl.binaryType = 'arraybuffer';
            ctrl.onopen = () => {
              if (!oidc) return ok();
              try { ctrl.send(JSON.stringify({ type: 'auth', token: this._accessToken() })); } catch (e) { no('challenger auth send'); }
            };
            ctrl.onmessage = (e) => {
              const m = _ctrlParse(e.data);
              if (m && m.type === 'auth') return m.ok ? ok() : no('challenger auth rejected');
              if (m && m.type === 'pong' && (this._qsAltBeat || this._qsBusy)) {
                const st = this._qsAltBeat;
                this._qsAltBeat = null;
                if (st) {
                  try {
                    const ms = noteBeatPong(st, (typeof _perfNow === 'function' ? _perfNow() : Date.now()));
                    const q = (typeof this._qs === 'function') ? this._qs() : null;
                    if (q && q.noteAltBeat && ms != null && ms < 30000) q.noteAltBeat(ms, Date.now());
                  } catch (e) {}
                }
                return;
              }
              _ctrlReply(m);
            };
            ctrl.onclose = () => no('challenger ctrl closed');
          });
          const cands = [];
          pc.onicecandidate = (e) => { if (e.candidate) cands.push({ candidate: e.candidate.candidate, mid: e.candidate.sdpMid }); };
          try {
            await this._offerAndVerify(pc, cands, { oidc, dc: null, ctrlDc: ctrl, quiet: true, keepLiveness: true });
            await proven;
          } catch (e) { this._abandonPeer(pc, null, ctrl, true); if (!quietRace) conn('step', 'resume', 'failed'); throw e; }
          if (!quietRace) conn('step', 'resume', 'verified');
          return { pc, ctrl };
        }
        _raceChallenger(incumbent, opts) {
          if (this._challenger) return;
          if ((globalThis.__ttContention && globalThis.__ttContention.isHeld())) return;
          if (this._qsBusy || this._qsWon) return;
          if (!this._settled || this.readyState !== 1) return;
          if (typeof _pcRelay === 'function' && _pcRelay(this._pc)) return;
          if (typeof document !== 'undefined' && document.hidden) return;
          const c = { abandoned: false };
          this._challenger = c;
          conn('step', 'resume', 'racing');
          const prevRetry = window.__termtetherRetryNow;
          const standDown = () => true;
          try { window.__termtetherRetryNow = standDown; } catch (e) {}
          const done = () => {
            if (this._challenger === c) this._challenger = null;
            try { if (window.__termtetherRetryNow === standDown) window.__termtetherRetryNow = prevRetry; } catch (e) {}
          };
          this._startChallenger().then((won) => {
            const heard = opts && typeof opts.heard === 'function';
            const back = heard ? !!opts.heard() : incumbent && (incumbent.iceConnectionState === 'connected' || incumbent.iceConnectionState === 'completed');
            if (c.abandoned || back || this.readyState !== 1) {
              conn('step', 'resume', back ? 'recovered' : 'failed');
              this._abandonPeer(won.pc, null, won.ctrl, true);
              done(); return;
            }
            this._promoteChallenger(won);
            conn('step', 'resume', 'won');
            done();
          }).catch(() => { conn('step', 'resume', 'failed'); done(); });
        }
        _promoteChallenger(won) {
          try { this._qsAbort(); } catch (e) {}
          if (this._challenger) this._challenger.abandoned = true;
          this._t = null;
          this._abandonPeer(this._pc, this._dc, this._ctrlDc);
          const pc = won.pc;
          const dc = pc.createDataChannel(this._termLabel()); dc.binaryType = 'arraybuffer';
          this._pc = pc; this._dc = dc; this._ctrlDc = won.ctrl; this._termReady = false;
          dc.onopen = () => {
            const replayed = this._replayInit(dc);
            if (replayed === false) {
              try { console.log('[termtether/rtc] init replay failed — giving up the swapped channel'); } catch (e) {}
              this._t = dc;
              this._rtcDead('replay-failed');
              this._abandonPeer(pc, dc, won.ctrl);
              return;
            }
            this._t = dc; this._termReady = true;
            this._keyGate = {};
            _ownCtrl(won.ctrl, null, pc);
            won.ctrl.onclose = () => _releaseCtrl(won.ctrl);
            conn('unstall');
            this._reportConn('open');
            this._armLiveness(pc, dc);
            if (replayed === true) {
              this._replayQuiet = true;
              clearTimeout(this._doa);
              const watched = dc;
              const doaMs = FIRST_BYTE_MS << Math.min(window.__ttDoaN | 0, 2);
              this._doa = setTimeout(() => {
                if (!this._replayQuiet || this.readyState !== 1 || this._t !== watched) return;
                try { console.log('[termtether/rtc] swapped channel delivered no byte in ' + doaMs + 'ms — dead'); } catch (e) {}
                window.__ttDoaN = (window.__ttDoaN | 0) + 1;
                this._rtcDead('replay-no-byte');
              }, doaMs);
            }
          };
          dc.onmessage = (e) => { if (this._t === dc) this._emit('message', { data: e.data }); };
          dc.onclose = () => this._termClosed(dc);
        }
        _replayInit(dc) {
          const xt = window.term;
          try { if (xt && xt.fit) xt.fit(); } catch (e) {}
          const frame = _ttInitFrame(this._initFrame, xt && xt.cols, xt && xt.rows);
          try { dc.send(new TextEncoder().encode(frame)); } catch (e) { return false; }
          this._resetDue = true;
          this._repaintDue = true;
          try { console.log('[termtether/rtc] terminal channel swapped — re-initialising ttyd'); } catch (e) {}
          return true;
        }
        _termLabel() {
          let termLabel = 'term';
          try {
            const cid = _hostCid();
            if (cid && /^[A-Za-z0-9._-]{1,64}$/.test(cid)) termLabel += '&cid=' + cid + _hostCidArgs();
            const p = new URLSearchParams(location.search);
            const sess = p.get('ws') || p.getAll('arg').find((x) => String(x).indexOf('cid:') !== 0) || (sessionStorage.getItem('termtetherTabWs') || '');
            if (sess && /^[A-Za-z0-9._-]{1,60}$/.test(sess)) termLabel += '&ws=' + sess;
          } catch (e) {}
          return termLabel;
        }
        async _offerAndVerify(pc, cands, o) {
          const oidc = !!(o && o.oidc), dc = o && o.dc, ctrlDc = o && o.ctrlDc;
          const gen = this._gen;
          const say = (o && o.quiet) ? () => {} : conn;
          say('step', 'direct', 'gathering');
          await pc.setLocalDescription(await pc.createOffer());
          const g0 = typeof _perfNow === 'function' ? _perfNow() : 0;
          if (pc.iceGatheringState !== 'complete') await _gatherWait(pc, cands, 1500, 300);
          if (typeof _load === 'object') _load.gatherMs = Math.round(_perfNow() - g0);
          say('step', 'direct', 'negotiating');
          const offerT = this._sig('offer');
          // SAFETY: per-connection nonce the box signs with dtls. A CSPRNG or a throw, never Math.random.
          const _nonce = crypto.randomUUID();
          const offerBody = JSON.stringify({ sdp: pc.localDescription.sdp, candidates: cands, nonce: _nonce });
          const offerOpts = { method: 'POST', headers: { 'content-type': 'application/json' }, cache: 'no-store', body: offerBody };
          if (offerT.cross) offerOpts.credentials = 'include';
          const relayCap = oidc ? this._relayCap() : '';
          if (relayCap) offerOpts.headers['x-tt-relay'] = relayCap;
          let offerResp = await fetch(offerT.url, offerOpts);
          if (offerResp.status === 504) {
            const e504 = await offerResp.clone().json().catch(() => null);
            if (e504 && e504.error === 'box send failed') {
              await new Promise((r) => setTimeout(r, 1500));
              if (pc.signalingState === 'closed' || this.readyState === 3 || gen !== this._gen) throw new Error('offer retry skipped: attempt no longer live');
              offerResp = await fetch(offerT.url, offerOpts);
            }
          }
          if (offerResp.status === 401) {
            if (oidc) { try { localStorage.removeItem(ttAtKey()); } catch (e) {} }
            const why = await offerResp.text().catch(() => '');
            if (String(why).trim() === 'relay cap required') { try { localStorage.removeItem(ttRelayKey()); } catch (e) {} }
            this._secBlocked = true; clearTimeout(this._timer); conn('signIn', this._signInUrl()); throw new Error('sign-in required');
          }
          const ans = await offerResp.json().catch(() => null);
          if (!ans || !ans.sdp) { say('step', 'direct', 'failed'); throw new Error('no answer'); }
          {
            const owner = String(window.__TT_OWNER || '').trim();
            const v = ans.identity
              ? await this._verifyBox(ans.identity, ans.sdp, owner, _nonce).catch((e) => ({ ok: false, reason: 'verify-error:' + ((e && e.message) || e) }))
              : { ok: false, reason: 'no-attestation' };
            if (v && v.reason === 'needs-trust') {
              this._needsTrust = true; this._trustInfo = v; this._secBlocked = true;
              this._abandonPeer(pc, dc, ctrlDc, o && o.keepLiveness);
              throw new Error('box needs trust');
            }
            if (v && v.reason === 'key-changed') {
              this._needsTrust = true; this._trustInfo = v; this._secBlocked = true;
              this._abandonPeer(pc, dc, ctrlDc, o && o.keepLiveness);
              throw new Error('box key changed');
            }
            if (v && String(v.reason || '').indexOf('gist-unreachable') === 0) {
              this._gistDown = true; this._gistDownInfo = v; this._secBlocked = true;
              this._abandonPeer(pc, dc, ctrlDc, o && o.keepLiveness);
              throw new Error('github gist unreachable');
            }
            if (!v.ok) { this._secBlocked = true; say('step', 'direct', 'identity-rejected:' + v.reason); this._abandonPeer(pc, dc, ctrlDc, o && o.keepLiveness); throw new Error('box identity verification failed: ' + v.reason); }
            say('step', 'direct', v.pinned ? 'identity-ok-pinned' : (v.gistChecked === false && v.fromCache ? 'identity-ok-cached' : 'identity-ok'));
          }
          await pc.setRemoteDescription({ type: 'answer', sdp: ans.sdp });
          if (!(o && o.quiet) && typeof _deadNote === 'function') _deadNote('answer', ans);
          for (const c of ans.candidates || []) { try { await pc.addIceCandidate({ candidate: c.candidate, sdpMid: c.mid }); } catch (e) {} }
        }
        _sig(kind) {
          const host = String(window.__TT_SIGNAL_HOST || '').trim().replace(/^wss?:\/\//i, '').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
          if (host) {
            const handle = ttHandle();
            return { url: 'https://' + host + '/' + kind + '?handle=' + encodeURIComponent(handle), cross: true };
          }
          return { url: '/__termtether/rtc/' + kind, cross: false };
        }

        async _fetchGist(id, opts) {
          const ownerHint = (opts && opts.owner) ? String(opts.owner).trim() : '';
          const GIST_BUDGET_MS = 12000;
          const asked = Number(opts && opts.budgetMs);
          const overallMs = (asked > 0 && asked < GIST_BUDGET_MS) ? asked : GIST_BUDGET_MS;
          const deadline = Date.now() + overallMs;
          const remain = () => Math.max(0, deadline - Date.now());
          const soft = (why) => {
            const w = String(why || '');
            return w === 'rate-limited' || w === 'secondary-limit' || w === 'timeout' || w === 'unreachable' || /^http-5\d\d$/.test(w);
          };
          const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
          const bounded = async (ms, run) => {
            const slice = Math.min(ms, remain());
            if (slice <= 0) return { ok: false, reason: 'timeout' };
            const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
            let timer;
            const timeout = new Promise((resolve) => {
              timer = setTimeout(() => { try { ctrl && ctrl.abort(); } catch (e) {} resolve({ ok: false, reason: 'timeout' }); }, slice);
            });
            const work = (async () => {
              try { return await run(ctrl ? ctrl.signal : undefined); }
              catch (e) { return { ok: false, reason: (e && e.name === 'AbortError') ? 'timeout' : 'unreachable' }; }
            })();
            try { return await Promise.race([work, timeout]); }
            finally { clearTimeout(timer); }
          };
          const once = (ms) => bounded(ms, async (signal) => {
            const r = await fetch(_ghApi() + '/gists/' + encodeURIComponent(id), {
              cache: 'no-store',
              headers: { Accept: 'application/vnd.github+json' },
              signal: signal,
            });
            if (r.status === 403 || r.status === 429) {
              const retry = Number(r.headers.get('retry-after')) || 0;
              if (retry > 0) return { ok: false, reason: 'secondary-limit', retryAfter: retry };
              if (r.headers.get('x-ratelimit-remaining') === '0') {
                const reset = Number(r.headers.get('x-ratelimit-reset')) || 0;
                return { ok: false, reason: 'rate-limited', resetAt: reset, limit: r.headers.get('x-ratelimit-limit') || '' };
              }
            }
            if (r.status === 403 || r.status === 429 || r.status === 503 || r.status >= 500) return { ok: false, reason: 'http-' + r.status };
            if (!r.ok) return { ok: false, reason: 'not-found' };
            return { ok: true, gist: await r.json() };
          });
          let got = await once(10000);
          if (got.ok || !soft(got.reason)) return got;
          if (remain() < 200) return got;
          await sleep(Math.min(400, remain()));
          if (opts && typeof opts.onRetry === 'function') { try { opts.onRetry('api'); } catch (e) {} }
          got = await once(5000);
          if (got.ok || !soft(got.reason)) return got;
          if (remain() < 200) return got;
          if (ownerHint && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(ownerHint)) {
            const rawUrls = [
              _ghRaw() + '/' + encodeURIComponent(ownerHint) + '/' + encodeURIComponent(id) + '/raw/data.json',
              _ghRaw() + '/' + encodeURIComponent(ownerHint) + '/' + encodeURIComponent(id) + '/raw/',
            ];
            for (let i = 0; i < rawUrls.length; i++) {
              const leg = await bounded(5000, async (signal) => {
                const r = await fetch(rawUrls[i], { cache: 'no-store', signal: signal });
                if (r.status === 404) return { ok: false, reason: 'not-found' };
                if (!r.ok) return { ok: false, reason: 'http-' + r.status };
                const text = await r.text();
                return { ok: true, gist: { owner: { login: ownerHint }, files: { 'data.json': { content: text } } }, via: 'raw' };
              });
              if (leg.ok) return leg;
              if (leg.reason !== 'not-found' && leg.reason !== 'timeout' && leg.reason !== 'unreachable') break;
            }
          }
          return got;
        }
        async _peekGist(att, ownerLogin, opts) {
          if (!att || !att.gist || !/^[0-9a-f]+$/i.test(String(att.gist))) return { reached: false, matched: false, owner: '', why: 'no-id' };
          const got = await this._fetchGist(att.gist, {
            owner: ownerLogin || '',
            budgetMs: opts && opts.budgetMs,
            onRetry: (leg) => {
              try {
                if (typeof conn === 'function') conn('step', { phase: 'gist', detail: 'retrying GitHub…', leg: leg });
                else if (this._conn && typeof this._conn.step === 'function') this._conn.step('gist', 'retrying GitHub…');
              } catch (e) {}
            },
          });
          if (!got.ok) return { reached: false, matched: false, owner: '', why: got.reason, resetAt: got.resetAt || 0, limit: got.limit || '', retryAfter: got.retryAfter || 0 };
          const g = got.gist;
          const f = g && g.files && (g.files['data.json'] || Object.values(g.files)[0]);
          let pub; try { pub = f && JSON.parse(f.content).k; } catch { pub = null; }
          const matched = !!(g && g.owner && pub && att.pub
            && pub.kty === att.pub.kty && pub.crv === att.pub.crv && pub.x === att.pub.x && pub.y === att.pub.y);
          let owner = '';
          if (matched) {
            const login = String(g.owner.login || '');
            if (/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) owner = login;
          }
          return { reached: true, matched: matched && !!owner, owner: owner, why: '' };
        }
        _gistOwnerCacheKey(h) { return 'tt_gist_owner:' + (_ttValidHandle(h) || ttHandle() || '?'); }
        _readGistOwnerCache(handle, keyId, gistId) {
          try {
            if (!keyId || !gistId) return null;
            const raw = sessionStorage.getItem(this._gistOwnerCacheKey(handle));
            if (!raw) return null;
            const o = JSON.parse(raw);
            if (!o || o.keyId !== keyId) return null;
            if (!o.gistId || o.gistId !== String(gistId)) return null;
            if (!o.owner || typeof o.at !== 'number') return null;
            if (o.at > Date.now()) return null;
            if (Date.now() - o.at > 60 * 60 * 1000) return null;
            return o;
          } catch (e) { return null; }
        }
        _writeGistOwnerCache(handle, keyId, gistId, owner) {
          const o = String(owner || '').trim();
          if (!handle || !keyId || !gistId || !o) return;
          try {
            sessionStorage.setItem(this._gistOwnerCacheKey(handle), JSON.stringify({
              keyId: keyId, gistId: String(gistId), owner: o, at: Date.now(),
            }));
          } catch (e) {}
        }
        _clearGistOwnerCache(handle) {
          try { sessionStorage.removeItem(this._gistOwnerCacheKey(handle)); } catch (e) {}
          this._clearOwnerStamps(handle);
        }
        _gistIdKey(h) { return 'tt_gistid:' + (_ttValidHandle(h) || ttHandle() || '?'); }
        _rememberedGistId(handle, keyId) {
          if (!handle || !keyId) return '';
          const pick = (raw) => {
            try {
              const o = JSON.parse(raw || 'null');
              if (!o || o.keyId !== keyId) return '';
              const id = String(o.gistId || '');
              return /^[0-9a-f]+$/i.test(id) ? id : '';
            } catch (e) { return ''; }
          };
          let id = '';
          try { id = pick(localStorage.getItem(this._gistIdKey(handle))); } catch (e) {}
          if (id) return id;
          try { return pick(sessionStorage.getItem(this._gistOwnerCacheKey(handle))); } catch (e) { return ''; }
        }
        _dropOwnerAnchor(handle) {
          try { localStorage.removeItem(ttOwnerKey(handle)); } catch (e) {}
          try { window.__TT_OWNER = ''; } catch (e) {}
        }
        _ownerOkKey(h) { return 'tt_ownerok:' + (_ttValidHandle(h) || ttHandle() || '?'); }
        _ownerGraceKey(h) { return 'tt_ownergrace:' + (_ttValidHandle(h) || ttHandle() || '?'); }
        _ownerStampFresh(raw, keyId, maxMs) {
          const OWNER_CLOCK_SKEW_MS = 5 * 60 * 1000;
          try {
            const o = JSON.parse(raw);
            if (!o || o.keyId !== keyId || typeof o.at !== 'number' || !isFinite(o.at)) return false;
            const age = Date.now() - o.at;
            return age >= -OWNER_CLOCK_SKEW_MS && age < maxMs;
          } catch (e) { return false; }
        }
        _writeOwnerLiveOk(handle, keyId) {
          if (!handle || !keyId) return;
          try {
            localStorage.setItem(this._ownerOkKey(handle), JSON.stringify({ keyId: keyId, at: Date.now() }));
            localStorage.removeItem(this._ownerGraceKey(handle));
          } catch (e) {}
        }
        _clearOwnerStamps(handle) {
          try { localStorage.setItem(this._ownerGraceKey(handle), JSON.stringify({ keyId: '', at: 0 })); } catch (e) {}
          try { localStorage.removeItem(this._ownerOkKey(handle)); } catch (e) {}
        }
        _staleOwnerAllowed(handle, keyId) {
          const OWNER_STALE_MAX_MS = 7 * 24 * 60 * 60 * 1000;
          const OWNER_GRACE_MS = 24 * 60 * 60 * 1000;
          try {
            const ok = localStorage.getItem(this._ownerOkKey(handle));
            if (ok !== null) return this._ownerStampFresh(ok, keyId, OWNER_STALE_MAX_MS);
            const g = localStorage.getItem(this._ownerGraceKey(handle));
            if (g === null) {
              localStorage.setItem(this._ownerGraceKey(handle), JSON.stringify({ keyId: keyId, at: Date.now() }));
              return true;
            }
            return this._ownerStampFresh(g, keyId, OWNER_GRACE_MS);
          } catch (e) { return false; }
        }
        _storedOwner(handle) {
          try { return String(localStorage.getItem(ttOwnerKey(handle)) || '').trim(); } catch (e) { return ''; }
        }
        _gistSoftFail(why) {
          const w = String(why || '');
          return w === 'rate-limited' || w === 'secondary-limit' || w === 'timeout' || w === 'unreachable' || /^http-5\d\d$/.test(w);
        }
        async _discoverAttestGist(login, pub) {
          const owner = String(login || '').trim();
          if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) return { kind: 'prompt', why: 'bad-login' };
          const PAGES = 2, PER = 100, MAX_READ = 6, BUDGET = 2500, LIST_MAX = 4000000, GIST_MAX = 524288, FILE_MAX = 16384;
          const deadline = Date.now() + BUDGET;
          const remain = () => Math.max(0, deadline - Date.now());
          const bounded = async (ms, run) => {
            const slice = Math.min(ms, remain());
            if (slice <= 0) return { ok: false, reason: 'timeout' };
            const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
            let timer;
            const timeout = new Promise((resolve) => {
              timer = setTimeout(() => { try { ctrl && ctrl.abort(); } catch (e) {} resolve({ ok: false, reason: 'timeout' }); }, slice);
            });
            const work = (async () => {
              try { return await run(ctrl ? ctrl.signal : undefined); }
              catch (e) { return { ok: false, reason: (e && e.name === 'AbortError') ? 'timeout' : 'unreachable' }; }
            })();
            try { return await Promise.race([work, timeout]); }
            finally { clearTimeout(timer); }
          };
          const cap = async (r, max) => {
            const n = Number(r.headers.get('content-length')) || 0;
            if (n > max) { try { if (r.body && r.body.cancel) r.body.cancel(); } catch (e) {} return null; }
            const rd = r.body && r.body.getReader && r.body.getReader();
            if (!rd) { const t = await r.text(); return t.length > max ? null : t; }
            const ps = []; let u = 0;
            for (;;) {
              const s = await rd.read();
              if (s.done) break;
              u += s.value.byteLength;
              if (u > max) { try { rd.cancel(); } catch (e) {} return null; }
              ps.push(s.value);
            }
            const b = new Uint8Array(u); let o = 0;
            for (let i = 0; i < ps.length; i++) { b.set(ps[i], o); o += ps[i].byteLength; }
            return new TextDecoder().decode(b);
          };
          const classify = (status, headers) => {
            if (status === 403 || status === 429) {
              const retry = Number(headers.get('retry-after')) || 0;
              if (retry > 0) return { ok: false, reason: 'secondary-limit' };
              if (headers.get('x-ratelimit-remaining') === '0') return { ok: false, reason: 'rate-limited' };
            }
            if (status === 404) return { ok: false, reason: 'not-found' };
            if (status < 200 || status >= 300) return { ok: false, reason: 'http-' + status };
            return null;
          };
          const sameKey = (k) => !!(k && pub && k.kty === pub.kty && k.crv === pub.crv && k.x === pub.x && k.y === pub.y);
          const otherKey = (k) => !!(k && typeof k.kty === 'string' && typeof k.crv === 'string' && typeof k.x === 'string' && typeof k.y === 'string' && !sameKey(k));
          let sawOther = false, reads = 0;
          for (let page = 1; page <= PAGES; page++) {
            const listed = await bounded(1500, async (signal) => {
              const r = await fetch(_ghApi() + '/users/' + encodeURIComponent(owner) + '/gists?per_page=' + PER + '&page=' + page, {
                cache: 'no-store', redirect: 'error', headers: { Accept: 'application/vnd.github+json' }, signal: signal,
              });
              const bad = classify(r.status, r.headers);
              if (bad) return bad;
              const text = await cap(r, LIST_MAX);
              if (text == null) return { ok: false, reason: 'truncated' };
              let body; try { body = JSON.parse(text); } catch (e) { return { ok: false, reason: 'unreachable' }; }
              if (!Array.isArray(body)) return { ok: false, reason: 'unreachable' };
              return { ok: true, gists: body };
            });
            if (!listed.ok) {
              if (listed.reason === 'not-found' && page === 1) return { kind: 'none' };
              if (sawOther) return { kind: 'prompt', why: listed.reason || 'unreachable' };
              if (listed.reason === 'not-found') break;
              return { kind: this._gistSoftFail(listed.reason) ? 'soft' : 'prompt', why: listed.reason || 'unreachable' };
            }
            const rows = listed.gists;
            for (let i = 0; i < rows.length; i++) {
              const g = rows[i];
              if (!g || g.public === false || g.description) continue;
              const id = String(g.id || '');
              if (!/^[0-9a-f]{1,64}$/i.test(id) || !(g.files && g.files['data.json'])) continue;
              if (reads >= MAX_READ) return { kind: 'prompt', why: 'truncated' };
              reads++;
              const got = await bounded(Math.min(1200, remain() || 1), async (signal) => {
                const r = await fetch(_ghApi() + '/gists/' + encodeURIComponent(id), {
                  cache: 'no-store', redirect: 'error', headers: { Accept: 'application/vnd.github+json' }, signal: signal,
                });
                const bad = classify(r.status, r.headers);
                if (bad) return bad;
                const text = await cap(r, GIST_MAX);
                if (text == null) return { ok: false, reason: 'truncated' };
                let gist; try { gist = JSON.parse(text); } catch (e) { return { ok: false, reason: 'unreachable' }; }
                return { ok: true, gist: gist };
              });
              if (!got.ok) {
                if (got.reason === 'not-found') continue;
                if (sawOther) return { kind: 'prompt', why: got.reason || 'unreachable' };
                return { kind: this._gistSoftFail(got.reason) ? 'soft' : 'prompt', why: got.reason || 'unreachable' };
              }
              const who = got.gist && got.gist.owner && String(got.gist.owner.login || '');
              if (!who || who.toLowerCase() !== owner.toLowerCase()) continue;
              let parsed = null;
              try {
                const f = got.gist.files && got.gist.files['data.json'];
                const raw = f && f.content;
                if (typeof raw !== 'string' || raw.length > FILE_MAX) { parsed = null; }
                else parsed = JSON.parse(raw);
              } catch (e) { parsed = null; }
              if (!parsed || typeof parsed.fp !== 'string' || parsed.fp.indexOf('SHA256:') !== 0) continue;
              if (sameKey(parsed.k)) return { kind: 'this', gistId: id };
              if (otherKey(parsed.k)) sawOther = true;
            }
            if (rows.length < PER) return sawOther ? { kind: 'other' } : { kind: 'none' };
          }
          return { kind: 'prompt', why: 'truncated' };
        }
        async _verifyBox(att, answerSdp, ownerLogin, nonce) {
          try {
            if (!att || att.alg !== 'ES256' || !att.pub || !att.dtls || !att.sig) return { ok: false, reason: 'malformed' };
            const b64url = (s) => { const b = atob(String(s).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(String(s).length / 4) * 4, '=')); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };
            const fps = []; const fpRe = /^a=fingerprint:(\S+)\s+([0-9A-Fa-f:]+)/gim; let fm;
            while ((fm = fpRe.exec(String(answerSdp || '')))) fps.push(fm[1].toLowerCase() + ' ' + fm[2].toUpperCase());
            if (!fps.length) return { ok: false, reason: 'no-dtls' };
            if (fps.some((f) => f !== String(att.dtls))) return { ok: false, reason: 'dtls-mismatch' };
            const want = String(nonce || '');
            if (!want || att.nonce == null || att.nonce === '') return { ok: false, reason: 'nonce-missing' };
            if (String(att.nonce) !== want) return { ok: false, reason: 'nonce-mismatch' };
            const signed = String(att.dtls) + '\n' + want;
            const key = await crypto.subtle.importKey('jwk', att.pub, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
            const sigOk = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64url(att.sig), new TextEncoder().encode(signed));
            if (!sigOk) return { ok: false, reason: 'bad-sig' };
            const fp = 'SHA256:' + btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', await crypto.subtle.exportKey('spki', key))))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
            if (att.fp != null && att.fp !== '' && String(att.fp) !== fp) return { ok: false, reason: 'fp-mismatch' };
            const handle = ttHandle();
            const keyId = JSON.stringify({ kty: att.pub.kty, crv: att.pub.crv, x: att.pub.x, y: att.pub.y });
            let gistId = (att.gist && /^[0-9a-f]+$/i.test(String(att.gist))) ? String(att.gist) : '';
            const attGist = gistId;
            let hadPin = false, pinMismatch = false;
            try {
              const prev = localStorage.getItem(ttBoxKey(handle));
              if (prev) {
                if (prev !== keyId) pinMismatch = true;
                else hadPin = true;
              }
            } catch (e) { /* empty */ }
            if (!gistId && hadPin && !pinMismatch) {
              const rid = this._rememberedGistId(handle, keyId);
              if (rid) gistId = rid;
            }
            const discoverFor = async (gone) => {
              const anchor = this._storedOwner(handle);
              const pageOwner = String(ownerLogin || '').trim();
              if (!anchor || (pageOwner && anchor.toLowerCase() !== pageOwner.toLowerCase())) return null;
              const found = await this._discoverAttestGist(anchor, att.pub);
              let pinNow = '';
              try { pinNow = localStorage.getItem(ttBoxKey(handle)) || ''; } catch (e) { pinNow = keyId; }
              const anchorNow = this._storedOwner(handle);
              if (pinNow !== keyId || anchorNow.toLowerCase() !== anchor.toLowerCase()) {
                return { res: { ok: false, reason: 'needs-trust', fp: fp, keyId: keyId, handle: handle, gistOwner: anchorNow || anchor, gistChecked: false, gistFromCache: false, gistWhy: 'raced', gistId: '' } };
              }
              const ridNow = this._rememberedGistId(handle, keyId);
              if (ridNow && ridNow !== gone) return { id: ridNow };
              if (found && found.kind === 'this' && /^[0-9a-f]{1,64}$/i.test(String(found.gistId || ''))) return { id: String(found.gistId) };
              if (found && found.kind === 'none') {
                this._clearGistOwnerCache(handle);
                try { localStorage.removeItem(this._gistIdKey(handle)); } catch (e) {}
                this._dropOwnerAnchor(handle);
                return { res: { ok: true, pinned: false, gistChecked: false, fromCache: false } };
              }
              if (found && found.kind === 'other') { this._clearGistOwnerCache(handle); return { res: { ok: false, reason: 'gist-key-mismatch' } }; }
              const why = (found && found.why) || 'unreachable';
              if (found && found.kind === 'soft' && this._gistSoftFail(why) && pageOwner
                  && anchor.toLowerCase() === pageOwner.toLowerCase() && this._staleOwnerAllowed(handle, keyId)) {
                return { res: { ok: true, pinned: false, gistChecked: false, fromCache: true } };
              }
              return { res: { ok: false, reason: 'needs-trust', fp: fp, keyId: keyId, handle: handle, gistOwner: anchor, gistChecked: false, gistFromCache: false, gistWhy: why, gistId: '' } };
            };
            if (!gistId && hadPin && !pinMismatch) {
              const d = await discoverFor('');
              if (d && d.res) return d.res;
              if (d) gistId = d.id;
            }
            let peek = null;
            let gistLive = false;
            const look = async () => {
              const cachedOwner = (hadPin && !pinMismatch) ? this._readGistOwnerCache(handle, keyId, gistId) : null;
              if (cachedOwner && cachedOwner.owner
                  && (!ownerLogin || cachedOwner.owner.toLowerCase() === String(ownerLogin).toLowerCase())) {
                peek = { reached: true, matched: true, owner: cachedOwner.owner, why: 'cached', fromCache: true };
              } else {
                const GIST_CACHED_BUDGET_MS = 2500;
                const rememberedNow = this._storedOwner(handle);
                const verifiedCache = !!(ownerLogin && hadPin && !pinMismatch && rememberedNow
                  && rememberedNow.toLowerCase() === String(ownerLogin).toLowerCase());
                const peekAtt = (gistId && String(att.gist || '') !== gistId) ? Object.assign({}, att, { gist: gistId }) : att;
                peek = await this._peekGist(peekAtt, ownerLogin, verifiedCache ? { budgetMs: GIST_CACHED_BUDGET_MS } : null);
                gistLive = !!(peek.reached && peek.matched && peek.owner);
                if (gistLive) this._writeGistOwnerCache(handle, keyId, gistId, peek.owner);
                if (gistLive) this._writeOwnerLiveOk(handle, keyId);
                if (!peek.reached && ownerLogin && hadPin && !pinMismatch && this._gistSoftFail(peek.why)) {
                  if (rememberedNow && rememberedNow.toLowerCase() === String(ownerLogin).toLowerCase()
                      && this._staleOwnerAllowed(handle, keyId)) {
                    peek = { reached: true, matched: true, owner: rememberedNow, why: 'stale:' + (peek.why || 'unreachable'), fromCache: true, stale: true };
                  }
                }
              }
            };
            await look();
            let gone = '';
            if (ownerLogin && !attGist && !peek.reached && peek.why === 'not-found' && hadPin && !pinMismatch) {
              const d = await discoverFor(gistId);
              if (d && d.res) return d.res;
              if (d) { gone = gistId; gistId = d.id; await look(); }
            }
            const trustInfo = { fp: fp, keyId: keyId, handle: handle, gistOwner: peek.owner, gistChecked: gistLive, gistFromCache: !!peek.fromCache, gistWhy: peek.why || '', gistId: gistId };
            const keepId = () => {
              if (peek.stale || !gistId || !gistLive && !peek.fromCache) return;
              try { localStorage.setItem(this._gistIdKey(handle), JSON.stringify({ keyId, gistId })); } catch (e) {}
            };
            if (ownerLogin) {
              if (!gistId) {
                if (pinMismatch) {
                  const changed = Object.assign({ ok: false, reason: 'key-changed' }, trustInfo);
                  changed.gistChecked = false;
                  return changed;
                }
                if (hadPin) return { ok: true, pinned: false, gistChecked: false, fromCache: false };
                const out = Object.assign({ ok: false, reason: 'needs-trust' }, trustInfo);
                out.gistChecked = false;
                if (!this._storedOwner(handle)) out.noGistNote = 'This box no longer offers GitHub verification';
                return out;
              }
              if (!attGist && !gone && !peek.reached && peek.why === 'not-found' && hadPin && !pinMismatch
                  && !this._storedOwner(handle)) {
                this._clearGistOwnerCache(handle);
                try { localStorage.removeItem(this._gistIdKey(handle)); } catch (e) {}
                this._dropOwnerAnchor(handle);
                return { ok: true, pinned: false, gistChecked: false, fromCache: false };
              }
              if (!peek.reached) return { ok: false, reason: 'gist-unreachable:' + (peek.why || 'unreachable'), handle: handle, fp: fp, resetAt: peek.resetAt || 0, limit: peek.limit || '', retryAfter: peek.retryAfter || 0 };
              if (!peek.matched || peek.owner.toLowerCase() !== ownerLogin.toLowerCase()) {
                this._clearGistOwnerCache(handle);
                return { ok: false, reason: peek.matched ? 'owner-mismatch' : 'gist-key-mismatch' };
              }
              if (pinMismatch) { this._clearGistOwnerCache(handle); return Object.assign({ ok: false, reason: 'key-changed' }, trustInfo, { gistOwner: peek.owner }); }
              if (!hadPin) { try { localStorage.setItem(ttBoxKey(handle), keyId); } catch (e) {} }
              rememberOwner(peek.owner, handle);
              keepId();
              return { ok: true, pinned: !hadPin, gistChecked: gistLive, fromCache: !!peek.fromCache };
            }
            if (hadPin) {
              if (gistLive && peek.owner) rememberOwner(peek.owner, handle);
              keepId();
              return { ok: true, pinned: false, gistChecked: gistLive, fromCache: !!peek.fromCache };
            }
            this._clearGistOwnerCache(handle);
            return Object.assign({ ok: false, reason: pinMismatch ? 'key-changed' : 'needs-trust' }, trustInfo);
          } catch (e) { return { ok: false, reason: 'error:' + ((e && e.message) || e) }; }
        }
      }
      const _ctMix = (M) => { for (const k of Object.getOwnPropertyNames(M.prototype)) if (k !== 'constructor' && !Object.prototype.hasOwnProperty.call(RtcOrWs.prototype, k)) Object.defineProperty(RtcOrWs.prototype, k, Object.getOwnPropertyDescriptor(M.prototype, k)); };
      const { HEARTBEAT_MS, _CtLiveness, nextDelay, noteBeatPong } = window.__ttCtParts.liveness(_ctCtrl);
      _ctMix(_CtLiveness);
      const { _CtQSwitch } = window.__ttCtParts.qswitch(_ctApi);
      _ctMix(_CtQSwitch);
      RtcOrWs.CONNECTING = 0; RtcOrWs.OPEN = 1; RtcOrWs.CLOSING = 2; RtcOrWs.CLOSED = 3;
      class C7WS extends RtcOrWs {
        constructor(url, protocols) { super(url, protocols); captureTerm(this, url); }
      }
      C7WS.CONNECTING = 0; C7WS.OPEN = 1; C7WS.CLOSING = 2; C7WS.CLOSED = 3;
      window.WebSocket = C7WS;
    }
  }
  }

  function background() { try { return _bgApi ? _bgApi.park() : 'idle'; } catch (e) { return 'idle'; } }
  function parked() { try { return !!(_bgApi && _bgApi.parked()); } catch (e) { return false; } }
  window.__ttTunnel = { install: install, identity: identity, background: background, parked: parked };
})();

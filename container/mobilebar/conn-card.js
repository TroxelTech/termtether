(function () {
  if (window.__termtetherConn) return;
  const _K = () => window.__ttKeys || {};
  const _has = (n) => typeof _K()[n] === 'function';
  const _RSV={sh:1,t:1,www:1,auth:1,signal:1,id:1,app:1,get:1,registry:1,install:1,assets:1,__termtether:1,token:1,'favicon.ico':1,'index.html':1,'manifest.webmanifest':1,'sw.js':1,'.well-known':1,'share-target':1};
  const _vh=h=>{h=String(h||'').toLowerCase();return/^[a-z0-9-]+$/.test(h)&&!_RSV[h]&&!/^sec-[0-9a-f]{32}$/.test(h)?h:'';};
  const _fh=()=>_vh(window.__TT_HANDLE||(location.pathname||'').split('/')[1]);
  const _ro=(pfx,h)=>{const v=h!=null&&h!==''?_vh(h):_fh();return v?pfx+v:'';};
  const _stub=()=>!!window.__TT_BOOTSTRAP&&!window.__termtetherSock;
  const _key=(name,pfx)=>(...a)=>_has(name)?_K()[name](...a):_ro(pfx,a[0]);
  const ttHandle=(...a)=>_has('handle')?_K().handle(...a):_fh();
  const ttBoxKey=_key('boxKey','ttbox:');
  const ttAtKey=(...a)=>_has('atKey')?_K().atKey(...a):'';
  const ttRelayKey=(...a)=>_has('relayKey')?_K().relayKey(...a):'';
  const ttLastOkKey=_key('lastOkKey','tt_lastok:');
  const ttConnHistKey=_key('connHistKey', 'tt_connhist:');
  const ttOwnerKey=_key('ownerKey','tt_owner:');
  const ttLastConnKey=_key('lastConnKey','tt_lastconn:');
  const rememberOwner = (...a) => { if (_has('rememberOwner')) _K().rememberOwner(...a); };
  function nextDelay(n, rand) {
    const base = Math.round(Number(n));
    if (!Number.isFinite(base)) return 0;
    const bare = base > 0 ? base : 0;
    if (typeof rand !== 'number' || !Number.isFinite(rand) || rand < 0 || rand >= 1) return bare;
    const jittered = Math.round(bare + (rand - 0.5) * 500);
    const lo = bare > 250 ? bare - 250 : 0;
    const hi = bare + 250;
    if (jittered < lo) return lo;
    if (jittered > hi) return hi;
    return jittered;
  }
  const _bar = () => window.__ttBarHost || {};
  const ttKbDownBurst = (...a) => { const f = _bar().kbDown; if (f) { try { f(...a); } catch (e) {} } };
  const _reserveBar = (...a) => { const f = _bar().reserveBar; if (f) { try { f(...a); } catch (e) {} } };
  const qrSvg = (t) => { const f = (window.__ttQr || {}).qrSvg; try { return f ? f(t) : ''; } catch (e) { return ''; } };
  const fpWords = (fp) => { const f = (window.__ttFpWords || {}).fpWords; try { return f ? f(fp) : []; } catch (e) { return []; } };

  const _PH = ['signal', 'gather', 'negotiate', 'verify'], _MK = ['gathering', 'negotiating', 'verified'];
  function phaseSpans(t0, marks, tEnd, now) {
    const m = marks || {}, end = tEnd || now, out = [];
    let last = 0, at = t0;
    for (let i = 0; i < 3; i++) if (m[_MK[i]]) last = i + 1;
    for (let i = 0; i <= last; i++) {
      let nx = end;
      for (let j = i; j < 3; j++) if (m[_MK[j]]) { nx = m[_MK[j]]; break; }
      nx = Math.max(at, Math.min(nx, end));
      out.push([_PH[i], nx - at]); at = nx;
    }
    return out;
  }
  function readHist(raw) {
    let a = null;
    try { a = JSON.parse(raw); } catch (e) { return []; }
    if (!Array.isArray(a)) return [];
    return a.filter((e) => Array.isArray(e) && Number.isInteger(e[0]) && e[0] > 0 && e[0] <= 600000
      && (e[1] === 'direct' || e[1] === 'turn')).map((e) => [e[0], e[1]]).slice(-20);
  }
  const pushHist = (list, ms, cls) => (list || []).concat([[ms, cls]]).slice(-20);
  function median(list) {
    const v = (list || []).map((e) => e[0]).sort((x, y) => x - y), n = v.length;
    return n ? (n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2) : 0;
  }

  const CONN = (function () {
    const SPIN = ['⣾', '⣽', '⣻', '⢿', '⡿', '⣟', '⣯', '⣷'];
    const GLYPH = { direct: ['↯', '#3fdc84', 'Direct — peer-to-peer'], turn: ['☁', '#e0b24d', 'Proxy — TURN relay (end-to-end encrypted)'], ws: ['⇄', '#e0663d', 'Fallback — broker WebSocket'] };
    const DIR = { idle: [0, 'waiting'], signaling: [1, 'signaling'], gathering: [2, 'gathering candidates'], negotiating: [3, 'negotiating'],
      'identity-ok': [4, 'box identity verified'], 'identity-ok-pinned': [4, 'box identity verified \u00b7 pinned'],
      'identity-ok-cached': [4, 'box identity verified \u00b7 cached'],
      connected: [5, 'connected'], failed: [0, 'no direct path'], skip: [0, 'not needed'] };
    const PRX = { idle: [0, 'standby'], trying: [3, 'negotiating (TURN)'], connected: [5, 'connected'], failed: [0, 'unavailable'], skip: [0, 'not needed'] };
    const RES = { idle: [0, 'standby'], racing: [2, 'building a second link'], verified: [4, 'second link verified'],
      won: [5, 'switched to the new link'], recovered: [5, 'original link recovered'], failed: [0, 'no second link'] };
    const ATTEMPT_KEY = 'termtetherAttempt';
    const loadAttempt = () => { try { const n = parseInt(sessionStorage.getItem(ATTEMPT_KEY) || '0', 10); return (n > 0 && n < 1e6) ? n : 0; } catch { return 0; } };
    const saveAttempt = (n) => { try { if (n > 0) sessionStorage.setItem(ATTEMPT_KEY, String(n)); else sessionStorage.removeItem(ATTEMPT_KEY); } catch (e) {} };
    let attempts = loadAttempt();
    let ladder = 0; try { ladder = +(sessionStorage.getItem('termtetherLadder') === '1'); sessionStorage.removeItem('termtetherLadder'); } catch (e) {}
    const st = { phase: 'idle', direct: 'idle', relay: 'idle', resume: 'idle', cls: null, title: '', attempt: attempts || 1, tries: ladder, marks: {} };
    const prxFromDirect = (d) => (d === 'gathering' || d === 'negotiating' || d === 'identity-ok' || d === 'identity-ok-pinned' || d === 'identity-ok-cached')
      ? 'trying' : (d === 'failed' ? 'failed' : 'idle');
    let frame = 0, card = null, els = null, hidden = true, everUp = false, downSince = 0, retryTimer = null;
    let mounted = false, replay = null;
    const later = (fn) => { replay = fn; };
    const QUIET_MS = 120000;
    const BEAT_MS = 30000;
    let lastOkAt = 0, lastOkRead = false;
    function loadLastOk() {
      if (lastOkRead) return lastOkAt;
      if (!ttLastOkKey()) return 0;
      lastOkRead = true;
      try { const n = parseInt(localStorage.getItem(ttLastOkKey()) || '0', 10); lastOkAt = (n > 0 && n < 1e15) ? n : 0; } catch (e) { lastOkAt = 0; }
      return lastOkAt;
    }
    function markLive(now) {
      const t = now || Date.now();
      lastOkAt = t; lastOkRead = true;
      if (typeof _has === 'function' && !_has('lastOkKey')) return;
      const k = ttLastOkKey(); if (!k) return;
      try { localStorage.setItem(k, String(t)); } catch (e) {}
    }
    let hist = null;
    function loadHist() {
      if (hist) return hist;
      const k = ttConnHistKey(); if (!k) return [];
      try { hist = readHist(localStorage.getItem(k)); } catch (e) { hist = []; }
      return hist;
    }
    function onHistStorage(e) { if (e && (e.key === null || e.key === ttConnHistKey())) hist = null; }
    function saveHist(ms, cls) {
      if (typeof _has === 'function' && !_has('connHistKey')) return;
      const k = ttConnHistKey(); if (!k) return;
      try { hist = pushHist(readHist(localStorage.getItem(k)), ms, cls); localStorage.setItem(k, JSON.stringify(hist)); } catch (e) {}
    }
    const beatLive = () => { const t = Date.now(); if (t - loadLastOk() >= BEAT_MS) markLive(t); };
    function outageMs(now) {
      const t = loadLastOk();
      if (!t) return 0;
      const n = now || Date.now(), age = n - t;
      if (age < QUIET_MS) return 0;
      return st.tries > 1 || n - st.t0 >= QUIET_MS ? age : 0;
    }
    function fmtSpan(ms) {
      const m = Math.floor(ms / 60000);
      if (m < 1) { const s = Math.max(1, Math.round(ms / 1000)); return s + (s === 1 ? ' second' : ' seconds'); }
      if (m < 60) return m + (m === 1 ? ' minute' : ' minutes');
      const h = Math.floor(m / 60);
      if (h < 48) return h + (h === 1 ? ' hour' : ' hours');
      const d = Math.floor(h / 24);
      return d + (d === 1 ? ' day' : ' days');
    }
    function fmtWhen(t) {
      try {
        const d = new Date(t);
        return (Date.now() - t) < 6 * 864e5
          ? d.toLocaleString([], { weekday: 'long', hour: '2-digit', minute: '2-digit' })
          : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      } catch (e) { return '—'; }
    }
    const reachWords = (ms) => 'not reached from this browser for ' + fmtSpan(ms) + ' — the box may be off';
    const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
    const subs = [];
    function snapshot() {
      const connecting = st.phase === 'connecting' || st.phase === 'reconnecting' || st.phase === 'stalled';
      const connected = st.phase === 'connected';
      let glyph = '·', glyphColor = '#5a6472', title = '';
      if (connected && st.cls && GLYPH[st.cls]) { const gc = GLYPH[st.cls]; glyph = gc[0]; glyphColor = gc[1]; title = st.title || gc[2]; }
      else if (connecting) {
        glyph = (Math.random() < 0.5) ? SPIN[frame % SPIN.length] : '';
        glyphColor = (st.phase === 'reconnecting' || st.phase === 'stalled') ? 'var(--ttretry,#c58af9)' : '#e0b24d';
        const out = outageMs();
        title = out ? cap(reachWords(out))
          : st.phase === 'stalled' ? 'Link lost — waiting…' : st.phase === 'reconnecting' ? 'Reconnecting…' : 'Connecting…';
      }
      return { phase: st.phase, cls: st.cls, resume: st.resume, connecting, connected, glyph, glyphColor, title, frame };
    }
    function emit() { const s = snapshot(); for (let i = 0; i < subs.length; i++) { try { subs[i](s); } catch (e) {} } }

    let hadSession = false; try { hadSession = sessionStorage.getItem('termtetherHadSession') === '1'; } catch (e) {}
    const dead = () => { const ws = window.__termtetherSock; return window.__termtetherDown === true || !ws || ws.readyState > 1; };

    function css() {
      if (document.getElementById('termtetherconncss')) return;
      const s = document.createElement('style'); s.id = 'termtetherconncss';
      s.textContent = '@keyframes c7pip{0%,100%{opacity:.3}50%{opacity:1}}@keyframes c7shim{0%{background-position:-180px 0}100%{background-position:180px 0}}'
        + '#termtethercard{position:fixed;inset:0;z-index:2147483644;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;background:#0e0e0e;color:#e3e3e3;font:500 14px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;-webkit-user-select:none;user-select:none}'
        + '#termtethercard .panel{width:min(92vw,380px);max-height:calc(100vh - 48px);overflow-y:auto;box-sizing:border-box;display:flex;flex-direction:column;gap:14px;padding:22px 22px 18px;border-radius:16px;background:#1b1b1b}#termtethercard .panel>*{flex-shrink:0}'
        + '#termtethercard .wm{font:700 17px/1.5 system-ui,sans-serif;letter-spacing:.5px;text-align:center}#termtethercard .wm b{color:#7fd76b}'
        + '#termtethercard button{font-family:inherit}'
        + '#termtethercard .bar{display:flex;flex-direction:column;gap:6px}'
        + '#termtethercard .segs{display:flex;gap:2px;height:8px;border-radius:4px;background:#282a2c;overflow:hidden}'
        + '#termtethercard .segs i{flex:0 1 0;min-width:2px;background:#a8c7fa}#termtethercard .segs i+i{opacity:.75}#termtethercard .segs i+i+i{opacity:.55}#termtethercard .segs i+i+i+i{opacity:.4}'
        + '#termtethercard .segs i.busy{background:linear-gradient(90deg,rgba(168,199,250,.35),#a8c7fa,rgba(168,199,250,.35));background-size:180px 100%;animation:c7shim 1.15s linear infinite}'
        + '#termtethercard .leg{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;color:#8e918f;font-size:10.5px;line-height:1.4;font-variant-numeric:tabular-nums}#termtethercard .leg b{font-weight:inherit;white-space:nowrap}#termtethercard .leg .tot{flex:0 0 auto}'
        + '#termtethercard .stat{color:#ababab;font:12px/1.5 system-ui,sans-serif;min-height:16px;text-align:center;margin-top:-4px}'
        + '#termtethercard .grid{display:flex;flex-direction:column;gap:9px;padding-top:13px;border-top:1px solid rgba(255,255,255,.08)}'
        + '#termtethercard .gdet{display:flex;flex-direction:column;gap:9px}'
        + '#termtethercard .ghd{color:#8e918f;font:500 10.5px system-ui,sans-serif;text-transform:uppercase;letter-spacing:.4px;margin:6px 0 -5px}#termtethercard .ghd:first-child{margin-top:0}'
        + '#termtethercard .grow{display:flex;align-items:center;gap:10px;white-space:nowrap}'
        + '#termtethercard .gk{flex:0 0 76px;color:#8e918f;font-size:11px;letter-spacing:.3px}'
        + '#termtethercard .gv{flex:1 1 auto;display:flex;align-items:center;gap:10px;min-width:0;color:#e3e3e3;font-size:11.5px;overflow:hidden}'
        + '#termtethercard .gv .gvt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
        + '#termtethercard .gv.hw{flex-wrap:wrap;row-gap:2px}#termtethercard .hb{display:flex;align-items:flex-end;gap:2px;height:24px;flex:0 0 auto}#termtethercard .hb i{width:3px;border-radius:1px}#termtethercard .hw .gvt{color:#8e918f}'
        + '#termtethercard .pips{display:flex;gap:5px;flex:0 0 auto}'
        + '#termtethercard .pip{width:8px;height:8px;border-radius:50%;background:#37393b;transition:background .2s}#termtethercard .pip.on{background:#a8c7fa}#termtethercard .pip.cur{background:#a8c7fa;animation:c7pip 1s ease-in-out infinite}'
        + '#termtethercard .grow.done .gk,#termtethercard .grow.done .gv{color:#e3e3e3}#termtethercard .grow.dead .gk,#termtethercard .grow.dead .gv{color:#8e918f}'
        + '#termtethercard .gsub{display:flex;flex-direction:column;gap:3px;padding-left:86px;margin-top:-4px}#termtethercard .gsub:empty{display:none}'
        + '#termtethercard .grow[data-idle="1"]{display:none}'
        + '#termtethercard .gsrow{display:flex;align-items:center;gap:8px;font-size:10.5px;color:#8e918f;white-space:nowrap;overflow:hidden}'
        + '#termtethercard .gsrow .gst{flex:0 0 34px;color:#8e918f;text-transform:uppercase;letter-spacing:.4px;font-size:9.5px}'
        + '#termtethercard .gsrow .gsa{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;color:#ababab;font-variant-numeric:tabular-nums}'
        + '#termtethercard .gsrow.act .gst,#termtethercard .gsrow.act .gsa{color:#a8c7fa}#termtethercard .gsrow.wait,#termtethercard .gsrow.wait .gsa{color:#8e918f}'
        + '#termtethercard .gsdot{flex:0 0 auto;width:6px;height:6px;border-radius:50%;background:#37393b}#termtethercard .gsrow.ok .gsdot{background:#7fd76b}#termtethercard .gsrow.ok .gsa{color:#e3e3e3}'
        + '#termtethercard .gsrow.try .gsdot{background:#e0b24d;animation:c7pip 1s ease-in-out infinite}'
        + '#termtethercard .ttpk{display:none}html.tt-load-compact.tt-load-peek #termtethercard .ttpk{display:flex;justify-content:center}'
        + '#termtethercard .ttpk button{min-height:44px;padding:11px 22px;border:0;border-radius:999px;font-weight:700;cursor:pointer;font-size:15px}'
        + '#termtethercard .ttpkback button{background:#a8c7fa;color:#062e6f}#termtethercard .ttpkretry button{background:#282a2c;color:#e3e3e3}'
        + 'html.tt-load-compact.tt-load-peek #termtethercard{display:flex!important}html.tt-load-compact.tt-load-peek :is(#termtetherbar,#termtetherbar *){visibility:hidden!important}';
      document.head.appendChild(s);
    }
    function build() {
      if (!mounted) return null;
      if (card || !document.body) return card;
      css();
      card = document.createElement('div'); card.id = 'termtethercard'; card.style.display = 'none';
      card.innerHTML = '<div class="panel">'
        + '<div class="ttpk ttpkback"><button type="button" data-tt-part="back-to-chat">&#8249; Back to chat</button></div>'
        + '<div class="wm">&#10217;_ <b>termtether</b></div>'
        + '<div class="bar"><div class="segs" aria-hidden="true"><i></i><i></i><i></i><i></i></div><div class="leg"><span></span><span class="tot"></span></div></div>'
        + '<div class="stat"></div>'
        + '<div class="grid">'
        + '<div class="grow" data-c="direct"><span class="gk">direct</span><span class="gv"><span class="pips"></span><span class="gvt rs"></span></span></div>'
        + '<div class="gsub" data-sub="direct"></div>'
        + '<div class="grow" data-c="proxy"><span class="gk">proxy</span><span class="gv"><span class="pips"></span><span class="gvt rs"></span></span></div>'
        + '<div class="gsub" data-sub="proxy"></div>'
        + '<div class="grow" data-c="resume" data-idle="1"><span class="gk">resume</span><span class="gv"><span class="pips"></span><span class="gvt rs"></span></span></div>'
        + '<div class="gdet"></div>'
        + '</div>'
        + '<div class="ttpk ttpkretry"><button type="button" data-tt-part="retry-now">Retry now</button></div>'
        + '</div>';
      document.body.appendChild(card);
      try {
        card.querySelector('[data-tt-part=back-to-chat]').addEventListener('click', () => peek(false));
        card.querySelector('[data-tt-part=retry-now]').addEventListener('click', () => { try { const r = window.__ttNetRetry || window.__termtetherRetryNow; if (r) r(); } catch (e) {} });
      } catch (e) {}
      const rows = {}; card.querySelectorAll('.grow[data-c]').forEach((r) => { rows[r.getAttribute('data-c')] = r; const p = r.querySelector('.pips'); for (let i = 0; i < 5; i++) { const d = document.createElement('span'); d.className = 'pip'; p.appendChild(d); } });
      els = { rows, segs: card.querySelectorAll('.segs i'), leg: card.querySelector('.leg span'), tot: card.querySelector('.leg .tot'), stat: card.querySelector('.stat'), det: card.querySelector('.gdet'),
        sub: { direct: card.querySelector('.gsub[data-sub="direct"]'), proxy: card.querySelector('.gsub[data-sub="proxy"]') } };
      return card;
    }
    function dirStat(d) {
      if (typeof d === 'string' && d.indexOf('identity-rejected:') === 0) {
        const why = d.slice(18);
        return ['failed', 'box identity rejected' + (why ? ' \u2014 ' + why : '')];
      }
      return DIR[d] ? [d, null] : ['idle', null];
    }
    function renderRow(c, status, map, glyph, labelOverride) {
      const row = els.rows[c]; if (!row) return;
      const spec = map[status] || [0, status]; const n = spec[0], label = labelOverride || spec[1];
      row.querySelectorAll('.pip').forEach((p, i) => { p.className = 'pip' + (i < n ? ' on' : '') + ((i === n && st.phase !== 'connected' && status !== 'failed') ? ' cur' : ''); });
      row.classList.toggle('done', status === 'connected' || status === 'won' || status === 'recovered');
      row.classList.toggle('dead', status === 'failed');
      row.querySelector('.rs').textContent = (status === 'connected' && glyph) ? (label + ' ' + glyph) : label;
    }
    function renderCard() {
      if (hidden || !els) return;
      if (st.phase === 'signin' || st.phase === 'trust' || st.phase === 'blocked' || st.phase === 'netblocked') return;
      const won = st.phase === 'connected' ? st.cls : null;
      const ds = dirStat(st.direct), dkey = ds[0], stub = _stub();
      renderRow('direct', won === 'direct' ? 'connected' : (won ? 'failed' : dkey), DIR, won === 'direct' ? GLYPH.direct[0] : '', (stub && dkey === 'idle') ? 'pre-app handshake' : (won ? null : ds[1]));
      const _dg = (window.__ttDiag || {});
      const noTurn = Array.isArray(_dg.turnServers) && !_dg.turnServers.length;
      const prx = won === 'turn' ? 'connected' : ((won === 'direct' || noTurn) ? 'skip' : prxFromDirect(dkey));
      renderRow('proxy', prx, PRX, won === 'turn' ? GLYPH.turn[0] : '', (stub && prx === 'idle') ? 'pre-app handshake' : '');
      const resRow = els.rows.resume;
      if (resRow) {
        resRow.setAttribute('data-idle', st.resume === 'idle' ? '1' : '0');
        if (st.resume !== 'idle') renderRow('resume', st.resume, RES, st.resume === 'won' ? GLYPH.direct[0] : '');
      }
      renderTimeline();
      const outStat = (st.phase === 'connected') ? 0 : outageMs();
      els.stat.textContent = st.phase === 'connected' ? ('connected · ' + (GLYPH[st.cls] ? GLYPH[st.cls][2] : ''))
        : outStat ? (reachWords(outStat) + ' · attempt ' + st.attempt)
        : st.phase === 'stalled' ? ('link lost — waiting for it to come back' + (st.stallWhy ? ' · ' + st.stallWhy : ''))
        : (st.phase === 'reconnecting' ? 'reconnecting… · attempt ' : 'connecting… · attempt ') + st.attempt;
      renderSubs(won);
      if (els.det) els.det.innerHTML = detailHtml();
    }
    function renderTimeline() {
      if (!els.segs || !els.leg) return;
      const sp = phaseSpans(st.t0, st.marks, st.tEnd, Date.now());
      for (let i = 0; i < els.segs.length; i++) {
        const g = els.segs[i];
        g.style.display = i < sp.length ? '' : 'none';
        if (i < sp.length) g.style.flexGrow = String(sp[i][1]);
        g.classList.toggle('busy', !st.tEnd && i === sp.length - 1);
      }
      els.leg.innerHTML = sp.map((p, i) => '<b>' + (i ? '\u00b7 ' : '') + p[0] + ' ' + (p[1] / 1000).toFixed(1) + '</b>').join(' ');
      const secs = ((st.tEnd || Date.now()) - st.t0) / 1000;
      if (els.tot) els.tot.textContent = secs.toFixed(1) + 's';
    }
    const _esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    function shortTurn(u) {
      const m = String(u).match(/^(turns?):([^?]+)(?:\?transport=(\w+))?/i);
      if (!m) return String(u);
      return m[1].toLowerCase() + ' ' + m[2] + (m[3] ? ' · ' + m[3].toLowerCase() : '');
    }
    function iceHealth(d) {
      const p = d.iceProviders || null;
      const sig = d.iceSignal || '';
      if (sig && sig !== 'ok') return sig === 'stun-fallback' ? 'STUN only — /ice unreachable' : 'STUN only — /ice ' + sig;
      if (!p) return '';
      const bits = [];
      if (p.minted && p.minted.length) bits.push('up: ' + p.minted.join(','));
      if (p.failed && p.failed.length) bits.push('FAILING: ' + p.failed.join(','));
      if (p.unconfigured && p.unconfigured.length) bits.push('unconfigured: ' + p.unconfigured.join(','));
      return bits.length ? bits.join(' · ') : 'none registered';
    }
    function renderSubs(won) {
      if (!els || !els.sub) return;
      const d = (window.__ttDiag || {});
      const active = d.active || null;
      const seen = new Set(), dl = [];
      (d.localCands || []).forEach((c) => { if (c.type === 'relay') return; const k = c.type + c.addr + c.port; if (!seen.has(k)) { seen.add(k); dl.push(c); } });
      let dh = '';
      if (dl.length) {
        dh = dl.map((c) => {
          const act = won === 'direct' && active && c.type === active;
          return '<div class="gsrow' + (act ? ' act' : '') + '"><span class="gst">' + _esc(c.type) + '</span><span class="gsa">' + _esc(c.addr + ':' + c.port) + '</span></div>';
        }).join('');
      } else if (st.phase !== 'connected') {
        dh = '<div class="gsrow wait"><span class="gst">·</span><span class="gsa">gathering…</span></div>';
      }
      els.sub.direct.innerHTML = dh;
      let ph = '';
      if (won !== 'direct') {
        const turns = d.turnServers || [];
        if (turns.length) {
          const cls = d.turnAllocated ? 'ok' : (st.phase === 'connected' ? 'wait' : 'try');
          ph = turns.map((u) => '<div class="gsrow ' + cls + '"><span class="gsdot"></span><span class="gsa">' + _esc(shortTurn(u)) + '</span></div>').join('');
        } else if (Array.isArray(d.turnServers) && st.phase !== 'connected') {
          const why = iceHealth(d);
          ph = '<div class="gsrow wait"><span class="gsdot"></span><span class="gsa">' + _esc('no TURN offered — STUN only' + (why ? ' · ' + why : '')) + '</span></div>';
        }
      }
      els.sub.proxy.innerHTML = ph;
    }
    function _iceT(a){const ok={host:1,srflx:1,prflx:1,relay:1},o=[];if(Array.isArray(a))for(const t of a)if(ok[t]&&o.indexOf(t)<0)o.push(t);return o;}
    function _cls(c){return c==='direct'||c==='turn'||c==='ws'?c:'';}
    function _lk(){const k=ttLastConnKey();return k&&k.indexOf('?')<0?k:'';}
    function loadLastConn(){const k=_lk();if(!k)return null;try{const o=JSON.parse(localStorage.getItem(k)||'');if(!o||!(o.at>0))return null;const remoteTypes=_iceT(o.remoteTypes),cls=_cls(o.cls);return cls||remoteTypes.length?{cls,remoteTypes,succNonRelay:o.succNonRelay===true,at:o.at}:null;}catch(e){return null;}}
    function saveLastConn(info){const k=_lk();if(!k)return;const d=window.__ttDiag||{};try{localStorage.setItem(k,JSON.stringify({cls:_cls(info&&info.cls),remoteTypes:_iceT(d.remoteTypes),succNonRelay:d.succNonRelay===true,at:Date.now()}));}catch(e){}}
    function _ago(t){let s=Math.max(0,Math.round((Date.now()-t)/1e3));return s<60?s+'s':(s=s/60|0)<60?s+'m':(s=s/60|0)<48?s+'h':(s/24|0)+'d';}
    function detailHtml() {
      const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const d = (window.__ttDiag || {});
      const handle = ttHandle() || '—';
      const sig = window.__TT_SIGNAL_HOST || '—';
      const idh = window.__TT_ID_HOST || '(legacy session)';
      let raw=null;const bk=ttBoxKey();if(bk)try{raw=localStorage.getItem(bk);}catch(e){}
      const ny=' · not yet re-checked',stub=!!window.__TT_BOOTSTRAP&&!window.__termtetherSock;
      let owner=window.__TT_OWNER||'',stored='';
      if(!owner&&typeof ttOwnerKey==='function'){const ok=ttOwnerKey();if(ok)try{stored=localStorage.getItem(ok)||'';}catch(e){}if(stored)owner=stored;}
      owner=owner?(stub||stored?owner+ny:owner):raw?'pinned'+ny:'(unpinned)';
      let kid='—';if(bk)try{const j=JSON.parse(raw||'null');kid=(j&&(j.kid||j.k))?String(j.kid||j.k).slice(0,16):(raw?'pinned':'—');}catch(e){}
      if(stub&&kid!=='—')kid+=ny;
      let transport=st.cls?(st.cls+(st.title?' · '+st.title:'')):(st.direct||'negotiating');
      if(stub&&!st.cls&&(st.direct||'idle')==='idle')transport='pre-app handshake';
      const types=Array.isArray(d.remoteTypes)&&d.remoteTypes.length?d.remoteTypes.join(','):'';
      const live=!!types||typeof d.succNonRelay==='boolean'||(typeof d.sel==='string'&&d.sel);
      let dim='',iceSeen=types||'—',nonRelay=d.succNonRelay===true?'yes':d.succNonRelay===false?'no':'—';
      if((st.phase==='connecting'||st.phase==='reconnecting')&&!live&&typeof loadLastConn==='function'){const prev=loadLastConn();if(prev){const pt=prev.remoteTypes.join(',');transport='last: '+(prev.cls||'link')+(pt?' · '+pt:'')+' · '+_ago(prev.at)+' ago';dim=' ';if(!types)iceSeen=pt||'—';if(nonRelay==='—'&&prev.succNonRelay)nonRelay='yes';}}
      const elapsed = downSince ? (Math.round((Date.now() - downSince) / 100) / 10) + 's' : '—';
      const conn = [['transport', transport, dim], ['remote', iceSeen + '   direct-ok: ' + nonRelay], ['relay', iceHealth(d) || '—']];
      if (d.relayCapText) conn.push(['relay cap', d.relayCapText]);
      try { if (localStorage.getItem('termtether.iceRelayOnly') === '1') conn.push(['ice', 'ice=relay · relay-only test switch is on; ?ttice=auto turns it off']); } catch (e) {}
      const hv = histView();
      if (hv) conn.push(['history', hv[1], hv[0]]);
      if (st.phase === 'reconnecting') conn.push(['down for', elapsed]);
      const box = [['handle', handle], ['owner', owner], ['box key', kid]];
      const lastOk = loadLastOk();
      const out = (st.phase === 'connected') ? 0 : outageMs();
      if (out) box.push(['not reached here for', fmtSpan(out)]);
      if (lastOk) box.push(['last connected', fmtWhen(lastOk)]);
      const rows = [['Connection', conn], ['Box', box], ['Service', [['signal', sig], ['identity', idh]]]];
      return rows.map((g) => '<div class="ghd">' + esc(g[0]) + '</div>' + g[1].map((r) => '<div class="grow"><span class="gk">' + esc(r[0])
        + '</span><span class="gv' + (r[2] ? ' hw' : '') + '">' + (r[2] || '') + '<span class="gvt">' + esc(r[1]) + '</span></span></div>').join('')).join('');
    }
    function histView() {
      const h = loadHist();
      if (h.length < 2) return null;
      const live = !st.tEnd, now = (st.tEnd || Date.now()) - st.t0;
      const shown = h.slice(live ? -19 : -20);
      let mx = live ? now : 1;
      for (const e of shown) if (e[0] > mx) mx = e[0];
      const bar = (ms, c) => '<i style="height:' + Math.max(2, Math.round(24 * ms / mx)) + 'px;background:' + c + '"></i>';
      return ['<span class="hb" aria-hidden="true">' + shown.map((e) => bar(e[0], e[1] === 'turn' ? '#e0b24d' : '#a8c7fa')).join('') + (live ? bar(now, '#8e918f') : '') + '</span>',
        'median ' + (median(h) / 1000).toFixed(1) + 's \u00b7 now ' + (now / 1000).toFixed(1) + 's'];
    }


    let _pendingReload = false, _reloading = false;

    async function networkReady() {
      try { if (navigator.onLine === false) return false; } catch (e) {}
      const host = String(window.__TT_SIGNAL_HOST || '').trim().replace(/^wss?:\/\//i, '').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      const url = host ? 'https://' + host + '/__health' : (location.origin + '/token');
      try {
        await fetch(url, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(1500) });
        return true;
      } catch (e) { return false; }
    }

    async function reloadWhenVisible() {
      if (!dead()) { _pendingReload = false; return; }
      if (st.phase === 'contended') { _pendingReload = false; return; }
      if (typeof document !== 'undefined' && document.hidden) { _pendingReload = true; return; }
      if (_reloading) return;
      _reloading = true; _pendingReload = false;
      for (const wait of [0, 400, 900, 2000]) {
        if (wait) await new Promise((r) => setTimeout(r, wait));
        if (document.hidden) { _reloading = false; _pendingReload = true; return; }
        if (await networkReady()) break;
      }
      window.__termtetherDown = false;
      try { if (window.__termtetherRetryNow && window.__termtetherRetryNow()) { _reloading = false; return; } } catch (e) {}
      try { sessionStorage.setItem('termtetherLadder', '1'); location.reload(); } catch (e) { _reloading = false; }
    }
    const _resume = () => { if (!document.hidden && _pendingReload) reloadWhenVisible(); };
    try {
      document.addEventListener('visibilitychange', _resume);
      window.addEventListener('pageshow', (e) => { if (e && e.persisted) _resume(); });
      window.addEventListener('storage', onHistStorage);
    } catch (e) {}

    const frozen = () => { try { return sessionStorage.getItem('termtetherFreezeCard') === '1'; } catch (e) { return false; } };
    function showCard() { if (!build()) { later(showCard); return; } card.style.display = 'flex'; hidden = false; renderCard(); }
    const peeking = () => { try { return document.documentElement.classList.contains('tt-load-peek'); } catch (e) { return false; } };
    const compactNow = () => { try { return document.documentElement.classList.contains('tt-load-compact'); } catch (e) { return false; } };
    function peek(on) {
      on = !!on && compactNow();
      if (on === peeking()) return on;
      try { document.documentElement.classList.toggle('tt-load-peek', on); } catch (e) {}
      if (on) {
        showCard();
        try { const b = card && card.querySelector('[data-tt-part=back-to-chat]'); if (b) b.focus({ preventScroll: true }); } catch (e) {}
      }
      emit();
      return on;
    }
    function hideCard() { if (frozen() || st.phase === 'contended' || st.phase === 'netblocked') return; hidden = true; if (card) card.style.display = 'none'; }

    let chat = null, chatT = 0;
    const chatEnd = () => { clearTimeout(chatT); chat = null; };
    function chatKeep(on) {
      if (!on) { if (chat) { clearTimeout(chatT); chatT = setTimeout(chatEnd, 2000); } return false; }
      const a = document.activeElement;
      if (!(everUp || window.__ttOffline) || !a || !a.matches || !a.matches('[data-tt-part=compose]')) { chatEnd(); return false; }
      clearTimeout(chatT); chat = a;
      return true;
    }
    if (document.addEventListener) {
      document.addEventListener('focusin', (e) => {
        const t = e.target;
        if (!chat || t === chat) return;
        if (t.matches && t.matches('.xterm-helper-textarea') && chat.isConnected) chat.focus({ preventScroll: true }); else chatEnd();
      }, true);
      document.addEventListener('pointerdown', (e) => { if (e.target !== chat) chatEnd(); }, true);
      document.addEventListener('keydown', (e) => { if (e.key === 'Tab' || e.ctrlKey || e.metaKey || e.altKey) chatEnd(); }, true);
    }

    function setConnecting(on) {
      try { window.__ttConnecting = !!on; } catch (e) {}
      const compact = !!on && (everUp || !!window.__ttOffline);
      try { document.documentElement.classList.toggle('tt-load-compact', compact); } catch (e) {}
      try { document.documentElement.classList.toggle('tt-connecting', !!on && !compact); } catch (e) {}
      if (!compact && peeking()) peek(false);
      const bar = document.getElementById('termtetherbar');
      if (on) {
        if (bar && !compact) bar.classList.add('collapsed');
        try { const a = document.activeElement; if (!chatKeep(true) && a && a.blur && (!a.closest || !a.closest('#termtethercard'))) a.blur(); } catch (e) {}
        try { ttKbDownBurst(); } catch (e) {}
      } else chatKeep(false);
      if (!on && bar) {
        let p = null; try { p = localStorage.getItem('termtetherBarCollapsed'); } catch (e) {}
        const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
        const collapsed = (p === '1') ? true : (p === '0') ? false : !coarse;
        let held = false; try { const f = _bar().foldHeld; held = typeof f === 'function' && f(collapsed); } catch (e) {}
        if (!held) bar.classList.toggle('collapsed', collapsed);
      }
      try { if (_reserveBar) _reserveBar(); } catch (e) {}
    }

    function begin() {
      if (st.phase === 'contended') return;
      if (st.phase === 'signin' || st.phase === 'trust' || st.phase === 'blocked' || st.phase === 'netblocked') return;
      if (window.__ttParkQuiet) return;
      st.resume = 'idle';
      attempts += 1; saveAttempt(attempts); st.attempt = attempts; st.tries++;
      st.phase = 'connecting'; st.direct = 'idle'; st.relay = 'idle'; st.cls = null; startClock(); setConnecting(true); showCard(); emit();
    }
    function step(channel, status) {
      if (channel === 'resume') { st.resume = status; renderCard(); emit(); return; }
      if (st.phase === 'connected' || st.phase === 'signin') return;
      if (channel === 'direct') {
        st.direct = status;
        const mk = /^identity-ok/.test(status) ? 'verified' : (status === 'gathering' || status === 'negotiating') ? status : '';
        if (mk && !st.marks[mk]) st.marks[mk] = Date.now();
      } else if (channel === 'relay') st.relay = status;
      renderCard(); emit();
    }
    function up(info) {
      if (st.phase === 'contended') return;
      if (st.phase === 'netblocked') { st.nbUp = info; return; }
      st.stallWhy = '';
      if (!st.tEnd) {
        st.tEnd = Date.now();
        if (st.phase === 'connecting' || st.phase === 'reconnecting') saveHist(st.tEnd - st.t0, (info && info.cls) || 'direct');
      }
      st.phase = 'connected'; st.cls = (info && info.cls) || 'direct'; st.title = (info && info.title) || '';
      saveLastConn(info);
      try { window.__ttTransport = st.cls; } catch (e) {}
      markLive();
      everUp = true; attempts = 0; saveAttempt(0); st.attempt = 1; downSince = 0; try { sessionStorage.setItem('termtetherHadSession', '1'); } catch (e) {} hadSession = true;
      let wasCompact = false; try { wasCompact = document.documentElement.classList.contains('tt-load-compact'); } catch (e) {}
      setConnecting(false);
      ttKbDownBurst();
      if (wasCompact) hideCard();
      renderCard(); emit(); setTimeout(hideCard, 550);
    }
    function startClock() { st.t0 = Date.now(); st.tEnd = 0; st.marks = {}; }
    function clearSettledRace() { if (st.resume === 'won' || st.resume === 'recovered' || st.resume === 'failed') st.resume = 'idle'; }
    function down() { if (st.phase === 'connected' || st.phase === 'stalled') { if (st.phase === 'connected') markLive(); clearSettledRace(); st.phase = 'reconnecting'; startClock(); setConnecting(true); showCard(); emit(); } }
    function stall(why) {
      if (st.phase !== 'connected') return;
      markLive();
      st.phase = 'stalled'; st.stallWhy = why || '';
      startClock();
      emit();
    }
    function unstall() { if (st.phase === 'stalled') { markLive(); st.phase = 'connected'; if (!st.tEnd) st.tEnd = Date.now(); hideCard(); emit(); } }
    function firstByte() { markLive(); if (st.phase === 'netblocked') return; setConnecting(false); hideCard(); ttKbDownBurst(); }
    const LAN_KEY = 'termtether.lanHintDismissedAt', LAN_MS = 7 * 864e5;
    let lanEl = null;
    function lanHintRuns(o, inApp) {
      const b = String(o.browser || 'this browser');
      const r = [['Connected via relay.', 1], [' A direct (faster) connection to your box ' + (o.sure ? 'is' : 'may be') + ' possible on this Wi-Fi if you allow ', 0],
        [b, 1], [' to reach devices on your local network: Android Settings → Apps → ' + b + ' → Permissions → ', 0], ['Nearby devices', 1], [' → Allow. Then reload.', 0]];
      if (inApp) r.push([' termtether opens inside ' + b + ', so the permission is ' + b + '\'s, not the app\'s.', 0]);
      return r;
    }
    function lanHint(o) {
      if (lanEl) { try { lanEl.remove(); } catch (e) {} lanEl = null; }
      if (!o) { try { localStorage.removeItem(LAN_KEY); } catch (e) {} return; }
      let at = 0, inApp = false;
      try { at = Number(localStorage.getItem(LAN_KEY)) || 0; inApp = !!localStorage.getItem('termtetherAppVer'); } catch (e) {}
      const now = Date.now();
      if (at && now >= at && now - at < LAN_MS) return;
      const el = document.createElement('div');
      el.id = 'termtetherlanhint'; el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;top:6px;left:6px;right:6px;z-index:2147483643;padding:6px 8px;font:12px/1.35 system-ui,sans-serif;color:#e3e3e3;background:#282a2c;border-radius:6px';
      for (const [t, bold] of lanHintRuns(o, inApp)) { const s = document.createElement(bold ? 'b' : 'span'); s.textContent = t; el.appendChild(s); }
      const x = document.createElement('button');
      x.textContent = 'Dismiss'; x.style.cssText = 'margin-left:8px;font:inherit;color:#a8c7fa;background:none;border:0;padding:0;cursor:pointer';
      x.addEventListener('click', () => { try { localStorage.setItem(LAN_KEY, String(Date.now())); } catch (e) {} if (lanEl) { try { lanEl.remove(); } catch (e) {} lanEl = null; } });
      el.appendChild(x);
      (document.body || document.documentElement).appendChild(el);
      lanEl = el;
    }
    function qswitch(text) {
      const t = typeof text === 'string' ? text : '';
      qswitch.text = t;
      let Q = null;
      try { Q = window.__ttLinkQ; } catch (e) {}
      if (Q && typeof Q.slowView === 'function' && !Q.__ttQs) {
        const orig = Q.slowView;
        Q.__ttQs = 1;
        Q.slowView = function () {
          const v = orig.apply(this, arguments);
          if (!qswitch.text || !v || typeof v !== 'object') return v;
          const copy = {};
          for (const k in v) copy[k] = v[k];
          copy.text = qswitch.text;
          return copy;
        };
      }
      if (qswitch.el) { try { qswitch.el.remove(); } catch (e) {} qswitch.el = null; }
      if (!t || Q) return;
      try {
        if (!document.getElementById('ttqswitchcss')) {
          const css = document.createElement('style');
          css.id = 'ttqswitchcss';
          css.textContent = 'html.tt-connecting #ttqswitch{display:none}';
          (document.head || document.documentElement).appendChild(css);
        }
      } catch (e) {}
      const el = document.createElement('div');
      el.id = 'ttqswitch';
      el.setAttribute('role', 'status');
      el.textContent = t;
      el.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483645;max-width:90%;padding:4px 10px;border-radius:999px;background:rgba(32,33,36,.92);color:#fff;font:600 12px/1.2 system-ui,sans-serif;text-align:center';
      (document.body || document.documentElement).appendChild(el);
      qswitch.el = el;
    }
    function signIn(url) {
      st.phase = 'signin';
      showOverPane();
      if (!build()) { later(() => signIn(url)); return; }
      card.style.display = 'flex'; hidden = false;
      try { const r = card.querySelector('.grid'); if (r) r.style.display = 'none'; const b = card.querySelector('.bar'); if (b) b.style.display = 'none'; } catch (e) {}
      const handle = ttHandle();
      els.stat.innerHTML = '';
      els.stat.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:14px;margin-top:6px';
      const msg = document.createElement('div');
      msg.style.cssText = 'font-size:14px;color:#ababab;text-align:center';
      msg.textContent = handle ? ('Sign in to reach ' + handle) : 'Sign in to reach your terminal';
      let popupOrigin = '';
      try { const u = new URL(url); if (u.pathname === '/bridge' || u.pathname === '/bridge2') popupOrigin = u.origin; } catch (e) {}
      const btn = document.createElement('a'); btn.href = url; btn.textContent = 'Sign in with GitHub';
      btn.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;padding:11px 22px;border-radius:999px;background:#a8c7fa;color:#062e6f;font-weight:700;text-decoration:none;cursor:pointer;font-size:15px';
      if (popupOrigin) {
        btn.addEventListener('click', (ev) => {
          ev.preventDefault();
          msg.textContent = 'Waiting for sign-in…';
          const w = window.open(url, 'tt_signin:' + (handle || '?'), 'width=520,height=680');
          const onMsg = (e) => {
            if (e.origin !== popupOrigin) return;
            if (e.source !== w) return;
            const d = e.data; if (!d || d.type !== 'termtether-access') return;
            window.removeEventListener('message', onMsg);
            if (d.token) {
              try { localStorage.setItem(ttAtKey(), d.token); if (d.relayCap) localStorage.setItem(ttRelayKey(), d.relayCap); } catch (_e) {}
              try { w && w.close(); } catch (_e) {}
              const R = window.__ttRelayRemint;
              const kept = _has('keptFor') ? _K().keptFor(d.token) : null;
              const back = () => { try { location.reload(); } catch (_e) {} };
              const go = () => { if (kept) kept.then(back); else back(); };
              if (d.relayCap || !R) go();
              else R.remint({ why: 'signin', idHost: new URL(popupOrigin).host, storeKey: ttRelayKey(), popupError: d.relayCapError }).then(go, go);
            } else {
              const why = typeof d.error === 'string' && /^[a-z0-9-]{1,40}$/.test(d.error) ? d.error : '', R = window.__ttOriginRekey;
              const fail = () => { msg.textContent = 'Sign-in failed' + (why ? ' (' + why + ')' : '') + ' — try again'; };
              if (why !== 'origin-not-bound' || !R) fail();
              else { msg.textContent = 'This box was re-keyed — checking…'; try { w.close(); } catch (_e) {} R.check(why, true).then((m) => { if (!m) fail(); }, fail); }
            }
          };
          window.addEventListener('message', onMsg);
        });
      }
      els.stat.appendChild(msg); els.stat.appendChild(btn);
      emit();
      function showOverPane() {
        try { document.documentElement.classList.remove('tt-load-compact'); } catch (e) {}
        try { document.documentElement.classList.remove('tt-load-peek'); } catch (e) {}
        try { document.documentElement.classList.add('tt-connecting'); } catch (e) {}
      }
    }

    function trustBox(info) {
      st.phase = 'trust';
      showOverPane();
      if (!build()) { later(() => trustBox(info)); return; }
      card.style.display = 'flex'; hidden = false;
      try { const r = card.querySelector('.grid'); if (r) r.style.display = 'none'; const b = card.querySelector('.bar'); if (b) b.style.display = 'none'; } catch (e) {}
      els.stat.innerHTML = '';
      els.stat.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:12px;margin-top:6px';
      const handle = (info && info.handle) || ttHandle() || '';
      const fp = String((info && info.fp) || '');
      const gistOwner = String((info && info.gistOwner) || '').trim();
      const gistChecked = !!(info && info.gistChecked);
      const gistId = String((info && info.gistId) || '');
      const keyId = (info && info.keyId) || '';
      const title = document.createElement('div');
      title.style.cssText = 'font-size:14px;color:#e3e3e3;text-align:center;font-weight:700';
      title.textContent = handle ? ('Trust this box · ' + handle) : 'Trust this box';
      const msg = document.createElement('div');
      msg.style.cssText = 'font-size:13px;color:#ababab;text-align:center;max-width:300px;line-height:1.45';
      const keyChanged = info && info.reason === 'key-changed';
      const fromCache = !!(info && info.gistFromCache);
      const stale = !!gistOwner && !gistChecked;
      if (keyChanged && gistOwner && gistChecked) {
        msg.textContent = 'This box’s key changed. The new fingerprint matches the key published on GitHub as ' + gistOwner + '.';
      } else if (keyChanged && stale) {
        msg.textContent = 'This box’s key changed, and GitHub was not reached to check the published key. ' + gistOwner + ' is the owner previously confirmed for this box — compare the fingerprint yourself.';
      } else if (keyChanged && gistChecked === false) {
        msg.textContent = 'This box’s key changed. GitHub could not confirm the published key — compare the fingerprint yourself.';
      } else if (keyChanged) {
        msg.textContent = 'This box’s key changed since you last connected. The published GitHub key does not match — compare the fingerprint yourself.';
      } else if (gistOwner && gistChecked) {
        msg.textContent = 'This fingerprint matches the key published on GitHub as ' + gistOwner + '. Confirm that is the owner before continuing.';
      } else if (stale) {
        msg.textContent = 'GitHub was not reached to compare this fingerprint to the published key' + (fromCache ? '; ' + gistOwner + ' is the owner previously confirmed for this box' : '') + '. Compare it on the box before trusting.';
      } else if (info && info.gistChecked === false) {
        msg.textContent = 'GitHub could not be reached to compare this fingerprint to the published key. Compare it on the box before trusting.';
      } else {
        msg.textContent = 'This box has not published a matching GitHub key. Compare the fingerprint with the box (termtether identity) before trusting.';
      }
      const fpEl = document.createElement('div');
      fpEl.style.cssText = 'font:11px ui-monospace,SFMono-Regular,Menlo,monospace;color:#8e918f;text-align:center;word-break:break-all;max-width:280px;font-variant-numeric:tabular-nums';
      fpEl.textContent = fp || '(no fingerprint)';
      const words = fp ? fpWords(fp) : [];
      let wordsEl = null;
      if (words.length === 6) {
        wordsEl = document.createElement('div');
        wordsEl.style.cssText = 'font:600 17px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;color:#e3e3e3;text-align:center;max-width:300px;word-spacing:4px';
        wordsEl.textContent = words.join(' ');
        wordsEl.title = 'Fingerprint words — compare with termtether identity on the box';
      }
      const qrSrc = fp ? qrSvg(fp) : '';
      let qrEl = null;
      if (qrSrc) {
        qrEl = document.createElement('img');
        qrEl.src = qrSrc;
        qrEl.alt = 'QR code of the fingerprint ' + fp;
        qrEl.style.cssText = 'width:150px;height:150px;image-rendering:pixelated;border-radius:6px;background:#ffffff';
      }
      let copyBtn = null;
      if (fp) {
        copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.textContent = 'Copy fingerprint';
        copyBtn.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;padding:7px 14px;border:0;border-radius:999px;background:#282a2c;color:#e3e3e3;cursor:pointer;font-size:12px';
        copyBtn.addEventListener('click', () => {
          let p = null;
          try { p = navigator.clipboard && navigator.clipboard.writeText(fp); } catch (e) {}
          if (p && p.then) p.then(() => { copyBtn.textContent = 'Copied ✓'; }, () => { copyBtn.textContent = 'Copy failed — select it above'; });
          else copyBtn.textContent = 'Copy failed — select it above';
        });
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      const confirmedOwner = gistChecked && gistOwner;
      btn.textContent = confirmedOwner ? ('Trust ' + gistOwner) : 'Trust this fingerprint';
      btn.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;padding:11px 22px;border:0;border-radius:999px;background:#a8c7fa;color:#062e6f;font-weight:700;cursor:pointer;font-size:15px';
      const notSaved = document.createElement('div');
      notSaved.style.cssText = 'font-size:13px;color:#f1857c;text-align:center;max-width:300px';
      btn.addEventListener('click', () => {
        let kept = true;
        if (keyId && handle && _has('boxKey')) try { const k = ttBoxKey(handle); localStorage.setItem(k, keyId); kept = localStorage.getItem(k) === keyId; } catch (e) { kept = false; }
        if (!kept) { notSaved.textContent = 'This browser did not save your choice: storage for this site is full or blocked. Allow it, then tap again.'; return; }
        if (confirmedOwner) rememberOwner(gistOwner, handle);
        try { location.reload(); } catch (e) {}
      });
      els.stat.appendChild(title); els.stat.appendChild(msg);
      if (info && info.noGistNote) {
        const note = document.createElement('div');
        note.style.cssText = 'font-size:13px;color:#ababab;text-align:center;max-width:300px;line-height:1.45';
        note.textContent = String(info.noGistNote);
        els.stat.appendChild(note);
      }
      if (wordsEl) els.stat.appendChild(wordsEl);
      els.stat.appendChild(fpEl);
      if (qrEl) els.stat.appendChild(qrEl);
      if (copyBtn) els.stat.appendChild(copyBtn);
      if (gistId && confirmedOwner && /^[0-9a-f]+$/i.test(gistId)) {
        const a = document.createElement('a');
        a.href = 'https://gist.github.com/' + encodeURIComponent(gistOwner) + '/' + encodeURIComponent(gistId);
        a.target = '_blank'; a.rel = 'noopener';
        a.textContent = 'Open published key on GitHub';
        a.style.cssText = 'font-size:12px;color:#a8c7fa;text-decoration:none';
        els.stat.appendChild(a);
      }
      els.stat.appendChild(btn);
      els.stat.appendChild(notSaved);
      emit();
      function showOverPane() {
        try { document.documentElement.classList.remove('tt-load-compact'); } catch (e) {}
        try { document.documentElement.classList.remove('tt-load-peek'); } catch (e) {}
        try { document.documentElement.classList.add('tt-connecting'); } catch (e) {}
      }
    }

    function gistDown(info) {
      st.phase = 'blocked';
      showOverPane();
      if (!build()) { later(() => gistDown(info)); return; }
      card.style.display = 'flex'; hidden = false;
      try { const r = card.querySelector('.grid'); if (r) r.style.display = 'none'; const b = card.querySelector('.bar'); if (b) b.style.display = 'none'; } catch (e) {}
      els.stat.innerHTML = '';
      els.stat.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:12px;margin-top:6px';
      const reason = String((info && info.reason) || '');
      const limited = reason.indexOf('rate-limited') >= 0;
      const slowDown = reason.indexOf('secondary-limit') >= 0;
      const resetAt = Number(info && info.resetAt) || 0;
      const retryAfter = Number(info && info.retryAfter) || 0;
      const title = document.createElement('div');
      title.style.cssText = 'font-size:14px;color:#e3e3e3;text-align:center;font-weight:700';
      title.textContent = limited ? 'GitHub rate limit reached' : (slowDown ? 'GitHub asked us to slow down' : 'Cannot verify box identity');
      const msg = document.createElement('div');
      msg.style.cssText = 'font-size:13px;color:#ababab;text-align:center;max-width:300px;line-height:1.45';
      if (slowDown) {
        msg.textContent = 'GitHub is temporarily throttling requests from this network (a secondary rate limit).'
          + (retryAfter ? ' It asked us to wait ' + retryAfter + ' seconds.' : '')
          + ' Nothing is wrong with your sign-in or this box. TermTether is not looping.';
      } else if (limited) {
        const when = resetAt ? new Date(resetAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        msg.textContent = 'Verifying this box\'s owner needs one GitHub API call, and GitHub allows only '
          + ((info && info.limit) || '60') + ' per hour PER NETWORK — shared offices and VPNs often have none left.'
          + (when ? ' The limit resets at ' + when + '.' : '')
          + ' Nothing is wrong with your sign-in or this box. TermTether is not looping.';
      } else {
        msg.textContent = 'cannot verify box identity: GitHub unreachable. This box’s public key is published on GitHub, and GitHub is not responding. TermTether is not looping.';
      }
      const why = document.createElement('div');
      why.style.cssText = 'font-size:11px;color:#8e918f;text-align:center';
      why.textContent = String((info && info.reason) || 'gist-unreachable');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = limited && resetAt ? 'Try again anyway' : 'Try again';
      btn.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;padding:11px 22px;border:0;border-radius:999px;background:#a8c7fa;color:#062e6f;font-weight:700;cursor:pointer;font-size:15px';
      btn.addEventListener('click', () => { try { location.reload(); } catch (e) {} });
      els.stat.appendChild(title); els.stat.appendChild(msg); els.stat.appendChild(why); els.stat.appendChild(btn);
      if (!limited && !slowDown) {
        const link = document.createElement('a');
        link.href = 'https://www.githubstatus.com/';
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = 'githubstatus.com';
        link.style.cssText = 'font-size:12px;color:#a8c7fa;text-decoration:none';
        els.stat.appendChild(link);
      }
      emit();
      function showOverPane() {
        try { document.documentElement.classList.remove('tt-load-compact'); } catch (e) {}
        try { document.documentElement.classList.remove('tt-load-peek'); } catch (e) {}
        try { document.documentElement.classList.add('tt-connecting'); } catch (e) {}
      }
    }

    function nbTips(o, b) {
      return (b ? ['Allow ' + b + ' to reach devices on your local network (Android Settings → Apps → ' + b + ' → Permissions → Nearby devices). On Android 17 this is the usual cause on home Wi-Fi.'] : [])
        .concat('Switch to cellular or another network.', o.cls === 'same-nat' ? ['On this Wi-Fi: check AP/client isolation, guest/IoT VLANs, and the router\'s NAT reflection (hairpin) for UDP.'] : []);
    }
    function networkBlocked(o) {
      const rows = (v) => { try { card.querySelector('.grid').style.display = v; card.querySelector('.bar').style.display = v; } catch (e) {} };
      if (!o) {
        if (st.phase !== 'netblocked') return;
        rows(''); try { els.stat.innerHTML = ''; els.stat.style.cssText = ''; } catch (e) {}
        const u = st.nbUp, ws = window.__termtetherSock; st.nbUp = null;
        if (u && ws && ws.readyState === 1) { st.phase = 'idle'; up(u); return; }
        st.phase = 'reconnecting'; startClock(); setConnecting(true); showCard(); emit(); return;
      }
      if (st.phase === 'signin' || st.phase === 'trust' || st.phase === 'blocked' || st.phase === 'contended') return;
      st.phase = 'netblocked'; st.nbUp = null;
      if (!build()) { later(() => networkBlocked(o)); return; }
      try { document.documentElement.classList.remove('tt-load-compact'); document.documentElement.classList.remove('tt-load-peek'); document.documentElement.classList.add('tt-connecting'); } catch (e) {}
      card.style.display = 'flex'; hidden = false; rows('none');
      const box = document.createElement('div'), yn = (v) => (v === true ? 1 : v === false ? 0 : '?');
      box.id = 'termtethernetblocked';
      box.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:10px;max-width:320px;text-align:center;font-size:13px;line-height:1.45;color:#ababab';
      const add = (tag, text, css) => { const e = document.createElement(tag); e.textContent = text; e.style.cssText = css || ''; box.appendChild(e); return e; };
      const small = 'font-size:11px;color:#8e918f';
      add('div', 'Your network may be blocking the connection', 'font-size:14px;color:#e3e3e3;font-weight:700');
      add('div', o.cls === 'same-nat'
        ? 'This device and your box are on the same network (same public IP), but the network is not letting them talk directly, and the relay path is not carrying data.'
        : 'The network between this device and your box is blocking the connection (the relay opens but no data gets through).');
      add('div', 'same public IP: ' + (o.sameNat === true ? 'yes' : o.sameNat === false ? 'no' : '?') + ' · direct path: failed · relay: up, no data', small);
      const ul = add('ul', '', 'margin:0;padding-left:18px;text-align:left');
      const tips = (b) => { ul.innerHTML = ''; for (const t of nbTips(o, b)) ul.appendChild(document.createElement('li')).textContent = t; };
      tips();
      try { const LH = window.__ttLanHint; if (LH) LH.judge({ sameNat: o.sameNat, remotePrivateHost: !!o.lan, succNonRelay: false }).then((v) => { if (v && st.phase === 'netblocked') tips(LH.browser()); }, () => {}); } catch (e) {}
      add('div', 'Still retrying in the background.', small);
      add('button', 'Retry now', 'padding:11px 22px;border:0;border-radius:999px;background:#a8c7fa;color:#062e6f;font-weight:700;cursor:pointer;font-size:15px').addEventListener('click', () => {
        let ok = false;
        try { const r = window.__ttNetRetry || window.__termtetherRetryNow; ok = !!(r && r()); } catch (e) {}
        if (!ok) try { location.reload(); } catch (e) {}
      });
      const line = 'tt-net class=' + o.cls + ' dead=' + (o.dead || '-') + ' streak=' + (o.streak | 0) + ' sameNat=' + yn(o.sameNat) + ' pair=' + (o.pair || '-');
      add('div', line, small + ';font-family:monospace;user-select:all');
      const cp = add('button', 'Copy status', 'font:inherit;font-size:12px;color:#a8c7fa;background:none;border:0;cursor:pointer');
      cp.addEventListener('click', () => { try { navigator.clipboard.writeText(line).then(() => { cp.textContent = 'Copied'; }, () => {}); } catch (e) {} });
      els.stat.innerHTML = '';
      els.stat.style.cssText = 'display:flex;flex-direction:column;align-items:center;margin-top:6px';
      els.stat.appendChild(box);
      emit();
    }

    function contended(info) {
      st.phase = 'contended';
      if (!build()) { later(() => contended(info)); return; }
      setConnecting(false);
      card.style.display = 'flex'; hidden = false;
      try { const r = card.querySelector('.grid'); if (r) r.style.display = 'none'; const b = card.querySelector('.bar'); if (b) b.style.display = 'none'; } catch (e) {}
      els.stat.innerHTML = '';
      els.stat.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:12px;margin-top:6px';
      const title = document.createElement('div');
      title.style.cssText = 'font-size:14px;color:#e3e3e3;text-align:center;font-weight:700';
      title.textContent = 'This session is active in another window.';
      const msg = document.createElement('div');
      msg.style.cssText = 'font-size:13px;color:#ababab;text-align:center;max-width:300px;line-height:1.45';
      msg.textContent = 'Handle-bind is on for this box, so one window at a time holds the session. This window stopped instead of taking it back.';
      const act = (label, mode, primary) => {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = label; b.setAttribute('data-contended', mode);
        b.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;padding:11px 22px;border:0;border-radius:999px;font-weight:700;cursor:pointer;font-size:15px;'
          + (primary ? 'background:#a8c7fa;color:#062e6f' : 'background:#282a2c;color:#e3e3e3');
        b.addEventListener('click', () => { try { const c = window.__ttContention; if (c) c.release(mode); } catch (e) {} });
        return b;
      };
      const note = document.createElement('div');
      note.style.cssText = 'font-size:11px;color:#8e918f;text-align:center;max-width:300px';
      note.textContent = 'Signing out other sessions signs this one out too — you will sign in again here.';
      els.stat.appendChild(title); els.stat.appendChild(msg);
      els.stat.appendChild(act('Reconnect', 'reconnect', true));
      els.stat.appendChild(act('Reconnect and sign out other sessions', 'signout', false));
      els.stat.appendChild(note);
      emit();
    }
    function uncontend() {
      if (st.phase !== 'contended') return;
      st.phase = 'idle';
      try { const r = card && card.querySelector('.grid'); if (r) r.style.display = ''; const b = card && card.querySelector('.bar'); if (b) b.style.display = ''; } catch (e) {}
      try { if (els) { els.stat.innerHTML = ''; els.stat.style.cssText = ''; } } catch (e) {}
      begin();
    }

    function mount() {
      if (mounted || !document.body) return;
      mounted = true;
      build();
      const r = replay; replay = null; if (r) { try { r(); } catch (e) {} }
    }
    function unmount() {
      if (!mounted) return;
      mounted = false;
      try { if (card && card.parentNode) card.parentNode.removeChild(card); } catch (e) {}
      card = null; els = null;
      if (st.phase === 'connecting' || st.phase === 'reconnecting' || st.phase === 'stalled'
          || st.phase === 'signin' || st.phase === 'trust' || st.phase === 'blocked' || st.phase === 'contended' || st.phase === 'netblocked') {
        later(showCard);
      }
    }
    if (window.__TT_DELAY_BOOT) { /* empty */ }
    else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
    else mount();

    function parkQuietDue(now) {
      const q = window.__ttParkQuiet;
      if (!(q > 1) || now < q) return false;
      window.__ttParkQuiet = 0; begin(); return true;
    }

    setInterval(() => {
      frame++;
      parkQuietDue(Date.now());
      if (st.phase === 'signin' || st.phase === 'trust' || st.phase === 'blocked' || st.phase === 'contended' || st.phase === 'netblocked') return;
      if (!dead()) { downSince = 0; if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } }
      else if (!window.__ttParkQuiet && (st.phase === 'connecting' || st.phase === 'reconnecting' || everUp || hadSession)) {
        if ((everUp || hadSession) && st.phase !== 'reconnecting') { if (st.phase === 'connected') markLive(); clearSettledRace(); st.phase = 'reconnecting'; startClock(); setConnecting(true); showCard(); }
        if (!downSince) downSince = Date.now();
        st.attempt = Math.max(st.attempt || 1, attempts || 1);
        const stubOwnsPage = !!window.__TT_BOOTSTRAP && !window.__termtetherSock;
        if (!retryTimer && !stubOwnsPage) {
          const delay = nextDelay(Math.min(700 * Math.pow(1.7, Math.max(0, (attempts || 1) - 1)), 12000), Math.random());
          retryTimer = setTimeout(() => { retryTimer = null; reloadWhenVisible(); }, delay);
        }
      }
      if (st.phase === 'connected') beatLive();
      if (st.phase === 'connecting' || st.phase === 'reconnecting' || st.phase === 'stalled') { emit(); if (!hidden) renderCard(); }
      else if (st.phase === 'connected' && (frame % 6 === 0)) emit();
    }, 110);

    function subscribe(fn) { if (typeof fn === 'function') { subs.push(fn); try { fn(snapshot()); } catch (e) {} } return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; }

    return {
      mount, unmount, subscribe, peek, peeking, begin, step, up, down, stall, unstall, firstByte, signIn, trustBox, gistDown, contended, uncontend, lanHint, qswitch, networkBlocked };
  })();
  window.__termtetherConn = CONN;
  try { window.dispatchEvent(new Event('tt-conn-ready')); } catch (e) {}
})();

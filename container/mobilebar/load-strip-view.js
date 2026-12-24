(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.__ttLoadStrip) return;

  const KEEP = 120;
  const SPARK_W = 34, SPARK_H = 12;
  const RETRY_MS = 30000, QUIET_MS = 12000, WORD_MS = 6000, WATCH_MS = 5000;
  const pts = [];
  let state = 'idle';
  let at = 'side', started = false, mode = null, es = null, detail = false, top = null;
  let onState = null, panel = null, hoverT = null;
  let openSettings = null, watchT = null, askedAt = 0, heardAt = 0, sinceAt = 0;
  const mounts = [];

  const pct = (v) => (v == null ? '–' : (Math.round(v * 10) / 10) + '%');
  function mib(v) { if (v == null) return '–'; return v >= 1024 ? (Math.round(v / 102.4) / 10) + ' GiB' : Math.round(v) + ' MiB'; }
  function kbit(v) {
    if (v == null) return '–';
    if (v >= 1e6) return (Math.round(v / 1e5) / 10) + ' Gb/s';
    if (v >= 1000) return (Math.round(v / 100) / 10) + ' Mb/s';
    return Math.round(v) + ' kb/s';
  }
  function polyPoints(vals, w, h, max) {
    const n = vals.length; if (!n) return '';
    const m = max > 0 ? max : 1;
    const out = [];
    for (let i = 0; i < n; i++) {
      const v = vals[i] == null ? 0 : Math.max(0, Math.min(m, vals[i]));
      const x = n === 1 ? w : (i * w) / (n - 1);
      out.push(x.toFixed(1) + ',' + (h - (v / m) * (h - 1) - 0.5).toFixed(1));
    }
    return out.join(' ');
  }
  function series(list) {
    const cpu = [], steal = [], iow = [], mem = [], load = [], net = [];
    let netMax = 0, loadMax = 1;
    for (const p of list) {
      cpu.push(p.cpu); steal.push(p.steal); iow.push(p.iowait);
      mem.push(p.memTotal ? (100 * p.memUsed) / p.memTotal : null);
      const l = p.load != null && p.cores ? p.load / p.cores : p.load;
      load.push(l); if (l != null && l > loadMax) loadMax = l;
      const n = (p.netIn || 0) + (p.netOut || 0); net.push(n); if (n > netMax) netMax = n;
    }
    return { cpu, steal, iow, mem, load, net, loadMax, netMax };
  }
  function readPoint(p) {
    if (!p || typeof p !== 'object') return null;
    const n = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
    return { t: n(p.t), cpu: n(p.cpu), steal: n(p.steal), iowait: n(p.iowait), memUsed: n(p.memUsed), memTotal: n(p.memTotal),
      load: n(p.load), cores: n(p.cores), netIn: n(p.netIn), netOut: n(p.netOut), blocked: n(p.blocked),
      src: p.src === 'host' || p.src === 'unsure' || (p.src === 'remote' && atOk(p.at)) ? p.src : 'this',
      at: p.src === 'remote' && atOk(p.at) ? p.at : null, locked: p.locked === true };
  }
  function atOk(a) { return typeof a === 'string' && a.length <= 64 && /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\]):\d{1,5}$/.test(a); }
  function sourceText(p) {
    const lock = p && p.locked ? ' Some charts need a token; only the ones open without one are shown.' : '';
    if (p && p.src === 'host') return ['Host load', 'The host\'s numbers: TermTether runs in a container, and this Netdata runs on the host.' + lock, 'Host: '];
    if (p && p.src === 'remote') return ['Load at ' + p.at, 'Another machine\'s numbers: from the Netdata at ' + p.at + ', the address set in Settings.' + lock, p.at + ': '];
    if (p && p.src === 'unsure') return ['Host load?', 'TermTether runs in a container. These are likely the host\'s numbers, not the container\'s.' + lock, 'Host?: '];
    return ['Machine load', 'From this machine\'s Netdata agent.' + lock, ''];
  }
  const STATUS = { on: 'found', waiting: 'checking…', absent: 'not found. The strip needs a Netdata agent running there',
    locked: 'running, but it asks for a token. TermTether reads only what is open without one, and here that is nothing' };
  const SRC_NOTE = { remote: ' (another machine\'s numbers)', host: ' (the host\'s numbers: TermTether runs in a container)', unsure: ' (TermTether runs in a container: likely the host\'s numbers)' };
  function statusLine(s) {
    const p = pts[pts.length - 1];
    return (STATUS[s || state] || 'not checked') + ((s || state) === 'on' && p ? SRC_NOTE[p.src] || '' : '');
  }

  const SVGNS = 'http://www.w3.org/2000/svg';
  function css() {
    if (document.getElementById('ttloadcss')) return;
    const s = document.createElement('style'); s.id = 'ttloadcss';
    s.textContent = '.ttload{display:inline-flex;align-items:center;gap:6px;height:14px;opacity:.62;cursor:pointer;flex:none;'
      + 'font:500 9px/1 ui-monospace,Menlo,monospace;color:var(--ttmute,#8a8f98);letter-spacing:0;user-select:none;-webkit-user-select:none}'
      + '.ttload:hover,.ttload.tton{opacity:.95}'
      + '.ttload .ttlk{display:inline-flex;align-items:center;gap:2px}'
      + '.ttload .ttlw{white-space:nowrap}'
      + '.ttload svg{width:' + SPARK_W + 'px;height:' + SPARK_H + 'px;overflow:visible}'
      + '.ttload polyline,.ttloadpanel polyline{fill:none;stroke:currentColor;stroke-width:1;vector-effect:non-scaling-stroke}'
      + '.ttload .ttst,.ttloadpanel .ttst{stroke:var(--ttwarn,#d29922)}'
      + '.ttload .ttiow,.ttloadpanel .ttiow{stroke:var(--ttred,#f85149);stroke-dasharray:2 2}'
      + '#termtetherbar .c7grip.ttloadleft{justify-content:flex-start;padding-left:10px}'
      + '#termtetherbar .c7grip.ttloadon{justify-content:flex-start;padding:0 10px}'
      + '#termtetherbar .c7grip.ttloadon .ttload{order:-1}'
      + '#termtetherbar .c7grip.ttloadon .ttload:not(.ttloadside){margin-left:auto}'
      + '#termtetherbar .c7grip.ttloadon .c7wm,#termtetherbar .c7grip.ttloadon.c7conning .c7wmst{margin-left:auto}'
      + '#termtetherbar.collapsed .c7grip.ttloadon{padding-right:44px}'
      + '#termtetherbar.collapsed .c7grip.ttloadon::after{margin-left:auto}'
      + '@media (pointer: coarse){#termtetherbar.collapsed.ttloadbar{--c7griph:44px}#termtetherbar.collapsed.ttloadbar .c7grip{height:42px}}'
      + '#ttshell .ttstatus .ttload{margin:0 8px}'
      + '#ttshell .ttstatus .ttgrow.ttloadmid{display:flex;justify-content:center;min-width:0}'
      + '.ttloadpanel{position:fixed;z-index:2147483647;width:min(340px,94vw);box-sizing:border-box;padding:10px 12px;border-radius:8px;'
      + 'background:var(--ttraise,#1c2128);border:1px solid var(--ttline2,#30363d);color:var(--tttext,#e6edf3);box-shadow:0 6px 24px rgba(0,0,0,.45);'
      + 'font:12px/1.35 system-ui,sans-serif}'
      + '.ttloadpanel h4{margin:0 0 6px;font-size:11px;font-weight:600;color:var(--ttmute,#8a8f98);text-transform:uppercase;letter-spacing:.04em}'
      + '.ttloadpanel .ttlg{display:grid;grid-template-columns:auto 1fr;gap:1px 8px;align-items:center;margin-bottom:8px}'
      + '.ttloadpanel .ttlg svg{grid-column:1/-1;width:100%;height:22px;margin-bottom:4px;color:var(--ttmute,#8a8f98)}'
      + '.ttloadpanel .ttlv{font:12px ui-monospace,Menlo,monospace;text-align:right;white-space:nowrap}'
      + '.ttloadpanel table{width:100%;border-collapse:collapse;font:11.5px ui-monospace,Menlo,monospace}'
      + '.ttloadpanel td{padding:1px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:150px}'
      + '.ttloadpanel td+td{text-align:right}.ttloadpanel .ttltop{display:grid;grid-template-columns:1fr 1fr;gap:10px}'
      + '.ttloadpanel .ttlsrc{margin-top:6px;font-size:10.5px;color:var(--ttdim,#6e7681)}';
    document.head.appendChild(s);
  }
  function svg(w, h, cls) {
    const s = document.createElementNS(SVGNS, 'svg'); s.setAttribute('viewBox', '0 0 ' + w + ' ' + h); s.setAttribute('preserveAspectRatio', 'none');
    s.setAttribute('aria-hidden', 'true');
    const lines = {};
    for (const c of cls) { const p = document.createElementNS(SVGNS, 'polyline'); if (c) p.setAttribute('class', c); s.appendChild(p); lines[c || 'main'] = p; }
    return { el: s, lines, w, h };
  }
  function spark(label, cls) {
    const wrap = document.createElement('span'); wrap.className = 'ttlk';
    const l = document.createElement('span'); l.textContent = label;
    const g = svg(SPARK_W, SPARK_H, cls);
    wrap.appendChild(l); wrap.appendChild(g.el);
    return { wrap, g };
  }
  function hosts() {
    const out = [];
    const grip = document.querySelector('#termtetherbar .c7grip');
    if (grip) out.push({ host: grip, kind: 'bar' });
    const st = document.querySelector('#ttshell .ttstatus');
    if (st) out.push({ host: st, kind: 'desk' });
    return out;
  }
  function mount() {
    css();
    for (const h of hosts()) {
      if (mounts.some((m) => m.host === h.host)) continue;
      const el = document.createElement('span'); el.className = 'ttload';
      el.setAttribute('role', 'button'); el.setAttribute('tabindex', '0');
      el.setAttribute('aria-label', 'Machine load: open the details');
      const sp = { cpu: spark('C', ['', 'ttst', 'ttiow']), mem: spark('M', ['']), load: spark('L', ['']), net: spark('N', ['']) };
      for (const k of ['cpu', 'mem', 'load', 'net']) el.appendChild(sp[k].wrap);
      const word = document.createElement('span'); word.className = 'ttlw'; el.appendChild(word);
      const tap = (e) => {
        try { e.stopPropagation(); e.preventDefault(); } catch (x) {}
        if (state !== 'on') { if (typeof openSettings === 'function') try { openSettings(); } catch (x) {} return; }
        togglePanel(el);
      };
      el.addEventListener('click', tap);
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') tap(e); });
      el.addEventListener('mouseenter', () => { if (fine() && state === 'on') { clearTimeout(hoverT); openPanel(el); } });
      el.addEventListener('mouseleave', () => { if (fine()) { clearTimeout(hoverT); hoverT = setTimeout(closePanel, 350); } });
      mounts.push({ host: h.host, kind: h.kind, el, sp, word });
    }
    place();
  }
  function fine() { try { return W.matchMedia && W.matchMedia('(pointer: fine)').matches; } catch (e) { return false; } }
  const WORDS = { absent: ['load: no data', 'No Netdata answered at the set address.'], locked: ['load: locked', 'Netdata asks for a token.'],
    waiting: ['load: no data yet', 'No numbers from the box yet.'] };
  function wordFor() {
    if (!started || state === 'on' || state === 'refused') return null;
    const w = WORDS[state] || WORDS.waiting;
    return state === 'absent' || state === 'locked' || Date.now() - sinceAt >= WORD_MS ? w : null;
  }
  function place() {
    const w = wordFor();
    for (const m of mounts) {
      m.el.classList.toggle('ttloadside', at === 'side');
      m.el.style.display = state === 'on' || w ? '' : 'none';
      for (const k of ['cpu', 'mem', 'load', 'net']) m.sp[k].wrap.style.display = state === 'on' ? '' : 'none';
      m.word.textContent = state === 'on' || !w ? '' : w[0];
      m.word.style.display = state === 'on' || !w ? 'none' : '';
      if (state !== 'on') m.el.title = w ? 'Machine load: ' + w[1] + ' Tap for its settings.' : '';
      m.el.setAttribute('aria-label', state === 'on' || !w ? 'Machine load: open the details' : 'Machine load: ' + w[1] + ' Open its settings');
      if (m.kind === 'bar') {
        m.host.classList.toggle('ttloadleft', at === 'side');
        m.host.classList.toggle('ttloadon', m.el.style.display !== 'none');
        const bar = m.host.closest && m.host.closest('#termtetherbar');
        if (bar && bar.classList.contains('ttloadbar') !== (m.el.style.display !== 'none')) {
          bar.classList.toggle('ttloadbar');
          try { if (W.__ttBarHost) W.__ttBarHost.reserveBar(); } catch (e) {}
        }
        if (at === 'side') { if (m.host.firstChild !== m.el) m.host.insertBefore(m.el, m.host.firstChild); } else if (m.el.parentNode !== m.host || m.host.lastChild !== m.el) m.host.appendChild(m.el);
        continue;
      }
      const grow = m.host.querySelector('.ttgrow');
      if (!grow) { if (m.el.parentNode !== m.host) m.host.appendChild(m.el); continue; }
      grow.classList.toggle('ttloadmid', at === 'mid');
      if (at === 'mid') { if (m.el.parentNode !== grow) grow.appendChild(m.el); }
      else if (m.el.parentNode !== m.host || m.el.nextSibling !== grow) m.host.insertBefore(m.el, grow);
    }
  }
  function unmount() {
    for (const m of mounts) { try { m.el.remove(); } catch (e) {} const g = m.host.querySelector && m.host.querySelector('.ttgrow'); if (g) g.classList.remove('ttloadmid'); m.host.classList.remove('ttloadleft', 'ttloadon'); const b = m.host.closest && m.host.closest('#termtetherbar'); if (b && b.classList.contains('ttloadbar')) { b.classList.remove('ttloadbar'); try { if (W.__ttBarHost) W.__ttBarHost.reserveBar(); } catch (e) {} } }
    mounts.length = 0; closePanel();
  }
  function draw() {
    const s = series(pts);
    for (const m of mounts) {
      const c = m.sp.cpu.g, put = (g, k, vals, max) => g.lines[k].setAttribute('points', polyPoints(vals, g.w, g.h, max));
      put(c, 'main', s.cpu, 100); put(c, 'ttst', s.steal, 100); put(c, 'ttiow', s.iow, 100);
      put(m.sp.mem.g, 'main', s.mem, 100);
      put(m.sp.load.g, 'main', s.load, Math.max(1, s.loadMax));
      put(m.sp.net.g, 'main', s.net, s.netMax || 1);
      const p = pts[pts.length - 1];
      if (p) m.el.title = sourceText(p)[2] + 'CPU ' + pct(p.cpu) + ' · mem ' + mib(p.memUsed) + ' · load ' + (p.load == null ? '–' : p.load) + (p.cores ? '/' + p.cores : '') + ' · net ' + kbit((p.netIn || 0) + (p.netOut || 0));
    }
    if (panel) paintPanel();
  }

  function openPanel(anchor) {
    if (panel || state !== 'on') return;
    panel = document.createElement('div'); panel.className = 'ttloadpanel'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Machine load');
    panel.addEventListener('mouseenter', () => clearTimeout(hoverT));
    panel.addEventListener('mouseleave', () => { if (fine()) { clearTimeout(hoverT); hoverT = setTimeout(closePanel, 350); } });
    document.body.appendChild(panel);
    for (const m of mounts) m.el.classList.add('tton');
    const r = anchor.getBoundingClientRect();
    const vw = W.innerWidth || 400, pw = Math.min(340, vw * 0.94);
    panel.style.left = Math.max(6, Math.min(vw - pw - 6, r.left + r.width / 2 - pw / 2)) + 'px';
    panel.style.bottom = Math.max(6, (W.innerHeight || 0) - r.top + 6) + 'px';
    setDetail(true);
    paintPanel();
    setTimeout(() => { document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', esc, true); }, 0);
  }
  function closePanel() {
    if (!panel) return;
    try { panel.remove(); } catch (e) {}
    panel = null; top = null;
    for (const m of mounts) m.el.classList.remove('tton');
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', esc, true);
    setDetail(false);
  }
  function togglePanel(anchor) { if (panel) closePanel(); else openPanel(anchor); }
  function outside(e) { if (panel && !panel.contains(e.target) && !mounts.some((m) => m.el.contains(e.target))) closePanel(); }
  function esc(e) { if (e.key === 'Escape') closePanel(); }
  function paintPanel() {
    const p = pts[pts.length - 1] || {};
    const s = series(pts);
    panel.textContent = '';
    const h = (tag, txt, cls) => { const e = document.createElement(tag); if (txt != null) e.textContent = txt; if (cls) e.className = cls; return e; };
    const src = sourceText(pts[pts.length - 1]);
    panel.appendChild(h('h4', src[0] + ' · last ' + Math.max(1, Math.round(pts.length * 2 / 60)) + ' min'));
    const grid = h('div', null, 'ttlg');
    const row = (name, val, g) => { grid.appendChild(h('span', name)); grid.appendChild(h('span', val, 'ttlv')); grid.appendChild(g.el); };
    const big = (cls, sets) => { const g = svg(200, 22, cls); for (const [k, vals, max] of sets) g.lines[k].setAttribute('points', polyPoints(vals, 200, 22, max)); return g; };
    row('CPU', pct(p.cpu) + ' · steal ' + pct(p.steal) + ' · I/O wait ' + pct(p.iowait), big(['', 'ttst', 'ttiow'], [['main', s.cpu, 100], ['ttst', s.steal, 100], ['ttiow', s.iow, 100]]));
    row('Memory', mib(p.memUsed) + ' of ' + mib(p.memTotal) + ' · ' + mib(p.memTotal != null && p.memUsed != null ? p.memTotal - p.memUsed : null) + ' free', big([''], [['main', s.mem, 100]]));
    row('Load', (p.load == null ? '–' : p.load) + (p.cores ? ' on ' + p.cores + ' cores' : '') + (p.blocked ? ' · ' + p.blocked + ' in D state' : ''), big([''], [['main', s.load, Math.max(1, s.loadMax)]]));
    row('Network', '↓ ' + kbit(p.netIn) + ' · ↑ ' + kbit(p.netOut), big([''], [['main', s.net, s.netMax || 1]]));
    panel.appendChild(grid);
    if (top && (top.cpu.length || top.mem.length)) {
      const t = h('div', null, 'ttltop');
      const col = (title, list, fmt) => {
        const d = h('div'); d.appendChild(h('h4', title));
        const tb = document.createElement('table');
        for (const r of list) { const tr = document.createElement('tr'); tr.appendChild(h('td', r.name)); tr.appendChild(h('td', fmt(r.v))); tb.appendChild(tr); }
        d.appendChild(tb); return d;
      };
      t.appendChild(col('Top CPU', top.cpu, pct)); t.appendChild(col('Top memory', top.mem, mib));
      panel.appendChild(t);
    }
    panel.appendChild(h('div', src[1], 'ttlsrc'));
  }

  function hosted() { return !!W.__TT_SIGNAL_HOST; }
  function subscribe() {
    if (!started || mode || state === 'refused') return;
    if (typeof document !== 'undefined' && document.hidden) return;
    askedAt = Date.now();
    if (hosted()) {
      const L = W.__ttMetricsLink;
      mode = 'ctrl';
      if (!L || !L.send(detail ? { type: 'sub', topic: 'metrics', detail: true } : { type: 'sub', topic: 'metrics' })) mode = null;
    } else if (typeof W.EventSource === 'function') {
      mode = 'sse';
      es = new W.EventSource('/__termtether/metrics' + (detail ? '?detail=1' : ''));
      es.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch (x) { return; } onFrame(m); };
      es.onerror = () => { if (es && es.readyState === 2) { es = null; mode = null; } };
    }
    if (mode && state === 'idle') setState('waiting');
  }
  function unsubscribe() {
    if (mode === 'ctrl') { const L = W.__ttMetricsLink; if (L) L.send({ type: 'unsub', topic: 'metrics' }); }
    if (es) { try { es.close(); } catch (e) {} es = null; }
    mode = null;
  }
  function setDetail(v) {
    if (detail === !!v) return;
    detail = !!v;
    if (mode === 'ctrl') { const L = W.__ttMetricsLink; if (L) L.send({ type: 'sub', topic: 'metrics', detail }); }
    else if (mode === 'sse') { unsubscribe(); subscribe(); }
  }
  function setState(s) {
    if (state === s) return;
    state = s; place();
    if (typeof onState === 'function') { try { onState(s); } catch (e) {} }
  }
  function onFrame(m) {
    if (!m || m.type !== 'metrics' || !started) return;
    heardAt = Date.now();
    if (m.state === 'absent' || m.state === 'refused') {
      unsubscribe(); pts.length = 0; closePanel();
      setState(m.state === 'absent' && m.why === 'auth' ? 'locked' : m.state);
      return;
    }
    const p = readPoint(m.p);
    if (!p) return;
    if (Object.prototype.hasOwnProperty.call(m, 'top')) top = m.top && Array.isArray(m.top.cpu) && Array.isArray(m.top.mem) ? m.top : null;
    pts.push(p); if (pts.length > KEEP) pts.shift();
    mount();
    setState('on');
    draw();
  }
  function onVis() { if (document.hidden) { closePanel(); unsubscribe(); } else subscribe(); }
  function watch() {
    if (!started || (typeof document !== 'undefined' && document.hidden)) return;
    const now = Date.now();
    if (!mode) {
      if (state === 'absent' || state === 'locked') { if (now - askedAt >= RETRY_MS) subscribe(); }
      else if (hosted()) subscribe();
    } else if (now - Math.max(askedAt, heardAt) >= QUIET_MS) {
      unsubscribe();
      if (state === 'on') { pts.length = 0; closePanel(); sinceAt = now; setState('waiting'); }
      subscribe();
    }
    place();
  }

  W.__ttLoadStrip = {
    start(opts) {
      opts = opts || {};
      at = opts.at === 'mid' ? 'mid' : 'side';
      if (typeof opts.onState === 'function') onState = opts.onState;
      if (typeof opts.settings === 'function') openSettings = opts.settings;
      if (state === 'absent' || state === 'locked' || state === 'refused') state = 'idle';
      if (state !== 'on') sinceAt = Date.now();
      if (!started) {
        started = true;
        try { document.addEventListener('visibilitychange', onVis); } catch (e) {}
        watchT = setInterval(watch, WATCH_MS);
      }
      mount();
      subscribe();
    },
    stop() {
      if (!started) return;
      started = false;
      clearInterval(watchT); watchT = null;
      unsubscribe();
      try { document.removeEventListener('visibilitychange', onVis); } catch (e) {}
      unmount(); pts.length = 0;
      if (state !== 'absent' && state !== 'locked' && state !== 'refused') state = 'idle';
    },
    setAt(v) { at = v === 'mid' ? 'mid' : 'side'; place(); },
    ctrlUp() { if (started && mode === 'ctrl') mode = null; subscribe(); },
    onFrame,
    state: () => state,
    src: () => (pts.length ? pts[pts.length - 1].src : null),
    statusLine,
    _pure: { polyPoints, series, readPoint, pct, mib, kbit, sourceText },
  };
})();

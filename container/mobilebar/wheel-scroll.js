(function () {
  'use strict';
  const NOTCH_LINES = 5;
  const NOTCH_PX = 100;
  const NOTCH_MIN_PX = 50;
  const LINE_NOTCH = 3;
  const ACCEL_CAP = 4;
  const SLOW_MS = 160;
  const FAST_MS = 25;
  const BURST_MS = 400;
  const MAX_REPORTS = 60;
  const BUDGET = 60, BUDGET_MS = 100;
  const COPY_LINES = 5, APP_LINES = 1;
  const KIND_SHELL = 0, KIND_COPY = 1, KIND_APP = 2;

  function accelFor(dt) {
    if (!(dt < SLOW_MS)) return 1;
    if (dt <= FAST_MS) return ACCEL_CAP;
    return 1 + (ACCEL_CAP - 1) * (SLOW_MS - dt) / (SLOW_MS - FAST_MS);
  }

  function createWheelMapper(opts) {
    const budget = opts && opts.budget !== undefined ? opts.budget : BUDGET;
    const budgetMs = opts && opts.budgetMs > 0 ? opts.budgetMs : BUDGET_MS;
    let dir = 0, lastAt = -1e15, lastEv = -1e15, gap = SLOW_MS, rowCarry = 0, repCarry = 0, entered = false;
    const sent = [];
    function map(ev) {
      const dy = Number(ev && ev.dy) || 0;
      if (!dy || !isFinite(dy)) return { dir: 0, reports: 0, enter: false };
      const d = dy < 0 ? 1 : -1, at = Number(ev.at) || 0, mode = ev.mode | 0, size = Math.abs(dy);
      const rowPx = Number(ev.rowPx) > 0 ? Number(ev.rowPx) : 16, rows = (ev.rows | 0) > 0 ? ev.rows | 0 : 24;
      if (d !== dir || at - lastEv >= BURST_MS) entered = false;
      if (d !== dir) { dir = d; rowCarry = 0; repCarry = 0; gap = SLOW_MS; lastAt = -1e15; }
      lastEv = at;
      let kind = ev.kind === KIND_SHELL || ev.kind === KIND_APP ? ev.kind : KIND_COPY;
      if (kind === KIND_SHELL && entered) kind = KIND_COPY;
      let reports;
      if (mode === 0 && size < NOTCH_MIN_PX) {
        rowCarry += size / rowPx;
        reports = Math.floor(rowCarry);
        rowCarry -= reports;
      } else {
        let lines;
        if (mode === 2) lines = size * rows;
        else {
          const notches = Math.max(1, Math.round(mode === 1 ? size / LINE_NOTCH : size / NOTCH_PX));
          const dt = at - lastAt;
          lastAt = at;
          gap = dt >= SLOW_MS * 4 ? SLOW_MS : (gap + Math.max(0, dt) / notches) / 2;
          lines = notches * NOTCH_LINES * accelFor(gap);
        }
        repCarry += lines / (kind === KIND_APP ? APP_LINES : COPY_LINES);
        reports = Math.floor(repCarry + 1e-9);
        repCarry = Math.max(0, repCarry - reports);
      }
      let enter = false;
      if (reports > 0 && kind === KIND_SHELL && d === 1) { enter = true; reports += 1; }
      if (reports > MAX_REPORTS) reports = MAX_REPORTS;
      while (sent.length && at - sent[0][0] >= budgetMs) sent.shift();
      let used = 0;
      for (const x of sent) used += x[1];
      if (reports > budget - used) reports = Math.max(0, budget - used);
      if (reports) sent.push([at, reports]);
      if (!reports) return { dir: d, reports: 0, enter: false };
      if (enter) entered = true;
      return { dir: d, reports, enter };
    }
    return { map };
  }

  function wheelSequence(dir, n, cell) {
    const k = n | 0;
    if (!k || k < 0 || !(dir === 1 || dir === -1) || !/^\d{1,4};\d{1,4}$/.test(String(cell))) return '';
    return ('\x1b[<' + (dir === 1 ? 64 : 65) + ';' + cell + 'M').repeat(k);
  }

  const hasLayout = (g) => !!(g && typeof g === 'object' && Array.isArray(g.p) && g.p.length);

  function paneAt(g, col, row, rows) {
    if (!g || typeof g !== 'object') return null;
    const n = g.n > 0 ? g.n : 0, top = g.s === 'top', x = col - 1, y = row - 1;
    if (n && (top ? y < n : y >= rows - n)) return { status: true };
    if (!hasLayout(g)) return null;
    const off = top ? n : 0;
    const p = g.p.find((q) => Array.isArray(q) && x >= q[0] && x < q[0] + q[2] && y - off >= q[1] && y - off < q[1] + q[3]);
    if (!p) return null;
    const k = p[5];
    return { kind: k === KIND_SHELL || k === KIND_COPY || k === KIND_APP ? k : null };
  }

  function decide(mapper, e, geom) {
    if (e.shift || e.ctrl || e.alt || e.meta || !e.dy) return null;
    const hit = paneAt(geom, e.col, e.row, e.rows);
    if (hit && hit.status) return null;
    if (!hasLayout(geom)) {
      const n = geom && geom.n > 0 ? geom.n : 1, top = !!geom && geom.s === 'top';
      if (top ? e.row <= n : e.row > e.rows - n) return null;
    }
    const r = mapper.map({ dy: e.dy, mode: e.mode, at: e.at, rowPx: e.rowPx, rows: e.rows, kind: hit ? hit.kind : null });
    return { seq: r.reports ? wheelSequence(r.dir, r.reports, e.col + ';' + e.row) : '', r };
  }

  const ATTACH_TRIES = 480, ATTACH_MS = 250;
  function install(opts) {
    const send = opts.send, cellAt = opts.cellAt, cid = opts.cid, quiet = opts.quiet || function () {};
    const env = opts.env || {};
    const document = env.document || window.document;
    const setTimeout = env.setTimeout || window.setTimeout.bind(window);
    const clearTimeout = env.clearTimeout || window.clearTimeout.bind(window);
    const fetch = env.fetch || window.fetch.bind(window);
    const term = env.term || (() => window.term);
    const mapper = createWheelMapper();
    let geom = null, asking = false, askedAt = -1e15, lastWheel = -1e15, settle = 0, again = false, host = null;
    const mouseOn = (t) => !!(t && t.modes && t.modes.mouseTrackingMode && t.modes.mouseTrackingMode !== 'none');
    const readOnly = () => { try { return document.documentElement.classList.contains('ttro'); } catch (e) { return false; } };
    const termEl = () => (host ? host.querySelector('.xterm') : null);
    function ask(force) {
      const now = Date.now();
      if (asking) { if (force) again = true; return; }
      if ((!force && now - askedAt < 400) || !mouseOn(term()) || readOnly()) return;
      asking = true; askedAt = now;
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      const to = setTimeout(() => { try { if (ac) ac.abort(); } catch (e) { quiet(e); } }, 2000);
      fetch('/__termtether/tapgeom?cid=' + encodeURIComponent(cid() || ''), { cache: 'no-store', signal: ac ? ac.signal : undefined })
        .then((r) => (r.ok ? r.json() : null))
        .then((g) => { geom = g && typeof g === 'object' ? g : null; }, (e) => { quiet(e); geom = null; })
        .then(() => { clearTimeout(to); asking = false; if (again) { again = false; ask(true); } });
    }
    function rowPx(t) {
      try { const h = t._core._renderService.dimensions.css.cell.height; if (h > 0) return h; } catch (e) { quiet(e); }
      try { const el = termEl(); if (el && t.rows) return el.getBoundingClientRect().height / t.rows; } catch (e) { quiet(e); }
      return 16;
    }
    function onWheel(e) {
      const t = term();
      if (!mouseOn(t)) return;
      const el = termEl();
      if (!el || !e.target || !el.contains(e.target)) return;
      const cell = String(cellAt(e.clientX, e.clientY)).split(';'), now = Date.now();
      const d = decide(mapper, {
        dy: e.deltaY, mode: e.deltaMode, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey,
        col: +cell[0], row: +cell[1], rows: t.rows || 24, at: now, rowPx: rowPx(t),
      }, geom);
      if (!d) return;
      const fresh = now - lastWheel > BURST_MS;
      lastWheel = now;
      e.preventDefault(); e.stopPropagation();
      if (d.seq) { try { send(d.seq); } catch (x) { quiet(x); } }
      if (fresh) ask();
      try { clearTimeout(settle); } catch (x) { quiet(x); }
      settle = setTimeout(() => ask(true), BURST_MS + 50);
    }
    let tries = 0;
    function attach() {
      host = document.getElementById('terminal-container');
      if (!host) { if (++tries < ATTACH_TRIES) setTimeout(attach, ATTACH_MS); return; }
      host.addEventListener('wheel', onWheel, { capture: true, passive: false });
      host.addEventListener('mouseover', () => { try { if (Date.now() - askedAt > 2000) ask(); } catch (x) { quiet(x); } }, { capture: true, passive: true });
    }
    attach();
    return { onWheel, ask, get geom() { return geom; }, get attached() { return !!host; } };
  }

  const api = {
    NOTCH_LINES, NOTCH_PX, NOTCH_MIN_PX, LINE_NOTCH, ACCEL_CAP, SLOW_MS, FAST_MS, BURST_MS, MAX_REPORTS, BUDGET, BUDGET_MS,
    ATTACH_TRIES, ATTACH_MS,
    KIND_SHELL, KIND_COPY, KIND_APP, accelFor, createWheelMapper, wheelSequence, paneAt, decide, install,
  };
  if (typeof window !== 'undefined') window.__ttWheel = api;
})();

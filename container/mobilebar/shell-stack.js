(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  if (window.__ttShellStack) return;

  const TOP = 'sessions';
  const LOWER = Object.freeze(['files', 'snippets', 'ports', 'chat']);
  const ALL = Object.freeze([TOP].concat(LOWER));
  const W_DEFAULT = Object.freeze({ sessions: 1, files: 1, snippets: 1, ports: 1, chat: 1 });
  const W_OLD = Object.freeze({ sessions: 3, files: 2, snippets: 2, ports: 2, chat: 2 });
  const VERSION = 2;
  const W_MIN = 0.05;
  const SEC_MIN = 72;

  const isLower = (n) => LOWER.indexOf(n) >= 0;
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n >= W_MIN ? n : d; };

  function normalize(raw, opts) {
    const r = (raw && typeof raw === 'object') ? raw : {};
    const off = opts && Array.isArray(opts.off) ? opts.off : [];
    const openIn = Array.isArray(r.open) ? r.open : [];
    const open = LOWER.filter((n) => openIn.indexOf(n) >= 0 && off.indexOf(n) < 0);
    const col = {};
    const colIn = (r.col && typeof r.col === 'object') ? r.col : {};
    ALL.forEach((n) => { if (colIn[n] === true && off.indexOf(n) < 0) col[n] = true; });
    const w = {};
    const wIn = (r.w && typeof r.w === 'object') ? r.w : {};
    const legacy = r.v !== VERSION;
    ALL.forEach((n) => { w[n] = num(wIn[n], (legacy ? W_OLD : W_DEFAULT)[n]); });
    if (legacy && ALL.every((n) => w[n] === W_OLD[n])) ALL.forEach((n) => { w[n] = W_DEFAULT[n]; });
    return fixTop({ open, col, w });
  }
  function fixTop(s) {
    if (s.col[TOP] && !s.open.some((n) => !s.col[n])) delete s.col[TOP];
    return s;
  }
  function parse(str, opts) {
    try { return normalize(JSON.parse(str || '{}'), opts); } catch (e) { return normalize(null, opts); }
  }
  const serialize = (s) => JSON.stringify({ v: VERSION, open: s.open, col: s.col, w: s.w });
  const copy = (s) => ({ open: s.open.slice(), col: Object.assign({}, s.col), w: Object.assign({}, s.w) });

  const sections = (s) => [TOP].concat(s.open);
  const isDocked = (s, n) => n === TOP || s.open.indexOf(n) >= 0;
  const isExpanded = (s, n) => isDocked(s, n) && !s.col[n];

  function raise(s, n) {
    if (!isLower(n)) return s;
    const t = copy(s);
    if (t.open.indexOf(n) < 0) t.open = LOWER.filter((x) => x === n || t.open.indexOf(x) >= 0);
    delete t.col[n];
    return fixTop(t);
  }
  function close(s, n) {
    if (!isLower(n)) return s;
    const t = copy(s);
    t.open = t.open.filter((x) => x !== n);
    delete t.col[n];
    return fixTop(t);
  }
  function keep(s, from, n) {
    if (!isLower(n) || !from) return s;
    const t = copy(s), on = isDocked(from, n);
    t.open = LOWER.filter((x) => (x === n ? on : t.open.indexOf(x) >= 0));
    if (on && from.col[n]) t.col[n] = true; else delete t.col[n];
    return fixTop(t);
  }
  function setCollapsed(s, n, on) {
    if (!isDocked(s, n)) return s;
    const t = copy(s);
    if (on) t.col[n] = true; else delete t.col[n];
    return fixTop(t);
  }
  const toggleCollapsed = (s, n) => setCollapsed(s, n, !s.col[n]);

  function phase(s, n) {
    if (!isLower(n) || !isExpanded(s, n)) return 'closed';
    return sections(s).every((x) => x === n || !isExpanded(s, x)) ? 'full' : 'open';
  }
  function only(s, n) {
    const t = copy(s);
    if (t.open.indexOf(n) < 0) t.open = LOWER.filter((x) => x === n || t.open.indexOf(x) >= 0);
    t.open.forEach((x) => { if (x === n) delete t.col[x]; else t.col[x] = true; });
    return t;
  }
  function half(s, n) {
    if (!isLower(n)) return s;
    const t = only(s, n);
    delete t.col[TOP];
    t.w[TOP] = W_DEFAULT[TOP]; t.w[n] = W_DEFAULT[n];
    return t;
  }
  function full(s, n) {
    if (!isLower(n)) return s;
    const t = only(s, n);
    t.col[TOP] = true;
    return t;
  }
  function solo(s) {
    const t = copy(s);
    t.open.forEach((x) => { t.col[x] = true; });
    delete t.col[TOP];
    return t;
  }
  function cycle(s, n) {
    if (!isLower(n)) return s;
    const p = phase(s, n);
    if (p === 'closed') return half(s, n);
    if (p === 'open') return full(s, n);
    const t = close(s, n);
    delete t.col[TOP];
    return t;
  }

  function flexOf(s, n) {
    if (!isExpanded(s, n)) return '0 0 auto';
    if (!s.open.length) return '1 1 0px';
    return s.w[n] + ' 1 0px';
  }

  function splitResize(wA, wB, hA, hB, dy, min) {
    const m = Number.isFinite(min) ? min : SEC_MIN;
    const total = hA + hB, wt = wA + wB;
    if (!(total > 0) || !(wt > 0)) return [wA, wB];
    const lo = Math.min(m, total / 2);
    const a = Math.max(lo, Math.min(total - lo, hA + (Number(dy) || 0)));
    const nA = Math.max(W_MIN, wt * a / total);
    return [nA, Math.max(W_MIN, wt - nA)];
  }
  const sashLive = (s, a, b) => isExpanded(s, a) && isExpanded(s, b);
  function sashPair(s, n) {
    const secs = sections(s), i = secs.indexOf(n);
    if (i < 1) return null;
    let a = null, b = null;
    for (let j = i - 1; j >= 0 && !a; j--) if (isExpanded(s, secs[j])) a = secs[j];
    for (let j = i; j < secs.length && !b; j++) if (isExpanded(s, secs[j])) b = secs[j];
    return a && b ? [a, b] : null;
  }
  function setWeights(s, a, wa, b, wb) {
    const t = copy(s); t.w[a] = wa; t.w[b] = wb; return t;
  }
  const resetPair = (s, a, b) => setWeights(s, a, W_DEFAULT[a], b, W_DEFAULT[b]);

  function sashNow(wA, wB) {
    const t = Number(wA) + Number(wB);
    return t > 0 ? Math.round(100 * wA / t) : 50;
  }
  function sashRange(hA, hB, min) {
    const m = Number.isFinite(min) ? min : SEC_MIN;
    const total = Number(hA) + Number(hB);
    if (!(total > 0)) return [0, 100];
    const lo = Math.min(m, total / 2);
    return [Math.round(100 * lo / total), Math.round(100 * (total - lo) / total)];
  }

  window.__ttShellStack = {
    TOP, LOWER, W_DEFAULT, W_OLD, VERSION, SEC_MIN, isLower,
    phase, half, full, cycle, solo,
    normalize, parse, serialize, sections, isDocked, isExpanded,
    raise, close, keep, setCollapsed, toggleCollapsed, flexOf, splitResize, sashLive, sashPair, setWeights, resetPair,
    sashNow, sashRange,
  };
})();

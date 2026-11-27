
export const MAX_SIBLINGS = 16;
export const MAX_VV_ENTRIES = 32;
export const DEFAULT_MAX_VALUE_BYTES = 4096;
export const BOX_ID_RE = /^SHA256:[A-Za-z0-9_-]{43}$/;
const SIG_RE = /^[A-Za-z0-9_-]{16,200}$/;
const MAX_COUNTER = Number.MAX_SAFE_INTEGER;

export const SCHEMA = 1;

export class SyncError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isCounter = (n) => Number.isSafeInteger(n) && n >= 1 && n <= MAX_COUNTER;

export function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (isObj(v)) return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v);
}

export function checkVV(vv) {
  if (!isObj(vv)) return null;
  const keys = Object.keys(vv);
  if (keys.length < 1 || keys.length > MAX_VV_ENTRIES) return null;
  const out = {};
  for (const k of keys.sort()) {
    if (!BOX_ID_RE.test(k) || !isCounter(vv[k])) return null;
    out[k] = vv[k];
  }
  return out;
}

export function compareVV(a, b) {
  let less = false, more = false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k] || 0, y = b[k] || 0;
    if (x < y) less = true;
    else if (x > y) more = true;
    if (less && more) return 'cc';
  }
  return less ? 'lt' : (more ? 'gt' : 'eq');
}

export function joinVV(vvs) {
  const out = {};
  for (const vv of vvs) for (const [k, n] of Object.entries(vv)) if (!(out[k] >= n)) out[k] = n;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function nextVV(siblings, self, nowMs) {
  const vv = joinVV(siblings.map((s) => s.vv));
  const own = vv[self] || 0;
  const t = Number.isSafeInteger(nowMs) && nowMs > 0 ? nowMs : 0;
  vv[self] = Math.min(MAX_COUNTER, Math.max(own + 1, t));
  return joinVV([vv]);
}

export function checkVersion(v, { maxValueBytes = DEFAULT_MAX_VALUE_BYTES } = {}) {
  if (!isObj(v)) return null;
  const del = v.del === true;
  const allowed = new Set(['vv', 'by', 'at', 's', 'sig', del ? 'del' : 'val']);
  for (const k of Object.keys(v)) if (!allowed.has(k)) return null;
  if (!del && !('val' in v)) return null;
  if ('del' in v && v.del !== true) return null;
  const vv = checkVV(v.vv);
  if (!vv || typeof v.by !== 'string' || !BOX_ID_RE.test(v.by) || !vv[v.by]) return null;
  if (!Number.isSafeInteger(v.at) || v.at < 0) return null;
  if (!Number.isSafeInteger(v.s) || v.s < 1 || v.s > 1000) return null;
  if ('sig' in v && (typeof v.sig !== 'string' || !SIG_RE.test(v.sig))) return null;
  const out = { vv, by: v.by, at: v.at, s: v.s };
  if (del) out.del = true;
  else {
    if (v.val === undefined) return null;
    let bytes;
    try { bytes = Buffer.byteLength(canon(v.val), 'utf8'); } catch { return null; }
    if (bytes > maxValueBytes) return null;
    out.val = JSON.parse(JSON.stringify(v.val));
  }
  if ('sig' in v) out.sig = v.sig;
  return out;
}

const byCanon = (a, b) => { const x = canon(a), y = canon(b); return x < y ? -1 : x > y ? 1 : 0; };

const eqLoses = (v, w) => (!!v.del !== !!w.del ? !v.del : byCanon(v, w) < 0);

export function mergeVersions(a, b, { keepTombstones = false } = {}) {
  const all = [...a, ...b];
  const keep = [];
  for (const v of all) {
    let dominated = false;
    for (const w of all) {
      if (v === w) continue;
      const c = compareVV(v.vv, w.vv);
      if (keepTombstones && v.del && !w.del) continue;
      if (c === 'lt' || (c === 'eq' && eqLoses(v, w))) { dominated = true; break; }
    }
    if (!dominated && !keep.some((k) => canon(k) === canon(v))) keep.push(v);
  }
  if (keep.length > MAX_SIBLINGS) return null;
  return keep.sort(byCanon);
}

export function sameVersions(a, b) {
  return a.length === b.length && a.every((v, i) => canon(v) === canon(b[i]));
}

const noAt = (v) => { const c = { ...v }; delete c.at; return c; };
export function defaultResolve(siblings) {
  let best = null;
  for (const v of siblings) {
    if (!best) { best = v; continue; }
    if (!!v.del !== !!best.del) { if (v.del) best = v; continue; }
    if (v.by !== best.by) { if (v.by > best.by) best = v; continue; }
    if ((byCanon(noAt(v), noAt(best)) || byCanon(v, best)) > 0) best = v;
  }
  return best;
}

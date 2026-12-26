
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes as nodeRandomBytes, createHash } from 'node:crypto';
import { openSync, closeSync, writeSync, unlinkSync, statSync, readFileSync, mkdirSync, renameSync, linkSync } from 'node:fs';
import { readStoreFile, writeStoreFile } from './collab-peers.mjs';
import {
  BOX_ID_RE, MAX_SIBLINGS, SCHEMA, SyncError, canon, checkVersion, mergeVersions, sameVersions, nextVV, defaultResolve,
} from './sync-version.mjs';
import { COLLAB_PEOPLE_NS, peopleRules } from './sync-collab-people.mjs';
import { COLLAB_CHAINS_NS, chainsRules } from './sync-collab-chains.mjs';
import { FWD_RULES_NS, fwdRulesRules } from './sync-forwards.mjs';

export { SyncError };

export const SYNC_NAMESPACES = Object.freeze({ [COLLAB_PEOPLE_NS]: peopleRules, [COLLAB_CHAINS_NS]: chainsRules, [FWD_RULES_NS]: fwdRulesRules });

export const SYNC_DIR_NAME = 'sync';
export const SYNC_FILE_NAME = 'state.json';
export const KEY_MAX_BYTES = 128;
export const MAX_KEYS_CAP = 10_000;
export const MAX_PEERS = 32;
export const MAX_PAGE_RECORDS = 2000;
export const PAGE_MAX_BYTES = 40 * 1024;
export const RECORD_MAX_BYTES = 32 * 1024;
export const COUNTER_CEILING = Math.floor(Number.MAX_SAFE_INTEGER / 2);
export const COUNTER_JUMP_MAX = 366 * 24 * 3_600_000;
export const MAX_AUTHORS = 256;
export const MAX_VERIFIED = 64;
export const MAX_VERIFIED_SEEN = 32;
export const LOCK_WAIT_MS = 250;
export const LOCK_STALE_MS = 30_000;

export function syncPath(configDir) {
  const dir = configDir || process.env.TT_CONFIG_DIR || join(homedir(), '.config', 'termtether');
  return join(dir, SYNC_DIR_NAME, SYNC_FILE_NAME);
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSeq = (n) => Number.isSafeInteger(n) && n >= 0;
const nullMap = (o) => Object.assign(Object.create(null), o || {});
const own = (o, k) => (o && Object.hasOwn(o, k) ? o[k] : undefined);
function cloneDoc(doc) {
  const c = structuredClone(doc);
  const ns = Object.create(null);
  for (const n of Object.keys(c.ns)) ns[n] = nullMap(c.ns[n]);
  c.ns = ns;
  c.local = { verified: nullMap(c.local && c.local.verified), authors: nullMap(c.local && c.local.authors) };
  c.peers = nullMap(c.peers);
  return c;
}
const keyOk = (k) => typeof k === 'string' && k.length > 0 && Buffer.byteLength(k, 'utf8') <= KEY_MAX_BYTES;
const passes = (fn, ...args) => { try { return fn(...args) === true; } catch { return false; } };
const rulesOf = (namespaces, ns) => own(namespaces, ns) || null;
const validKey = (mod, key) => keyOk(key) && passes(mod.keyOk, key);
const resolveWith = (mod, siblings) => (siblings.length === 1 ? siblings[0] : (mod.resolve || defaultResolve)(siblings));

const emptyLocal = () => ({ verified: Object.create(null), authors: Object.create(null) });

export function emptySyncDoc() {
  return { v: 1, ns: Object.create(null), peers: Object.create(null), local: emptyLocal() };
}

const holdsLive = (e) => !!e && e.vs.some((v) => !v.del);
function keysUsed(mod, recs) {
  if (!recs) return 0;
  const ks = Object.keys(recs);
  return mod.keepTombstones ? ks.filter((k) => holdsLive(recs[k])).length : ks.length;
}

export const recordBytes = (ns, key, vs) => Buffer.byteLength(canon({ ns, key, vs }), 'utf8');

const SEEN_RE = /^[A-Za-z0-9_-]{43}$/;
function validateVerified(e) {
  if (!isObj(e) || !isObj(e.pub) || !isSeq(e.at)) return null;
  if (typeof e.handle !== 'string' || e.handle.length > 64 || typeof e.gist !== 'string' || e.gist.length > 64) return null;
  if (!Array.isArray(e.seen) || e.seen.length > MAX_VERIFIED_SEEN || !e.seen.every((h) => typeof h === 'string' && SEEN_RE.test(h))) return null;
  const { kty, crv, x, y } = e.pub;
  if (Object.keys(e.pub).length !== 4 || [kty, crv, x, y].some((v) => typeof v !== 'string' || v.length > 128)) return null;
  return { pub: { kty, crv, x, y }, handle: e.handle, gist: e.gist, at: e.at, seen: [...e.seen].sort() };
}
function validateLocal(l) {
  if (l === undefined) return emptyLocal();
  if (!isObj(l) || !isObj(l.verified) || !isObj(l.authors)) return null;
  for (const k of Object.keys(l)) if (!['verified', 'authors', 'refused'].includes(k)) return null;
  const out = emptyLocal();
  const vk = Object.keys(l.verified), ak = Object.keys(l.authors);
  if (vk.length > MAX_VERIFIED || ak.length > MAX_AUTHORS) return null;
  for (const fp of vk) {
    const e = validateVerified(l.verified[fp]);
    if (!BOX_ID_RE.test(fp) || !e) return null;
    out.verified[fp] = e;
  }
  for (const fp of ak) {
    if (!BOX_ID_RE.test(fp) || !Number.isSafeInteger(l.authors[fp]) || l.authors[fp] < 1) return null;
    out.authors[fp] = l.authors[fp];
  }
  return out;
}

export function setVerifiedIn(doc, fp, entry) {
  if (typeof fp !== 'string' || !BOX_ID_RE.test(fp)) throw new SyncError('bad-peer');
  const next = cloneDoc(doc);
  if (entry === null) { delete next.local.verified[fp]; return next; }
  const e = validateVerified(entry);
  if (!e) throw new SyncError('bad-value');
  next.local.verified[fp] = e;
  const ids = Object.keys(next.local.verified);
  if (ids.length > MAX_VERIFIED) {
    ids.sort((a, b) => next.local.verified[a].at - next.local.verified[b].at);
    for (const id of ids.slice(0, ids.length - MAX_VERIFIED)) if (id !== fp) delete next.local.verified[id];
  }
  return next;
}

const noteAuthor = (doc, v) => {
  if (v.del) return;
  const n = v.vv[v.by];
  const a = doc.local.authors;
  if (own(a, v.by) >= n) return;
  if (own(a, v.by) === undefined && Object.keys(a).length >= MAX_AUTHORS) return;
  a[v.by] = n;
};
export function topOf(doc) {
  let top = null;
  for (const n of Object.values(doc.local.authors)) if (top === null || n > top) top = n;
  return top;
}
function needOf(v) {
  let max = 0;
  for (const n of Object.values(v.vv)) { if (n > COUNTER_CEILING) return Infinity; if (n > max) max = n; }
  return Math.max(0, max - COUNTER_JUMP_MAX);
}
function countersOk(doc, v) {
  const need = needOf(v);
  if (need === Infinity) return false;
  const top = topOf(doc);
  if (top !== null) return need <= top;
  const own = v.by === undefined ? null : v.vv[v.by];
  return own === null || own === undefined || Object.values(v.vv).every((n) => n <= own + COUNTER_JUMP_MAX);
}

export function validateSyncDoc(d, namespaces = SYNC_NAMESPACES) {
  if (!isObj(d) || d.v !== 1 || !isObj(d.ns)) return null;
  if (d.peers !== undefined && !isObj(d.peers)) return null;
  for (const k of Object.keys(d)) if (!['v', 'ns', 'peers', 'local', 'index_id', 'seq', 'rules'].includes(k)) return null;
  const local = validateLocal(d.local);
  if (!local) return null;
  const ns = Object.create(null);
  for (const n of Object.keys(d.ns)) {
    if (!isObj(d.ns[n])) return null;
    if (!rulesOf(namespaces, n)) continue;
    const keys = Object.keys(d.ns[n]);
    if (keys.length > MAX_KEYS_CAP) return null;
    const recs = Object.create(null);
    for (const k of keys) {
      const e = d.ns[n][k];
      if (!keyOk(k) || !isObj(e) || !Array.isArray(e.vs) || e.vs.length < 1 || e.vs.length > MAX_SIBLINGS) return null;
      const vs = [];
      for (const v of e.vs) {
        const c = checkVersion(v, { maxValueBytes: rulesOf(namespaces, n).maxValueBytes });
        if (!c) return null;
        vs.push(c);
      }
      recs[k] = { vs };
    }
    ns[n] = recs;
  }
  const peerIds = Object.keys(d.peers || {});
  if (peerIds.length > MAX_PEERS) return null;
  const peers = Object.create(null);
  for (const p of peerIds) {
    const e = d.peers[p];
    if (!BOX_ID_RE.test(p) || !isObj(e) || !isSeq(e.at)) return null;
    peers[p] = { at: e.at };
  }
  return { v: 1, ns, peers, local };
}

function summarize(mod, entry) {
  if (!entry) return null;
  const r = resolveWith(mod, entry.vs);
  const out = r.del ? { del: true } : { del: false, val: r.val };
  out.by = r.by;
  out.conflict = entry.vs.length > 1;
  return out;
}

export function localWrite(doc, { namespaces = SYNC_NAMESPACES, self, now, sign }, ns, key, { value, del = false, rewrite = false, ifBy = null } = {}) {
  const mod = rulesOf(namespaces, ns);
  if (!mod) throw new SyncError('unknown-namespace');
  if (typeof self !== 'string' || !BOX_ID_RE.test(self)) throw new SyncError('bad-self');
  if (!validKey(mod, key)) throw new SyncError('bad-key');
  if (!del && !passes(mod.valueOk, value)) throw new SyncError('bad-value');
  const recs = own(doc.ns, ns) || Object.create(null);
  const cur = own(recs, key) || null;
  const before = summarize(mod, cur);
  if (ifBy != null && (!before || before.del !== (del === true) || before.by !== ifBy)) return { doc, change: null };
  if (del && !rewrite && ((!before && !mod.keepTombstones) || (before && before.del && !before.conflict))) return { doc, change: null };
  if (!del && !rewrite && before && !before.del && !before.conflict && canon(before.val) === canon(value)) return { doc, change: null };
  const addsKey = mod.keepTombstones ? !del && !holdsLive(cur) : !cur;
  if (addsKey && keysUsed(mod, recs) >= mod.maxKeys) throw new SyncError('too-many-keys');
  if (!cur && Object.keys(recs).length >= MAX_KEYS_CAP) throw new SyncError('too-many-keys');
  const t = typeof now === 'function' ? now() : Date.now();
  const held = (cur ? cur.vs : []).filter((v) => v.del || countersOk(doc, v));
  const base = !del && mod.keepTombstones ? held.filter((v) => !v.del) : held;
  const top = topOf(doc);
  const vv = nextVV(base, self, top === null ? t : Math.min(t, top + COUNTER_JUMP_MAX));
  if (!del && !countersOk(doc, { vv })) throw new SyncError('counter-bound');
  const raw = { vv, by: self, at: t, s: SCHEMA };
  if (del) raw.del = true; else raw.val = value;
  let ver = checkVersion(raw, { maxValueBytes: mod.maxValueBytes });
  if (!ver) throw new SyncError('bad-value');
  if (typeof sign === 'function') {
    let sig = null;
    try { sig = sign(ns, key, ver); } catch { sig = null; }
    ver = typeof sig === 'string' ? checkVersion({ ...ver, sig }, { maxValueBytes: mod.maxValueBytes }) : null;
    if (!ver) throw new SyncError('no-signature');
  }
  if (recordBytes(ns, key, [ver]) > RECORD_MAX_BYTES) throw new SyncError('record-too-large');
  const next = cloneDoc(doc);
  noteAuthor(next, ver);
  next.ns[ns] = own(next.ns, ns) || Object.create(null);
  const vs = mergeVersions(held, [ver], { keepTombstones: mod.keepTombstones });
  if (!vs || recordBytes(ns, key, vs) > RECORD_MAX_BYTES) throw new SyncError('record-too-large');
  next.ns[ns][key] = { vs };
  const after = summarize(mod, next.ns[ns][key]);
  return { doc: next, change: { ns, key, before, after, by: self, local: true } };
}

export function mergeRemote(doc, { namespaces = SYNC_NAMESPACES, now, accept, self, acceptNs }, from, page) {
  if (typeof from !== 'string' || !BOX_ID_RE.test(from)) throw new SyncError('bad-peer');
  if (!isObj(page) || !Array.isArray(page.recs) || page.recs.length > MAX_PAGE_RECORDS) throw new SyncError('bad-page');
  let skipped = 0;
  if (typeof acceptNs === 'function') {
    const taken = new Map();
    const takes = (ns) => {
      if (!taken.has(ns)) { let ok = false; try { ok = acceptNs(ns) === true; } catch { ok = false; } taken.set(ns, ok); }
      return taken.get(ns);
    };
    const recs = page.recs.filter((r) => !(isObj(r) && typeof r.ns === 'string') || takes(r.ns));
    skipped = page.recs.length - recs.length;
    page = { ...page, recs };
  }
  const next = cloneDoc(doc);
  const changes = [];
  const t = typeof now === 'function' ? now() : Date.now();
  const ctx = { namespaces, accept: typeof accept === 'function' ? accept : null, partial: 0, held: [] };
  if (topOf(next) === null && typeof self === 'string' && BOX_ID_RE.test(self) && t > 0) next.local.authors[self] = t;
  const isCore = (r) => isObj(r) && typeof r.ns === 'string' && r.ns.startsWith('core.');
  const tombsOnly = (r) => (isCore(r) && Array.isArray(r.vs) && r.vs.some((v) => isObj(v) && v.del === true)
    ? { ns: r.ns, key: r.key, vs: r.vs.filter((v) => isObj(v) && v.del === true) } : null);
  const first = new Map();
  const removals = page.recs.map(tombsOnly).filter(Boolean);
  if (removals.length) {
    const pre = { namespaces, accept: ctx.accept, partial: 0, held: [] };
    for (const r of mergePasses(next, removals, pre).changes) first.set(`${r.ns}\0${r.key}`, r);
  }
  const { pending } = mergePasses(next, [...page.recs.filter(isCore), ...page.recs.filter((r) => !isCore(r))], ctx, changes);
  for (let i = 0; i < changes.length; i++) {
    const k = `${changes[i].ns}\0${changes[i].key}`;
    const f = first.get(k);
    if (!f) continue;
    first.delete(k);
    changes[i] = { ...changes[i], before: f.before };
  }
  changes.push(...first.values());
  for (let i = changes.length - 1; i >= 0; i--) {
    const c = changes[i];
    if (c.before && c.after && canon(c.before) === canon(c.after)) changes.splice(i, 1);
  }
  next.peers[from] = { at: t };
  const ids = Object.keys(next.peers);
  if (ids.length > MAX_PEERS) {
    ids.sort((a, b) => next.peers[a].at - next.peers[b].at);
    for (const id of ids.slice(0, ids.length - MAX_PEERS)) if (id !== from) delete next.peers[id];
  }
  const fits = ctx.held.filter((n) => n !== Infinity);
  return { doc: next, changes, refused: pending.length + ctx.partial, skipped, held: fits.length ? Math.min(...fits) : null };
}

function mergePasses(doc, recs, ctx, changes = []) {
  let pending = recs;
  for (;;) {
    const again = [];
    for (const rec of pending) {
      const r = mergeOne(doc, rec, ctx);
      if (r === false) again.push(rec);
      else if (r) changes.push(r);
    }
    if (!ctx.accept || again.length === 0 || again.length === pending.length) return { pending: again, changes };
    pending = again;
  }
}

function mergeOne(doc, rec, ctx) {
  if (!isObj(rec) || typeof rec.ns !== 'string' || !keyOk(rec.key)) return false;
  const mod = rulesOf(ctx.namespaces, rec.ns);
  if (!mod || !validKey(mod, rec.key)) return false;
  if (!Array.isArray(rec.vs) || rec.vs.length < 1 || rec.vs.length > MAX_SIBLINGS) return false;
  const vs = [];
  for (const v of rec.vs) {
    const c = checkVersion(v, { maxValueBytes: mod.maxValueBytes });
    if (!c || c.s !== SCHEMA) return false;
    if (!c.del && !passes(mod.valueOk, c.val)) return false;
    vs.push(c);
  }
  const recs = own(doc.ns, rec.ns);
  let partial = false;
  if (ctx.accept) {
    const held = new Set(((own(recs, rec.key) || {}).vs || []).map(canon));
    const ok = vs.filter((c) => held.has(canon(c)) || passes(ctx.accept, rec.ns, rec.key, c, doc));
    if (ok.length === 0) return false;
    partial = ok.length < vs.length;
    vs.length = 0;
    vs.push(...ok);
  }
  const cur = own(recs, rec.key) || null;
  if (recs) {
    const kept = mod.keepTombstones;
    const addsKey = kept ? !holdsLive(cur) && vs.some((c) => !c.del) : !cur;
    if (addsKey && keysUsed(mod, recs) >= mod.maxKeys) {
      if (!kept || !vs.some((c) => c.del)) return false;
      const tombs = vs.filter((c) => c.del);
      vs.length = 0;
      vs.push(...tombs);
      partial = true;
    }
    if (!cur && Object.keys(recs).length >= MAX_KEYS_CAP) return false;
  }
  {
    const have = new Set(((own(recs, rec.key) || {}).vs || []).map(canon));
    const ok = vs.filter((c) => c.del || have.has(canon(c)) || countersOk(doc, c));
    if (ok.length < vs.length) { partial = true; for (const c of vs) if (!ok.includes(c)) ctx.held.push(needOf(c)); }
    if (ok.length === 0) { ctx.partial += 1; return null; }
    vs.length = 0;
    vs.push(...ok);
  }
  for (const c of vs) noteAuthor(doc, c);
  const keepCur = cur ? cur.vs.filter((v) => v.del || countersOk(doc, v)) : [];
  const merged = mergeVersions(keepCur, vs, { keepTombstones: mod.keepTombstones });
  if (!merged) return false;
  if (partial) ctx.partial += 1;
  if (cur && sameVersions(merged, cur.vs)) return null;
  if (recordBytes(rec.ns, rec.key, merged) > RECORD_MAX_BYTES) return false;
  const before = summarize(mod, cur);
  doc.ns[rec.ns] = recs || Object.create(null);
  doc.ns[rec.ns][rec.key] = { vs: merged };
  const after = summarize(mod, doc.ns[rec.ns][rec.key]);
  if (before && canon(before) === canon(after)) return null;
  return { ns: rec.ns, key: rec.key, before, after, by: after.by, local: false };
}

export function pagesOf(doc, { maxBytes = PAGE_MAX_BYTES, omit = null } = {}) {
  const order = Object.keys(doc.ns).sort((a, b) => (b.startsWith('core.') - a.startsWith('core.')) || (a < b ? -1 : 1));
  const isCore = (ns) => ns.startsWith('core.');
  const holdsRemoval = (ns, key) => doc.ns[ns][key].vs.some((v) => v.del === true);
  const list = [];
  for (const ns of order) if (isCore(ns)) for (const key of Object.keys(doc.ns[ns]).sort()) if (holdsRemoval(ns, key)) list.push([ns, key]);
  for (const ns of order) for (const key of Object.keys(doc.ns[ns]).sort()) if (!isCore(ns) || !holdsRemoval(ns, key)) list.push([ns, key]);
  const pages = [];
  let recs = [], bytes = 0;
  for (const [ns, key] of list) {
    if (typeof omit === 'function' && omit(ns, key) === true) continue;
    const rec = { ns, key, vs: doc.ns[ns][key].vs };
    const n = Buffer.byteLength(canon(rec), 'utf8') + 1;
    if (n - 1 > RECORD_MAX_BYTES) continue;
    if (recs.length > 0 && (bytes + n > maxBytes || recs.length >= MAX_PAGE_RECORDS)) { pages.push({ recs }); recs = []; bytes = 0; }
    recs.push(rec);
    bytes += n;
  }
  pages.push({ recs });
  return pages;
}

export const digestOf = (doc) => createHash('sha256').update(canon(doc.ns)).digest('base64url').slice(0, 22);

export function recordOf(doc, ns, key, namespaces = SYNC_NAMESPACES) {
  const mod = rulesOf(namespaces, ns);
  return mod ? summarize(mod, own(own(doc.ns, ns), key) || null) : null;
}

export function viewOf(doc, ns, namespaces = SYNC_NAMESPACES) {
  const mod = rulesOf(namespaces, ns);
  const out = new Map();
  if (!mod) return out;
  for (const [key, e] of Object.entries(own(doc.ns, ns) || {})) {
    const s = summarize(mod, e);
    if (!s.del) out.set(key, s.val);
  }
  return out;
}

const selfToken = nodeRandomBytes(8).toString('hex');
let selfStart;
const heldHere = new Set();

export function procStart(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const v = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    return /^\d+$/.test(v) ? v : null;
  } catch { return null; }
}
const pidAlive = (pid) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; }
};
const lockSelf = () => {
  if (selfStart === undefined) selfStart = procStart(process.pid);
  return { pid: process.pid, start: selfStart, token: selfToken };
};
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* empty */ } };

export function holderGone(text, { self = lockSelf(), alive = pidAlive, startOf = procStart } = {}) {
  let h;
  try { h = JSON.parse(text); } catch { return false; }
  if (!isObj(h) || !Number.isSafeInteger(h.pid) || h.pid <= 0) return false;
  const start = typeof h.start === 'string' ? h.start : null;
  if (h.pid === self.pid) {
    if (start && self.start) return start !== self.start;
    return h.token !== self.token;
  }
  if (!alive(h.pid)) return true;
  const cur = start ? startOf(h.pid) : null;
  return !!(start && cur && cur !== start);
}

export function takeOverStale(lock, seen) {
  const aside = `${lock}.${process.pid}.${selfToken}.old`;
  try { renameSync(lock, aside); } catch { return false; }
  let same = false;
  try { same = readFileSync(aside, 'utf8') === seen.text && statSync(aside).mtimeMs === seen.mtimeMs; } catch { /* empty */ }
  if (!same) {
    try { linkSync(aside, lock); } catch { /* empty */ }
  }
  try { unlinkSync(aside); } catch { /* empty */ }
  return same;
}

export function withStoreLock(file, fn, { waitMs = LOCK_WAIT_MS, staleMs = LOCK_STALE_MS, now = Date.now, sleep = sleepSync, self = lockSelf(), alive = pidAlive, startOf = procStart } = {}) {
  const lock = file + '.lock';
  const gate = lock + '.takeover';
  if (heldHere.has(lock)) throw new SyncError('store-busy');
  try { mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); } catch { /* empty */ }
  const judge = () => {
    try {
      const st = statSync(lock);
      const text = readFileSync(lock, 'utf8');
      const stale = now() - st.mtimeMs > staleMs || holderGone(text, { self, alive, startOf });
      return { stale, seen: { text, mtimeMs: st.mtimeMs } };
    } catch { return { stale: false, seen: null }; }
  };
  const deadline = now() + waitMs;
  let fd = null;
  for (;;) {
    try { fd = openSync(lock, 'wx', 0o600); break; }
    catch (e) {
      if (!e || e.code !== 'EEXIST') throw new SyncError('store-lock');
    }
    if (judge().stale) {
      let g = null;
      try { g = openSync(gate, 'wx', 0o600); }
      catch {
        try { if (now() - statSync(gate).mtimeMs > staleMs) unlinkSync(gate); } catch { /* empty */ }
      }
      if (g !== null) {
        try {
          const again = judge();
          if (again.stale && again.seen) takeOverStale(lock, again.seen);
        } finally {
          try { closeSync(g); } catch { /* empty */ }
          try { unlinkSync(gate); } catch { /* empty */ }
        }
        continue;
      }
    }
    if (now() >= deadline) throw new SyncError('store-busy');
    sleep(10);
  }
  const text = JSON.stringify({ ...self, n: nodeRandomBytes(6).toString('hex') });
  const mine = () => { try { return readFileSync(lock, 'utf8') === text; } catch { return false; } };
  heldHere.add(lock);
  try {
    try { writeSync(fd, text); } finally { closeSync(fd); }
    return fn(mine);
  } finally {
    heldHere.delete(lock);
    if (mine()) { try { unlinkSync(lock); } catch { /* empty */ } }
  }
}

export function createSyncStore({ file = syncPath(), namespaces = SYNC_NAMESPACES, self, now = Date.now, uid, accept, sign, unsigned = false, lock = {} } = {}) {
  const opts = uid === undefined ? {} : { uid };
  const validate = (d) => validateSyncDoc(d, namespaces);
  const raw = () => {
    const r = readStoreFile(file, validate, emptySyncDoc, opts);
    if (!r.ok) throw new SyncError('store-' + r.reason);
    return r;
  };
  const save = (doc) => {
    const w = writeStoreFile(file, doc, validate, opts);
    if (!w.ok) throw new SyncError('store-' + w.reason);
  };
  const mutate = (fn) => withStoreLock(file, (mine) => {
    const r = raw();
    const { doc, out } = fn(r.doc);
    if (doc !== r.doc || r.missing) {
      if (!mine()) throw new SyncError('store-lock-lost');
      save(doc);
    }
    return out;
  }, lock);
  const load = () => {
    const r = raw();
    return r.missing ? mutate((doc) => ({ doc, out: doc })) : r.doc;
  };
  const write = (ns, key, arg) => mutate((doc) => {
    const r = localWrite(doc, { namespaces, self, now, sign }, ns, key, arg);
    return { doc: r.doc, out: r.change };
  });
  return {
    file,
    read: load,
    set: (ns, key, value) => write(ns, key, { value }),
    rewrite: (ns, key, value, opts) => write(ns, key, { value, rewrite: true, ifBy: opts && opts.ifBy }),
    delete: (ns, key, opts) => write(ns, key, opts && opts.ifBy != null ? { del: true, rewrite: true, ifBy: opts.ifBy } : { del: true }),
    merge: (from, page, o) => mutate((doc) => {
      if (typeof accept !== 'function' && unsigned !== true) throw new SyncError('no-accept');
      const acceptNs = o && typeof o.acceptNs === 'function' ? o.acceptNs : undefined;
      const r = mergeRemote(doc, { namespaces, now, accept, self, acceptNs }, from, page);
      return { doc: r.doc, out: { changes: r.changes, refused: r.refused, skipped: r.skipped, held: r.held } };
    }),
    pages: (o) => pagesOf(load(), o),
    digest: () => digestOf(load()),
    top: () => topOf(load()),
    view: (ns) => viewOf(load(), ns, namespaces),
    get: (ns, key) => recordOf(load(), ns, key, namespaces),
    setVerified: (fp, entry) => mutate((doc) => ({ doc: setVerifiedIn(doc, fp, entry), out: undefined })),
  };
}

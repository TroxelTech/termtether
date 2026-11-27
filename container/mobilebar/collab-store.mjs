
import {
  openSync, writeSync, closeSync, fstatSync, fchmodSync, lstatSync, mkdirSync, chmodSync, readFileSync, readdirSync, constants as FS,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeFileAtomic } from './http-util.mjs';
import { parseFrame } from './collab-wire.mjs';

export const TRANSCRIPT_MAX_BYTES = 64 * 1024 * 1024;
export const TRANSCRIPT_TOTAL_MAX_BYTES = 512 * 1024 * 1024;
export const TOTAL_RESCAN_MS = 30_000;
export const RID_RE = /^[A-Za-z0-9_-]{22}$/;
export const QUEUE_MAX_MSGS = 64;
export const QUEUE_MAX_BYTES = QUEUE_MAX_MSGS * 48 * 1024;
export const SYS_EVENTS = Object.freeze([
  'waiting', 'verified', 'confirming', 'confirmed', 'held', 'key-trusted',
  'rejected', 'closed', 'expired', 'reconnecting', 'reconnected', 'file-done', 'file-bad',
  'notice',
  'answered',
]);

const currentUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

const PRODUCT_RE = /^termtether(?:-[a-z0-9][a-z0-9-]{0,62})?$/;
export function collabStateDir(env = process.env, product = 'termtether') {
  const name = typeof product === 'string' && PRODUCT_RE.test(product) ? product : 'termtether';
  const base = env.TT_STATE_DIR || join(env.HOME || homedir(), '.local', 'state', name);
  return join(base, 'collab');
}

export const isRelayRow = (r, relay) => !!(r && typeof r.relay === 'string' && r.relay && r.relay === relay);
export const isLegacyRow = (r) => !!(r && !(typeof r.relay === 'string' && r.relay) && r.state !== 'closed' && r.state !== 'expired');

export function collabStateBases(env = process.env, { readdir = readdirSync } = {}) {
  const root = join(env.HOME || homedir(), '.local', 'state');
  let names = [];
  try { names = readdir(root); } catch { names = []; }
  const all = new Set(['termtether', 'termtether-dev']);
  for (const n of names) if (typeof n === 'string' && PRODUCT_RE.test(n)) all.add(n);
  const bases = [...all].sort().map((n) => join(root, n));
  if (env.TT_STATE_DIR && !bases.includes(env.TT_STATE_DIR)) bases.unshift(env.TT_STATE_DIR);
  return bases;
}

function dirOk(dir, uid) {
  let st;
  try { st = lstatSync(dir); }
  catch (e) {
    if (!e || e.code !== 'ENOENT') return false;
    try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { return false; }
    try { st = lstatSync(dir); } catch { return false; }
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return false;
  if (uid != null && st.uid !== uid) return false;
  if ((st.mode & 0o777) !== 0o700) {
    try { chmodSync(dir, 0o700); } catch { return false; }
  }
  return true;
}

export function transcriptBytes(dir) {
  let total = 0;
  let names;
  try { names = readdirSync(dir); } catch { return 0; }
  for (const n of names) {
    if (!n.endsWith('.jsonl') || !RID_RE.test(n.slice(0, -6))) continue;
    try { const st = lstatSync(join(dir, n)); if (st.isFile()) total += st.size; } catch { /* empty */ }
  }
  return total;
}

export const GLARE_TRIES_MAX = 64;

export function createCollabStore({
  dir = collabStateDir(), uid = currentUid(), maxBytes = TRANSCRIPT_MAX_BYTES, totalMaxBytes = TRANSCRIPT_TOTAL_MAX_BYTES,
  now = Date.now,
} = {}) {
  let total = 0;
  let totalAt = -Infinity;
  const totalNow = () => {
    const t = now();
    if (t - totalAt >= TOTAL_RESCAN_MS || t < totalAt) { total = transcriptBytes(dir); totalAt = t; }
    return total;
  };

  function append(rid, rec) {
    if (typeof rid !== 'string' || !RID_RE.test(rid)) return { ok: false, reason: 'bad-rid' };
    if (!dirOk(dir, uid)) return { ok: false, reason: 'directory' };
    const line = JSON.stringify({ v: 1, ts: new Date().toISOString(), ...rec }) + '\n';
    const buf = Buffer.from(line, 'utf8');
    let fd;
    try {
      fd = openSync(join(dir, `${rid}.jsonl`), FS.O_WRONLY | FS.O_APPEND | FS.O_CREAT | (FS.O_NOFOLLOW || 0), 0o600);
    } catch { return { ok: false, reason: 'unwritable' }; }
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || (uid != null && st.uid !== uid)) return { ok: false, reason: 'unwritable' };
      if ((st.mode & 0o777) !== 0o600) fchmodSync(fd, 0o600);
      if (st.size + buf.length > maxBytes) return { ok: false, reason: 'quota' };
      if (totalNow() + buf.length > totalMaxBytes) return { ok: false, reason: 'quota' };
      for (let off = 0; off < buf.length;) off += writeSync(fd, buf, off, buf.length - off);
      total += buf.length;
      return { ok: true };
    } catch {
      return { ok: false, reason: 'unwritable' };
    } finally {
      try { closeSync(fd); } catch { /* empty */ }
    }
  }

  function sys(rid, event, detail = '') {
    const ev = SYS_EVENTS.includes(event) ? event : 'closed';
    return append(rid, { dir: 'sys', event: ev, detail: String(detail).slice(0, 512) });
  }

  function readChannels() {
    const file = join(dir, 'channels.json');
    try {
      const st = lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile() || (uid != null && st.uid !== uid) || (st.mode & 0o022)) return {};
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      if (!doc || doc.v !== 1 || !doc.channels || typeof doc.channels !== 'object') return {};
      const out = {};
      for (const [rid, row] of Object.entries(doc.channels)) {
        if (RID_RE.test(rid) && row && typeof row === 'object' && row.rid === rid) out[rid] = row;
      }
      return out;
    } catch { return {}; }
  }

  function writeChannels(rows) {
    if (!dirOk(dir, uid)) return false;
    const file = join(dir, 'channels.json');
    try {
      const st = lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile()) return false;
    } catch (e) { if (!e || e.code !== 'ENOENT') return false; }
    try {
      writeFileAtomic(file, JSON.stringify({ v: 1, channels: rows }, null, 2) + '\n', { mode: 0o600 });
      chmodSync(file, 0o600);
      return true;
    } catch { return false; }
  }

  function readGlare() {
    const file = join(dir, 'glare.json');
    const empty = { tries: [], pausedUntil: 0, openPausedUntil: 0 };
    try {
      const st = lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile() || (uid != null && st.uid !== uid) || (st.mode & 0o022)) return empty;
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      if (!doc || doc.v !== 1 || !Array.isArray(doc.tries)) return empty;
      const ms = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
      return {
        tries: doc.tries.filter((t) => Number.isSafeInteger(t) && t > 0).sort((x, y) => x - y).slice(-GLARE_TRIES_MAX),
        pausedUntil: ms(doc.paused_until), openPausedUntil: ms(doc.open_paused_until),
      };
    } catch { return empty; }
  }

  function writeGlare({ tries = [], pausedUntil = 0, openPausedUntil = 0 } = {}) {
    if (!dirOk(dir, uid)) return false;
    const file = join(dir, 'glare.json');
    try {
      const st = lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile()) return false;
    } catch (e) { if (!e || e.code !== 'ENOENT') return false; }
    try {
      const doc = { v: 1, tries: tries.slice(-GLARE_TRIES_MAX), paused_until: pausedUntil, open_paused_until: openPausedUntil };
      writeFileAtomic(file, JSON.stringify(doc) + '\n', { mode: 0o600 });
      chmodSync(file, 0o600);
      return true;
    } catch { return false; }
  }

  const queuePath = (rid) => join(dir, `${rid}.queue.json`);

  function writeQueue(rid, seqOut, frames) {
    if (typeof rid !== 'string' || !RID_RE.test(rid) || !dirOk(dir, uid)) return false;
    const file = queuePath(rid);
    try {
      const st = lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile()) return false;
    } catch (e) { if (!e || e.code !== 'ENOENT') return false; }
    const body = JSON.stringify({ v: 1, rid, seq_out: seqOut, frames });
    if (Buffer.byteLength(body) > QUEUE_MAX_BYTES + 4096) return false;
    try {
      writeFileAtomic(file, body, { mode: 0o600 });
      chmodSync(file, 0o600);
      return true;
    } catch { return false; }
  }

  function readQueue(rid) {
    if (typeof rid !== 'string' || !RID_RE.test(rid)) return { ok: false, reason: 'bad-rid' };
    const file = queuePath(rid);
    let raw;
    try {
      const st = lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile() || (uid != null && st.uid !== uid) || (st.mode & 0o077)) return { ok: false, reason: 'untrusted' };
      if (st.size > QUEUE_MAX_BYTES + 4096) return { ok: false, reason: 'oversized' };
      raw = readFileSync(file, 'utf8');
    } catch (e) { return { ok: false, reason: e && e.code === 'ENOENT' ? 'missing' : 'unreadable' }; }
    let doc;
    try { doc = JSON.parse(raw); } catch { return { ok: false, reason: 'malformed' }; }
    if (!doc || typeof doc !== 'object' || doc.v !== 1 || doc.rid !== rid) return { ok: false, reason: 'malformed' };
    const keys = Object.keys(doc).sort().join(',');
    if (keys !== 'frames,rid,seq_out,v') return { ok: false, reason: 'malformed' };
    if (!Number.isSafeInteger(doc.seq_out) || doc.seq_out < 0) return { ok: false, reason: 'malformed' };
    if (!Array.isArray(doc.frames) || doc.frames.length > QUEUE_MAX_MSGS) return { ok: false, reason: 'malformed' };
    const frames = [];
    for (const f of doc.frames) {
      const p = parseFrame(JSON.stringify(f));
      if (!p.ok || (p.frame.t !== 'msg' && p.frame.t !== 'file')) return { ok: false, reason: 'malformed' };
      const prev = frames.length ? frames[frames.length - 1].seq : null;
      if (prev != null && p.frame.seq !== prev + 1) return { ok: false, reason: 'malformed' };
      frames.push(p.frame);
    }
    if (frames.length && (frames[frames.length - 1].seq !== doc.seq_out || frames[0].seq < 1)) return { ok: false, reason: 'malformed' };
    return { ok: true, seqOut: doc.seq_out, frames };
  }

  return { dir, append, sys, readChannels, writeChannels, writeQueue, readQueue, readGlare, writeGlare };
}

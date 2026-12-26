import { openSync, readSync, closeSync, fstatSync, lstatSync, readdirSync, constants as FS } from 'node:fs';
import { maskIdentityLinks } from './identity-link-mask.mjs';
import { join } from 'node:path';
import { RID_RE, TRANSCRIPT_MAX_BYTES, createCollabStore } from './collab-store.mjs';

export const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const FINAL = new Set(['closed', 'expired']);
const LINE_MAX = 512 * 1024;

const currentUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

export function dirReadable(dir, uid = currentUid()) {
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return 'unsafe';
    if (uid != null && st.uid !== uid) return 'unsafe';
    if (st.mode & 0o022) return 'unsafe';
    return '';
  } catch (e) {
    return e && e.code === 'ENOENT' ? 'missing' : 'unsafe';
  }
}

export function readTranscript(dir, rid, { uid = currentUid(), from = 0, tail = 0 } = {}) {
  if (typeof rid !== 'string' || !RID_RE.test(rid)) return { ok: false, reason: 'bad-rid' };
  const why = dirReadable(dir, uid);
  if (why) return { ok: false, reason: why === 'missing' ? 'missing' : 'directory' };
  let fd;
  try { fd = openSync(join(dir, `${rid}.jsonl`), FS.O_RDONLY | (FS.O_NOFOLLOW || 0)); }
  catch (e) { return { ok: false, reason: e && e.code === 'ENOENT' ? 'missing' : 'unreadable' }; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || (uid != null && st.uid !== uid) || (st.mode & 0o022)) return { ok: false, reason: 'unsafe' };
    const size = st.size;
    if (size > TRANSCRIPT_MAX_BYTES + LINE_MAX) return { ok: false, reason: 'oversized' };
    let start = Math.max(0, Math.min(Number(from) || 0, size));
    let cut = false;
    if (tail > 0 && size - start > tail) { start = size - tail; cut = true; }
    const len = size - start;
    const buf = Buffer.alloc(len);
    for (let off = 0; off < len;) {
      const n = readSync(fd, buf, off, len - off, start + off);
      if (n <= 0) break;
      off += n;
    }
    let body = buf;
    let base = start;
    if (cut) {
      const nl = body.indexOf(0x0a);
      body = nl < 0 ? Buffer.alloc(0) : body.subarray(nl + 1);
      base = start + (nl < 0 ? len : nl + 1);
    }
    const last = body.lastIndexOf(0x0a);
    const whole = last < 0 ? Buffer.alloc(0) : body.subarray(0, last + 1);
    const records = [];
    let skipped = 0;
    for (const line of whole.toString('utf8').split('\n')) {
      if (!line) continue;
      if (line.length > LINE_MAX) { skipped++; continue; }
      let rec;
      try { rec = JSON.parse(line); } catch { skipped++; continue; }
      if (!rec || typeof rec !== 'object' || Array.isArray(rec) || rec.v !== 1) { skipped++; continue; }
      records.push(rec);
    }
    return { ok: true, records, size, next: base + whole.length, skipped, cut };
  } catch {
    return { ok: false, reason: 'unreadable' };
  } finally {
    try { closeSync(fd); } catch { /* empty */ }
  }
}

export function firstTs(dir, rid, uid = currentUid()) {
  if (typeof rid !== 'string' || !RID_RE.test(rid) || dirReadable(dir, uid)) return null;
  let fd;
  try { fd = openSync(join(dir, `${rid}.jsonl`), FS.O_RDONLY | (FS.O_NOFOLLOW || 0)); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || (uid != null && st.uid !== uid) || (st.mode & 0o022)) return null;
    const buf = Buffer.alloc(Math.min(st.size, LINE_MAX + 1));
    let got = 0;
    while (got < buf.length) { const n = readSync(fd, buf, got, buf.length - got, got); if (n <= 0) break; got += n; }
    const nl = buf.subarray(0, got).indexOf(0x0a);
    if (nl < 0) return null;
    const rec = JSON.parse(buf.subarray(0, nl).toString('utf8'));
    const ts = rec && rec.v === 1 ? Date.parse(rec.ts) : NaN;
    return Number.isFinite(ts) ? ts : null;
  } catch { return null; } finally { try { closeSync(fd); } catch { /* empty */ } }
}

export function isLive(row, now = Date.now()) {
  if (!row || FINAL.has(row.state)) return false;
  const deadline = Date.parse(row.deadline);
  return !(Number.isFinite(deadline) && deadline <= now);
}

export function readRows(dir, uid = currentUid()) {
  if (dirReadable(dir, uid)) return {};
  return createCollabStore({ dir, uid }).readChannels();
}

export function listChannels(dir, { uid = currentUid(), now = Date.now() } = {}) {
  if (dirReadable(dir, uid)) return [];
  const rows = readRows(dir, uid);
  const seen = new Map();
  let names = [];
  try { names = readdirSync(dir); } catch { /* empty */ }
  for (const n of names) {
    if (!n.endsWith('.jsonl')) continue;
    const rid = n.slice(0, -6);
    if (!RID_RE.test(rid)) continue;
    try { const st = lstatSync(join(dir, n)); if (st.isFile()) seen.set(rid, st.size); } catch { /* empty */ }
  }
  const rids = new Set([...Object.keys(rows), ...seen.keys()]);
  const out = [];
  for (const rid of rids) {
    const row = rows[rid] || null;
    out.push({ rid, row, bytes: seen.get(rid) || 0, live: isLive(row, now) });
  }
  const opened = (c) => { const t = c.row ? Date.parse(c.row.opened) : NaN; return Number.isFinite(t) ? t : 0; };
  return out.sort((a, b) => opened(a) - opened(b) || (a.rid < b.rid ? -1 : 1));
}

export function resolveTarget(dir, arg, { uid = currentUid(), now = Date.now() } = {}) {
  const all = listChannels(dir, { uid, now });
  if (typeof arg !== 'string') return [];
  if (RID_RE.test(arg)) {
    const hit = all.filter((c) => c.rid === arg);
    if (hit.length) return hit;
  }
  const h = arg.toLowerCase();
  if (!HANDLE_RE.test(h)) return [];
  return all.filter((c) => c.row && String(c.row.peer).toLowerCase() === h);
}

export function pinnedIdentity(peersDoc, handle) {
  const peer = peersDoc && peersDoc.peers && typeof handle === 'string' ? peersDoc.peers[handle] : null;
  if (!peer || typeof peer !== 'object') return { pinned: false };
  const pinned = Array.isArray(peer.keys) && peer.keys.length > 0 && peer.github && Number.isSafeInteger(peer.github.id);
  return {
    pinned: !!pinned,
    github_id: pinned ? peer.github.id : null,
    login: pinned ? String(peer.github.login || '') : null,
    pending: !!peer.pending,
    held: peer.held ? String(peer.held.reason || 'held') : null,
  };
}

const UNSAFE_RANGES = [[0x00, 0x08], [0x0b, 0x1f], [0x7f, 0x9f], [0xad, 0xad], [0x61c, 0x61c], [0x115f, 0x1160], [0x180e, 0x180e],
  [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xfeff, 0xfeff], [0xfff9, 0xfffb]];
const esc4 = (n) => '\\u' + n.toString(16).padStart(4, '0');
const UNSAFE = new RegExp('[' + UNSAFE_RANGES.map(([a, b]) => (a === b ? esc4(a) : esc4(a) + '-' + esc4(b))).join('')
  + ']|[\\ud800-\\udbff](?![\\udc00-\\udfff])|(?<![\\ud800-\\udbff])[\\udc00-\\udfff]', 'g');
export const TEXT_MAX = 32 * 1024;
export function safeText(value, max = TEXT_MAX) {
  const s = maskIdentityLinks(String(value == null ? '' : value));
  const cut = s.length > max ? s.slice(0, max) : s;
  return cut.replace(UNSAFE, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + (cut === s ? '' : `…(+${s.length - max} more)`);
}

const str = (v, max = 256) => (typeof v === 'string' ? safeText(v, max) : undefined);
const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : undefined);

export function recordView(rec) {
  const out = { ts: str(rec.ts, 40), dir: ['in', 'out', 'sys'].includes(rec.dir) ? rec.dir : 'sys' };
  if (rec.dir === 'sys') { out.event = str(rec.event, 32); out.detail = str(rec.detail, 512); return out; }
  out.seq = int(rec.seq);
  if (rec.hello) { out.event = 'hello'; return out; }
  if (typeof rec.text === 'string') out.text = safeText(rec.text);
  if (rec.file && typeof rec.file === 'object') {
    out.file = { name: str(rec.file.name, 255), size: int(rec.file.size), sha256: str(rec.file.sha256, 64) };
  }
  if (rec.dir === 'out' && rec.by && typeof rec.by === 'object') out.by = { agent: str(rec.by.agent, 64), pane: str(rec.by.pane, 64) };
  return out;
}

export function rowView(c, peersDoc) {
  const r = c.row || {};
  const handle = typeof r.peer === 'string' && HANDLE_RE.test(r.peer) ? r.peer : null;
  const counts = r.counts && typeof r.counts === 'object' ? r.counts : {};
  return {
    rid: c.rid,
    role: r.role === 'open' || r.role === 'join' ? r.role : null,
    handle,
    state: str(r.state, 32) || null,
    reason: str(r.reason, 64) || null,
    opened: str(r.opened, 40) || null,
    live: !!c.live,
    bytes: c.bytes,
    counts: { in: int(counts.in) || 0, out: int(counts.out) || 0 },
    peer: handle ? pinnedIdentity(peersDoc, handle) : { pinned: false },
  };
}

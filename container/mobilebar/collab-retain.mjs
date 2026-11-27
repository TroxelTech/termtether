import { lstatSync, unlinkSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from './http-util.mjs';
import { RID_RE, createCollabStore } from './collab-store.mjs';
import { readTranscript, isLive, dirReadable, readRows, firstTs } from './collab-transcript.mjs';

export const RETAIN_DAYS_DEFAULT = 30;
export const RETAIN_DAYS_MAX = 3650;
const DAY_MS = 86_400_000;
const STORED_RE = /^files\/([A-Za-z0-9_-]{22})\/([0-9]{1,15}-[A-Za-z0-9_-][A-Za-z0-9._-]{0,99})$/;

const currentUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

export function retainDays(env = process.env) {
  const raw = env.TT_COLLAB_RETAIN_DAYS;
  if (raw == null || raw === '' || !/^\d+$/.test(String(raw).trim())) return RETAIN_DAYS_DEFAULT;
  const n = Number(String(raw).trim());
  return n >= 1 ? Math.min(n, RETAIN_DAYS_MAX) : RETAIN_DAYS_DEFAULT;
}

export function storedPath(dir, rid, stored) {
  const m = typeof stored === 'string' ? STORED_RE.exec(stored) : null;
  if (!m || m[1] !== rid) return null;
  return join(dir, 'files', rid, m[2]);
}

function realDir(p) {
  try { const st = lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; }
}

function unlinkPlain(path) {
  try {
    const st = lstatSync(path);
    if (st.isDirectory()) return false;
    unlinkSync(path);
    return true;
  } catch { return false; }
}

function removeFilesDir(dir, rid) {
  if (!realDir(join(dir, 'files'))) return false;
  const p = join(dir, 'files', rid);
  try {
    const st = lstatSync(p);
    if (st.isSymbolicLink() || !st.isDirectory()) { unlinkSync(p); return true; }
    rmSync(p, { recursive: true, force: true });
    return true;
  } catch { return false; }
}

function dropRow(dir, uid, rid) {
  const store = createCollabStore({ dir, uid });
  const rows = store.readChannels();
  if (!(rid in rows)) return true;
  delete rows[rid];
  return store.writeChannels(rows);
}

function removeChannel(dir, uid, rid) {
  const removed = [];
  if (unlinkPlain(join(dir, `${rid}.jsonl`))) removed.push('transcript');
  if (unlinkPlain(join(dir, `${rid}.queue.json`))) removed.push('queue');
  if (removeFilesDir(dir, rid)) removed.push('files');
  if (!dropRow(dir, uid, rid)) return { ok: false, removed, reason: 'channels.json' };
  return { ok: true, removed };
}

export function purgeChannel({ dir, rid, uid = currentUid(), now = Date.now() }) {
  if (typeof rid !== 'string' || !RID_RE.test(rid)) return { ok: false, reason: 'bad-rid' };
  const why = dirReadable(dir, uid);
  if (why === 'missing') return { ok: false, reason: 'missing' };
  if (why) return { ok: false, reason: 'directory' };
  const rows = readRows(dir, uid);
  if (isLive(rows[rid], now)) return { ok: false, reason: 'live' };
  return removeChannel(dir, uid, rid);
}

export function sweep({ dir, uid = currentUid(), now = Date.now(), days = retainDays() }) {
  const res = { ok: true, channels: 0, records: 0, files: 0, skipped: [] };
  const why = dirReadable(dir, uid);
  if (why === 'missing') return res;
  if (why) return { ...res, ok: false, reason: 'directory' };
  const cutoff = now - days * DAY_MS;
  const rows = readRows(dir, uid);
  let names = [];
  try { names = readdirSync(dir); } catch { return { ...res, ok: false, reason: 'directory' }; }
  const transcripts = new Set(names.filter((n) => n.endsWith('.jsonl') && RID_RE.test(n.slice(0, -6))).map((n) => n.slice(0, -6)));
  const queues = names.filter((n) => n.endsWith('.queue.json') && RID_RE.test(n.slice(0, -11))).map((n) => n.slice(0, -11));
  let fileDirs = [];
  if (realDir(join(dir, 'files'))) {
    try { fileDirs = readdirSync(join(dir, 'files')).filter((n) => RID_RE.test(n)); } catch { /* empty */ }
  }

  for (const rid of transcripts) {
    if (isLive(rows[rid], now)) continue;
    const file = join(dir, `${rid}.jsonl`);
    let before;
    try { before = statSync(file); } catch { continue; }
    const first = firstTs(dir, rid, uid);
    if (first != null && first >= cutoff && first <= now + DAY_MS) continue;
    const t = readTranscript(dir, rid, { uid });
    if (!t.ok) { res.skipped.push(rid); continue; }
    const keep = [];
    const drop = [];
    for (const rec of t.records) {
      const ts = Date.parse(rec.ts);
      (Number.isFinite(ts) && ts >= cutoff ? keep : drop).push(rec);
    }
    const unparsed = t.skipped + (t.next < t.size ? 1 : 0);
    if (!keep.length) {
      const r = removeChannel(dir, uid, rid);
      if (r.ok) { res.channels++; res.records += t.records.length + unparsed; } else res.skipped.push(rid);
      continue;
    }
    if (!drop.length && !unparsed) continue;
    const body = keep.map((r) => JSON.stringify(r) + '\n').join('');
    let wrote = false;
    try {
      wrote = writeFileAtomic(file, body, {
        mode: 0o600,
        precondition: () => {
          try { const st = lstatSync(file); return st.isFile() && st.size === before.size && st.mtimeMs === before.mtimeMs; } catch { return false; }
        },
      }) !== false;
    } catch { wrote = false; }
    if (!wrote) { res.skipped.push(rid); continue; }
    res.records += drop.length + unparsed;
    const qOk = realDir(join(dir, 'files')) && realDir(join(dir, 'files', rid));
    for (const rec of drop) {
      const p = qOk && rec.file && storedPath(dir, rid, rec.file.stored);
      if (p && unlinkPlain(p)) res.files++;
    }
  }

  for (const [rid, row] of Object.entries(rows)) {
    if (transcripts.has(rid) || isLive(row, now)) continue;
    const opened = Date.parse(row.opened);
    if (Number.isFinite(opened) && opened >= cutoff) continue;
    if (removeChannel(dir, uid, rid).ok) res.channels++;
    else res.skipped.push(rid);
  }
  for (const rid of new Set([...queues, ...fileDirs])) {
    if (transcripts.has(rid) || rows[rid]) continue;
    unlinkPlain(join(dir, `${rid}.queue.json`));
    if (removeFilesDir(dir, rid)) res.files++;
  }
  return res;
}

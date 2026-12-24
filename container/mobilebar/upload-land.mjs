import { statfsSync, readdirSync, lstatSync, unlinkSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import nodePath from 'node:path';

const NAME_MAX_BYTES = 240;
const EXT_MAX_BYTES = 40;
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;
const PART_RE = /^\.tt-part-[0-9a-f]{16}$/;
const PART_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SWEEP_EVERY_MS = 60 * 60 * 1000;
const bytes = (s) => Buffer.byteLength(s, 'utf8');

export const partName = () => '.tt-part-' + randomBytes(8).toString('hex');

export function keptUploadName(raw) {
  let name = String(raw == null ? '' : raw).split('/').pop().toWellFormed().normalize('NFC').replace(UNSAFE, '_');
  if (name === '' || name === '.' || name === '..') return 'upload';
  if (PART_RE.test(name)) name = '_' + name.slice(1);
  if (bytes(name) <= NAME_MAX_BYTES) return name;
  let ext = nodePath.extname(name);
  if (bytes(ext) > EXT_MAX_BYTES) ext = '';
  let room = NAME_MAX_BYTES - bytes(ext), stem = '';
  for (const ch of name.slice(0, name.length - ext.length)) {
    room -= bytes(ch);
    if (room < 0) break;
    stem += ch;
  }
  return stem + ext;
}

export function uploadError(e) {
  const code = (e && e.code) || '';
  switch (code) {
    case 'ENOSPC': case 'EDQUOT': return { status: 507, error: 'the disk on the box is full' };
    case 'EACCES': case 'EPERM': return { status: 403, error: 'permission denied' };
    case 'EROFS': return { status: 403, error: 'that disk is read-only' };
    case 'ENAMETOOLONG': return { status: 400, error: 'that name is too long' };
    case 'EFBIG': return { status: 413, error: 'too large for that disk' };
    default: return { status: 500, error: 'write error' + (code ? ' (' + code + ')' : '') };
  }
}

const fmt = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.ceil(n / 1e3) + ' KB');

export function spaceFor(dir, size, statfs = statfsSync) {
  let free;
  try { const s = statfs(dir); free = s.bavail * s.bsize; } catch (e) { return null; }
  if (!(size > free)) return null;
  return { status: 507, error: 'not enough space on the box: needs ' + fmt(size) + ', ' + fmt(free) + ' free' };
}

const swept = new Map();
export function sweepParts(dir, now = Date.now()) {
  for (const [d, at] of swept) if (now - at >= SWEEP_EVERY_MS) swept.delete(d);
  if (swept.has(dir)) return;
  swept.set(dir, now);
  let names; try { names = readdirSync(dir); } catch (e) { return; }
  for (const n of names) {
    if (!PART_RE.test(n)) continue;
    const p = nodePath.join(dir, n);
    try { const st = lstatSync(p); if (st.isFile() && now - st.mtimeMs > PART_MAX_AGE_MS) unlinkSync(p); } catch (e) { /* empty */ }
  }
}

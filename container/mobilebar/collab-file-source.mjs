import { openSync, closeSync, fstatSync, lstatSync, realpathSync, readSync, read, constants as FS } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, basename } from 'node:path';
import { FILE_MAX_BYTES } from './collab-quarantine.mjs';
import { utf8Bytes, FILE_NAME_MAX_BYTES } from './collab-wire.mjs';

class SourceError extends Error {
  constructor(code, detail = '') { super(code); this.code = code; this.detail = detail; }
}

const readAsync = (fd, buf, len, pos) => new Promise((resolve, reject) => {
  read(fd, buf, 0, len, pos, (err, n) => (err ? reject(err) : resolve(n)));
});

export function displayName(path) {
  let name = basename(path);
  while (utf8Bytes(name) > FILE_NAME_MAX_BYTES) name = [...name].slice(0, -1).join('');
  return name || 'file';
}

export async function openSource(path, { max = FILE_MAX_BYTES } = {}) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 4096 || path.includes('\0')) throw new SourceError('bad-path');
  if (!isAbsolute(path)) throw new SourceError('bad-path', 'not absolute');
  let realPath;
  try { realPath = realpathSync(path); } catch { throw new SourceError('not-a-file', 'no such file'); }
  let lst;
  try { lst = lstatSync(realPath); } catch { throw new SourceError('not-a-file'); }
  if (!lst.isFile()) throw new SourceError('not-a-file');
  if (lst.size > max) throw new SourceError('file-too-large', `${lst.size} bytes`);
  let fd;
  try { fd = openSync(realPath, FS.O_RDONLY | (FS.O_NOFOLLOW || 0) | (FS.O_NONBLOCK || 0)); } catch { throw new SourceError('unreadable'); }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.ino !== lst.ino || st.dev !== lst.dev) throw new SourceError('not-a-file', 'changed while opening');
    if (st.size > max) throw new SourceError('file-too-large', `${st.size} bytes`);
    const size = st.size;
    const h = createHash('sha256');
    const buf = Buffer.alloc(Math.min(1024 * 1024, Math.max(1, size)));
    let done = 0;
    while (done < size) {
      const n = await readAsync(fd, buf, Math.min(buf.length, size - done), done);
      if (n <= 0) throw new SourceError('unreadable', 'short read');
      h.update(buf.subarray(0, n));
      done += n;
    }
    return { fd, realPath, name: displayName(path), size, sha256: h.digest('hex') };
  } catch (e) {
    try { closeSync(fd); } catch { /* empty */ }
    throw e instanceof SourceError ? e : new SourceError('unreadable');
  }
}

export function readChunk(fd, off, len) {
  try {
    const buf = Buffer.alloc(len);
    let n = 0;
    while (n < len) {
      const r = readSync(fd, buf, n, len - n, off + n);
      if (r <= 0) break;
      n += r;
    }
    return buf.subarray(0, n);
  } catch { return null; }
}

export function closeSource(fd) {
  if (fd == null) return;
  try { closeSync(fd); } catch { /* empty */ }
}

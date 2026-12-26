import * as nodeFs from 'node:fs';
import { dirname } from 'node:path';

export function writeFileAtomic(path, data, opts) { return writeFileAtomicWith(nodeFs, path, data, opts); }

const DIR_FSYNC_UNSUPPORTED = new Set(['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'EISDIR', 'EPERM', 'EBADF']);

export function writeFileAtomicWith(fs, path, data, opts) {
  const mode = opts && opts.mode;
  const tmp = `${path}.tmp.${process.pid}.${Date.now().toString(36)}`;
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', mode != null ? mode : 0o666);
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    for (let off = 0; off < buf.length;) off += fs.writeSync(fd, buf, off, buf.length - off);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = null;
    if (opts && typeof opts.precondition === 'function' && !opts.precondition()) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* empty */ }
      return false;
    }
    fs.renameSync(tmp, path);
  } catch (e) {
    if (fd != null) { try { fs.closeSync(fd); } catch (e2) { /* empty */ } }
    try { fs.unlinkSync(tmp); } catch (e2) { /* empty */ }
    throw e;
  }
  fsyncDir(fs, dirname(path));
  return true;
}

function fsyncDir(fs, dir) {
  let dfd = null;
  try {
    dfd = fs.openSync(dir, 'r');
    fs.fsyncSync(dfd);
  } catch (e) {
    if (!DIR_FSYNC_UNSUPPORTED.has(e && e.code)) throw e;
  } finally {
    if (dfd != null) { try { fs.closeSync(dfd); } catch (e2) { /* empty */ } }
  }
}

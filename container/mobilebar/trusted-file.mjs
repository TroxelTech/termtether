import { openSync, fstatSync, readFileSync, closeSync, constants as FS } from 'node:fs';
import { untrustedReason } from './gh-owner-store.mjs';

const currentUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

export function readTrustedFile(file, { uid = currentUid() } = {}) {
  let fd;
  try { fd = openSync(file, FS.O_RDONLY | FS.O_NONBLOCK | (FS.O_NOFOLLOW || 0)); }
  catch (e) {
    const code = e && e.code;
    if (code === 'ENOENT') return { absent: true };
    if (code === 'ELOOP') return { refused: 'is a symlink' };
    return { error: code || 'open failed' };
  }
  try {
    const why = untrustedReason(fstatSync(fd), uid);
    if (why) return { refused: why };
    return { raw: readFileSync(fd, 'utf8') };
  } catch (e) { return { error: (e && e.code) || 'read failed' }; }
  finally { try { closeSync(fd); } catch { /* empty */ } }
}

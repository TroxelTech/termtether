
import { statSync, fstatSync, closeSync, constants as FS } from 'node:fs';
import { jailPath, openJailed } from './fs-jail.mjs';

const NOT_FOUND = Object.freeze({ ok: false, status: 404, reason: 'not found' });
const NOT_A_FILE = Object.freeze({ ok: false, status: 404, reason: 'not a file' });

export function openForRead(root, raw, opts = {}) {
  const v = jailPath(root, raw);
  if (!v.ok) return v;
  const stat = opts.stat || statSync;
  let pre; try { pre = stat(v.path); } catch (e) { return NOT_FOUND; }
  if (!pre.isFile()) return NOT_A_FILE;
  let o; try { o = openJailed(root, v.path, FS.O_RDONLY | FS.O_NONBLOCK, opts.proc === false ? { proc: false } : {}); } catch (e) { return NOT_FOUND; }
  if (!o.ok) return o;
  let st; try { st = fstatSync(o.fd); } catch (e) { st = null; }
  if (!st || !st.isFile()) { try { closeSync(o.fd); } catch (e) { /* empty */ } return st ? NOT_A_FILE : NOT_FOUND; }
  return { ok: true, fd: o.fd, st, path: v.path };
}

import { mkdtempSync, rmSync, lstatSync, copyFileSync, constants as fsConstants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';

const myUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

export function isPrivateDir(path, uid = myUid()) {
  let st;
  try { st = lstatSync(path); } catch { return false; }
  if (!st.isDirectory()) return false;
  if (uid != null && st.uid !== uid) return false;
  return (st.mode & 0o077) === 0;
}

export function privateTmpBase({ env = process.env, uid = myUid() } = {}) {
  const xdg = env.XDG_RUNTIME_DIR;
  if (xdg && xdg.startsWith('/') && isPrivateDir(xdg, uid)) return xdg;
  return tmpdir();
}

export function makePrivateTmpDir(prefix, opts = {}) {
  if (typeof prefix !== 'string' || !prefix || prefix !== basename(prefix)) {
    throw new TypeError('makePrivateTmpDir: prefix must be a bare name');
  }
  const uid = opts.uid === undefined ? myUid() : opts.uid;
  const dir = mkdtempSync(join(opts.base || privateTmpBase({ env: opts.env, uid }), prefix));
  if (!isPrivateDir(dir, uid)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
    throw new Error(`refusing scratch dir ${dir}: not a private (0700, owned) directory`);
  }
  return dir;
}

export function stageFile(src, dir, name) {
  if (typeof name !== 'string' || !name || name !== basename(name)) {
    throw new TypeError('stageFile: name must be a bare file name');
  }
  const dest = join(dir, name);
  copyFileSync(src, dest, fsConstants.COPYFILE_EXCL);
  return dest;
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

export function withPrivateTmpDir(prefix, fn, opts = {}) {
  const dir = makePrivateTmpDir(prefix, opts);
  let gone = false;
  const clean = () => {
    if (gone) return;
    gone = true;
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  };
  const off = () => { for (const s of SIGNALS) process.removeListener(s, onSignal); };
  function onSignal(sig) {
    clean();
    off();
    if (process.listenerCount(sig) === 0) process.kill(process.pid, sig);
  }
  for (const s of SIGNALS) process.on(s, onSignal);
  process.once('exit', clean);
  try {
    return fn(dir);
  } finally {
    clean();
    process.removeListener('exit', clean);
    setImmediate(off);
  }
}

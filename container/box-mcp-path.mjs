import * as nodeFs from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { spawnSync } from 'node:child_process';

export const SOCKET_NAME = 'box-mcp.sock';
export const PORT_FILE_NAME = 'box-mcp.port';
export const SCOPES_FILE = 'box-mcp.json';
export const TOKEN_FILE = 'box-mcp.token';
export const RUN_DIR_SUFFIX = '-mcp';

const PRODUCT_RE = /^[a-z0-9][a-z0-9-]*$/;

export function defaultHttpPort(product) {
  if (product === 'termtether') return 4031;
  if (product === 'termtether-dev') return 4033;
  return null;
}

export function defaultProxyPort(product) {
  if (product === 'termtether') return 4020;
  if (product === 'termtether-dev') return 4022;
  return null;
}

export function unitNames(product) {
  return {
    systemd: `${product}-box-mcp.service`,
    launchd: `io.${product}.box-mcp`,
    cli: product,
    proxyUnit: `${product}-mobilebar.service`,
  };
}

export function socketPaths({ platform, uid, product, home, runtimeDirExists = false, runtimeRoot = '', darwinTemp = '' } = {}) {
  if (!PRODUCT_RE.test(String(product || ''))) {
    const err = new Error('bad product');
    err.code = 'bad-product';
    throw err;
  }
  let runDir;
  let kind;
  if (platform === 'darwin') {
    const temp = String(darwinTemp || '');
    if (!temp) {
      const err = new Error('DARWIN_USER_TEMP_DIR is empty');
      err.code = 'no-darwin-temp';
      throw err;
    }
    const base = temp.endsWith('/') ? temp.slice(0, -1) : temp;
    runDir = join(base, product);
    kind = 'darwin';
  } else if (runtimeRoot) {
    runDir = join(runtimeRoot, `${product}${RUN_DIR_SUFFIX}`);
    kind = 'runtime';
  } else if (runtimeDirExists) {
    if (!Number.isInteger(uid) || uid < 0) {
      const err = new Error('no uid');
      err.code = 'no-uid';
      throw err;
    }
    runDir = join('/run/user', String(uid), `${product}${RUN_DIR_SUFFIX}`);
    kind = 'runtime';
  } else {
    runDir = join(home, '.local', 'state', product);
    kind = 'state';
  }
  return {
    runDir,
    socket: join(runDir, SOCKET_NAME),
    portFile: join(runDir, PORT_FILE_NAME),
    kind,
  };
}

export function legacySocketPaths(paths, product) {
  if (!paths || paths.kind !== 'runtime' || !PRODUCT_RE.test(String(product || ''))) return null;
  const runDir = join(dirname(paths.runDir), product);
  if (runDir === paths.runDir) return null;
  return { runDir, socket: join(runDir, SOCKET_NAME), portFile: join(runDir, PORT_FILE_NAME) };
}

export function readDarwinUserTempDir(spawn = spawnSync) {
  const r = spawn('getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' });
  if (!r || r.status !== 0) return '';
  return String(r.stdout || '').trim();
}

export function resolveSocketPaths({
  platform = 'linux', uid = null, product, home, existsSync = nodeFs.existsSync, spawn = spawnSync,
  runtimeRoot = '', darwinTemp = '',
} = {}) {
  try {
    if (platform === 'darwin') {
      const temp = darwinTemp || readDarwinUserTempDir(spawn);
      if (!temp) return { error: 'DARWIN_USER_TEMP_DIR is empty; refusing to guess the socket path from TMPDIR' };
      return { paths: socketPaths({ platform, uid, product, home, darwinTemp: temp }), error: '' };
    }
    if (runtimeRoot) return { paths: socketPaths({ platform, uid, product, home, runtimeRoot }), error: '' };
    const runUser = Number.isInteger(uid) && uid >= 0 ? `/run/user/${uid}` : '';
    const exists = !!runUser && existsSync(runUser);
    return { paths: socketPaths({ platform, uid, product, home, runtimeDirExists: exists }), error: '' };
  } catch (e) {
    return { error: e && e.message ? e.message : 'socket path failed' };
  }
}

export const PROXY_RUN_DIR = 'proxy-run';
export const PROXY_SOCKET_NAME = 'proxy.sock';

export function proxySocketMax(platform = process.platform) {
  return platform === 'linux' ? 107 : 103;
}

export function proxySocketPaths(configDir) {
  const c = String(configDir || '');
  if (!c || !isAbsolute(c)) {
    const err = new Error('the proxy socket needs an absolute config dir');
    err.code = 'proxy-socket';
    throw err;
  }
  const parent = c.replace(/\/+$/, '') || '/';
  const dir = `${parent === '/' ? '' : parent}/${PROXY_RUN_DIR}`;
  return { parent, dir, socket: `${dir}/${PROXY_SOCKET_NAME}` };
}

function ownUid(uid) {
  if (Number.isSafeInteger(uid) && uid >= 0) return uid;
  return typeof process.getuid === 'function' ? process.getuid() : null;
}

function checkParent(paths, me, fs) {
  let p;
  try { p = fs.lstatSync(paths.parent); } catch (e) { return `${paths.parent}: ${e && e.code ? e.code : 'missing'}`; }
  if (p.isSymbolicLink() || !p.isDirectory()) return `${paths.parent} is not a real directory`;
  if (p.uid !== me) return `${paths.parent} is owned by uid ${p.uid}, not ${me}`;
  if ((p.mode & 0o022) !== 0) return `${paths.parent} is writable by other users (mode ${(p.mode & 0o777).toString(8)})`;
  return '';
}

export function checkProxySocketDir(paths, { uid, fs = nodeFs, platform = process.platform } = {}) {
  const me = ownUid(uid);
  if (me == null) return 'cannot tell this user\'s uid';
  if (!paths || !paths.socket) return 'no proxy socket path';
  if (Buffer.byteLength(paths.socket) > proxySocketMax(platform)) {
    return `${paths.socket} is longer than this OS can bind (${proxySocketMax(platform)} bytes)`;
  }
  const parentWhy = checkParent(paths, me, fs);
  if (parentWhy) return parentWhy;
  let d;
  try { d = fs.lstatSync(paths.dir); } catch (e) { return `${paths.dir}: ${e && e.code ? e.code : 'missing'}`; }
  if (d.isSymbolicLink() || !d.isDirectory()) return `${paths.dir} is not a real directory`;
  if (d.uid !== me) return `${paths.dir} is owned by uid ${d.uid}, not ${me}`;
  if ((d.mode & 0o7777) !== 0o700) return `${paths.dir} is mode ${(d.mode & 0o7777).toString(8)}, not 700`;
  return '';
}

export function ensureProxySocketDir(paths, { uid, fs = nodeFs, platform = process.platform } = {}) {
  if (!paths || !paths.dir) return 'no proxy socket path';
  const me = ownUid(uid);
  if (me == null) return 'cannot tell this user\'s uid';
  try {
    const p = fs.lstatSync(paths.parent);
    if (!p.isSymbolicLink() && p.isDirectory() && p.uid === me && (p.mode & 0o022) !== 0) {
      fs.chmodSync(paths.parent, p.mode & 0o755);
    }
  } catch { /* empty */ }
  const parentWhy = checkParent(paths, me, fs);
  if (parentWhy) return parentWhy;
  try {
    fs.mkdirSync(paths.dir, { mode: 0o700 });
  } catch (e) {
    if (!e || e.code !== 'EEXIST') return `${paths.dir}: ${e && e.code ? e.code : 'mkdir failed'}`;
  }
  let d;
  try { d = fs.lstatSync(paths.dir); } catch (e) { return `${paths.dir}: ${e && e.code ? e.code : 'missing'}`; }
  if (!d.isSymbolicLink() && d.isDirectory() && d.uid === me && (d.mode & 0o7777) !== 0o700) {
    try { fs.chmodSync(paths.dir, 0o700); } catch (e) { return `${paths.dir}: chmod ${e && e.code ? e.code : 'failed'}`; }
  }
  return checkProxySocketDir(paths, { uid: me, fs, platform });
}

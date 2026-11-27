import net from 'node:net';
import { lstatSync } from 'node:fs';

export const TTYD_SOCKET_NAME = 'ttyd.sock';
const myUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);
// SAFETY: The default path is built from the uid, never from XDG_RUNTIME_DIR, so an inherited XDG_RUNTIME_DIR cannot move it.
export function defaultTtydSocket(home, { platform = process.platform, uid = myUid(), runtimeBase = null, product = 'termtether' } = {}) {
  if (platform === 'darwin') return `${home}/.config/termtether/run/${TTYD_SOCKET_NAME}`;
  return `${runtimeBase || `/run/user/${uid}`}/${product || 'termtether'}/${TTYD_SOCKET_NAME}`;
}

const port = (v) => {
  const s = String(v == null ? '' : v).trim();
  return /^\d{1,5}$/.test(s) && Number(s) > 0 && Number(s) < 65536 ? Number(s) : null;
};

// SAFETY: lstat, so a symlink is never followed, and the socket must belong to this user before it is preferred.
export function ownSocket(path, { lstat = lstatSync, uid = myUid() } = {}) {
  try {
    const st = lstat(path);
    return st.isSocket() && (uid == null || st.uid === uid);
  } catch { return false; }
}

export function resolveTtydUpstream({ env = process.env, home, isOwnSocket = ownSocket, ...where } = {}) {
  const explicit = String(env.TTYD_SOCKET || '').trim();
  if (explicit) return { socketPath: explicit };
  const dflt = defaultTtydSocket(home, where);
  const legacy = port(env.TTYD_PORT);
  // SAFETY: TCP is used only while no owned socket exists; there is no way to ask for TCP once the private socket is there.
  if (legacy != null && !isOwnSocket(dflt)) return { host: '127.0.0.1', port: legacy };
  return { socketPath: dflt };
}

export function legacyTtydPort(env = process.env) {
  return String(env.TTYD_SOCKET || '').trim() ? null : port(env.TTYD_PORT);
}

export const describeUpstream = (up) => (up.socketPath ? up.socketPath : `${up.host}:${up.port}`);

function downCause(up, lstat) {
  if (!up || !up.socketPath) return null;
  const exists = (p) => { try { lstat(p); return true; } catch { return false; } };
  const dir = up.socketPath.slice(0, up.socketPath.lastIndexOf('/'));
  const base = dir.slice(0, dir.lastIndexOf('/'));
  if (/^\/run\/user\/\d+$/.test(base) && !exists(base)) return { kind: 'manager', path: base };
  if (!exists(dir)) {
    const product = dir.slice(dir.lastIndexOf('/') + 1);
    const unit = product === 'termtether' || !/^termtether-[a-z0-9-]+$/.test(product) ? 'termtether-term' : `${product}-term`;
    return { kind: 'unit', path: dir, unit };
  }
  if (!exists(up.socketPath)) return { kind: 'socket', path: up.socketPath };
  return null;
}

export function upstreamDownReason(up, { lstat = lstatSync } = {}) {
  const c = downCause(up, lstat);
  if (!c) return '';
  if (c.kind === 'manager') return `terminal down: ${c.path} does not exist — the user's systemd manager is not running (linger off and logged out?). Run \`termtether doctor\`.`;
  if (c.kind === 'unit') return `terminal down: ${c.path} does not exist — ttyd (${c.unit}) is not running.`;
  return `terminal down: ${c.path} does not exist — ttyd is not running.`;
}

// SAFETY: Only an errno code reaches the response body, never a message that could carry a path.
const errCode = (err) => (err && typeof err.code === 'string' && /^E[A-Z0-9]{1,30}$/.test(err.code) ? err.code : 'error');

export function publicDownReason(up, err, { lstat = lstatSync } = {}) {
  const c = downCause(up, lstat);
  const doctor = ' Run `termtether doctor` on the box.';
  if (!c) return `terminal unreachable (${errCode(err)}).` + doctor;
  if (c.kind === 'manager') return "terminal down: the box user's systemd manager is not running (linger off and logged out?)." + doctor;
  if (c.kind === 'unit') return `terminal down: ttyd (${c.unit}) is not running.` + doctor;
  return 'terminal down: ttyd is not running.' + doctor;
}

export function makeTtydDown({ now = Date.now, log = console.error, everyMs = 60_000, lstat } = {}) {
  let loggedAt = -Infinity;
  return (upstream, err) => {
    const o = lstat ? { lstat } : {};
    const t = now();
    if (t - loggedAt > everyMs) {
      loggedAt = t;
      log('[termtether] ' + (upstreamDownReason(upstream, o)
        || `terminal unreachable at ${describeUpstream(upstream)}: ${err && err.code ? err.code : 'error'}`));
    }
    return publicDownReason(upstream, err, o);
  };
}

export const upstreamHost = (up) => (up.socketPath ? 'localhost' : `${up.host}:${up.port}`);

export function httpRequestOptions(up, { method = 'GET', path = '/', headers = {} } = {}) {
  const h = { ...headers, host: upstreamHost(up) };
  return up.socketPath
    ? { socketPath: up.socketPath, method, path, headers: h }
    : { host: up.host, port: up.port, method, path, headers: h };
}

export const netConnectOptions = (up) => (up.socketPath ? { path: up.socketPath } : { host: up.host, port: up.port });

export function wsDial(up) {
  if (up.socketPath) {
    const path = up.socketPath;
    return { base: 'ws://localhost/ws', options: { createConnection: () => net.connect({ path }) } };
  }
  return { base: `ws://${up.host}:${up.port}/ws`, options: {} };
}

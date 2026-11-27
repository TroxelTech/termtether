import * as nodeFs from 'node:fs';
import * as nodeNet from 'node:net';

export function socketIsLive(path, { connect = nodeNet.connect, timeoutMs = 1000 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let sock;
    const finish = (live) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      try { sock.destroy(); } catch { /* empty */ }
      resolve(live);
    };
    const t = setTimeout(() => finish(false), timeoutMs);
    if (t.unref) t.unref();
    try { sock = connect(path); } catch { finish(false); return; }
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

export async function startControlSocket(opt) {
  const fs = opt.fs || nodeFs;
  const net = opt.net || nodeNet;
  const log = opt.log || ((line) => console.log(line));
  const refuse = (why) => {
    log(`[termtether/control-socket] not listening on ${opt.paths && opt.paths.socket}: ${why}`);
    return { error: why };
  };
  if (!opt.paths || !opt.paths.socket) return refuse('no socket path');
  const why = opt.ensureDir(opt.paths);
  if (why) return refuse(why);
  let st = null;
  try { st = fs.lstatSync(opt.paths.socket); } catch (e) {
    if (!e || e.code !== 'ENOENT') return refuse(`${e && e.code ? e.code : 'lstat failed'}`);
  }
  if (st) {
    if (!st.isSocket()) return refuse('something that is not a socket is at that path; refusing to replace it');
    if (await socketIsLive(opt.paths.socket, { connect: net.connect, timeoutMs: opt.liveTimeoutMs })) {
      return refuse('another process is already serving it');
    }
    try { fs.unlinkSync(opt.paths.socket); } catch (e) { return refuse(`stale socket: ${e && e.code ? e.code : 'unlink failed'}`); }
  }
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    opt.onConnection(socket);
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(opt.paths.socket, () => { server.removeListener('error', reject); resolve(); });
    });
  } catch (e) {
    return refuse(`listen: ${e && e.code ? e.code : e && e.message}`);
  }
  try { fs.chmodSync(opt.paths.socket, 0o600); } catch { /* empty */ }
  server.on('error', (e) => log(`[termtether/control-socket] ${e && e.message}`));
  log(`[termtether/control-socket] listening on ${opt.paths.socket}`);
  return { server, error: '' };
}

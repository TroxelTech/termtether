import { request as httpRequest } from 'node:http';
import { proxySocketPaths, checkProxySocketDir } from './box-mcp-path.mjs';

function identityError(message) {
  const err = new Error(message);
  err.code = 'proxy-identity';
  return err;
}

export function createSocketFetch(opt = {}) {
  const request = opt.request || httpRequest;
  return async function socketFetch(url, init = {}) {
    const u = new URL(String(url));
    if (u.protocol !== 'http:') throw new Error('socketFetch: http only');
    let paths;
    try { paths = proxySocketPaths(opt.configDir); } catch (e) { throw identityError(`${e.message}; not sending the token`); }
    const why = checkProxySocketDir(paths, { uid: opt.uid, fs: opt.fs, platform: opt.platform });
    if (why) {
      const err = identityError(`the proxy's control socket is not private to this user (${why}); not sending the token`);
      if (/: ENOENT$/.test(why)) err.code = 'proxy-down';
      throw err;
    }
    if (init.signal && init.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    return new Promise((resolve, reject) => {
      const headers = { ...(init.headers || {}), host: u.host, connection: 'close' };
      const req = request({
        socketPath: paths.socket, method: init.method || 'GET', path: `${u.pathname}${u.search}`, headers,
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, text: async () => text });
        });
      });
      req.on('error', reject);
      if (init.signal) init.signal.addEventListener('abort', () => req.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      if (init.body != null) req.end(init.body);
      else req.end();
    });
  };
}

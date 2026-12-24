import { JSON_HEADERS } from './http-util.mjs';
import { CONFIG_DIR } from './config.mjs';
import { socialOn } from './social-store.mjs';

export const COLLAB_SETUP = '/__termtether/collab/setup';

export function createCollabRoutes({ service, configDir = CONFIG_DIR, socialOn: socialOnFn = null }) {
  const allowed = () => (typeof socialOnFn === 'function' ? socialOnFn() : socialOn(configDir));
  const reply = (res, status, body) => {
    res.writeHead(status, { ...JSON_HEADERS });
    res.end(JSON.stringify(body));
  };
  return function serveCollabSetup(req, res, path) {
    const p = path || String(req.url || '').split('?')[0];
    if (p === COLLAB_SETUP && !allowed()) return reply(res, 403, { ok: false, error: 'social-off' });
    if (p === COLLAB_SETUP && req.method === 'GET') return Promise.resolve(service.status()).then((b) => reply(res, 200, b));
    if (p === COLLAB_SETUP) {
      res.writeHead(405, { ...JSON_HEADERS, allow: 'GET' });
      return res.end('{"ok":false,"error":"method"}');
    }
    res.writeHead(404, { ...JSON_HEADERS });
    res.end('{"ok":false,"error":"not found"}');
  };
}

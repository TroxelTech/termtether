import { RELAY_BASE } from './config.mjs';
import { JSON_HEADERS } from './http-util.mjs';
import { registerRoutes } from './route-registry.mjs';

const BASE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
export const NOTIFY_LIVE_TTL_MS = 10 * 60_000;
export const NOTIFY_DEAD_TTL_MS = 60_000;
export const NOTIFY_PROBE_TIMEOUT_MS = 4000;
const MAX_BODY = 4096;

export function notifyOriginFor(base) {
  const b = String(base || '').trim().toLowerCase();
  return BASE.test(b) ? 'https://notify.' + b : '';
}

export async function healthSaysLive(r) {
  if (!r || r.status !== 200) return false;
  const t = await r.text();
  if (typeof t !== 'string' || t.length > MAX_BODY) return false;
  try { const d = JSON.parse(t); return !!d && d.ok === true; } catch (e) { return false; }
}

export function createNotifyLive({ base = RELAY_BASE, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), timeoutMs = NOTIFY_PROBE_TIMEOUT_MS } = {}) {
  const origin = notifyOriginFor(base);
  let cached = null;
  let inflight = null;
  async function probe() {
    if (!origin) return false;
    try {
      const r = await fetchImpl(origin + '/__health', { method: 'GET', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
      return await healthSaysLive(r);
    } catch (e) { return false; }
  }
  function check() {
    const t = now();
    if (cached && t - cached.at < (cached.live ? NOTIFY_LIVE_TTL_MS : NOTIFY_DEAD_TTL_MS)) return Promise.resolve({ live: cached.live, origin });
    if (!inflight) {
      inflight = probe().then((live) => { cached = { live, at: now() }; inflight = null; return live; });
    }
    return inflight.then((live) => ({ live, origin }));
  }
  function serve(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
    return check().then(({ live, origin: o }) => {
      res.writeHead(200, { ...JSON_HEADERS });
      res.end(req.method === 'HEAD' ? '' : JSON.stringify({ live, origin: o }));
    });
  }
  return { origin, check, serve };
}

const notifyLive = createNotifyLive();
function serveNotifyLive(req, res) { return notifyLive.serve(req, res); }
registerRoutes('notify-live.mjs', [
  { path: '/__termtether/notify-live', handler: serveNotifyLive, async: true },
]);

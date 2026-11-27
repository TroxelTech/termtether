import { Worker } from 'node:worker_threads';
import { json, JSON_HEADERS } from './http-util.mjs';
import { HOME } from './config.mjs';
import { registerRoutes } from './route-registry.mjs';

const USAGE_TTL_MS = 30000;
const USAGE_WORKER = new URL('./usage-worker.mjs', import.meta.url);
let _usageCache = { ts: 0, data: null };
let _usageRunning = null;

export function refreshUsage() {
  if (_usageRunning) return _usageRunning;
  _usageRunning = new Promise((resolve) => {
    let w;
    const done = (data) => {
      if (data) _usageCache = { ts: Date.now(), data };
      _usageRunning = null;
      try { if (w) w.terminate(); } catch (e) {}
      resolve(data);
    };
    try {
      w = new Worker(USAGE_WORKER, { workerData: { HOME, now: Date.now() } });
    } catch (e) { console.log('[termtether/usage] worker spawn failed:', e.message); return done(null); }
    w.once('message', (m) => done(m && m.ok ? m.data : null));
    w.once('error', (e) => { console.log('[termtether/usage] worker error:', e.message); done(null); });
    const t = setTimeout(() => { console.log('[termtether/usage] worker timed out'); done(null); }, 60000);
    w.once('exit', () => clearTimeout(t));
  });
  return _usageRunning;
}

export async function serveUsage(req, res) {
  const j = (o) => json(res, o);
  const fresh = _usageCache.data && (Date.now() - _usageCache.ts) < USAGE_TTL_MS;
  if (_usageCache.data) {
    if (!fresh) refreshUsage();
    return j({ ..._usageCache.data, cachedAt: _usageCache.ts, updating: !fresh });
  }
  const data = await refreshUsage();
  if (!data) { res.writeHead(503, { ...JSON_HEADERS }); return res.end(JSON.stringify({ error: 'usage parse failed' })); }
  return j({ ...data, cachedAt: _usageCache.ts, updating: false });
}

registerRoutes('usage.mjs', [
  { path: '/__termtether/usage', handler: serveUsage, async: true },
]);

import { JSON_HEADERS } from './http-util.mjs';
import { tmuxRun } from './tmux.mjs';
import { registerRoutes } from './route-registry.mjs';

export function serveFind(req, res) {
  if (req.method !== 'POST') { res.writeHead(405, { ...JSON_HEADERS, allow: 'POST' }); return res.end('{"ok":false}'); }
  const done = (ok) => { res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify({ ok: !!ok })); };
  let q = '', again = false;
  try { const u = new URL(req.url, 'http://x'); q = u.searchParams.get('q') || ''; again = u.searchParams.get('again') === '1'; } catch (e) {}
  if (again) return tmuxRun(['send-keys', '-X', 'search-again'], (err) => done(!err));
  if (!q) return done(false);
  tmuxRun(['copy-mode'], () => tmuxRun(['send-keys', '-X', 'search-backward', q], (err) => done(!err)));
}

registerRoutes('find-route.mjs', [
  { path: '/__termtether/find', handler: serveFind },
]);

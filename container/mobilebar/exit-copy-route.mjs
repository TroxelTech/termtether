import { JSON_HEADERS } from './http-util.mjs';
import { tmuxRun } from './tmux.mjs';
import { registerRoutes } from './route-registry.mjs';

export function serveExitCopy(req, res) {
  const done = () => { res.writeHead(200, { ...JSON_HEADERS }); res.end('{"ok":true}'); };
  tmuxRun(['display-message', '-p', '#{pane_in_mode}'], (err, out) => {
    if (!err && out.trim() === '1') tmuxRun(['send-keys', '-X', 'cancel'], () => done());
    else done();
  });
}

registerRoutes('exit-copy-route.mjs', [
  { path: '/__termtether/exitcopy', handler: serveExitCopy },
]);

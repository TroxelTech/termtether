import { JSON_HEADERS } from './http-util.mjs';
import { tmuxRun } from './tmux.mjs';
import { linkTargetOnLine, safeOpenUrl, stitchUrl } from './link-open.mjs';
import { registerRoutes } from './route-registry.mjs';

export function serveUrlAt(req, res) {
  const done = (url) => { res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify({ url: url || '' })); };
  let body = '', col = 0;
  try { col = parseInt(new URL(req.url, 'http://x').searchParams.get('c') || '0', 10) || 0; } catch (e) {}
  req.setEncoding('utf8');
  req.on('data', (c) => { body += c; if (body.length > 8192) req.destroy(); });
  req.on('error', () => done(''));
  req.on('end', () => {
    const needle = body.replace(/\s+$/, ''), ndl = needle.trim();
    if (ndl.length < 3) return done('');
    const direct = linkTargetOnLine(needle, col);
    if (direct && direct.url) return done(direct.url);
    tmuxRun(['display-message', '-p', '-F', '#{pane_in_mode} #{scroll_position} #{pane_height} #{pane_width}'], (e1, st) => {
      const f = (st || '').trim().split(/\s+/);
      let capArgs = ['capture-pane', '-p'];
      if (f[0] === '1' && Number(f[1]) > 0) {
        const P = Number(f[1]) || 0, H = Number(f[2]) || 0;
        capArgs = ['capture-pane', '-p', '-S', String(-(P + 2)), '-E', String(H + 1 - P)];
      }
      tmuxRun(capArgs, (err, out) => {
        if (err || !out) return done('');
        const rows = out.replace(/\n$/, '').split('\n');
        let R = rows.indexOf(needle); if (R < 0) R = rows.findIndex((r) => r.indexOf(ndl) >= 0);
        if (R < 0) return done('');
        done(safeOpenUrl(stitchUrl(rows, R, col, Number(f[3]) || 0)));
      });
    });
  });
}

registerRoutes('urlat.mjs', [
  { path: '/__termtether/urlat', handler: serveUrlAt },
]);

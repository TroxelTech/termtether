import { JSON_HEADERS, readBody, replyBodyError } from './http-util.mjs';
import { tmuxRun, clientTty, clientFormat } from './tmux.mjs';
import { callerOwner } from './client-owner.mjs';
import { linkTargetOnLine, safeOpenUrl, stitchUrl } from './link-open.mjs';
import { PANE_GEOM_FMT, parsePaneGeom, statusRowsAbove } from './path-link.mjs';
import { indexAtColumn } from './display-width.mjs';
import { registerRoutes } from './route-registry.mjs';

const PANE_MODE_FMT = '#{pane_in_mode} #{scroll_position} #{pane_height} #{pane_width}';
function captureFor(st, target) {
  const f = String(st || '').trim().split(/\s+/);
  const t = target ? ['-t', target] : [];
  const P = Number(f[1]) || 0, H = Number(f[2]) || 0;
  if (f[0] === '1' && P > 0) return { args: ['capture-pane', '-p', ...t, '-S', String(-(P + 2)), '-E', String(H + 1 - P)], above: 2, width: Number(f[3]) || 0 };
  return { args: ['capture-pane', '-p', ...t], above: 0, width: Number(f[3]) || 0 };
}

export const PANE_HEAD_FMT = '#{window_id} #{window_zoomed_flag} #{status-position} #{status} #{client_height} #{window_offset_x} #{window_offset_y}';
export function paneUnderCell(head, listOut, x, y) {
  const f = String(head || '').trim().split(/\s+/);
  if (!/^@\d+$/.test(f[0] || '')) return undefined;
  const st = f[3] || '', n = (st === 'off' || st === '0' || st === '') ? 0 : (/^[2-5]$/.test(st) ? Number(st) : 1);
  const ch = Number(f[4]), ox = Number(f[5]) || 0, oy = Number(f[6]) || 0;
  if (!(ch > 0)) return undefined;
  const above = statusRowsAbove(f[2], f[3]);
  const panes = parsePaneGeom(listOut).filter((p) => f[1] !== '1' || p.active);
  if (y < above || y >= above + ch - n) return null;
  const wx = x + ox, wy = y - above + oy;
  const p = panes.find((q) => wx >= q.left && wx < q.left + q.width && wy >= q.top && wy < q.top + q.height);
  return p ? { id: p.id, left: p.left - ox, top: p.top + above - oy, width: p.width, height: p.height } : null;
}

function urlInPaneAt(req, cid, x, y, cb) {
  const tty = clientTty(cid, callerOwner(req));
  if (!tty || !(x >= 0) || !(y >= 0)) return cb(null);
  clientFormat(tty, PANE_HEAD_FMT, (e, head) => {
    if (e) return cb(null);
    const w = String(head || '').trim().split(/\s+/)[0] || '';
    if (!/^@\d+$/.test(w)) return cb(null);
    tmuxRun(['list-panes', '-t', w, '-F', PANE_GEOM_FMT], (e2, list) => {
      if (e2) return cb(null);
      const p = paneUnderCell(head, list, x, y);
      if (p === undefined) return cb(null);
      if (!p) return cb('');
      tmuxRun(['display-message', '-t', p.id, '-p', PANE_MODE_FMT], (e3, st) => {
        if (e3) return cb(null);
        const cap = captureFor(st, p.id);
        tmuxRun(cap.args, (e4, out) => {
          if (e4 || !out) return cb(null);
          const rows = out.replace(/\n$/, '').split('\n');
          const R = y - p.top + cap.above, col = indexAtColumn(rows[R], x - p.left);
          if (R < 0 || R >= rows.length || !col) return cb('');
          const direct = linkTargetOnLine(rows[R], col);
          if (direct && direct.url) return cb(direct.url);
          cb(safeOpenUrl(stitchUrl(rows, R, col, cap.width || p.width)));
        });
      });
    });
  });
}

export const URLAT_BODY_MAX = 8192;

export function serveUrlAt(req, res) {
  const done = (url) => { res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify({ url: url || '' })); };
  let col = 0, cid = '', x = -1, y = -1;
  try {
    const q = new URL(req.url, 'http://x').searchParams;
    col = parseInt(q.get('c') || '0', 10) || 0;
    cid = q.get('cid') || '';
    if (/^\d{1,4}$/.test(q.get('x') || '')) x = Number(q.get('x'));
    if (/^\d{1,4}$/.test(q.get('y') || '')) y = Number(q.get('y'));
  } catch (e) {}
  return readBody(req, { max: URLAT_BODY_MAX }).then((body) => {
    const needle = body.replace(/\s+$/, ''), ndl = needle.trim();
    if (ndl.length < 3) return done('');
    urlInPaneAt(req, cid, x, y, (paneUrl) => {
      if (paneUrl !== null) return done(paneUrl);
      const direct = linkTargetOnLine(needle, col);
      if (direct && direct.url) return done(direct.url);
      tmuxRun(['display-message', '-p', '-F', PANE_MODE_FMT], (e1, st) => {
        const f = (st || '').trim().split(/\s+/);
        tmuxRun(captureFor(st, '').args, (err, out) => {
          if (err || !out) return done('');
          const rows = out.replace(/\n$/, '').split('\n');
          let R = rows.indexOf(needle); if (R < 0) R = rows.findIndex((r) => r.indexOf(ndl) >= 0);
          if (R < 0) return done('');
          done(safeOpenUrl(stitchUrl(rows, R, col, Number(f[3]) || 0)));
        });
      });
    });
  }, (e) => (e.status === 413 ? replyBodyError(res, e) : done('')));
}

registerRoutes('urlat.mjs', [
  { path: '/__termtether/urlat', handler: serveUrlAt, async: true },
]);

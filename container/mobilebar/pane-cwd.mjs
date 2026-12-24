// SAFETY: The panes are listed without their folders, and only the chosen pane's folder is read, by its pane id. A
import { tmuxRun, clientFormat } from './tmux.mjs';
import { PANE_GEOM_FMT, parsePaneGeom } from './path-link.mjs';
import { PANE_HEAD_FMT, paneUnderCell } from './urlat.mjs';

export function paneCwdAt(tty, x, y, cb) {
  clientFormat(tty, PANE_HEAD_FMT, (e, head) => {
    const w = String(head || '').split(' ')[0];
    if (e || !/^@\d+$/.test(w)) return cb('');
    tmuxRun(['list-panes', '-t', w, '-F', PANE_GEOM_FMT], (e2, rows) => {
      const p = e2 ? null : paneUnderCell(head, rows, x, y) || parsePaneGeom(rows).find((q) => q.active);
      if (!p) return cb('');
      tmuxRun(['display-message', '-p', '-t', p.id, '#{pane_current_path}'], (e3, out) => {
        const path = String(out || '').replace(/\n$/, '');
        cb(e3 || path[0] !== '/' || /[\u0000-\u001f\u007f]/.test(path) ? '' : path);
      });
    });
  });
}

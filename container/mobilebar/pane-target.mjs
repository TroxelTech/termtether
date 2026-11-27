
export const PANE_ID_OK = /^%\d{1,6}$/;
export const WIN_TGT_OK = /^[A-Za-z0-9 ._-]{1,60}:\d{1,4}$/;

export function paneIdOk(s) { return PANE_ID_OK.test(String(s || '')); }
export function winTgtOk(s) { return WIN_TGT_OK.test(String(s || '')); }

export function tmuxLiteral(s) {
  return String(s == null ? '' : s).replace(/#+/g, (run, at, str) => (str[at + run.length] === '[' ? run : run + run));
}

export function joinDirFlag(d) {
  const x = String(d || '').toLowerCase();
  if (x === 'h' || x === '-h') return '-h';
  if (x === 'v' || x === '-v') return '-v';
  return '';
}

function panePidOf(s) {
  if (!/^[1-9]\d{0,9}$/.test(String(s || ''))) return null;
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 1) return null;
  return n;
}
export function parsePaneRows(out) {
  return String(out || '').split('\n').filter(Boolean).map((l) => {
    const f = l.split('\t');
    const id = f[3] || '';
    if (!PANE_ID_OK.test(id)) return null;
    const session = f[0] || '';
    const index = Number(f[1]);
    if (!WIN_TGT_OK.test(session + ':' + index)) return null;
    return {
      session,
      index,
      window: f[2] || '',
      id,
      pane: Number(f[4]),
      active: f[5] === '1',
      cmd: f[6] || '',
      panes: Number(f[7]) || 1,
      pane_pid: panePidOf(f[8]),
    };
  }).filter(Boolean);
}

export function isLastPane(row) { return Number(row && row.panes) === 1; }

export const PANE_LAYOUTS = ['even-horizontal', 'even-vertical', 'main-horizontal', 'main-vertical', 'tiled'];
export function layoutArgv(action, win) {
  if (!winTgtOk(win)) return null;
  const a = String(action || '');
  if (PANE_LAYOUTS.includes(a)) return ['select-layout', '-t', win, a];
  if (a === 'next') return ['next-layout', '-t', win];
  if (a === 'rotate') return ['rotate-window', '-t', win];
  if (a === 'rotate-back') return ['rotate-window', '-D', '-t', win];
  return null;
}

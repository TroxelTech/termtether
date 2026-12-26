
import { isSysSession } from './sys-session.mjs';

export const WS_NAME_OK = /^[A-Za-z0-9 ._-]{1,60}$/;

export function chooseWorkspace(rows, want, wantExists, sys = '') {
  if (want && wantExists && !isSysSession(want, sys)) return want;
  rows = rows.filter((r) => !isSysSession(r.name, sys));
  const live = rows.filter((r) => !r.spare);
  const use = live.length ? live : rows;
  const attached = use.filter((r) => r.attached);
  if (attached.length === 1) return attached[0].name;
  if (use.length === 1) return use[0].name;
  if (use.length < rows.length && !attached.length) return use.reduce((a, r) => ((r.activity || 0) > (a.activity || 0) ? r : a)).name;
  return '';
}

export function sessionDest(sess) {
  return sess ? '=' + sess + ':' : '';
}

export const NAME_ROWS_FMT = '#{session_name}\t#{window_index}\t#{window_active}\t#{window_name}';
export function parseNameRows(out) {
  const windows = [];
  String(out || '').split('\n').forEach((l) => {
    const f = l.split('\t');
    if (f.length < 4 || !f[0] || !/^\d+$/.test(f[1]) || !/^[01]$/.test(f[2])) return;
    windows.push({ session: f[0], index: Number(f[1]), active: f[2] === '1', name: f.slice(3).join('\t') });
  });
  return { windows, sessions: Array.from(new Set(windows.map((w) => w.session))) };
}

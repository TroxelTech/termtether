
export const WS_NAME_OK = /^[A-Za-z0-9 ._-]{1,60}$/;

export function chooseWorkspace(rows, want, wantExists) {
  if (want && wantExists) return want;
  const attached = rows.filter((r) => r.attached);
  if (attached.length === 1) return attached[0].name;
  if (rows.length === 1) return rows[0].name;
  return '';
}

export function sessionDest(sess) {
  return sess ? '=' + sess + ':' : '';
}

export function parseSessionRows(out) {
  return String(out || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const i = l.indexOf(' ');
    return i < 0 ? null : { attached: l.slice(0, i) !== '0', name: l.slice(i + 1) };
  }).filter(Boolean);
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

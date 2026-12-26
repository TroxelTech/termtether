export const CLIENT_TTY_RE = /^\/dev\/[A-Za-z0-9/]+$/;
export function clientFormatArgs(tty, fmt) {
  return CLIENT_TTY_RE.test(tty || '') ? ['list-clients', '-F', `#{?#{==:#{client_tty},${tty}},${tty}\t${fmt},}`] : null;
}
export function clientFormatValue(out, tty) {
  const rows = tty ? String(out || '').split('\n').filter((l) => l.startsWith(tty + '\t')) : [];
  return rows.length === 1 ? rows[0].slice(tty.length + 1) : '';
}
export async function clientOutWith(run, tty, fmt) {
  const args = clientFormatArgs(tty, fmt);
  return args ? clientFormatValue(await run(args), tty) : '';
}

import * as nodeFs from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { writeFileAtomic } from './atomic-write.mjs';
import { AGENT_FIELDS_FMT, AGENT_FIELDS_N } from './agent-state.mjs';

export const UNIT_REL = join('.config', 'systemd', 'user', 'tmux.service');
export const DROPIN_REL = join('.config', 'systemd', 'user', 'tmux.service.d', '10-termtether-boot.conf');
export const DROPIN_MARK = '# termtether: name the session the boot unit makes (managed)';
export const OLD_DROPIN_MARKS = Object.freeze(['# termtether: close the extra session the boot unit makes (managed)']);

export const SPARE_MARK = '@tt_boot_spare';
export const BOOT_SCRIPT = `"$0" new-session -d -s "tt-boot-$$" \\; set-option -t "=tt-boot-$$:" ${SPARE_MARK} 1 || "$0" has-session`;

export const unitQuote = (s) => `"${String(s).replace(/[\\"]/g, '\\$&').replace(/\$/g, '$$$$').replace(/%/g, '%%')}"`;

export function stockUnitTmux(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim());
  const starts = lines.filter((l) => /^Exec(Start|StartPre|StartPost)\s*=/.test(l));
  const m = starts.length === 1 && /^ExecStart=(\/[A-Za-z0-9._/+@-]*\/tmux) new-session -d$/.exec(starts[0]);
  return m && lines.includes('Type=forking') ? m[1] : '';
}

export function dropinText(tmux) {
  return `${DROPIN_MARK}\n[Service]\nExecStart=\nExecStart=/bin/sh -c ${unitQuote(BOOT_SCRIPT)} ${unitQuote(tmux)}\n`;
}

function readPlain(fs, path) {
  try { return fs.lstatSync(path).isFile() ? fs.readFileSync(path, 'utf8') : undefined; } catch (e) { return e.code === 'ENOENT' ? null : undefined; }
}
const ours = (text) => [DROPIN_MARK, ...OLD_DROPIN_MARKS].some((m) => text.startsWith(m + '\n'));

export function syncBootUnit({ home, platform = process.platform, fs = nodeFs }) {
  if (platform !== 'linux' || !home) return 'none';
  const file = join(home, DROPIN_REL);
  const dir = dirname(file);
  const cur = readPlain(fs, file);
  if (cur === undefined || (cur !== null && !ours(cur))) return 'left';
  try { if (!fs.lstatSync(dir).isDirectory()) return 'left'; } catch { /* empty */ }
  const tmux = stockUnitTmux(readPlain(fs, join(home, UNIT_REL)));
  if (!tmux) {
    if (cur === null) return 'none';
    fs.unlinkSync(file);
    try { fs.rmdirSync(dir); } catch { /* empty */ }
    return 'removed';
  }
  const want = dropinText(tmux);
  if (cur === want) return 'same';
  fs.mkdirSync(dir, { recursive: true });
  writeFileAtomic(file, want, { mode: 0o644 });
  return 'written';
}

const SHELLS = new Set(['bash', 'zsh', 'sh', 'dash', 'fish', 'ksh', 'mksh', 'yash', 'ash', 'tcsh', 'csh']);
export function isShell(cmd, shell = '') {
  const b = basename(String(cmd || '')).replace(/^-/, '');
  return SHELLS.has(b) || (!!shell && b === basename(shell));
}

const SPARE_FIELDS = ['session_windows', 'window_panes', 'session_grouped', 'session_attached', 'session_last_attached',
  'session_created', 'window_activity', 'automatic-rename', '@tt_pin', '@tt_restore_kept', 'pane_current_command',
  'default-shell', 'session_activity'];
export const SPARE_FMT = SPARE_FIELDS.map((f) => `#{${f}}`).join('\t') + `\t${AGENT_FIELDS_FMT}\t#{session_name}`;
export const SPARE_QUIET_S = 60;
export const SPARE_NAME = /^tt-boot-\d+$/;

export function isSpare(name, rows, mark) {
  if (mark !== '1' || !SPARE_NAME.test(name) || rows.length !== 1) return false;
  const { f, agent } = rows[0];
  const n = (k) => (/^\d+$/.test(f[k]) ? Number(f[k]) : NaN);
  return n('session_windows') === 1 && n('window_panes') === 1
    && f.session_grouped === '0'
    && f.session_attached === '0' && f.session_last_attached === ''
    && n('window_activity') - n('session_created') <= SPARE_QUIET_S
    && /^(1|on)$/.test(f['automatic-rename'])
    && f['@tt_pin'] === '' && f['@tt_restore_kept'] === ''
    && agent.length === AGENT_FIELDS_N && agent.every((c) => c === '')
    && isShell(f.pane_current_command, f['default-shell']) && !!f.pane_current_command;
}

export function spareSessions(text, marks = new Map()) {
  const by = new Map();
  for (const line of String(text || '').split('\n')) {
    const c = line.split('\t');
    const k = SPARE_FIELDS.length + AGENT_FIELDS_N;
    if (c.length < k + 1) continue;
    const name = c.slice(k).join('\t');
    if (!name) continue;
    const f = Object.fromEntries(SPARE_FIELDS.map((x, i) => [x, c[i]]));
    if (!by.has(name)) by.set(name, []);
    by.get(name).push({ f, agent: c.slice(SPARE_FIELDS.length, k) });
  }
  return [...by].map(([name, rows]) => ({
    name, attached: rows[0].f.session_attached !== '0', activity: Number(rows[0].f.session_activity) || 0, spare: isSpare(name, rows, marks.get(name)),
  }));
}

export const spareCandidates = (text) => spareSessions(text, { get: () => '1' }).filter((x) => x.spare).map((x) => x.name);
export const spareMarkArgs = (name) => ['show-options', '-v', '-t', `=${name}:`, SPARE_MARK];
const LIST = ['list-panes', '-a', '-F', SPARE_FMT];
export function readSpares(tmux) {
  const l = tmux(LIST);
  if (!l.ok) return [];
  const marks = new Map(spareCandidates(l.out).map((n) => { const r = tmux(spareMarkArgs(n)); return [n, r.ok ? r.out.trim() : '']; }));
  return spareSessions(l.out, marks);
}
export async function readSparesAsync(run) {
  const out = await run(LIST).catch(() => null);
  if (out === null) return [];
  const marks = new Map(await Promise.all(spareCandidates(out).map(async (n) => [n, String(await run(spareMarkArgs(n)).catch(() => '')).trim()])));
  return spareSessions(out, marks);
}

export function hiddenSpares(sessions) {
  const spare = sessions.filter((s) => s.spare).map((s) => s.name);
  return new Set(spare.length < sessions.length ? spare : []);
}

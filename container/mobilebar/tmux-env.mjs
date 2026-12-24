
export const TMUX_UPDATE_ENV = Object.freeze([
  'DISPLAY', 'KRB5CCNAME', 'SSH_ASKPASS', 'SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'SSH_CONNECTION', 'WINDOWID', 'XAUTHORITY',
]);
export const TMUX_ENV_ALLOW = Object.freeze([
  'HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH',
  'LANG', 'LANGUAGE', 'TERM', 'TZ',
  'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'TMUX_TMPDIR',
  ...TMUX_UPDATE_ENV, 'WAYLAND_DISPLAY', 'XDG_DATA_DIRS',
]);
const LC_RE = /^LC_[A-Z_]+$/;

export function tmuxEnv(env = {}) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) {
    if (v == null) continue;
    if (TMUX_ENV_ALLOW.includes(k) || LC_RE.test(k)) out[k] = String(v);
  }
  return out;
}

export function utf8Locale(env = {}) {
  const e = env || {};
  const s = [e.LC_ALL, e.LC_CTYPE, e.LANG].find((v) => v != null && String(v) !== '') || '';
  return /utf-?8/i.test(String(s));
}
export const utf8Args = (env = {}) => (utf8Locale(env) ? [] : ['-u']);

const STARTERS = new Set(['new-session', 'new', 'start-server', 'start']);
export function startsServer(args) {
  const a = Array.isArray(args) ? args : [];
  for (let i = 0; i < a.length; i++) {
    if ((i === 0 || a[i - 1] === ';') && STARTERS.has(a[i])) return true;
  }
  return false;
}

export const SYSTEMD_RUN_CANDIDATES = Object.freeze(['/usr/bin/systemd-run', '/bin/systemd-run']);
export function scopeRunner({ platform = '', env = {}, exists = () => false } = {}) {
  if (platform !== 'linux' || !env.INVOCATION_ID) return '';
  const rt = env.XDG_RUNTIME_DIR || '';
  const bus = !!env.DBUS_SESSION_BUS_ADDRESS || (!!rt && (exists(`${rt}/systemd/private`) || exists(`${rt}/bus`)));
  if (!bus) return '';
  return [...(env.TT_SYSTEMD_RUN ? [env.TT_SYSTEMD_RUN] : []), ...SYSTEMD_RUN_CANDIDATES].find((p) => exists(p)) || '';
}

export const SCOPE_WEIGHTS = Object.freeze(['-p', 'CPUWeight=200', '-p', 'IOWeight=200']);

export function spawnPlan({ tmux, argv, cmd = argv, runner = '', id = '' }) {
  if (!runner || !startsServer(cmd)) return { file: tmux, args: argv, scoped: false };
  const unit = `termtether-tmux-${String(id).replace(/[^A-Za-z0-9_-]/g, '') || 'server'}`;
  return {
    file: runner,
    args: ['--user', '--scope', '--quiet', '--collect', `--unit=${unit}`,
      '--description=termtether tmux server (started for the proxy, outside its cgroup)', ...SCOPE_WEIGHTS, '--', tmux, ...argv],
    scoped: true,
  };
}

export const SCOPE_FAILED_RE = /Failed to (?:connect to bus|create bus connection|start transient scope unit|start transient|create transient)|Unit termtether-tmux-\S* (?:already exists|was already loaded)/i;
export const scopeFailed = (stderr) => SCOPE_FAILED_RE.test(String(stderr || ''));

const OWN_RE = /^(?:TT_[A-Z0-9_]+|VAPID_[A-Z_]+|PUSH_TOKEN|RELAY_BASE_DOMAIN)$/;
const VALUE_MATCH = new Set(['LISTEN_PORT', 'TTYD_SOCKET', 'TTYD_PORT']);
export function leakedGlobals(out, env = {}) {
  const names = [];
  for (const line of String(out || '').split('\n')) {
    const eq = line.indexOf('=');
    if (eq <= 0 || line[0] === '-') continue;
    const k = line.slice(0, eq), v = line.slice(eq + 1);
    if (OWN_RE.test(k) || (VALUE_MATCH.has(k) && env[k] === v)) names.push(k);
  }
  return names;
}

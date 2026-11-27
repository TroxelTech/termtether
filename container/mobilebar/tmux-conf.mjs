
import { resurrectDirFormat } from './tmux-socket.mjs';
import { posix as posixPath } from 'node:path';
import { assertConfHome, assertNotifyBin, notifyBinProblem } from './tmux-conf-safety.mjs';
import { JSON_HEADERS } from './http-util.mjs';

export const STOCK_MARKER = '# termtether-tmux-conf 3';
export const NOTIFY_START = '# --- termtether notifications ---';
export const NOTIFY_END = '# --- end termtether ---';
export const MAX_CONF_BYTES = 65536;

export const SETTINGS_START = '# --- termtether settings (managed) ---';
export const SETTINGS_END = '# --- end termtether settings ---';

export function tmuxConfPath(home) {
  const h = String(home || '').replace(/\/+$/, '');
  if (!h || h === '.' || h.includes('\0')) return '';
  return posixPath.join(h, '.tmux.conf');
}

export function tmuxConfBackupPath(home) {
  const p = tmuxConfPath(home);
  return p ? p + '.pre-termtether' : '';
}

export function notifyBinPath(home) {
  const h = String(home || '').replace(/\/+$/, '');
  if (!h) return 'termtether-notify';
  return posixPath.join(h, '.local', 'bin', 'termtether-notify');
}

export function confPlatform(platform) {
  return platform === 'darwin' ? 'darwin' : 'linux';
}

export function extractNotifyTail(text) {
  const src = String(text || '');
  const start = src.indexOf(NOTIFY_START);
  if (start < 0) return '';
  const end = src.indexOf(NOTIFY_END, start);
  if (end < 0) return src.slice(start).replace(/\s+$/, '');
  return src.slice(start, end + NOTIFY_END.length).replace(/\s+$/, '');
}

export function extractSettingsBlock(text) {
  const src = String(text || '');
  const start = src.indexOf(SETTINGS_START);
  if (start < 0) return '';
  const end = src.indexOf(SETTINGS_END, start);
  if (end < 0) return src.slice(start).replace(/\s+$/, '');
  return src.slice(start, end + SETTINGS_END.length).replace(/\s+$/, '');
}

export function settingsBlockText(body) {
  const b = String(body || '').replace(/\s+$/, '');
  return b ? `${SETTINGS_START}\n${b}\n${SETTINGS_END}` : '';
}

const PLUGIN_LOAD_RE = /^[ \t]*run(?:-shell)?\b[^\n]*(?:tmux-continuum\/continuum\.tmux|\/tpm\/tpm\b)/m;
const PLUGIN_LOAD_AT_START_RE = new RegExp('^' + PLUGIN_LOAD_RE.source.replace(/^\^/, ''));
export function pluginLoadIndex(text) {
  const src = String(text || '');
  const opts = extractOptionsBlock(src);
  const scope = opts ? src.slice(0, src.indexOf(opts)) : src;
  const m = PLUGIN_LOAD_RE.exec(scope);
  return m ? m.index : -1;
}

export function applySettingsBlock(text, body) {
  const src = String(text || '');
  const cur = extractSettingsBlock(src);
  let stripped = src.replace(/\s+$/, '');
  if (cur) {
    const at = src.indexOf(cur);
    const after = src.slice(at + cur.length);
    if (PLUGIN_LOAD_AT_START_RE.test(after.replace(/^\n/, ''))) {
      stripped = (src.slice(0, at) + after.replace(/^\n/, '')).replace(/\s+$/, '');
    } else {
      const head = src.slice(0, at).replace(/\s+$/, '');
      const tail = after.replace(/^\s+/, '').replace(/\s+$/, '');
      stripped = head && tail ? `${head}\n\n${tail}` : head + tail;
    }
  }
  const block = settingsBlockText(body);
  if (!block) return stripped ? stripped + '\n' : '';
  const load = pluginLoadIndex(stripped);
  if (load >= 0) {
    return stripped.slice(0, load) + block + '\n' + stripped.slice(load) + '\n';
  }
  const opts = extractOptionsBlock(stripped);
  if (opts) {
    const at = stripped.indexOf(opts);
    const head = stripped.slice(0, at).replace(/\s+$/, '');
    return (head ? head + '\n\n' : '') + block + '\n\n' + stripped.slice(at) + '\n';
  }
  return (stripped ? stripped + '\n\n' : '') + block + '\n';
}

export const OPTIONS_START = '# --- termtether tmux options (managed: Settings and box MCP) ---';
export const OPTIONS_END = '# --- end termtether tmux options ---';

export function extractOptionsBlock(text) {
  const src = String(text || '');
  const start = src.indexOf(OPTIONS_START);
  if (start < 0) return '';
  const end = src.indexOf(OPTIONS_END, start);
  if (end < 0) return src.slice(start).replace(/\s+$/, '');
  return src.slice(start, end + OPTIONS_END.length).replace(/\s+$/, '');
}

export function optionsBlockBody(text) {
  const block = extractOptionsBlock(text);
  if (!block) return '';
  return block.slice(OPTIONS_START.length).replace(OPTIONS_END, '').replace(/^\n/, '').replace(/\s+$/, '');
}

export function applyOptionsBlock(text, body) {
  const src = String(text || '');
  const cur = extractOptionsBlock(src);
  const b = String(body || '').replace(/\s+$/, '');
  const block = b ? `${OPTIONS_START}\n${b}\n${OPTIONS_END}` : '';
  if (cur) {
    if (block) return src.replace(cur, () => block).replace(/\s*$/, '\n');
    const stripped = src.replace(cur, '').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
    return stripped ? stripped + '\n' : '';
  }
  if (!block) return src;
  const stripped = src.replace(/\s+$/, '');
  return (stripped ? stripped + '\n\n' : '') + block + '\n';
}

let confQueue = Promise.resolve();
export function withConfLock(fn) {
  const p = confQueue.then(fn, fn);
  confQueue = p.catch(() => {});
  return p;
}

export function hasNotifyHooks(text) {
  const src = String(text || '');
  return src.includes(NOTIFY_START) || src.includes('termtether-notify');
}

export function isStockConf(text) {
  return /^# termtether-tmux-conf 3$/m.test(String(text || ''));
}

export function confApiHeaders() {
  return {
    ...JSON_HEADERS,
    'x-frame-options': 'DENY',
    'content-security-policy': "sandbox; frame-ancestors 'none'",
    'referrer-policy': 'no-referrer',
  };
}

export function validateConfText(text) {
  if (typeof text !== 'string') return { ok: false, error: 'text required' };
  if (text.includes('\0')) return { ok: false, error: 'binary' };
  if (Buffer.byteLength(text, 'utf8') > MAX_CONF_BYTES) return { ok: false, error: 'too large' };
  return { ok: true };
}

export function notifyHookCommands(notifyBin) {
  const n = String(notifyBin || 'termtether-notify');
  assertNotifyBin(n);
  return {
    'alert-bell': `run-shell "${n} Bell #{q:session_name}:#{q:window_name} default bell #{q:session_name}:#{window_index}"`,
    'alert-silence': `run-shell "${n} \\"Session quiet\\" #{q:session_name}:#{q:window_name}\\" idle 20s\\" default zzz #{q:session_name}:#{window_index}"`,
  };
}

export function stockNotifyBlock(notifyBin) {
  const c = notifyHookCommands(notifyBin);
  return `${NOTIFY_START}
# Ring the bell from any app => phone ping (low noise: only on actual bell char).
set -g monitor-bell on
set -g bell-action any
set-hook -g alert-bell '${c['alert-bell']}'
# OPT-IN silence watch for the CURRENT window (arm it when you launch grok/codex/a long build):
#   prefix + e  -> toggle; pings when the window goes quiet 20s (agent likely waiting)
set -g visual-silence off
bind e if -F '#{monitor-silence}' 'setw monitor-silence 0 ; display "silence-watch OFF"' 'setw monitor-silence 20 ; display "silence-watch ON (20s)"'
set-hook -g alert-silence '${c['alert-silence']}'
${NOTIFY_END}`;
}

const LIVE_HOOK_RE = /^(alert-bell|alert-silence)\[(\d{1,4})\] (.*)$/;
const LIVE_BIN_RE = /^run-shell\s+"?([A-Za-z0-9_./~-]*-notify)(?=[\s"\\])/;
export function unsafeNotifyHookRepairs(showHooksOut) {
  const out = [];
  for (const raw of String(showHooksOut || '').split('\n')) {
    const m = LIVE_HOOK_RE.exec(raw.trim());
    if (!m) continue;
    const [, hook, idx, cmd] = m;
    if (!/#\{(?:window_name|session_name)\}/.test(cmd)) continue;
    const b = LIVE_BIN_RE.exec(cmd);
    if (!b) continue;
    out.push(['set-hook', '-g', `${hook}[${idx}]`, notifyHookCommands(b[1])[hook]]);
  }
  return out;
}

export function repairLiveNotifyHooks(run, cb = () => {}) {
  run(['show-hooks', '-g'], (err, out) => {
    const fixes = err ? [] : unsafeNotifyHookRepairs(out);
    let left = fixes.length, done = 0;
    if (!left) return cb(0);
    for (const argv of fixes) run(argv, (e) => { if (!e) done++; if (--left === 0) cb(done); });
  });
}

export const HYPERLINKS_FEATURE = 'xterm*:hyperlinks';
export const TTYD_TERM = 'xterm-256color';

function globMatch(pat, str) {
  let re = '^';
  for (let i = 0; i < pat.length; i++) {
    const ch = pat[i];
    if (ch === '*') re += '.*';
    else if (ch === '?') re += '.';
    else if (ch === '[') {
      const j = pat.indexOf(']', i + 1);
      if (j < 0) { re += '\\['; continue; }
      let body = pat.slice(i + 1, j).replace(/\\/g, '\\\\');
      if (body[0] === '!') body = '^' + body.slice(1);
      re += '[' + body + ']';
      i = j;
    } else re += ch.replace(/[.+^${}()|\\/]/g, '\\$&');
  }
  try { return new RegExp(re + '$').test(str); } catch { return false; }
}

export function hasHyperlinksFeature(showOut, term = TTYD_TERM) {
  for (const raw of String(showOut || '').split('\n')) {
    const m = /^terminal-features\[\d+\]\s+(.*)$/.exec(raw.trim());
    if (!m) continue;
    const v = m[1].replace(/^"(.*)"$/, '$1');
    const parts = v.split(':');
    if (parts.length < 2) continue;
    if (!parts.slice(1).includes('hyperlinks')) continue;
    if (globMatch(parts[0], term)) return true;
  }
  return false;
}

export function ensureLiveHyperlinks(run, cb = () => {}) {
  run(['show-options', '-s', 'terminal-features'], (err, out) => {
    if (err || hasHyperlinksFeature(out)) return cb(false);
    run(['set-option', '-as', 'terminal-features', ',' + HYPERLINKS_FEATURE], (e) => cb(!e));
  });
}

function linuxStock(home) {
  return `${STOCK_MARKER}
set -g mouse on
# right-click in the web terminal is the client's own menu: button 2 never reaches tmux, so
# tmux's default MouseDown3Pane menu is only seen from a local/ssh client. Shift+right-click = browser's.
set -g history-limit 100000
set -g status-style bg=colour234,fg=colour252
# Give window names room. tmux otherwise shrinks #W to an ellipsis once more than a handful of
# windows compete with status-left/right (the unreadably-short names on a busy box).
set -g status-left-length 40
set -g status-right-length 24
set -g status-right '#[fg=colour245]%H:%M'
setw -g window-status-format ' #I:#W '
setw -g window-status-current-format ' #I:#W* '
setw -g window-status-current-style 'fg=yellow,bold'
setw -g aggressive-resize on

# forward copies/yanks to the host clipboard via OSC 52 (browser terminal relays it)
set -g set-clipboard on
set -as terminal-features ',*:clipboard'
# OSC 8 hyperlinks: Claude Code's links are a label with the URL in the escape. tmux drops
# the escape unless the attached client's terminal has the hyperlinks feature; ttyd's is xterm-256color.
set -as terminal-features ',xterm*:hyperlinks'

# middle-click: don't paste tmux's buffer (the browser already pastes the primary selection once)
unbind -n MouseDown2Pane
bind -n MouseDown2Pane select-pane -t = \\; if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" "send-keys -M"

# --- session persistence: survive reboot/power loss (resurrect + continuum) ---
# Per tmux SERVER. ~/.tmux.conf is ONE file read by every server on this box, so the dir
# cannot be a constant baked in when the file is written — the server that loads it has to compute it.
# -F expands the format: #{socket_path} is server-level, the substitution takes its basename, and the
# DEFAULT server keeps the legacy path so an existing box's saves stay exactly where they are. Without
# this, two servers save into one dir and overwrite each other's save — a reboot then restores one
# handle's layout twice and the other's never.
set -gF @resurrect-dir '${resurrectDirFormat(home)}'
set -g @resurrect-capture-pane-contents 'on'
set -g @continuum-restore 'on'
set -g @continuum-save-interval '15'
set -g @resurrect-hook-post-save-all '${home}/.tmux/termtether-resurrect-save.sh'
set -g @resurrect-hook-post-restore-all '${home}/.tmux/termtether-resurrect-restore.sh'
run-shell "'${home}/.tmux/plugins/tmux-resurrect/resurrect.tmux'"
run-shell "'${home}/.tmux/plugins/tmux-continuum/continuum.tmux'"
`;
}

function darwinStock(home) {
  return `${STOCK_MARKER}
# Run panes as a LOGIN shell so the user's ~/.zprofile (which puts ~/.local/bin — where the \`termtether\`
# CLI wrapper lives — on PATH) is sourced; otherwise the web terminal's non-login shell can't find it.
# single-quoted so tmux does NOT try to expand \${SHELL:-...} itself (its env expansion rejects the
# shell ':-' default syntax → "invalid environment variable"); the login shell expands it at spawn.
set -g default-command 'exec \${SHELL:-/bin/zsh} -l'
set -g mouse on
# drop tmux's right-click menu (the web terminal swallows button 2, so the menu would only double up)
unbind -n MouseDown3Pane
set -g history-limit 100000
set -g status-style bg=colour234,fg=colour252
# Give window names room. tmux otherwise shrinks #W to an ellipsis once more than a handful of
# windows compete with status-left/right (the unreadably-short names on a busy box).
set -g status-left-length 40
set -g status-right-length 24
set -g status-right '#[fg=colour245]%H:%M'
setw -g window-status-format ' #I:#W '
setw -g window-status-current-format ' #I:#W* '
setw -g window-status-current-style 'fg=yellow,bold'
setw -g aggressive-resize on

# forward copies/yanks to the host clipboard via OSC 52 (the browser terminal relays it)
set -g set-clipboard on
set -as terminal-features ',*:clipboard'
# OSC 8 hyperlinks: Claude Code's links are a label with the URL in the escape. tmux drops
# the escape unless the attached client's terminal has the hyperlinks feature; ttyd's is xterm-256color.
set -as terminal-features ',xterm*:hyperlinks'

# middle-click: don't paste tmux's buffer (the browser already pastes the primary selection)
unbind -n MouseDown2Pane
bind -n MouseDown2Pane select-pane -t = \\; if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" "send-keys -M"

# --- session persistence: survive reboot/power loss (resurrect + continuum) ---
# Restores window/pane layout, window names, each pane's cwd, and an on-screen snapshot.
# (The Linux build also auto-resumes each claude pane's own conversation; that hook relies on
# /proc and is Linux-only, so on macOS layout/snapshot restore is what you get — resume manually.)
# Per tmux SERVER, computed by the server that loads this file — see the Linux block above.
set -gF @resurrect-dir '${resurrectDirFormat(home)}'
set -g @resurrect-capture-pane-contents 'on'
set -g @continuum-restore 'on'
set -g @continuum-save-interval '15'
run-shell "'${home}/.tmux/plugins/tmux-resurrect/resurrect.tmux'"
run-shell "'${home}/.tmux/plugins/tmux-continuum/continuum.tmux'"
`;
}

export function stockTmuxConf({ platform, home } = {}) {
  const h = String(home || '').replace(/\/+$/, '') || '/home/user';
  assertConfHome(h);
  return confPlatform(platform) === 'darwin' ? darwinStock(h) : linuxStock(h);
}

export function composeRestore({ platform, home, notifyBin, existing, settingsBody } = {}) {
  const stock = stockTmuxConf({ platform, home }).replace(/\s+$/, '');
  const tail = extractNotifyTail(existing)
    || (restoreNotifyOmitted({ home, notifyBin, existing }) ? '' : stockNotifyBlock(notifyBin || notifyBinPath(home)));
  const base = stock + '\n' + (tail ? '\n' + tail.replace(/\s+$/, '') + '\n' : '');
  const opts = extractOptionsBlock(existing);
  const carry = (t) => (opts ? applyOptionsBlock(t, optionsBlockBody(existing)) : t);
  if (settingsBody !== undefined) return carry(applySettingsBlock(base, settingsBody));
  const keep = extractSettingsBlock(existing);
  const keepBody = keep.split('\n').filter((l) => l !== SETTINGS_START && l !== SETTINGS_END).join('\n');
  return carry(keep ? applySettingsBlock(base, keepBody) : base);
}

export function restoreNotifyOmitted({ home, notifyBin, existing } = {}) {
  if (extractNotifyTail(existing)) return '';
  return notifyBinProblem(notifyBin || notifyBinPath(home));
}

export function restorePlan({ platform, home, notifyBin, existing, settingsBody } = {}) {
  const path = tmuxConfPath(home);
  return {
    path,
    backup: tmuxConfBackupPath(home),
    text: composeRestore({ platform, home, notifyBin, existing, settingsBody }),
    backupExisting: !!(existing && String(existing).length),
    notifyOmitted: restoreNotifyOmitted({ home, notifyBin, existing }),
  };
}

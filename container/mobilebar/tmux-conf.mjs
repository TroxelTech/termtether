
import { resurrectDirFormat } from './tmux-socket.mjs';
import { posix as posixPath } from 'node:path';
import { createHash } from 'node:crypto';
import { assertConfHome, assertNotifyBin, notifyBinProblem } from './tmux-conf-safety.mjs';
import { JSON_HEADERS } from './http-util.mjs';

export const STOCK_MARKER = '# termtether-tmux-conf 4';
export const ANY_STOCK_RE = /^# termtether-tmux-conf \d+$/m;
export const SOURCE_LINE = 'source-file -q ~/.tmux/termtether.conf  # termtether: its settings and session persistence, after yours (yours win); delete this line to opt out';
const SOURCE_RE = /^[ \t]*source-file\b[^\n]*\.tmux\/termtether\.conf\b[^\n]*$/m;
export const SHARED_HEADER = '# termtether shared tmux config: rewritten on every termtether install and update, and when Settings saves\n# ~/.tmux.conf. Do not edit it. ~/.tmux.conf sources it at its BOTTOM; an option your ~/.tmux.conf sets is left\n# out (a comment below says so), unless Settings has "TermTether settings override ~/.tmux.conf" on.';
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

export function sharedConfPath(home) {
  const p = tmuxConfPath(home);
  return p ? posixPath.join(posixPath.dirname(p), '.tmux', 'termtether.conf') : '';
}

export function overridePath(home) {
  const p = sharedConfPath(home);
  return p ? posixPath.join(posixPath.dirname(p), 'termtether.override') : '';
}

export function hasSourceLine(text) {
  return SOURCE_RE.test(String(text || ''));
}

export function addSourceLine(text) {
  const src = String(text || '');
  if (hasSourceLine(src)) return src;
  const lines = src.split('\n');
  const opts = lines.indexOf(OPTIONS_START);
  const at = opts >= 0 ? opts : (lines[lines.length - 1] === '' ? lines.length - 1 : lines.length);
  lines.splice(at, 0, SOURCE_LINE);
  return lines.join('\n');
}

export function removeSourceLine(text) {
  return String(text || '').split('\n').filter((l) => l !== SOURCE_LINE).join('\n');
}

const SET_CMD_RE = /^(?:set|set-option|setw|set-window-option)$/;
const UNRESOLVED_RE = /^(?:source-file|source|run-shell|run|if-shell|if|%if)$/;

export function setCommandOption(words) {
  if (!words.length || !SET_CMD_RE.test(words[0])) return null;
  let i = 1;
  let flags = '';
  while (i < words.length && /^-[A-Za-z]+$/.test(words[i])) {
    flags += words[i].slice(1);
    if (words[i].endsWith('t')) i++;
    i++;
  }
  const raw = String(words[i] || '').replace(/^['"]|['"]$/g, '').replace(/\[\d+\]$/, '');
  if (!/^@?[A-Za-z][\w@.-]*$/.test(raw)) return null;
  return { name: raw, append: flags.includes('a'), target: flags.includes('t') };
}

function confCommands(text) {
  const src = String(text || '').replace(/\r\n/g, '\n');
  const out = [];
  let cur = [];
  let w = '';
  let has = false;
  let q = '';
  const endWord = () => { if (has) cur.push(w); w = ''; has = false; };
  const endCmd = () => { endWord(); if (cur.length) out.push(cur); cur = []; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '\\' && q === '"' && i + 1 < src.length) { w += c + src[++i]; continue; }
      w += c;
      if (c === q) q = '';
      continue;
    }
    if (c === '\\' && src[i + 1] === '\n') { i++; endWord(); continue; }
    if (c === '\n') { endCmd(); continue; }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    if (c === '#' && !has) {
      let nl = src.indexOf('\n', i);
      while (nl > 0 && src[nl - 1] === '\\') nl = src.indexOf('\n', nl + 1);
      i = (nl < 0 ? src.length : nl) - 1;
      continue;
    }
    if (c === ';') { endCmd(); continue; }
    if (c === "'" || c === '"') { q = c; w += c; has = true; continue; }
    if (c === '\\' && i + 1 < src.length) { w += c + src[++i]; has = true; continue; }
    w += c;
    has = true;
  }
  endCmd();
  return out;
}

function setNames(text) {
  const names = new Set();
  for (const words of confCommands(text)) {
    const s = setCommandOption(words);
    if (s && !s.append && !s.target) names.add(s.name);
  }
  return names;
}

export function ownerSetOptions(text) {
  let rest = String(text || '');
  for (const b of [extractOptionsBlock(rest), extractSettingsBlock(rest), extractNotifyTail(rest)]) if (b) rest = rest.replace(b, '\n');
  const unresolved = new Set();
  for (const words of confCommands(rest)) {
    const w = words[0];
    if (UNRESOLVED_RE.test(w) && !(w.startsWith('source') && hasSourceLine(words.join(' ')))) unresolved.add(w);
  }
  return { names: setNames(rest), unresolved: [...unresolved].sort() };
}

export function sharedSkip({ conf = '', override = false } = {}) {
  const skip = override ? new Set() : ownerSetOptions(conf).names;
  for (const n of setNames(extractSettingsBlock(conf))) skip.add(n);
  return skip;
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

const PLUGIN_LOAD_RE = /^[ \t]*(?:run(?:-shell)?\b[^\n]*(?:tmux-continuum\/continuum\.tmux|\/tpm\/tpm\b)|source-file\b[^\n]*\.tmux\/termtether\.conf\b)/m;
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
  return /^# termtether-tmux-conf 4$/m.test(String(text || ''));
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
  return `${SHARED_HEADER}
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
`;
}

function darwinStock(home) {
  return `${SHARED_HEADER}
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
`;
}

export const SHARED_VERSION = 1;
const SHARED_STAMP_RE = /^# termtether-shared-conf (\d+)$/m;

const SKIPPED_RE = /^# skipped, your ~\/\.tmux\.conf sets \S+: (.*)$/;

export function templateOf(sharedText) {
  return String(sharedText || '').split('\n').map((l) => { const m = SKIPPED_RE.exec(l); return m ? m[1] : l; }).join('\n');
}

export function sharedVersionOf(text) {
  const m = SHARED_STAMP_RE.exec(String(text || ''));
  return m ? Number(m[1]) : 0;
}

export function stockTmuxConf({ platform, home } = {}) {
  const h = String(home || '').replace(/\/+$/, '') || '/home/user';
  assertConfHome(h);
  const knobs = confPlatform(platform) === 'darwin' ? darwinStock(h) : linuxStock(h);
  return `# termtether-shared-conf ${SHARED_VERSION}
${knobs}
# The plugin loads, LAST: continuum reads its @options and puts its autosave hook into status-right when it loads.
run-shell "'${h}/.tmux/plugins/tmux-resurrect/resurrect.tmux'"
run-shell "'${h}/.tmux/plugins/tmux-continuum/continuum.tmux'"
`;
}

export function newerTemplateOf(current, { platform, home } = {}) {
  return newerTemplateProblem(current, { platform, home }) === '' ? templateOf(current) : null;
}

const RUNS_SHELL_OPTION_RE = /command|shell|hook|format|^status-(?:left|right)$|titles-string|^@(?:resurrect|continuum)-|^@plugin$|^@tpm_plugins$|-(?:cmd|script|exec)$/;

const PLAIN_KNOB_VALUE_RE = /^(?:on|off|yes|no|true|false|always|none|\d{1,9})$/;
function isPlainKnobSet(words) {
  const [cmd, ...rest] = words;
  if (!SET_CMD_RE.test(cmd) || rest.length < 2) return false;
  return rest.slice(0, -2).every((w) => /^-[gqswF]+$/.test(w)) && PLAIN_KNOB_VALUE_RE.test(rest[rest.length - 1]);
}

export function newerTemplateProblem(current, { platform, home } = {}) {
  const text = String(current ?? '');
  const lines = text.split('\n');
  const m = /^# termtether-shared-conf (\d{1,6})$/.exec(lines[0] || '');
  if (!m) return sharedVersionOf(text) > SHARED_VERSION ? 'its version stamp is not its first line' : 'not newer';
  if (Number(m[1]) <= SHARED_VERSION) return 'not newer';
  if (lines.slice(1).some((l) => /^# termtether-shared-conf\b/.test(l))) return 'it has a second version stamp';
  if (/[\0-\x08\x0b-\x1f\x7f]/.test(text)) return 'it has control characters';
  const known = new Set();
  for (const p of ['linux', 'darwin']) for (const l of stockTmuxConf({ platform: p, home }).split('\n')) if (l.trim() && !l.startsWith('#')) known.add(l);
  for (const l of lines) {
    if (!l.startsWith('# skipped')) continue;
    const sk = /^# skipped, your ~\/\.tmux\.conf sets (@?[A-Za-z][\w@.-]*): (\S.*)$/.exec(l);
    const cmds = sk ? confCommands(sk[2]) : [];
    const set = cmds.length === 1 && setCommandOption(cmds[0]);
    if (!sk || !known.has(sk[2]) || !set || set.name !== sk[1]) return 'a skipped line in it is not one of termtether\'s';
  }
  const tmpl = templateOf(text);
  if (/\\$/m.test(tmpl) || JSON.stringify(confCommands(tmpl)) !== JSON.stringify(tmpl.split('\n').flatMap((l) => confCommands(l)))) {
    return 'a command in it runs across lines';
  }
  const live = tmpl.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
  for (const l of live) {
    if (known.has(l)) continue;
    const cmds = confCommands(l);
    const set = cmds.length === 1 && SET_CMD_RE.test(cmds[0][0]) && setCommandOption(cmds[0]);
    if (!set || set.append || set.target || /^\s/.test(l)) return 'it has a line that is not one of termtether\'s settings';
    if (/#\(|`/.test(l) || RUNS_SHELL_OPTION_RE.test(set.name) || !isPlainKnobSet(cmds[0])) return 'it has a setting termtether does not know that can run a command';
  }
  const loads = stockTmuxConf({ platform, home }).split('\n').filter((l) => l.startsWith('run-shell'));
  if (live.slice(-2).join('\n') !== loads.join('\n') || live.filter((l) => l.startsWith('run-shell')).length !== 2) {
    return 'it does not end with the session-persistence plugin loads';
  }
  return '';
}

export function renderSharedConf({ platform, home, conf = '', override = false, current = null } = {}) {
  const own = stockTmuxConf({ platform, home });
  const stock = (current !== null && current !== undefined && newerTemplateOf(current, { platform, home })) || own;
  const skip = sharedSkip({ conf, override });
  if (!skip.size) return stock;
  return stock.split('\n').map((l) => {
    const t = l.trim();
    if (!t || t.startsWith('#')) return l;
    const s = setCommandOption(t.split(/[ \t]+/));
    return s && skip.has(s.name) ? `# skipped, your ~/.tmux.conf sets ${s.name}: ${t}` : l;
  }).join('\n');
}

export function skippedInShared(sharedText) {
  const out = [];
  for (const m of String(sharedText || '').matchAll(/^# skipped, your ~\/\.tmux\.conf sets (\S+): /gm)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

function legacyStockLines(h) {
  return [
    `run-shell ${h}/.tmux/plugins/tmux-resurrect/resurrect.tmux`,
    `run-shell ${h}/.tmux/plugins/tmux-continuum/continuum.tmux`,
    `set -g @resurrect-dir '${h}/.local/share/tmux/resurrect'`,
  ];
}
const LEGACY_STOCK_COMMENT_SHA256 = new Set([
  '4ac36a0c4354499fb635a6fe5f2ccb306df2b537d019b87441755b0a97d39af2',
  'fd3863ab8de9b01f34c6f3cefc9c274de6dc9ff18df2b119d3fc86b3e60313e4',
  'a0b461471801aa3b711192ebf2268c72fa0262fc7cb974657d5241651b4912e9',
  'a0299c25396374eeb224f973324f5ea3e0e1d3b694578f3dd5ce9bfb0a0ae677',
  'bfc747778552612d07e7f4f0356b5c882df1dcad23ce0f477db6c3860d26b271',
  '413838a8216e79a543fe105c968c93849b7bcff50adf4f72b0c0917dad69c9b7',
  '95e98b68063e5c18384a17a6b2c63062844a461af1a21ea90d26052a301b850d',
  '2eeca76fc9fd12f210b91ff2d43cba60a94b8a3ebe9b1e2f805e1e30f39f0097',
]);
const isLegacyStockComment = (t) => t.startsWith('#') && LEGACY_STOCK_COMMENT_SHA256.has(createHash('sha256').update(t).digest('hex'));

export function ownerLinesOfStock({ platform, home, existing } = {}) {
  let rest = String(existing || '');
  for (const b of [extractOptionsBlock(rest), extractSettingsBlock(rest), extractNotifyTail(rest)]) if (b) rest = rest.replace(b, '\n');
  const h = String(home || '').replace(/\/+$/, '');
  const ours = new Set([SOURCE_LINE, ...legacyStockLines(h)]);
  for (const p of ['linux', 'darwin']) {
    for (const l of (stockTmuxConf({ platform: p, home: h }) + stockUserConf({ platform: p, home: h })).split('\n')) ours.add(l.trim());
  }
  const kept = [];
  let depth = 0;
  let joined = false;
  for (const l of rest.split('\n')) {
    const t = l.replace(/\r$/, '').trim();
    const top = depth === 0 && !joined;
    joined = /\\$/.test(t);
    if (/^%if\b/.test(t)) depth++;
    else if (/^%endif\b/.test(t)) depth = Math.max(0, depth - 1);
    else if (!t.startsWith('#')) {
      const words = confCommands(t).flat();
      depth = Math.max(0, depth + words.filter((x) => x === '{').length - words.filter((x) => x === '}').length);
    }
    if (top && /^# termtether-tmux-conf \d+$/.test(t)) continue;
    if (top && t && depth === 0 && (ours.has(t) || isLegacyStockComment(t))) continue;
    if (!t && (!kept.length || kept[kept.length - 1].trim() === '')) continue;
    kept.push(l);
  }
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
  void platform;
  return kept.join('\n');
}

export function withOwnerLines(conf, lines) {
  if (!lines) return conf;
  const out = String(conf).split('\n');
  const at = out.indexOf(SOURCE_LINE);
  const head = out.slice(0, at < 0 ? out.length : at);
  return head.concat(lines.split('\n'), out.slice(head.length)).join('\n');
}

export function stockUserConf({ platform, home } = {}) {
  stockTmuxConf({ platform, home });
  return `${STOCK_MARKER}\n${SOURCE_LINE}\n`;
}

export function composeRestore({ platform, home, notifyBin, existing, settingsBody, generateNotify = true } = {}) {
  const stock = stockUserConf({ platform, home }).replace(/\s+$/, '');
  const tail = extractNotifyTail(existing)
    || (!generateNotify || restoreNotifyOmitted({ home, notifyBin, existing }) ? '' : stockNotifyBlock(notifyBin || notifyBinPath(home)));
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
    shared: [{ path: sharedConfPath(home), text: renderSharedConf({ platform, home, conf: composeRestore({ platform, home, notifyBin, existing, settingsBody }) }) }],
    backupExisting: !!(existing && String(existing).length),
    notifyOmitted: restoreNotifyOmitted({ home, notifyBin, existing }),
  };
}

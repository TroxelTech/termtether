
import { readFileSync, writeFileSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';


function writeFileAtomic(path, data) {
  const tmp = `${path}.tmp.${process.pid}.${Date.now().toString(36)}`;
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, path);
  } catch (e) {
    try { unlinkSync(tmp); } catch (e2) { /* empty */ }
    throw e;
  }
}

export const SOURCE_DEFAULT = 'default';
export const SOURCE_OPERATOR = 'operator';
export const SOURCE_USER = 'user';

export const SCOPE_PRODUCT = 'product';
export const SCOPE_ACCOUNT = 'account';

export const STORE_KEY = 'settings';

export const SETTINGS = Object.freeze([
  Object.freeze({
    key: 'continuum.boot',
    type: 'boolean',
    default: true,
    defaultOff: Object.freeze(['ownSocket']),
    scope: SCOPE_ACCOUNT,
    env: 'TT_CONTINUUM_BOOT',
    tmuxOption: '@continuum-boot',
    label: 'Restore sessions at boot',
    help: Object.freeze({
      linux: 'On (the default): tmux starts when the box boots and restores your windows without waiting '
        + 'for anyone to connect, each Claude pane resuming its own conversation — agents survive a reboot '
        + 'unattended. That wakes every one of them even on a box nobody is looking at. Off: tmux starts on '
        + 'the first attach and the restore runs then. Takes effect at the next boot. `termtether doctor` '
        + 'says whether the last restore brought your agents back.',
      darwin: 'On (the default): tmux starts when the Mac boots, before anyone logs in or connects, and '
        + 'restores your windows. On macOS the restore brings back the window and pane LAYOUT only — it does '
        + 'not resume any agent conversation, because that hook is Linux-only and is not installed here. '
        + 'Off: tmux starts on the first attach and the restore runs then. Takes effect at the next boot.',
    }),
  }),
  Object.freeze({
    key: 'files.deleteWarn',
    type: 'boolean',
    default: true,
    secure: 'on',
    scope: SCOPE_PRODUCT,
    env: 'TT_FS_DELETE_WARN',
    label: 'Warn before permanently deleting',
    help: Object.freeze({
      linux: 'On (the default): deleting a file for good asks first. The file browser\'s "don\'t remind me '
        + 'again" turns this off — and this row is where you turn it back on.',
      darwin: 'On (the default): deleting a file for good asks first. The file browser\'s "don\'t remind me '
        + 'again" turns this off — and this row is where you turn it back on.',
    }),
  }),
  Object.freeze({
    key: 'collab.readReceipts',
    type: 'boolean',
    default: true,
    scope: SCOPE_PRODUCT,
    env: 'TT_COLLAB_READ_RECEIPTS',
    label: 'Collaboration read receipts',
    help: Object.freeze({
      linux: 'On (the default): when your agent reads a collaboration message, this box tells the peer\'s '
        + 'box how far it has read (a message number only, no time), and you see the same from a peer that '
        + 'also has it on. Off: this box sends no read receipts AND no longer shows you the peer\'s. A peer '
        + 'on an older version never gets or sends them. Applies from each channel\'s next connection.',
      darwin: 'On (the default): when your agent reads a collaboration message, this box tells the peer\'s '
        + 'box how far it has read (a message number only, no time), and you see the same from a peer that '
        + 'also has it on. Off: this box sends no read receipts AND no longer shows you the peer\'s. A peer '
        + 'on an older version never gets or sends them. Applies from each channel\'s next connection.',
    }),
  }),
  Object.freeze({
    key: 'notify.agentPushes',
    type: 'boolean',
    default: true,
    scope: SCOPE_ACCOUNT,
    env: 'TT_AGENT_PUSHES',
    label: 'Codex and Grok notifications',
    help: Object.freeze({
      linux: 'On (the default): Codex and Grok notify you when they finish a turn or need you (a permission '
        + 'prompt or a question), the way Claude Code does, through this box\'s notifications. The push names '
        + 'the CLI and the tool, never the command. Off: they record their state only. Claude Code\'s '
        + 'notifications are not affected. Applies from the next turn.',
      darwin: 'On (the default): Codex and Grok notify you when they finish a turn or need you (a permission '
        + 'prompt or a question), the way Claude Code does, through this box\'s notifications. The push names '
        + 'the CLI and the tool, never the command. Off: they record their state only. Claude Code\'s '
        + 'notifications are not affected. Applies from the next turn.',
    }),
  }),
  Object.freeze({
    key: 'sync.enabled',
    type: 'boolean',
    default: false,
    scope: SCOPE_PRODUCT,
    env: 'TT_SYNC_ENABLED',
    label: 'Sync trusted people across your boxes',
    help: Object.freeze({
      linux: 'Off (the default): this box keeps its own list of trusted and blocked GitHub accounts. On: '
        + 'the list is kept the same on every box of yours that also has it on, box to box over the relay, '
        + 'which stores nothing. A box joins only after you confirm it on a box that is already in, with '
        + '`termtether sync confirm`. Takes effect within a minute.',
      darwin: 'Off (the default): this box keeps its own list of trusted and blocked GitHub accounts. On: '
        + 'the list is kept the same on every box of yours that also has it on, box to box over the relay, '
        + 'which stores nothing. A box joins only after you confirm it on a box that is already in, with '
        + '`termtether sync confirm`. Takes effect within a minute.',
    }),
  }),
  Object.freeze({
    key: 'shell.exitHook',
    type: 'boolean',
    default: false,
    rcProjected: true,
    scope: SCOPE_ACCOUNT,
    env: 'TT_SHELL_EXIT_HOOK',
    label: 'Show failed commands in Workspaces',
    help: Object.freeze({
      linux: 'Off (the default): TermTether does not touch your shell startup files, and a shell window shows '
        + 'no exit code. On: adds one line to your login shell\'s rc (~/.bashrc, ~/.zshrc, or ~/.profile) that '
        + 'loads termtether-shell-hook, so a shell back at its prompt after a failed command shows the exit '
        + 'code in the Workspaces tree. bash and zsh only. Off again removes the line. Applies to new shells.',
      darwin: 'Off (the default): TermTether does not touch your shell startup files. On: adds one line to your '
        + 'login shell\'s rc (~/.zshrc, ~/.bashrc, or ~/.profile) that loads termtether-shell-hook, which shows '
        + 'a failed command\'s exit code in the Workspaces tree. The hook itself is installed on Linux boxes '
        + 'only, so on macOS the line does nothing yet. Off again removes the line.',
    }),
  }),
  Object.freeze({
    key: 'agents.costView',
    type: 'boolean',
    default: false,
    scope: SCOPE_PRODUCT,
    env: 'TT_AGENT_COST_VIEW',
    label: 'Show agent usage per window',
    help: Object.freeze({
      linux: 'Off (the default). On: each window running Claude Code, Codex or Grok shows the tokens its '
        + 'session has used so far, and the dollars where the CLI records them (Grok). Claude\'s count leaves out '
        + 'cache reads, which show on hover. Read from the session files each CLI already writes; your status '
        + 'line and CLI settings are never read or changed.',
      darwin: 'Off (the default). On: each window running Claude Code, Codex or Grok shows the tokens its '
        + 'session has used so far, and the dollars where the CLI records them (Grok). Claude\'s count leaves out '
        + 'cache reads, which show on hover. Read from the session files each CLI already writes; your status '
        + 'line and CLI settings are never read or changed.',
    }),
  }),
]);

const BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));

export const MCP_SETTABLE_KEYS = Object.freeze(['continuum.boot', 'files.deleteWarn']);
export function mcpSettable(key) { return MCP_SETTABLE_KEYS.includes(String(key || '')) && BY_KEY.has(String(key || '')); }

export function settingSpec(key) { return BY_KEY.get(String(key || '')) || null; }

export function settingKeys() { return SETTINGS.map((s) => s.key); }

export function settingPlatform(platform) { return platform === 'darwin' ? 'darwin' : 'linux'; }

export function settingDefault(spec, { platform, ownSocket } = {}) {
  if (!spec) return undefined;
  const off = spec.defaultOff || [];
  if (off.includes('darwin') && settingPlatform(platform) === 'darwin') return false;
  if (off.includes('ownSocket') && ownSocket) return false;
  return spec.default;
}

export function settingHelp(spec, platform) {
  if (!spec || !spec.help) return '';
  return spec.help[settingPlatform(platform)] || spec.help.linux || '';
}

export function coerceValue(spec, raw) {
  if (!spec) return { ok: false, error: 'unknown setting' };
  if (spec.type === 'boolean') {
    if (raw === true || raw === false) return { ok: true, value: raw };
    if (raw === 1 || raw === 0) return { ok: true, value: raw === 1 };
    if (typeof raw === 'string') {
      const s = raw.trim().toLowerCase();
      if (['1', 'on', 'true', 'yes'].includes(s)) return { ok: true, value: true };
      if (['0', 'off', 'false', 'no'].includes(s)) return { ok: true, value: false };
    }
    return { ok: false, error: 'expected a boolean' };
  }
  return { ok: false, error: 'unsupported type' };
}

export function operatorValue(spec, env) {
  const raw = (env || {})[spec.env];
  if (raw == null || raw === '') return undefined;
  const c = coerceValue(spec, raw);
  return c.ok ? c.value : undefined;
}

export function settingsFile(scope, { configDir, sharedDir } = {}) {
  const dir = scope === SCOPE_ACCOUNT ? (sharedDir || configDir) : (configDir || sharedDir);
  return dir ? String(dir).replace(/\/+$/, '') + '/prefs.json' : '';
}

export function readStore(file) {
  try {
    const o = JSON.parse(readFileSync(file, 'utf8'));
    const s = o && typeof o === 'object' ? o[STORE_KEY] : null;
    return (s && typeof s === 'object' && !Array.isArray(s)) ? s : {};
  } catch (e) { return {}; }
}

export function writeStoreValue(file, key, value) {
  if (!file) return { ok: false, error: 'no store' };
  let all = {};
  try { const o = JSON.parse(readFileSync(file, 'utf8')); if (o && typeof o === 'object' && !Array.isArray(o)) all = o; } catch (e) { /* empty */ }
  const ns = (all[STORE_KEY] && typeof all[STORE_KEY] === 'object' && !Array.isArray(all[STORE_KEY])) ? all[STORE_KEY] : {};
  if (value === undefined) delete ns[key]; else ns[key] = value;
  all[STORE_KEY] = ns;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileAtomic(file, JSON.stringify(all));
  } catch (e) { return { ok: false, error: 'could not write' }; }
  return { ok: true };
}

export function effectiveSettings({ stores = {}, env = {}, platform, ownSocket = false } = {}) {
  return SETTINGS.map((spec) => {
    const dflt = settingDefault(spec, { platform, ownSocket });
    const store = stores[spec.scope] || {};
    const op = operatorValue(spec, env);
    const has = Object.prototype.hasOwnProperty.call(store, spec.key);
    const userC = has ? coerceValue(spec, store[spec.key]) : null;
    const user = userC && userC.ok ? userC.value : undefined;

    let value = dflt, source = SOURCE_DEFAULT;
    if (op !== undefined) { value = op; source = SOURCE_OPERATOR; }
    else if (user !== undefined) { value = user; source = SOURCE_USER; }

    return {
      key: spec.key,
      type: spec.type,
      label: spec.label,
      help: settingHelp(spec, platform),
      scope: spec.scope,
      value,
      source,
      env: spec.env,
      default: dflt,
      locked: source === SOURCE_OPERATOR,
      ...(spec.secure ? { secure: spec.secure } : {}),
    };
  });
}

export function tmuxSettingsBody(rows, { platform } = {}) {
  const mac = settingPlatform(platform) === 'darwin';
  return (rows || [])
    .map((r) => [settingSpec(r.key), r])
    .filter(([spec]) => spec && spec.tmuxOption)
    .map(([spec, r]) => `set -g ${spec.tmuxOption} '${r.value && !(mac && spec.key === 'continuum.boot') ? 'on' : 'off'}'`)
    .join('\n');
}


import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { writeFileAtomic } from './http-util.mjs';
import { parseNetdataAddr, storedNetdataAddr } from './netdata-addr.mjs';

export const SOURCE_DEFAULT = 'default';
export const SOURCE_OPERATOR = 'operator';
export const SOURCE_USER = 'user';

export const SCOPE_PRODUCT = 'product';
export const SCOPE_ACCOUNT = 'account';

export const STORE_KEY = 'settings';

const NETDATA_HELP = 'The box-load strip reads a Netdata agent that is already running. Enter ip:port, a port alone '
  + '(on 127.0.0.1, this machine) or an ip alone (port 19999, Netdata\'s own default). IP addresses only, IPv6 in '
  + 'brackets, like [::1]:19999. Any address outside 127.0.0.0/8 or [::1] is another machine: the strip then shows '
  + 'that machine\'s numbers and names its address, and this machine makes plain, unencrypted HTTP requests to it on '
  + 'your network. TermTether never installs or configures Netdata. With none '
  + 'answering, the strip is not shown.';

const UPLOAD_DIR_HELP = 'Where files go when you drop, paste, attach or share them to TermTether, unless you drop them on '
  + 'a folder in Files. A full path, or one that starts with ~/ for your home folder. A folder that is not there yet is '
  + 'created. Files you already uploaded stay where they are.';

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
    key: 'files.uploadDir',
    type: 'folder',
    default: '~/uploads',
    scope: SCOPE_PRODUCT,
    env: 'UPLOAD_DIR',
    label: 'Upload folder',
    help: Object.freeze({ linux: UPLOAD_DIR_HELP, darwin: UPLOAD_DIR_HELP }),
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
      linux: 'On (the default): Codex and Grok notify you when they need you (a permission prompt or a '
        + 'question), the way Claude Code does, through this box\'s notifications, and at a turn end as "Also '
        + 'notify when a turn ends" says. The push names the CLI and the tool, never the command. Off: they record '
        + 'their state only. Claude Code\'s notifications are not affected. Applies from the next turn.',
      darwin: 'On (the default): Codex and Grok notify you when they need you (a permission prompt or a '
        + 'question), the way Claude Code does, through this box\'s notifications, and at a turn end as "Also '
        + 'notify when a turn ends" says. The push names the CLI and the tool, never the command. Off: they record '
        + 'their state only. Claude Code\'s notifications are not affected. Applies from the next turn.',
    }),
  }),
  Object.freeze({
    key: 'notify.turnEndPushes',
    type: 'boolean',
    default: false,
    scope: SCOPE_ACCOUNT,
    env: 'TT_TURN_END_PUSHES',
    label: 'Also notify when a turn ends',
    help: Object.freeze({
      linux: 'Off (the default): Claude Code, Codex and Grok notify you on purpose, with TermTether\'s '
        + 'notify_user tool, when long work finished or failed, or they need a decision. A permission request, '
        + 'a question and a usage limit are still pushed by TermTether. An agent that is not connected to '
        + 'TermTether\'s tools still gets a push at each turn end, so it never goes silent. On: every turn end '
        + 'is pushed too, as before. Applies from the next turn.',
      darwin: 'Off (the default): Claude Code, Codex and Grok notify you on purpose, with TermTether\'s '
        + 'notify_user tool, when long work finished or failed, or they need a decision. A permission request, '
        + 'a question and a usage limit are still pushed by TermTether. An agent that is not connected to '
        + 'TermTether\'s tools still gets a push at each turn end, so it never goes silent. On: every turn end '
        + 'is pushed too, as before. Applies from the next turn.',
    }),
  }),
  Object.freeze({
    key: 'sync.enabled',
    type: 'boolean',
    default: false,
    scope: SCOPE_PRODUCT,
    env: 'TT_SYNC_ENABLED',
    label: 'Box sync',
    help: Object.freeze({
      linux: 'Off (the default): this box does not sync with your other boxes. On: this box links to every box '
        + 'of yours that also has box sync on, box to box over the relay, which stores nothing. It carries only '
        + 'the items you turn on under it, each off until you do. A box takes part once it has been approved in '
        + 'Social, on any of your boxes that already have Social on. Takes effect within a minute.',
      darwin: 'Off (the default): this box does not sync with your other boxes. On: this box links to every box '
        + 'of yours that also has box sync on, box to box over the relay, which stores nothing. It carries only '
        + 'the items you turn on under it, each off until you do. A box takes part once it has been approved in '
        + 'Social, on any of your boxes that already have Social on. Takes effect within a minute.',
    }),
  }),
  Object.freeze({
    key: 'sync.people',
    type: 'boolean',
    default: false,
    scope: SCOPE_PRODUCT,
    label: 'Box sync: trusted people',
    help: Object.freeze({
      linux: 'Off (the default): the people you trust and block on this box stay on this box. Trusts and '
        + 'untrusts made on your other boxes don\'t reach this one. On, while box sync is on: the people you '
        + 'trust and block are kept the same on this box and your other boxes that have this on. '
        + 'Takes effect within a minute.',
      darwin: 'Off (the default): the people you trust and block on this box stay on this box. Trusts and '
        + 'untrusts made on your other boxes don\'t reach this one. On, while box sync is on: the people you '
        + 'trust and block are kept the same on this box and your other boxes that have this on. '
        + 'Takes effect within a minute.',
    }),
  }),
  Object.freeze({
    key: 'sync.forwards',
    type: 'boolean',
    default: false,
    scope: SCOPE_PRODUCT,
    label: 'Box sync: HTTP forwarding rules',
    help: Object.freeze({
      linux: 'Off (the default): HTTP forwarding rules stay on the box where you add them. Rules added on your '
        + 'other boxes don\'t reach this one. On, while box sync is on: the forwarding rules on this box and on '
        + 'your other boxes that have this on are kept the same. Each box forwards its own port, or reaches the '
        + 'host itself, and makes its own links. Links, shared links and trusted certificates are never synced. '
        + 'You get a notice when a rule arrives. Only boxes on this version or later. Takes effect within a minute.',
      darwin: 'Off (the default): HTTP forwarding rules stay on the box where you add them. Rules added on your '
        + 'other boxes don\'t reach this one. On, while box sync is on: the forwarding rules on this box and on '
        + 'your other boxes that have this on are kept the same. Each box forwards its own port, or reaches the '
        + 'host itself, and makes its own links. Links, shared links and trusted certificates are never synced. '
        + 'You get a notice when a rule arrives. Only boxes on this version or later. Takes effect within a minute.',
    }),
  }),
  Object.freeze({
    key: 'chat.enabled',
    type: 'boolean',
    default: false,
    scope: SCOPE_PRODUCT,
    label: 'Chat with people you trust',
    help: Object.freeze({
      linux: 'Off (the default): this box does not dial, wait for or answer chat. On: while a browser of yours '
        + 'is open on this box, people you trust who also have Chat on can see you online and message you, '
        + 'live only. Needs Social on. Takes effect at once.',
      darwin: 'Off (the default): this box does not dial, wait for or answer chat. On: while a browser of yours '
        + 'is open on this box, people you trust who also have Chat on can see you online and message you, '
        + 'live only. Needs Social on. Takes effect at once.',
    }),
  }),
  Object.freeze({
    key: 'collab.enabled',
    type: 'boolean',
    default: false,
    scope: SCOPE_PRODUCT,
    label: 'Collaboration',
    help: Object.freeze({
      linux: 'Off (the default): this box does not open or join collaboration channels. On: you and your '
        + 'agents can open channels with people you trust who also have Collaboration on. Needs Social on. '
        + 'Takes effect at once.',
      darwin: 'Off (the default): this box does not open or join collaboration channels. On: you and your '
        + 'agents can open channels with people you trust who also have Collaboration on. Needs Social on. '
        + 'Takes effect at once.',
    }),
  }),
  Object.freeze({
    key: 'chat.shareAway',
    type: 'boolean',
    default: true,
    scope: SCOPE_PRODUCT,
    env: 'TT_CHAT_SHARE_AWAY',
    label: 'Share away status',
    help: Object.freeze({
      linux: 'On (the default): people you chat with see "away" when your browser has been idle for 10 minutes '
        + 'or is hidden. Off: they see you as active while a browser of yours is open.',
      darwin: 'On (the default): people you chat with see "away" when your browser has been idle for 10 minutes '
        + 'or is hidden. Off: they see you as active while a browser of yours is open.',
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
        + 'code in the Workspaces tree. bash and zsh only. In bash it also marks each prompt and command, invisibly, so '
        + 'the Agents view on a dev box can list what ran in that pane (read only, kept in memory while you look). '
        + 'Off again removes the line. Applies to new shells.',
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
  Object.freeze({
    key: 'metrics.netdataPort',
    type: 'netdataAddr',
    default: 19999,
    scope: SCOPE_PRODUCT,
    env: 'TT_NETDATA_PORT',
    label: 'Netdata address',
    help: Object.freeze({
      linux: NETDATA_HELP,
      darwin: NETDATA_HELP,
    }),
  }),
]);

const BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));

const PART_SETTINGS = [];
const PART_KEY_RE = /^[a-z][A-Za-z0-9]{0,31}(?:\.[a-z][A-Za-z0-9]{0,31}){1,3}$/;
const PART_ENV_RE = /^TT_[A-Z0-9_]{1,60}$/;

export function checkPartSetting(d) {
  const key = String((d && d.key) || '');
  if (!PART_KEY_RE.test(key)) throw new TypeError(`declarePartSetting: bad key ${key}`);
  if (BY_KEY.has(key)) throw new Error(`declarePartSetting: ${key} is already declared`);
  const label = String((d && d.label) || '').trim();
  if (!label || label.length > 80) throw new TypeError(`declarePartSetting(${key}): a label of 1 to 80 characters`);
  const env = d && d.env;
  if (env !== undefined && !(typeof env === 'string' && PART_ENV_RE.test(env))) throw new TypeError(`declarePartSetting(${key}): bad env`);
  return { key, label, env };
}
export function declarePartSetting(part, d) {
  const { key, label, env } = checkPartSetting(d);
  const help = String((d && d.help) || '').trim().slice(0, 600);
  const spec = Object.freeze({
    key, type: 'boolean', default: false, scope: SCOPE_PRODUCT, env: env || undefined, label, part: String(part),
    help: Object.freeze({ linux: help, darwin: help }),
  });
  BY_KEY.set(key, spec);
  PART_SETTINGS.push(spec);
  return spec;
}

function allSettings() { return PART_SETTINGS.length ? [...SETTINGS, ...PART_SETTINGS] : SETTINGS; }

export const MCP_SETTABLE_KEYS = Object.freeze(['continuum.boot', 'files.deleteWarn']);
export function mcpSettable(key) { return MCP_SETTABLE_KEYS.includes(String(key || '')) && BY_KEY.has(String(key || '')); }

export function settingSpec(key) { return BY_KEY.get(String(key || '')) || null; }

export function settingKeys() { return allSettings().map((s) => s.key); }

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
  if (spec.type === 'netdataAddr') {
    const a = parseNetdataAddr(raw);
    if (a) return { ok: true, value: storedNetdataAddr(a) };
    return { ok: false, error: 'expected ip:port, a port (1-65535) or an ip, like 10.0.0.5:19999 or [::1]:19999' };
  }
  if (spec.type === 'folder') {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (!/^(\/|~(\/|$))/.test(s) || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(s) || s.length > 1024) return { ok: false, error: 'Enter a full path, like /srv/uploads or ~/uploads.' };
    if (s.includes('"')) return { ok: false, error: 'The folder\'s name can\'t have a double quote.' };
    return { ok: true, value: s.length > 1 ? s.replace(/\/+$/, '') || '/' : s };
  }
  return { ok: false, error: 'unsupported type' };
}

export function operatorValue(spec, env) {
  const raw = (env || {})[spec.env];
  if (raw == null || raw === '') return undefined;
  if (spec.type === 'folder') return String(raw);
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
  return allSettings().map((spec) => {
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
      ...(spec.part ? { part: spec.part } : {}),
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

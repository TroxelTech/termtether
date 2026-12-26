import { readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { uptime } from 'node:os';
import { CONFIG_DIR, HOME, SHARED_TERM_DIR, TMUX_SOCKET } from './config.mjs';
import { tmuxRun } from './tmux.mjs';
import { JSON_HEADERS, readJsonBody } from './http-util.mjs';
import { SEC_HEADERS } from './bundle.mjs';
import { tmuxConfPath, confPlatform, applySettingsBlock } from './tmux-conf.mjs';
import { refreshSharedConf } from './tmux-shared-conf.mjs';
import {
  SCOPE_ACCOUNT, SCOPE_PRODUCT, settingSpec, coerceValue,
  settingsFile, readStore, writeStoreValue, effectiveSettings, tmuxSettingsBody, mcpSettable,
} from './settings.mjs';
import { UPLOAD_DIR_KEY, checkUploadDir } from './upload-dir.mjs';
import { registerRoutes } from './route-registry.mjs';
import { shellHookOn, setShellHook } from './shell-hook-rc.mjs';
import { socialOn } from './social-store.mjs';
import { CHAT_KEYS, CHAT_ENABLED_KEY, chatSwitchChanged } from './chat-switch.mjs';
import { COLLAB_ENABLED_KEY } from './collab-switch.mjs';
import { ROLE_OWNER } from './share-role-gate.mjs';

const SOCIAL_GATED = ['sync.enabled', 'sync.people', 'sync.forwards', CHAT_ENABLED_KEY, COLLAB_ENABLED_KEY];
function socialBlocksSync(key, value) {
  return SOCIAL_GATED.includes(key) && value === true && !socialOn(CONFIG_DIR);
}
function afterWrite(key) {
  if (CHAT_KEYS.includes(key)) chatSwitchChanged();
}

const settingsDirs = { configDir: CONFIG_DIR, sharedDir: SHARED_TERM_DIR };
const settingsStores = () => ({
  [SCOPE_PRODUCT]: readStore(settingsFile(SCOPE_PRODUCT, settingsDirs)),
  [SCOPE_ACCOUNT]: readStore(settingsFile(SCOPE_ACCOUNT, settingsDirs)),
});
function rcRow(r, stores) {
  const spec = settingSpec(r.key);
  if (!spec || !spec.rcProjected || r.locked) return r;
  const value = shellHookOn({ home: HOME });
  const chose = Object.prototype.hasOwnProperty.call(stores[spec.scope] || {}, spec.key);
  return { ...r, value, source: (chose || value !== r.default) ? 'user' : 'default' };
}
export const settingsRows = () => {
  const stores = settingsStores();
  return effectiveSettings({ stores, env: process.env, platform: process.platform, ownSocket: TMUX_SOCKET.mode === 'own' })
    .map((r) => rcRow(r, stores)).map(folderRow);
};
function folderRow(r) {
  if (r.key !== UPLOAD_DIR_KEY) return r;
  const c = checkUploadDir(r.value);
  return c.ok ? r : { ...r, problem: c.error };
}
function folderBad(spec, value) {
  if (spec.key !== UPLOAD_DIR_KEY) return '';
  const c = checkUploadDir(value, { make: true });
  return c.ok ? '' : c.error;
}
function projectRc(spec, value) {
  const w = setShellHook(!!value, { home: HOME });
  return w.ok ? '' : 'saved, but ' + w.error;
}
export function syncLockedRcSettings(rows) {
  for (const r of rows || []) { const spec = settingSpec(r.key); if (spec && spec.rcProjected && r.locked) projectRc(spec, r.value); }
}

export function syncTmuxSettings(rows) {
  const file = tmuxConfPath(HOME);
  if (!file) return false;
  let cur = ''; try { cur = readFileSync(file, 'utf8'); } catch (e) { cur = ''; }
  const next = applySettingsBlock(cur, tmuxSettingsBody(rows, { platform: process.platform }));
  try { refreshSharedConf({ platform: confPlatform(process.platform), home: HOME, conf: next }); } catch (e) { /* empty */ }
  if (next === cur) return true;
  try {
    writeFileSync(file, next);
    try { chmodSync(file, 0o644); } catch (e) {}
  } catch (e) { return false; }
  const live = continuumBootLiveArgs(rows, { home: HOME, platform: process.platform });
  if (live) tmuxRun(live, () => {});
  return true;
}

export const CONTINUUM_BOOT_SCRIPT = 'tmux-continuum/scripts/handle_tmux_automatic_start.sh';
export function continuumScript(home, { env = process.env, exists = existsSync } = {}) {
  const h = String(home || '').replace(/\/+$/, '');
  if (!h) return '';
  const xdg = String((env && env.XDG_CONFIG_HOME) || `${h}/.config`).replace(/\/+$/, '');
  for (const dir of [`${h}/.tmux/plugins`, `${xdg}/tmux/plugins`]) {
    const p = `${dir}/${CONTINUUM_BOOT_SCRIPT}`;
    try { if (exists(p)) return p; } catch (e) { /* empty */ }
  }
  return '';
}
export function continuumBootLiveArgs(rows, { home, platform, env, exists } = {}) {
  if (platform !== 'linux') return null;
  const r = (rows || []).find((x) => x && x.key === 'continuum.boot');
  if (!r) return null;
  const script = continuumScript(home, { env, exists });
  if (!script || /['#]/.test(script)) return null;
  return ['set-option', '-g', '@continuum-boot', r.value ? 'on' : 'off', ';',
    'run-shell', '-b', `'${script}' >/dev/null 2>&1 || true`];
}

export const MAC_BOOT_WINDOW_SEC = 10 * 60;
export function macBootRestorePlan(rows, { platform, uptimeSec, home, env = {}, socket = '', exists = existsSync } = {}) {
  if (platform !== 'darwin') return null;
  const r = (rows || []).find((x) => x && x.key === 'continuum.boot');
  if (!r || r.value !== true) return null;
  if (!(Number.isFinite(uptimeSec) && uptimeSec >= 0 && uptimeSec <= MAC_BOOT_WINDOW_SEC)) return null;
  const h = String(home || '').replace(/\/+$/, '');
  if (!h) return null;
  const cmd = `${h}/.local/bin/tt-attach`;
  try { if (!exists(cmd)) return null; } catch (e) { return null; }
  const childEnv = {
    HOME: h,
    TERM: 'xterm-256color',
    LANG: env.LANG || 'en_US.UTF-8',
    PATH: env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin',
    TT_ATTACH_MODE: 'boot',
  };
  if (env.TT_TMUX) childEnv.TT_TMUX = env.TT_TMUX;
  const args = socket ? [`sock:${socket}`] : [];
  return { cmd, args, env: childEnv };
}
export function startMacBootRestore(rows) {
  const plan = macBootRestorePlan(rows, {
    platform: process.platform, uptimeSec: uptime(), home: HOME, env: process.env,
    socket: TMUX_SOCKET.mode === 'own' ? TMUX_SOCKET.socket : '',
  });
  if (!plan) return false;
  try {
    const child = spawn(plan.cmd, plan.args, { cwd: HOME, env: plan.env, detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch (e) { return false; }
  return true;
}

export function writeSetting(key, raw) {
  const spec = settingSpec(key);
  if (!spec) return { ok: false, error: 'unknown setting' };
  if (socialBlocksSync(spec.key, raw === true || raw === 'true' || raw === 1)) return { ok: false, error: 'social-off' };
  const before = settingsRows().find((r) => r.key === spec.key);
  if (before && before.locked) return { ok: false, error: `set by the operator (${spec.env})` };
  const c = coerceValue(spec, raw);
  if (!c.ok) return { ok: false, error: c.error };
  const bad = folderBad(spec, c.value);
  if (bad) return { ok: false, error: bad };
  const w = writeStoreValue(settingsFile(spec.scope, settingsDirs), spec.key, c.value);
  if (!w.ok) return w;
  afterWrite(spec.key);
  if (spec.rcProjected) { const e = projectRc(spec, c.value); if (e) return { ok: true, error: e }; }
  if (spec.tmuxOption && !syncTmuxSettings(settingsRows())) return { ok: true, error: 'saved, but ~/.tmux.conf could not be written' };
  return { ok: true };
}

export function serveSettings(req, res) {
  const j = (status, o) => { try { res.writeHead(status, { ...SEC_HEADERS, ...JSON_HEADERS }); res.end(JSON.stringify(o)); } catch (e) {} };
  const platform = confPlatform(process.platform);
  if (req.method === 'GET') return j(200, { ok: true, platform, settings: settingsRows() });
  if (req.method !== 'POST') return j(405, { ok: false, error: 'POST required' });
  return readJsonBody(req, res, (m) => {
    const spec = settingSpec(m && m.key);
    if (!spec) return j(400, { ok: false, error: 'unknown setting' });
    if (req._ttMcp === true && (!mcpSettable(spec.key) || (m && m.reset) || !Object.prototype.hasOwnProperty.call(m, 'value'))) {
      return j(403, { ok: false, error: 'this setting cannot be changed through the box MCP' });
    }
    if (spec.part && req._ttRole !== ROLE_OWNER) {
      return j(403, { ok: false, code: 'owner-only', error: 'only the box owner can change this setting' });
    }
    const before = settingsRows().find((r) => r.key === spec.key);
    if (before && before.locked) {
      return j(409, { ok: false, locked: true, settings: settingsRows(), platform,
        error: `set by the operator (${spec.env}) — change it in site.env` });
    }
    let value;
    if (!(m && m.reset)) {
      const c = coerceValue(spec, m && m.value);
      if (!c.ok) return j(400, { ok: false, error: c.error });
      const bad = folderBad(spec, c.value);
      if (bad) return j(400, { ok: false, error: bad });
      value = c.value;
    }
    if (socialBlocksSync(spec.key, (m && m.reset) ? spec.default : value)) return j(403, { ok: false, error: 'social-off' });
    const w = writeStoreValue(settingsFile(spec.scope, settingsDirs), spec.key, (m && m.reset) ? undefined : value);
    if (!w.ok) return j(500, { ok: false, error: w.error });
    afterWrite(spec.key);
    const rcErr = spec.rcProjected ? projectRc(spec, (m && m.reset) ? false : value) : '';
    const settings = settingsRows();
    const tmuxOk = spec.tmuxOption ? syncTmuxSettings(settings) : true;
    return j(200, { ok: true, platform, settings, error: rcErr || (tmuxOk ? undefined : 'saved, but ~/.tmux.conf could not be written') });
  });
}

registerRoutes('settings-api.mjs', [
  { path: '/__termtether/settings', handler: serveSettings },
]);

import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { parse as parseRelayEnv } from './relayenv.mjs';
import { resolveTmuxSocket, SOCKET_ENV_KEY, SOCKET_NAME_RE } from './tmux-socket.mjs';
import { layeredCfg, loadSiteEnv, siteEnvCandidates } from './siteenv.mjs';
import { resolveTtydUpstream, legacyTtydPort } from './ttyd-upstream.mjs';

const _readFile = (p) => readFileSync(p, 'utf8');
const _siteAt = (configDir) => loadSiteEnv(siteEnvCandidates({ explicit: process.env.TT_SITE_ENV, configDir }), _readFile);
const _homeFrom = (site) => process.env.TT_HOME || site.TT_HOME || process.env.HOME || homedir();
const _cfgDirFrom = (site, home) => process.env.TT_CONFIG_DIR || site.TT_CONFIG_DIR || `${home}/.config/termtether`;

let _site = _siteAt(_cfgDirFrom(Object.create(null), _homeFrom(Object.create(null))));
{
  const settled = _cfgDirFrom(_site.env, _homeFrom(_site.env));
  const again = _siteAt(settled);
  if (again.path !== _site.path) _site = again;
}
export const SITE = Object.freeze({ ...(_site.env) });
export const siteEnvPath = () => _site.path;
if (_site.skipped.length) {
  console.error(`[termtether] ${_site.path}: ignoring unparseable line(s) ${_site.skipped.join(', ')}`
    + ' — expected KEY=value. Those settings are NOT applied.');
}

export const HOME = _homeFrom(SITE);
export const CONFIG_DIR = _cfgDirFrom(SITE, HOME);
export const SHARED_TERM_DIR = `${HOME}/.config/termtether`;
export const CLAUDE_BIN = process.env.TT_CLAUDE_BIN || `${HOME}/.local/bin/claude`;
export const FIX_PATH = `${HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin`;

export const LISTEN = Number(process.env.LISTEN_PORT || 4020);
export const ttydUpstream = () => resolveTtydUpstream({ env: process.env, home: HOME });
export const TTYD_LEGACY_PORT = legacyTtydPort(process.env);

export const RTC_ON = !/^(0|false|off|no)$/i.test(String(process.env.TT_RTC || '').trim());

export const firstPath = (paths) => paths.find((p) => { try { return existsSync(p); } catch (e) { return false; } }) || '';

export function findRelayEnv() {
  const cands = [process.env.TT_RELAY_ENV, `${HOME}/.config/termtether/relay.env`, '/etc/termtether/relay.env'].filter(Boolean);
  for (const p of cands) { try { return { path: p, text: readFileSync(p, 'utf8') }; } catch { /* empty */ } }
  return { path: null, text: '' };
}

const _relay = findRelayEnv();
let RELAY = {};
try { RELAY = parseRelayEnv(_relay.text); } catch (e) {
  const cli = String(CONFIG_DIR).split('/').filter(Boolean).pop() || 'termtether';
  console.error(`[termtether] !!! refusing to start: ${_relay.path} — ${e.message}. Fix the file by hand (a duplicate key also blocks \`${cli} login\`, so it cannot repair this) and restart.`);
  process.exit(1);
}

export const relayEnvPath = () => _relay.path;

for (const [k, v] of Object.entries(SITE)) {
  if (process.env[k] != null && process.env[k] !== '') continue;
  process.env[k] = v;
}

export const cfg = (k, d) => layeredCfg(k, { env: process.env, site: SITE, relay: RELAY, fallback: d });

export function cfgSource(k) {
  const e = process.env[k];
  const s = SITE[k];
  const r = RELAY[k];
  const has = (v) => v != null && v !== '';
  const shadowed = has(s) && has(r) && s !== r;
  if (has(e) && e !== s && e !== r) return { source: 'process', shadowed };
  if (has(s)) return { source: 'site.env', shadowed };
  if (has(r)) return { source: 'relay.env', shadowed };
  if (has(e)) return { source: 'process', shadowed };
  return { source: 'default', shadowed: false };
}

export const RELAY_BASE = String(cfg('RELAY_BASE_DOMAIN', 'termtether.io')).trim();

export const TMUX_SOCKET = resolveTmuxSocket({ socket: cfg(SOCKET_ENV_KEY, ''), home: HOME });
if (TMUX_SOCKET.invalid) {
  console.error(`[termtether] ${SOCKET_ENV_KEY}=${TMUX_SOCKET.invalid} is not a usable tmux socket name `
    + `(expected ${SOCKET_NAME_RE}, and not "default"/"."/".."). `
    + `Falling back to the SHARED tmux server — this handle is NOT separated.`);
}

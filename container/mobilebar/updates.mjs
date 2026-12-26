import { existsSync } from 'node:fs';
import { CONFIG_DIR, HOME, RELAY_BASE, cfg } from './config.mjs';
import { JSON_HEADERS } from './http-util.mjs';
import { tmuxRun, updateTmuxRunner } from './tmux.mjs';
import { tmuxLiteral } from './pane-target.mjs';
import { autoUpdateEnabled, setAutoUpdateEnabled, updateSessionName, updateSocketName, startUpdateSession } from './autoupdate.mjs';
import { updateJobCommand, autoUpdateCommand } from './update-command.mjs';
import { startJob } from './sys-jobs.mjs';
import { SYS_TMUX } from './sys-job-route.mjs';
import * as relman from './relman.mjs';
import { registerRoutes } from './route-registry.mjs';

export const TT_CLI = process.env.TT_CLI || `${HOME}/.local/bin/termtether`;
export const UPDATE_SESSION = updateSessionName(TT_CLI);
export const UPDATE_TMUX = updateTmuxRunner(updateSocketName(TT_CLI));

export const SIGNED_IN = !!(String(cfg('TT_HANDLE', '')).trim() && String(cfg('TT_CONNECTOR_CRED', '')));
export const autoUpdateOn = () => autoUpdateEnabled(CONFIG_DIR, { signedIn: SIGNED_IN });

let autoUpdateCheck = () => Promise.resolve();

export function bindAutoUpdate(check) {
  autoUpdateCheck = check;
}

export function serveServerUpdate(req, res) {
  if (!existsSync(TT_CLI)) { res.writeHead(503, { ...JSON_HEADERS }); return res.end(JSON.stringify({ ok: false, error: 'cli-missing' })); }
  const command = updateJobCommand(TT_CLI, { RELAY_BASE_DOMAIN: RELAY_BASE, TT_CONFIG_DIR: CONFIG_DIR, TT_RELAY_ENV: process.env.TT_RELAY_ENV, TT_INSTALL_ROOT: process.env.TT_INSTALL_ROOT });
  startJob('update', command, { tmux: tmuxRun, tmuxPrivate: SYS_TMUX, configDir: CONFIG_DIR, cwd: tmuxLiteral(HOME) }, (r) => {
    if (!r.ok) console.error('[termtether/server-update] could not start the update job: ' + r.error);
    try {
      res.writeHead(r.ok ? 202 : (r.error === 'no-server' ? 503 : 500), { ...JSON_HEADERS });
      res.end(JSON.stringify(r.ok ? { ok: true, job: 'update', ...(r.already ? { already: true } : {}), ...(r.where ? { where: r.where } : {}) } : { ok: false, error: r.error }));
    } catch (e) { /* empty */ }
  });
}

export function runServerUpdateBackground(minVersion, onStarted = () => {}) {
  if (!existsSync(TT_CLI)) {
    try { console.error(`[termtether] auto-update could NOT start: ${TT_CLI} does not exist (set TT_CLI) — nothing was installed`); } catch (e) {}
    return onStarted({ started: false, reason: 'no-cli' });
  }
  const floor = relman.parseVersion(minVersion) ? String(minVersion).trim() : '';
  const wrapper = autoUpdateCommand({ cli: TT_CLI, floor,
    env: { RELAY_BASE_DOMAIN: RELAY_BASE, TT_CONFIG_DIR: CONFIG_DIR, TT_RELAY_ENV: process.env.TT_RELAY_ENV, TT_INSTALL_ROOT: process.env.TT_INSTALL_ROOT } });
  startUpdateSession({ tmux: tmuxRun, tmuxPrivate: UPDATE_TMUX, session: UPDATE_SESSION, cwd: tmuxLiteral(HOME), command: wrapper }, onStarted);
}

export function serveAutoUpdate(req, res) {
  const j = (o) => { try { res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify(o)); } catch (e) {} };
  if (req.method === 'POST') {
    const q = new URL(req.url, 'http://x').searchParams.get('on');
    const on = q != null ? (q === '1' || q === 'true') : !autoUpdateOn();
    setAutoUpdateEnabled(CONFIG_DIR, on);
    if (on) autoUpdateCheck('toggle').catch(() => {});
    return j({ on: autoUpdateOn() });
  }
  j({ on: autoUpdateOn() });
}

registerRoutes('updates.mjs', [
  { path: '/__termtether/server-update', handler: serveServerUpdate },
  { path: '/__termtether/autoupdate', handler: serveAutoUpdate },
]);

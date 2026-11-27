import { existsSync } from 'node:fs';
import { CONFIG_DIR, HOME, RELAY_BASE } from './config.mjs';
import { JSON_HEADERS } from './http-util.mjs';
import { resolveWorkspace } from './windows-api.mjs';
import { clientTty, tmuxRun, updateTmuxRunner } from './tmux.mjs';
import { tmuxLiteral } from './pane-target.mjs';
import { sessionDest } from './workspace.mjs';
import { callerOwner } from './client-owner.mjs';
import { autoUpdateEnabled, setAutoUpdateEnabled, updateSessionName, updateSocketName, startUpdateSession } from './autoupdate.mjs';
import { updateWindowCommand, autoUpdateCommand } from './update-command.mjs';
import * as relman from './relman.mjs';
import { registerRoutes } from './route-registry.mjs';

export const TT_CLI = process.env.TT_CLI || `${HOME}/.local/bin/termtether`;
export const UPDATE_SESSION = updateSessionName(TT_CLI);
export const UPDATE_TMUX = updateTmuxRunner(updateSocketName(TT_CLI));

let autoUpdateCheck = () => Promise.resolve();

export function bindAutoUpdate(check) {
  autoUpdateCheck = check;
}

export function serveServerUpdate(req, res) {
  if (!existsSync(TT_CLI)) { res.writeHead(503, { ...JSON_HEADERS }); return res.end(JSON.stringify({ ok: false, error: 'cli-missing' })); }
  const u = new URL(req.url, 'http://x');
  const sName = (u.searchParams.get('s') || '').trim();
  const wrapper = updateWindowCommand(TT_CLI, { RELAY_BASE_DOMAIN: RELAY_BASE, TT_CONFIG_DIR: CONFIG_DIR, TT_RELAY_ENV: process.env.TT_RELAY_ENV, TT_INSTALL_ROOT: process.env.TT_INSTALL_ROOT });
  const reply = (ok, err) => { try { res.writeHead(ok ? 202 : 500, { ...JSON_HEADERS }); res.end(JSON.stringify(ok ? { ok: true, window: true } : { ok: false, error: err || 'tmux' })); } catch (e) {} };
  const spawnWin = (sess) => resolveWorkspace(sess, (target) => {
    const args = ['new-window', '-c', tmuxLiteral(HOME)];
    if (target) args.push('-t', sessionDest(target));
    args.push('-n', 'update', 'bash', '-lc', wrapper);
    tmuxRun(args, (e) => { if (e) console.error('[termtether/server-update] tmux new-window failed: ' + String(e.message || e).slice(0, 200)); reply(!e); });
  });
  const tty = clientTty(u.searchParams.get('cid') || '', callerOwner(req));
  if (tty) return tmuxRun(['display-message', '-c', tty, '-p', '#{session_name}'], (e, out) => spawnWin(((out || '').trim()) || sName));
  return spawnWin(sName);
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
    const on = q != null ? (q === '1' || q === 'true') : !autoUpdateEnabled(CONFIG_DIR);
    setAutoUpdateEnabled(CONFIG_DIR, on);
    if (on) autoUpdateCheck('toggle').catch(() => {});
    return j({ on: autoUpdateEnabled(CONFIG_DIR) });
  }
  j({ on: autoUpdateEnabled(CONFIG_DIR) });
}

registerRoutes('updates.mjs', [
  { path: '/__termtether/server-update', handler: serveServerUpdate },
  { path: '/__termtether/autoupdate', handler: serveAutoUpdate },
]);

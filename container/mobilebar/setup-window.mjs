import { existsSync } from 'node:fs';
import { CONFIG_DIR, HOME, RELAY_BASE } from './config.mjs';
import { JSON_HEADERS, readJsonBody } from './http-util.mjs';
import { resolveWorkspace } from './windows-api.mjs';
import { clientTty, tmuxRun } from './tmux.mjs';
import { tmuxLiteral } from './pane-target.mjs';
import { sessionDest } from './workspace.mjs';
import { callerOwner } from './client-owner.mjs';
import { TT_CLI } from './updates.mjs';
import { SETUP_FLOWS, isSetupFlow, setupWindowCommand } from './setup-flows.mjs';
import { registerRoutes } from './route-registry.mjs';

export const SETUP_OPTION = '@tt_setup';
const WIN_ID = /^@\d+$/;

export function openSetupWindows(out) {
  const open = {};
  for (const line of String(out || '').split('\n')) {
    const [id, flow] = line.trim().split(/\s+/);
    if (WIN_ID.test(id || '') && isSetupFlow(flow) && !open[flow]) open[flow] = id;
  }
  return open;
}

function listOpen(cb) {
  tmuxRun(['list-windows', '-a', '-F', '#{window_id} #{' + SETUP_OPTION + '}'], (e, out) => cb(e ? {} : openSetupWindows(out)));
}

const busy = new Set();

export function serveSetupWindow(req, res) {
  const reply = (status, o) => { try { res.writeHead(status, { ...JSON_HEADERS }); res.end(JSON.stringify(o)); } catch (e) {} };
  readJsonBody(req, (body) => {
    const flow = body && body.flow;
    if (!isSetupFlow(flow)) return reply(400, { ok: false, error: 'unknown-flow' });
    if (!existsSync(TT_CLI)) return reply(503, { ok: false, error: 'cli-missing' });
    if (busy.has(flow)) return reply(409, { ok: false, error: 'opening' });
    busy.add(flow);
    const done = (status, o) => { busy.delete(flow); reply(status, o); };
    const u = new URL(req.url, 'http://x');
    const tty = clientTty(u.searchParams.get('cid') || '', callerOwner(req));
    listOpen((open) => {
      const have = open[flow];
      if (have) {
        const args = tty ? ['switch-client', '-c', tty, '-t', have] : ['select-window', '-t', have];
        return tmuxRun(args, (e) => done(e ? 500 : 200, e ? { ok: false, error: 'tmux' } : { ok: true, focused: true }));
      }
      const spawn = (dest, back) => {
        const cmd = setupWindowCommand({
          cli: TT_CLI, flow, back,
          env: { RELAY_BASE_DOMAIN: RELAY_BASE, TT_CONFIG_DIR: CONFIG_DIR, TT_RELAY_ENV: process.env.TT_RELAY_ENV, TT_INSTALL_ROOT: process.env.TT_INSTALL_ROOT },
        });
        const args = ['new-window', '-P', '-F', '#{window_id}', '-c', tmuxLiteral(HOME)];
        if (dest) args.push('-t', dest);
        args.push('-n', SETUP_FLOWS[flow].window, 'bash', '-lc', cmd);
        tmuxRun(args, (e, out) => {
          const id = String(out || '').trim();
          if (e || !WIN_ID.test(id)) {
            console.error('[termtether/setup-window] tmux new-window failed: ' + String((e && e.message) || e || 'no id').slice(0, 200));
            return done(500, { ok: false, error: 'tmux' });
          }
          tmuxRun(['set-option', '-w', '-t', id, SETUP_OPTION, flow], () => done(202, { ok: true, window: true, title: SETUP_FLOWS[flow].title }));
        });
      };
      if (tty) {
        return tmuxRun(['display-message', '-c', tty, '-p', '#{session_name}\t#{window_id}'], (e, out) => {
          const [sess, back] = String(out || '').trim().split('\t');
          if (sess) return spawn(sessionDest(sess), back || '');
          resolveWorkspace(u.searchParams.get('s') || '', (t) => spawn(t ? sessionDest(t) : '', ''));
        });
      }
      resolveWorkspace((u.searchParams.get('s') || '').trim(), (t) => {
        if (!t) return spawn('', '');
        tmuxRun(['display-message', '-p', '-t', sessionDest(t), '#{window_id}'], (e, out) => spawn(sessionDest(t), e ? '' : String(out || '').trim()));
      });
    });
  });
}

export function serveSetupWindowStatus(req, res) {
  listOpen((open) => {
    const o = {};
    for (const f of Object.keys(SETUP_FLOWS)) o[f] = !!open[f];
    try { res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify({ ok: true, open: o })); } catch (e) {}
  });
}

registerRoutes('setup-window.mjs', [
  { path: '/__termtether/setup-window', handler: serveSetupWindow },
  { path: '/__termtether/setup-window/status', handler: serveSetupWindowStatus },
]);

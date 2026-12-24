import { CONFIG_DIR } from './config.mjs';
import { JSON_HEADERS } from './http-util.mjs';
import { clientTty, tmuxRun, updateTmuxRunner } from './tmux.mjs';
import { callerOwner } from './client-owner.mjs';
import { isJob, readJob, dismissJob } from './sys-jobs.mjs';
import { SYS_SOCKET, SYS_ATTACH } from './sys-session.mjs';
import { registerRoutes } from './route-registry.mjs';

export const SYS_TMUX = updateTmuxRunner(SYS_SOCKET);

const sysJobDeps = () => ({ tmux: tmuxRun, tmuxPrivate: SYS_TMUX, configDir: CONFIG_DIR, clientTty });

export function serveSysJob(req, res, d = sysJobDeps()) {
  const reply = (status, o) => { try { res.writeHead(status, { ...JSON_HEADERS }); res.end(JSON.stringify(o)); } catch (e) { /* empty */ } };
  const u = new URL(req.url, 'http://x');
  const job = u.searchParams.get('job') || '';
  if (!isJob(job)) return reply(400, { ok: false, error: 'unknown-job' });
  if (req.method !== 'POST') return readJob(job, d, (st) => reply(200, { ok: true, job, ...st }));
  const op = u.searchParams.get('op') || '';
  if (op === 'dismiss') return dismissJob(job, d, (r) => reply(r.ok ? 200 : 409, r));
  if (op !== 'open') return reply(400, { ok: false, error: 'unknown-op' });
  readJob(job, d, (st) => {
    if (!st.window) return reply(404, { ok: false, error: 'no-window' });
    if (st.where === 'private') return reply(409, { ok: false, error: 'private', attach: SYS_ATTACH });
    const tty = d.clientTty(u.searchParams.get('cid') || '', callerOwner(req));
    if (!tty) return reply(409, { ok: false, error: 'no-client' });
    d.tmux(['switch-client', '-c', tty, '-t', st.window], (e) => reply(e ? 500 : 200, e ? { ok: false, error: 'tmux' } : { ok: true }));
  });
}

registerRoutes('sys-job-route.mjs', [
  { path: '/__termtether/sys-job', handler: serveSysJob },
]);

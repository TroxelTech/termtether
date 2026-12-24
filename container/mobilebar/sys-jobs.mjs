import * as nodeFs from 'node:fs';
import { join } from 'node:path';
import { shellQuote } from './autoupdate.mjs';
import { listJobWindows, openSysWindow } from './sys-session.mjs';

export const FAILED_MARK = 'TermTether job failed';
export const JOBS = Object.freeze({
  update: Object.freeze({ title: 'Updating the TermTether server', window: 'update' }),
});
export const isJob = (job) => typeof job === 'string' && Object.prototype.hasOwnProperty.call(JOBS, job);
export const GRACE_S = 30;

export const recordPath = (configDir, job) => join(configDir, 'sys-job-' + job + '.json');

export function sysJobCommand({ title, command, resultFile }) {
  const tmp = resultFile + '.tmp';
  return 'echo ' + shellQuote('==> ' + title) + '; echo; '
    + '( ' + command + ' ) </dev/null; ec=$?; '
    + `printf '{"state":"done","ec":%d,"at":%d}\\n' "$ec" "$(date +%s)" > ${shellQuote(tmp)} && mv -f ${shellQuote(tmp)} ${shellQuote(resultFile)}; `
    + '[ "$ec" = 0 ] && exit 0; '
    + 'echo; echo "✗ ' + FAILED_MARK + ' (exit $ec). Press Enter to close this window."; while read -r -t 0.05 _; do :; done; read _';
}

export function readRecord(file, fs = nodeFs) {
  let o;
  try { o = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  if (!o || (o.state !== 'running' && o.state !== 'done') || !Number.isFinite(o.at)) return null;
  if (o.state === 'done' && !Number.isInteger(o.ec)) return null;
  return o;
}

export function jobState({ record, win, nowS }) {
  const window = win ? (win.where ? { window: win.id, where: win.where } : { window: win.id }) : {};
  if (win && win.dead) {
    const ec = Number(win.status);
    return ec === 0 ? { state: 'ok', ec: 0, ...window } : { state: 'failed', ...(Number.isInteger(ec) ? { ec } : {}), ...window };
  }
  if (!record) return win ? { state: 'running', ...window } : { state: 'idle' };
  if (record.state === 'done') return record.ec === 0 ? { state: 'ok', ec: 0 } : { state: 'failed', ec: record.ec, ...window };
  if (win) return { state: 'running', ...window };
  return nowS - record.at < GRACE_S ? { state: 'running' } : { state: 'failed', lost: true };
}

export function readJob(job, deps, cb) {
  const { tmux, tmuxPrivate, configDir, fs = nodeFs, nowS = () => Math.floor(Date.now() / 1000) } = deps;
  listJobWindows({ tmux, tmuxPrivate }, (wins) => {
    const win = wins.find((w) => w.job === job) || null;
    cb(jobState({ record: readRecord(recordPath(configDir, job), fs), win, nowS: nowS() }));
  });
}

const runnerOf = (st, deps) => (st.where === 'private' && deps.tmuxPrivate ? deps.tmuxPrivate : deps.tmux);

export function startJob(job, command, deps, cb) {
  if (!isJob(job)) return cb({ ok: false, error: 'unknown-job' });
  const { tmux, tmuxPrivate, configDir, cwd, fs = nodeFs, nowS = () => Math.floor(Date.now() / 1000) } = deps;
  const file = recordPath(configDir, job);
  readJob(job, deps, (st) => {
    if (st.state === 'running') return cb({ ok: true, already: true });
    const go = () => {
      try { fs.mkdirSync(configDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ state: 'running', at: nowS() }) + '\n'); } catch {
        return cb({ ok: false, error: 'state' });
      }
      const spec = JOBS[job];
      openSysWindow({ tmux, tmuxPrivate, job, name: spec.window, cwd, command: sysJobCommand({ title: spec.title, command, resultFile: file }) }, (r) => {
        if (!r.ok) { try { fs.rmSync(file, { force: true }); } catch { /* empty */ } }
        cb(r);
      });
    };
    if (st.window) return runnerOf(st, deps)(['kill-window', '-t', st.window], go);
    go();
  });
}

export function dismissJob(job, deps, cb) {
  if (!isJob(job)) return cb({ ok: false, error: 'unknown-job' });
  const { configDir, fs = nodeFs } = deps;
  readJob(job, deps, (st) => {
    if (st.state === 'running') return cb({ ok: false, error: 'running' });
    try { fs.rmSync(recordPath(configDir, job), { force: true }); } catch { /* empty */ }
    if (st.window) return runnerOf(st, deps)(['kill-window', '-t', st.window], () => cb({ ok: true }));
    cb({ ok: true });
  });
}

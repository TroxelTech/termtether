import { randomBytes } from 'node:crypto';

export const JOB_TTL_MS = 10 * 60 * 1000;
export const JOB_KEEP = 50;

const fail = (status, error) => ({ ok: false, status, error });

export function createJobs({ now = Date.now } = {}) {
  const jobs = new Map();

  function prune() {
    const t = now();
    const ended = [];
    for (const j of jobs.values()) {
      if (j.state === 'running') continue;
      if (t - j.endedAt >= JOB_TTL_MS) jobs.delete(j.id); else ended.push(j);
    }
    ended.sort((a, b) => a.endedAt - b.endedAt);
    while (ended.length > JOB_KEEP) {
      const count = new Map();
      for (const j of ended) count.set(j.key, (count.get(j.key) || 0) + 1);
      const most = Math.max(...count.values());
      const [out] = ended.splice(ended.findIndex((j) => count.get(j.key) === most), 1);
      jobs.delete(out.id);
    }
  }

  const view = ({ id, op, path, state, bytes, files, startedAt, endedAt, result }) => ({ id, op, path, state, bytes, files, startedAt, endedAt, result });
  const find = (key, id) => { prune(); const j = jobs.get(id); return j && j.key === key ? j : null; };

  function startJob(key, op, path, run) {
    const ctl = new AbortController();
    const job = { id: randomBytes(16).toString('hex'), key, op, path, state: 'running', bytes: 0, files: 0, startedAt: now(), endedAt: null, result: null, ctl, locked: '' };
    jobs.set(job.id, job);
    const ctx = {
      signal: ctl.signal,
      note: ({ bytes = 0, files = 0 }) => { job.bytes += bytes; job.files += files; },
      noStop: (why) => { job.locked = why; },
    };
    const settled = (async () => run(ctx))().catch(() => fail(500, 'failed')).then((r) => {
      job.state = r.ok ? 'done' : (r.status === 499 ? 'stopped' : 'failed');
      job.result = r.ok ? { ok: true, path: r.path } : { ok: false, error: r.error };
      job.endedAt = now();
      prune();
      return r;
    });
    return { id: job.id, settled };
  }

  function getJob(key, id) { const j = find(key, id); return j && view(j); }

  function listJobs(key) { prune(); return [...jobs.values()].filter((j) => j.key === key).map(view); }

  function stopJob(key, id) {
    const j = find(key, id);
    if (!j) return fail(404, 'not found');
    if (j.state !== 'running') return fail(409, 'too late to stop: finished');
    if (j.locked) return fail(409, j.locked);
    j.ctl.abort();
    return { ok: true, job: view(j) };
  }

  return { startJob, getJob, listJobs, stopJob };
}

export const { startJob, getJob, listJobs, stopJob } = createJobs();

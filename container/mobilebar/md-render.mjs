
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { renderMarkdown } from './md-safe.mjs';

export const MD_RENDER_TIMEOUT_MS = 500;
export const MD_RENDER_WAIT_MS = 3000;

export function createMdRenderer(o) {
  const opt = o || {};
  const timeoutMs = opt.timeoutMs || MD_RENDER_TIMEOUT_MS;
  const waitMs = Math.max(opt.waitMs || MD_RENDER_WAIT_MS, timeoutMs);
  const poolSize = opt.poolSize || 2, maxQueue = opt.maxQueue == null ? 16 : opt.maxQueue, idleMs = opt.idleMs || 60000;
  const spin = opt.spinForTest === true || (typeof opt.spinForTest === 'string' && opt.spinForTest) || false;
  const startDelay = opt.startDelayForTest > 0 ? Number(opt.startDelayForTest) : 0;
  const idle = [], queue = [];
  let live = 0, closed = false;
  const stats = { spawned: 0, terminated: 0, timeouts: 0 };

  function spawn() {
    const w = new Worker(new URL(import.meta.url), {
      workerData: { ttMdRender: true, spin, startDelay },
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
    });
    live++; stats.spawned++;
    w.job = null; w.idleTimer = null; w.dead = false; w.ready = false;
    w.readyP = new Promise((r) => { w.onReady = r; });
    w.startTimer = setTimeout(() => { if (!w.ready) kill(w); }, idleMs); w.startTimer.unref();
    const gone = (reason) => {
      if (w.dead) return;
      w.dead = true; live--;
      clearTimeout(w.idleTimer); clearTimeout(w.startTimer);
      w.onReady(false);
      const k = idle.indexOf(w); if (k >= 0) idle.splice(k, 1);
      const job = w.job; w.job = null;
      if (job) finish(job, { ok: false, reason });
      pump();
    };
    w.gone = gone;
    w.on('message', (m) => {
      if (m && m.ready) {
        w.ready = true; w.onReady(true); clearTimeout(w.startTimer);
        w.unref();
        if (w.job) send(w);
        return;
      }
      const job = w.job;
      if (!job) return;
      w.job = null;
      finish(job, m && typeof m.html === 'string' ? { ok: true, html: m.html } : { ok: false, reason: 'error' });
      if (w.dead) return;
      park(w);
      pump();
    });
    w.on('error', () => gone('error'));
    w.on('exit', () => gone('exit'));
    return w;
  }
  function park(w) {
    if (closed) { kill(w); return; }
    clearTimeout(w.idleTimer);
    idle.push(w);
    w.idleTimer = setTimeout(() => kill(w), idleMs); w.idleTimer.unref();
  }
  function kill(w) {
    if (w.dead) return;
    stats.terminated++;
    const job = w.job; w.job = null;
    w.terminate().catch(() => {});
    w.gone('killed');
    if (job) finish(job, { ok: false, reason: 'timeout' });
  }
  function finish(job, r) {
    if (job.done) return;
    job.done = true; clearTimeout(job.runTimer); clearTimeout(job.waitTimer);
    job.resolve(r);
  }
  function startClock(job) {
    if (job.done || job.runTimer) return;
    job.runTimer = setTimeout(() => {
      if (job.done) return;
      stats.timeouts++;
      const w = job.worker;
      finish(job, { ok: false, reason: 'timeout' });
      if (w && w.job === job) {
        kill(w);
        if (!closed && !idle.length && live < poolSize) { try { park(spawn()); } catch (e) { /* empty */ } }
      }
    }, timeoutMs);
  }
  function pump() {
    while (queue.length && !closed) {
      let w = idle.pop();
      if (!w) {
        if (live >= poolSize) return;
        try { w = spawn(); } catch (e) { finish(queue.shift(), { ok: false, reason: 'no-worker' }); continue; }
      }
      clearTimeout(w.idleTimer);
      const job = queue.shift();
      if (job.done) { park(w); continue; }
      w.job = job; job.worker = w;
      if (w.ready) send(w);
    }
  }
  function send(w) {
    const job = w.job;
    try { w.postMessage({ text: job.text }); } catch (e) { w.job = null; finish(job, { ok: false, reason: 'error' }); kill(w); return; }
    startClock(job);
  }

  function render(text) {
    return new Promise((resolve) => {
      if (closed) return resolve({ ok: false, reason: 'closed' });
      if (queue.length >= maxQueue) return resolve({ ok: false, reason: 'busy' });
      const job = { text: String(text == null ? '' : text), resolve, done: false, worker: null, runTimer: null, waitTimer: null };
      job.waitTimer = setTimeout(() => {
        if (job.done) return;
        stats.timeouts++;
        const w = job.worker && job.worker.job === job ? job.worker : null;
        finish(job, { ok: false, reason: 'wait' });
        if (w && w.ready) kill(w);
        else if (w) { w.job = null; job.worker = null; park(w); pump(); }
        else { const k = queue.indexOf(job); if (k >= 0) queue.splice(k, 1); }
      }, waitMs);
      queue.push(job);
      pump();
    });
  }

  function warm() {
    if (closed) return Promise.resolve(false);
    const ready = idle.find((w) => w.ready);
    if (ready) return Promise.resolve(true);
    if (idle.length) return idle[idle.length - 1].readyP;
    if (live >= poolSize) return Promise.resolve(false);
    let w; try { w = spawn(); } catch (e) { return Promise.resolve(false); }
    park(w);
    return w.readyP;
  }

  function close() {
    closed = true;
    for (const j of queue.splice(0)) finish(j, { ok: false, reason: 'closed' });
    for (const w of idle.slice()) kill(w);
  }

  return { render, warm, close, stats, get live() { return live; } };
}

if (!isMainThread && workerData && workerData.ttMdRender) {
  parentPort.on('message', (m) => {
    if (workerData.spin === true || (workerData.spin && m && m.text === workerData.spin)) for (;;) { /* empty */ }
    let html = null;
    try { html = renderMarkdown(m && m.text); } catch (e) { html = null; }
    parentPort.postMessage({ html });
  });
  const ready = () => parentPort.postMessage({ ready: true });
  if (workerData.startDelay > 0) setTimeout(ready, workerData.startDelay); else ready();
}

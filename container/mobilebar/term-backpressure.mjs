
export const TARGET_MS = 1000;
export const FLOOR = 32 * 1024;
export const CEIL = 4 << 20;
export const START_RATE = 64 * 1024;
export const WIN_MS = 2000;
export const TICK_MS = 100;
export const BUSY = 4096;
export const MIN_RUN_MS = 200;
export const MAX_PAUSE_MS = 5000;
export const MAX_RTT_MS = 3000;
export const ARM_MS = 600;
export const RAMP = 1.5;
export const MAX_ARM_MS = 3000;
export const IDLE_MS = 1000;
export const PROBE_TICKS = 5;
const MARKS = 64;

export function highWater(rate, rtt = 0) {
  return Math.max(FLOOR, Math.min(CEIL, (rate * (TARGET_MS + rtt)) / 1000));
}

export function estimateRate(samples, prev) {
  if (samples.length < 6) return prev;
  const a = samples[0], b = samples[samples.length - 1];
  if (b.t <= a.t) return prev;
  const r = Math.max(0, ((b.c - a.c) * 1000) / (b.t - a.t));
  if (samples.every((s) => s.busy)) return r;
  return r > prev ? r : prev;
}

export function createTermBackpressure({ buffered, pause, resume, now = Date.now, every = setInterval, stop = clearInterval }) {
  let sent = 0, paused = false, closed = false, pausedAt = 0, resumedAt = -Infinity, rate = START_RATE;
  let acked = -1, rtt = Infinity;
  let armed = false, burstAt = -1, quietAt = -1;
  const probes = [];
  const samples = [], marks = [];
  const queued = () => { try { return Math.max(0, Number(buffered()) || 0); } catch { return 0; } };
  const unacked = () => { const n = queued(); return acked < 0 ? n : Math.max(n, sent - acked); };
  let qN = 0, qMs = 0, qPeak = 0, qMin = Infinity, qBusy = false;
  const qSee = () => {
    const u = unacked();
    if (u > qPeak) qPeak = u;
    if (u > BUSY) qBusy = true;
    if (qBusy && rate < qMin) qMin = rate;
  };
  const inflight = () => (armed ? unacked() : queued());
  const allowance = () => (rtt === Infinity ? 0 : Math.min(rtt, MAX_RTT_MS));
  function check() {
    if (closed) return;
    const n = inflight(), hw = highWater(rate, allowance()), t = now();
    qSee();
    if (paused) {
      if (n <= hw / 2 || t - pausedAt >= MAX_PAUSE_MS) {
        qMs += Math.max(0, t - pausedAt);
        paused = false; resumedAt = t; resume();
      }
    } else if (n > hw && t - resumedAt >= MIN_RUN_MS) {
      paused = true; pausedAt = t; pause();
      qN++; qBusy = true;
    }
  }
  function tick() {
    if (closed) return;
    qSee();
    const t = now(), n = inflight();
    const s = { t, c: acked < 0 ? sent - n : acked, busy: false };
    samples.push(s);
    while (samples.length && t - samples[0].t > WIN_MS) samples.shift();
    let p = 0;
    if (acked >= 0 && samples.length > PROBE_TICKS) {
      const a = samples[samples.length - 1 - PROBE_TICKS];
      if (t > a.t) p = Math.max(0, ((s.c - a.c) * 1000) / (t - a.t));
    }
    s.busy = armed ? paused || n > highWater(rate, allowance()) / 2 || n > BUSY + (2 * p * allowance()) / 1000 : acked < 0 && n > BUSY;
    rate = estimateRate(samples, rate);
    if (!paused && p > rate) rate = p;
    probes.push(p); if (probes.length > PROBE_TICKS + 1) probes.shift();
    if (acked >= 0 && unacked() > BUSY) { quietAt = -1; if (burstAt < 0) burstAt = t; }
    else if (burstAt >= 0) { if (quietAt < 0) quietAt = t; if (t - quietAt >= IDLE_MS) { burstAt = quietAt = -1; armed = false; } }
    if (burstAt >= 0 && !armed) {
      const age = t - burstAt, ramping = probes.length <= PROBE_TICKS || probes[probes.length - 1] > RAMP * probes[0];
      armed = age >= MAX_ARM_MS || (age >= ARM_MS && !ramping);
    }
    check();
  }
  const timer = every(tick, TICK_MS);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return {
    sent(n) {
      if (closed || !(n > 0)) return;
      sent += n;
      const t = now();
      if (!marks.length || t - marks[marks.length - 1].t >= TICK_MS) { marks.push({ t, s: sent }); if (marks.length > MARKS) marks.shift(); }
      check();
    },
    ack(n) {
      if (closed || !Number.isFinite(n) || n < 0) return;
      n = Math.min(Math.floor(n), sent);
      if (n <= acked) return;
      if (acked < 0) samples.length = 0;
      acked = n;
      const t = now();
      while (marks.length && marks[0].s <= n) rtt = Math.min(rtt, t - marks.shift().t);
      check();
    },
    check,
    tick,
    close() {
      if (closed) return;
      closed = true; stop(timer);
      if (paused) { qMs += Math.max(0, now() - pausedAt); qBusy = true; paused = false; try { resume(); } catch {} }
    },
    takeMinute() {
      const t = now();
      qSee();
      if (paused) { qMs += Math.max(0, t - pausedAt); pausedAt = t; qBusy = true; }
      if (!qBusy && qN === 0) { qPeak = 0; qMin = Infinity; qMs = 0; return null; }
      const out = { bpN: qN, bpMs: Math.round(qMs), bpPeak: qPeak };
      if (qMin !== Infinity) out.bpMin = qMin;
      qN = 0; qMs = 0; qPeak = 0; qMin = Infinity; qBusy = false;
      return out;
    },
    get state() { return { paused, closed, rate, high: highWater(rate, allowance()), queued: queued(), acked, armed, inflight: inflight(), unacked: unacked(), rtt: allowance() }; },
  };
}

export function wireTermBackpressure(dc, ws, opts = {}) {
  const bp = createTermBackpressure({
    buffered: () => dc.bufferedAmount(),
    pause: () => { try { ws.pause(); } catch {} },
    resume: () => { try { ws.resume(); } catch {} },
    ...opts,
  });
  try { dc.setBufferedAmountLowThreshold(FLOOR / 2); dc.onBufferedAmountLow(() => bp.check()); } catch {}
  return bp;
}


export const ALERTS_MIN_GAP_MS = 1000;
export const ALERTS_POLL_MS = 5000;
const COUNT_MAX = 99999;

export function parseAlertSub(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
  const keys = Object.keys(m);
  return keys.length === 2 && m.type === 'sub' && m.topic === 'alerts';
}

const count = (n) => (Number.isSafeInteger(n) && n > 0 ? Math.min(n, COUNT_MAX) : 0);

export function alertSummary(notifs, windows) {
  const list = Array.isArray(notifs) ? notifs : [];
  if (Array.isArray(windows)) {
    let needsYou = 0, working = 0;
    for (const w of windows) { if (w && w.state === 'needs-you') needsYou++; else if (w && w.state === 'working') working++; }
    return { needsYou: count(needsYou), working: count(working), total: count(list.length) };
  }
  const needsYou = list.filter((n) => n && (n.kind === 'permission' || n.kind === 'waiting')).length;
  return { needsYou: count(needsYou), working: 0, total: count(list.length) };
}

export function alertsFrame(s, ts) {
  const o = s || {};
  return { type: 'alerts', needsYou: count(o.needsYou), working: count(o.working), total: count(o.total), ts: Math.floor(Number(ts) || 0) };
}

export function alertsFrameForGuest(f) {
  const o = f || {};
  return { type: 'alerts', needsYou: count(o.needsYou), working: count(o.working), ts: Math.floor(Number(o.ts) || 0) };
}

export function createAlertFeed(o = {}) {
  const minGap = o.minGapMs || ALERTS_MIN_GAP_MS;
  const pollMs = o.pollMs || ALERTS_POLL_MS;
  const now = o.now || (() => Date.now());
  const setTimer = o.setTimer || ((f, ms) => { const t = setTimeout(f, ms); if (t && t.unref) t.unref(); return t; });
  const clearTimer = o.clearTimer || ((t) => clearTimeout(t));
  const setPoll = o.setPoll || ((f, ms) => { const t = setInterval(f, ms); if (t && t.unref) t.unref(); return t; });
  const clearPoll = o.clearPoll || ((t) => clearInterval(t));
  let summarize = o.summarize || null;
  let isOwner = o.isOwner || null;

  const subs = new Map();
  let lastAt = -Infinity;
  let timer = null, poll = null;
  let running = false, again = false;
  let runs = 0;

  function ownerOf(sub) {
    let subject = '';
    try { subject = String(sub.subject() || ''); } catch (e) { subject = ''; }
    if (!subject || typeof isOwner !== 'function') return false;
    try { return isOwner(subject) === true; } catch (e) { return false; }
  }

  async function run() {
    if (running) { again = true; return; }
    running = true; again = false; lastAt = now(); runs++;
    let s = null;
    try { s = summarize ? await summarize() : null; } catch (e) { s = null; }
    running = false;
    if (s && subs.size) {
      const full = alertsFrame(s, now());
      for (const [send, sub] of [...subs]) {
        const f = ownerOf(sub) ? full : alertsFrameForGuest(full);
        const key = f.needsYou + ',' + f.working + ',' + (f.total === undefined ? '-' : f.total);
        if (key === sub.key) continue;
        sub.key = key;
        try { send(f); } catch (e) {}
      }
    }
    if (again) poke();
  }

  function poke() {
    if (!subs.size || timer) return;
    if (running) { again = true; return; }
    const wait = lastAt + minGap - now();
    if (wait <= 0) { run(); return; }
    timer = setTimer(() => { timer = null; run(); }, wait);
  }

  function subscribe(send, subject) {
    if (typeof send !== 'function') return () => {};
    const get = typeof subject === 'function' ? subject : () => subject;
    subs.set(send, { subject: get, key: null });
    if (!poll) poll = setPoll(poke, pollMs);
    poke();
    let gone = false;
    return () => {
      if (gone) return; gone = true;
      subs.delete(send);
      if (!subs.size) {
        if (poll) { clearPoll(poll); poll = null; }
        if (timer) { clearTimer(timer); timer = null; }
      }
    };
  }

  return {
    subscribe,
    poke,
    source(f) { summarize = typeof f === 'function' ? f : null; },
    owner(f) { isOwner = typeof f === 'function' ? f : null; },
    isSub: parseAlertSub,
    size: () => subs.size,
    runs: () => runs,
  };
}

export const boxAlerts = createAlertFeed();


export const AWAY_TIMEOUT_DEFAULT_MS = 10 * 60 * 1000;
export const PRESENCE_GAP_MS = 60_000;
export const PRESENCE_JOINS_PER_HOUR = 60;
export const SESSIONS_MAX = 32;
const SESSION_RE = /^[A-Za-z0-9_-]{1,64}$/;
const INPUTS = new Set(['active', 'away', 'gone']);
const HOUR_MS = 3_600_000;

export const sessionIdOk = (s) => typeof s === 'string' && SESSION_RE.test(s);

function boxState(sessions) {
  if (!sessions.size) return 'offline';
  for (const s of sessions.values()) if (s === 'active') return 'active';
  return 'away';
}

export function sharedState(state, shareAway = true) {
  return state === 'away' && shareAway === false ? 'active' : state;
}

export function createPresence() {
  const sessions = new Map();
  return {
    update(sessionId, input) {
      if (!sessionIdOk(sessionId)) return { ok: false, reason: 'session' };
      if (!INPUTS.has(input)) return { ok: false, reason: 'state' };
      const from = boxState(sessions);
      if (input === 'gone') sessions.delete(sessionId);
      else {
        if (!sessions.has(sessionId) && sessions.size >= SESSIONS_MAX) return { ok: false, reason: 'sessions' };
        sessions.set(sessionId, input);
      }
      const to = boxState(sessions);
      return { ok: true, changed: from !== to, from, to };
    },
    state: () => boxState(sessions),
    sessions: () => sessions.size,
    clear() { sessions.clear(); },
  };
}

export function createRelayLimiter({ now = Date.now, gapMs = PRESENCE_GAP_MS, perHour = PRESENCE_JOINS_PER_HOUR } = {}) {
  const pending = new Map();
  const last = new Map();
  const spent = [];
  const roll = (t) => { while (spent.length && t - spent[0] >= HOUR_MS) spent.shift(); };
  const gapFree = (prev, state) => state === 'offline' || prev.state === 'offline';
  return {
    want(id, state) {
      const prev = last.get(id);
      if (prev && prev.state === state) { pending.delete(id); return false; }
      pending.set(id, state);
      return true;
    },
    take(id) {
      if (!pending.has(id)) return null;
      const t = now();
      roll(t);
      const prev = last.get(id);
      const state = pending.get(id);
      if (prev && t - prev.at < gapMs && !gapFree(prev, state)) return null;
      if (spent.length >= perHour) return null;
      pending.delete(id);
      spent.push(t);
      last.set(id, { state, at: t });
      return state;
    },
    waitMs(id) {
      if (!pending.has(id)) return null;
      const t = now();
      roll(t);
      const prev = last.get(id);
      const gap = prev && !gapFree(prev, pending.get(id)) ? Math.max(0, gapMs - (t - prev.at)) : 0;
      const budget = spent.length >= perHour ? Math.max(0, HOUR_MS - (t - spent[0])) : 0;
      return Math.max(gap, budget);
    },
    told(id, state) {
      const prev = last.get(id);
      last.set(id, { state, at: prev ? prev.at : -Infinity });
      if (pending.get(id) === state) pending.delete(id);
    },
    again(id, state) { pending.set(id, state); },
    lost(id) { const prev = last.get(id); if (prev) last.set(id, { state: null, at: prev.at }); },
    pending: (id) => (pending.has(id) ? pending.get(id) : null),
    forget(id) { pending.delete(id); last.delete(id); },
  };
}

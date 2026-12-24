
export const AGENT_STATES = Object.freeze(['idle', 'working', 'needs-approval', 'waiting-input', 'limited', 'ended']);
export const AGENT_KINDS = Object.freeze([
  'session-start', 'prompt-submitted', 'working', 'needs-approval', 'waiting-input', 'finished', 'failed', 'session-end',
]);
export const STALE_MS = 10 * 60 * 1000;
export const AGENT_HARNESSES = Object.freeze(['claude', 'codex', 'grok']);

const STATE_SET = new Set(AGENT_STATES);
const KIND_SET = new Set(AGENT_KINDS);
const HARNESS_SET = new Set(AGENT_HARNESSES);
const TOKEN_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const TASK_RE = /^T-[0-9a-f]{6,12}$/;

export const AGENT_FIELDS_FMT = '#{@tt_agent_state}\t#{@tt_agent_kind}\t#{@tt_agent_ts}\t#{@tt_agent}\t#{@tt_agent_session}\t#{@tt_agent_task}\t#{@tt_agent_limit}';
export const AGENT_FIELDS_N = 7;

export function parseAgentFields(cols) {
  const f = Array.isArray(cols) ? cols : [];
  const state = String(f[0] || '');
  if (!STATE_SET.has(state)) return null;
  const ts = /^\d{1,16}$/.test(String(f[2] || '')) ? Number(f[2]) : 0;
  if (!Number.isSafeInteger(ts) || ts <= 0) return null;
  const kind = KIND_SET.has(String(f[1] || '')) ? String(f[1]) : null;
  const harness = HARNESS_SET.has(String(f[3] || '')) ? String(f[3]) : null;
  const session = TOKEN_RE.test(String(f[4] || '')) ? String(f[4]) : null;
  const task = TASK_RE.test(String(f[5] || '')) ? String(f[5]) : null;
  const out = { state, kind, ts, harness, session, task };
  if (state === 'limited') {
    if (!/^\d{1,10}$/.test(String(f[6] || ''))) return null;
    out.resets_at = Number(f[6]);
  }
  return out;
}

export function limitOver(s, now) { return !!s && s.state === 'limited' && now >= s.resets_at * 1000; }

const RANK = { 'needs-approval': 5, 'waiting-input': 4, limited: 3, working: 2, idle: 1, ended: 0 };

export function foldAgentStates(list, now = Date.now()) {
  let best = null;
  const rank = (s) => (limitOver(s, now) ? RANK.idle : RANK[s.state]);
  for (const s of list || []) {
    if (!s || !STATE_SET.has(s.state)) continue;
    if (!best || rank(s) > rank(best) || (rank(s) === rank(best) && s.ts > best.ts)) best = s;
  }
  return best;
}

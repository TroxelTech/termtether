
export const AGENT_STATES = Object.freeze(['idle', 'working', 'needs-approval', 'waiting-input', 'ended']);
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

export const AGENT_FIELDS_FMT = '#{@tt_agent_state}\t#{@tt_agent_kind}\t#{@tt_agent_ts}\t#{@tt_agent}\t#{@tt_agent_session}\t#{@tt_agent_task}';
export const AGENT_FIELDS_N = 6;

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
  return { state, kind, ts, harness, session, task };
}

const RANK = { 'needs-approval': 4, 'waiting-input': 3, working: 2, idle: 1, ended: 0 };

export function foldAgentStates(list) {
  let best = null;
  for (const s of list || []) {
    if (!s || !STATE_SET.has(s.state)) continue;
    if (!best || RANK[s.state] > RANK[best.state] || (RANK[s.state] === RANK[best.state] && s.ts > best.ts)) best = s;
  }
  return best;
}

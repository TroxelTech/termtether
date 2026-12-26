import { AGENT_CMD, commandAgent } from './agent-detect.mjs';
import { STALE_MS, AGENT_HARNESSES } from './agent-state.mjs';

export { AGENT_CMD };

export const WORKING_AGE_S = 90;

export function winState(w, notifKind, now) {
  let hook = w && w.agentState && w.agentState.state;
  if (hook === 'working' && now && Number.isSafeInteger(w.agentState.ts) && now * 1000 - w.agentState.ts >= STALE_MS) hook = null;
  if (hook === 'needs-approval' || hook === 'waiting-input') return 'needs-you';
  if (hook === 'working') return 'working';
  if (hook === 'idle' || hook === 'limited') return (notifKind === 'permission' || notifKind === 'waiting') ? 'needs-you' : 'idle';
  if (notifKind === 'permission' || notifKind === 'waiting') return 'needs-you';
  const agent = w && (w.agent || commandAgent(w.cmd));
  if (agent && AGENT_HARNESSES.includes(agent)) return 'unknown';
  if (w && (w.agent || AGENT_CMD.test(String(w.cmd || '')))) {
    const age = (w.activityTs && now) ? (now - w.activityTs) : Infinity;
    if (age < WORKING_AGE_S) return 'working';
  }
  return 'idle';
}

export function activityTs(w, hook) {
  const tmuxTs = (w && w.activityTs) || 0;
  if (!hook || !w || w.run !== 'agent' || hook.state === 'working' || hook.state === 'ended') return tmuxTs;
  if (!Number.isSafeInteger(hook.ts) || hook.ts <= 0) return tmuxTs;
  return Math.floor(hook.ts / 1000);
}

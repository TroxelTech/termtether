import { AGENT_CMD } from './agent-detect.mjs';

const SHELLS = new Set(['sh', 'bash', 'rbash', 'zsh', 'ash', 'dash', 'ksh', 'mksh', 'oksh', 'yash', 'csh', 'tcsh',
  'fish', 'nu', 'xonsh', 'elvish', 'pwsh', 'busybox']);
const REMOTE = new Set(['ssh', 'mosh', 'mosh-client', 'et', 'telnet', 'tmux', 'screen', 'session-manager-plugin']);

export function cmdBase(cmd) {
  return String(cmd || '').trim().split(/\s+/)[0].split(/[/\\]/).pop().replace(/^-/, '').toLowerCase();
}

export function runKind(cmd, hook, agent) {
  const base = cmdBase(cmd);
  if (SHELLS.has(base)) return 'shell';
  if (agent) return 'agent';
  if (AGENT_CMD.test(String(cmd || ''))) return 'agent';
  if (hook && hook.state && hook.state !== 'ended') return 'agent';
  if (REMOTE.has(base)) return 'remote';
  return base ? 'proc' : 'shell';
}

export function exitCode(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!/^\d{1,3}$/.test(s)) return null;
  const n = Number(s);
  return n <= 255 ? n : null;
}

const START_MS = Date.now();
const seen = new Map();
const SEEN_MAX = 2048;

export function markSeen(...keys) {
  const now = Date.now();
  for (const k of keys) {
    if (typeof k !== 'string' || !/^.{1,80}:\d{1,5}$/.test(k)) continue;
    seen.delete(k);
    seen.set(k, now);
  }
  while (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value);
}
export function seenAt(key) { return seen.has(key) ? seen.get(key) : START_MS; }
export function _resetSeen() { seen.clear(); }

const finished = (hook) => !!(hook && hook.state === 'idle' && hook.kind === 'finished' && hook.ts > 0);

export function lookedAfter(w, hook) {
  if (!w || !w.active || !w.attached || !finished(hook)) return false;
  return Number.isFinite(w.sessionActivity) && w.sessionActivity * 1000 >= hook.ts;
}

export function doneUnseen(w, hook) {
  if (!w || !finished(hook)) return false;
  if (lookedAfter(w, hook)) return false;
  return hook.ts > seenAt(w.session + ':' + w.index);
}

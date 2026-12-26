import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export const VOICE_AGENTS = Object.freeze(['claude', 'codex']);
export const AGENT_LABEL = Object.freeze({ claude: 'Claude Code', codex: 'Codex' });

export function triggerPlan(agent) {
  if (agent === 'claude') return [{ keys: ['Space'], waitMs: 0 }];
  if (agent === 'codex') return [{ keys: ['-l', '/voice'], waitMs: 0 }, { keys: ['Enter'], waitMs: CODEX_ENTER_GAP_MS }];
  return [];
}

export const CODEX_ENTER_GAP_MS = 300;
export const CODEX_PROMPT_LINES = 20;
export function codexPrompt(screen) {
  const rows = screenTail(screen, CODEX_PROMPT_LINES).split('\n');
  for (let i = rows.length - 1; i >= 0; i--) {
    const m = /^\s*›(.*)$/.exec(rows[i]);
    if (m) return m[1].trim();
  }
  return null;
}
export const codexVoiceTyped = (screen) => codexPrompt(screen) === '/voice';

export const VOICE_UI_LINES = Object.freeze({ claude: 5, codex: 8 });
export function screenTail(screen, n) {
  const rows = String(screen || '').replace(/\r/g, '').split('\n');
  while (rows.length && !rows[rows.length - 1].trim()) rows.pop();
  return rows.slice(-n).join('\n');
}
export function voiceShowing(agent, screen) {
  if (!Object.hasOwn(VOICE_UI_LINES, agent)) return false;
  const t = screenTail(screen, VOICE_UI_LINES[agent]);
  if (agent === 'claude') return /● REC\b/.test(t);
  return /^\s*voice ●/m.test(t) || /\/voice stop/.test(t);
}
export function codexVoiceFailed(screen) {
  const t = screenTail(screen, VOICE_UI_LINES.codex);
  if (/voice conversation ended/i.test(t)) return false;
  return /voice conversation failed/i.test(t) || /stopped unexpectedly/i.test(t);
}

export function endPlan(agent, mode) {
  if (agent === 'claude' && mode === 'cancel') return [{ keys: ['Escape'], waitMs: 0 }];
  return triggerPlan(agent);
}

export function claudeVoiceHint(settingsText) {
  let s = null;
  try { s = JSON.parse(String(settingsText || '')); } catch { s = null; }
  const v = s && typeof s === 'object' ? s.voice : null;
  if (v && v.enabled === true && v.mode === 'tap') return '';
  return 'Claude voice must be on in tap mode: run /voice in Claude, and set "voice": {"enabled": true, "mode": "tap"} in ~/.claude/settings.json';
}

export function parseVersion(out) {
  const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(String(out || ''));
  return m ? m[1] : '';
}

export const KNOWN_GOOD_FILE = new URL('./agent-voice-known-good.json', import.meta.url);
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function knownGoodProblem(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return 'not an object';
  if (doc.v !== 1) return 'v is not 1';
  for (const k of Object.keys(doc)) if (k !== 'v' && !VOICE_AGENTS.includes(k)) return `unknown key ${k}`;
  for (const agent of VOICE_AGENTS) {
    const rows = doc[agent];
    if (!Array.isArray(rows)) return `${agent} is not a list`;
    const seen = new Set();
    for (const r of rows) {
      if (!r || typeof r !== 'object') return `${agent}: a row is not an object`;
      if (!VERSION_RE.test(String(r.version))) return `${agent}: bad version ${JSON.stringify(r.version)}`;
      if (seen.has(r.version)) return `${agent}: ${r.version} is listed twice`;
      seen.add(r.version);
      if (!DATE_RE.test(String(r.checked))) return `${agent} ${r.version}: checked is not YYYY-MM-DD`;
      if (typeof r.by !== 'string' || !r.by) return `${agent} ${r.version}: by is missing`;
    }
  }
  return '';
}
export function loadKnownGood(read = () => readFileSync(KNOWN_GOOD_FILE, 'utf8')) {
  const empty = () => Object.fromEntries(VOICE_AGENTS.map((a) => [a, new Set()]));
  let doc;
  try { doc = JSON.parse(read()); } catch (e) { return { table: empty(), problem: `unreadable: ${e.message}` }; }
  const problem = knownGoodProblem(doc);
  if (problem) return { table: empty(), problem };
  return { table: Object.fromEntries(VOICE_AGENTS.map((a) => [a, new Set(doc[a].map((r) => r.version))])), problem: '' };
}
export function addKnownGood(doc, agent, version, checked, by) {
  if (!VOICE_AGENTS.includes(agent)) throw new Error(`not a voice agent: ${agent}`);
  if (!VERSION_RE.test(String(version))) throw new Error(`not a version: ${version}`);
  const out = JSON.parse(JSON.stringify(doc));
  const row = { version, checked, by };
  const i = out[agent].findIndex((r) => r.version === version);
  if (i >= 0) out[agent][i] = row; else out[agent].push(row);
  const problem = knownGoodProblem(out);
  if (problem) throw new Error(`the result would be malformed: ${problem}`);
  return out;
}

export function versionCheck(agent, version, table) {
  const label = AGENT_LABEL[agent] || agent;
  if (!version) return { known: false, warn: `Could not read the ${label} version; trying voice anyway.` };
  if (table && table[agent] && table[agent].has(version)) return { known: true, warn: '' };
  return { known: false, warn: `Voice has not been checked with ${label} ${version}; trying it anyway.` };
}
export const agentName = (agent, version) => `${AGENT_LABEL[agent] || agent} ${version || '(version unknown)'}`;

const base = (p) => String(p || '').split('/').pop();
export function versionArgv(pid, argv, readlinkSync) {
  const a = (argv || []).map(String);
  if (!a.length || !Number.isInteger(Number(pid)) || Number(pid) <= 1) return null;
  let exe;
  try { exe = readlinkSync(`/proc/${pid}/exe`); } catch { return null; }
  if (!/^(node(js)?|bun)$/.test(base(a[0]))) return [exe, '--version'];
  const script = a.slice(1).find((x) => !x.startsWith('-'));
  if (!script) return null;
  if (isAbsolute(script)) return [exe, script, '--version'];
  try { return [exe, join(readlinkSync(`/proc/${pid}/cwd`), script), '--version']; } catch { return null; }
}

export const VERSION_TIMEOUT_MS = 3000;
export function createVersionReader({ execFile, statSync, readlinkSync, env, timeoutMs = VERSION_TIMEOUT_MS }) {
  const cache = new Map();
  return function agentVersion(pid, argv) {
    const cmd = versionArgv(pid, argv, readlinkSync);
    if (!cmd) return Promise.resolve('');
    let key = '';
    try { key = cmd.slice(0, -1).map((p) => `${p}@${statSync(p).mtimeMs}`).join('\n'); } catch { key = ''; }
    if (key && cache.has(key)) return Promise.resolve(cache.get(key));
    return new Promise((resolve) => {
      try {
        execFile(cmd[0], cmd.slice(1), { timeout: timeoutMs, env }, (e, out) => {
          const v = e ? '' : parseVersion(out);
          if (v && key) cache.set(key, v);
          resolve(v);
        });
      } catch { resolve(''); }
    });
  };
}

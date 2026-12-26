import * as nodeFs from 'node:fs';
import { isAbsolute, basename } from 'node:path';
import { findOnPath, launchArgv, shellFamily } from './agent-window.mjs';

export const SHELL_IDS = Object.freeze(['bash', 'zsh', 'fish', 'ksh', 'dash', 'sh']);
const THIN_SHELLS = new Set(['dash', 'sh']);
export const AGENT_IDS = Object.freeze(['claude', 'codex', 'grok', 'hermes']);
export const CHOICE_IDS = Object.freeze([...SHELL_IDS, ...AGENT_IDS]);
const LABELS = Object.freeze({ claude: 'Claude', codex: 'Codex', grok: 'Grok', hermes: 'Hermes' });
export const NAME_MAX = 40;
export const INDEX_MAX = 999;

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

export function installedShells({ etcShells = '', defaultShell = '', fs = nodeFs } = {}) {
  const out = {};
  const ok = (p) => {
    try {
      if (!fs.statSync(p).isFile()) return false;
      fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch { return false; }
  };
  const take = (p, first) => {
    if (typeof p !== 'string' || !isAbsolute(p)) return;
    const id = basename(p);
    if (!SHELL_IDS.includes(id) || (has(out, id) && !first) || !ok(p)) return;
    out[id] = p;
  };
  take(defaultShell, true);
  for (const line of String(etcShells).split('\n')) {
    const p = line.replace(/#.*/, '').trim();
    if (p) take(p, false);
  }
  return out;
}

export function installedAgents({ path = '', fs = nodeFs } = {}) {
  const out = {};
  if (!path) return out;
  for (const id of AGENT_IDS) {
    const bin = findOnPath(id, path, fs);
    if (bin) out[id] = bin;
  }
  return out;
}

export function listChoices({ shells = {}, agents = {}, defaultShell = '' } = {}) {
  const def = typeof defaultShell === 'string' && has(shells, basename(defaultShell)) && shells[basename(defaultShell)] === defaultShell
    ? basename(defaultShell) : '';
  const full = SHELL_IDS.some((id) => has(shells, id) && !THIN_SHELLS.has(id));
  const out = [];
  if (def) out.push({ id: def, label: def, kind: 'shell', def: true });
  for (const id of SHELL_IDS) {
    if (id === def || !has(shells, id) || (full && THIN_SHELLS.has(id))) continue;
    out.push({ id, label: id, kind: 'shell' });
  }
  if (shellFamily(defaultShell)) {
    for (const id of AGENT_IDS) if (has(agents, id)) out.push({ id, label: LABELS[id], kind: 'agent' });
  }
  return out;
}

export const promptWorth = (choices) => Array.isArray(choices) && choices.length > 1;

export function windowName(raw) {
  const s = String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, NAME_MAX);
  return s.trim() ? s : '';
}

export function parseWant({ choice = null, name = null, index = null } = {}) {
  const c = choice == null ? '' : String(choice);
  if (c && !CHOICE_IDS.includes(c)) return { error: 'bad-choice' };
  const n = index == null ? '' : String(index);
  if (n && !/^\d{1,3}$/.test(n)) return { error: 'bad-number' };
  const i = n ? Number(n) : null;
  if (i !== null && i > INDEX_MAX) return { error: 'bad-number' };
  return { choice: c, name: windowName(name), index: i };
}

export function indexTaken(rows, index) {
  return String(rows || '').split('\n').some((l) => l.trim() !== '' && Number(l.trim()) === index);
}

export function choiceCommand({ choice = '', shells = {}, agents = {}, defaultShell = '' } = {}) {
  if (!choice) return { cmd: [] };
  if (SHELL_IDS.includes(choice)) {
    if (!has(shells, choice)) return { error: 'not-installed' };
    return { cmd: shells[choice] === defaultShell ? [] : [shells[choice], '-l'] };
  }
  if (!AGENT_IDS.includes(choice)) return { error: 'bad-choice' };
  if (!has(agents, choice)) return { error: 'not-installed' };
  const l = launchArgv({ shell: defaultShell, bin: agents[choice] });
  if (l.error) return { error: l.error };
  return { cmd: l.argv };
}

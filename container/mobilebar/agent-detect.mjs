
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const kindSrc = readFileSync(new URL('./agent-kind.js', import.meta.url), 'utf8');
const kindBox = { globalThis: {} };
kindBox.window = kindBox.globalThis;
vm.runInNewContext(kindSrc, kindBox, { filename: 'agent-kind.js' });

export const agentKind = kindBox.window.__ttAgentKind;
export const AGENT_HITS = Object.freeze(kindBox.window.__ttAgentHits.map((h) => Object.freeze([...h])));

export const AGENT_CMD = /claude|codex|grok|aider|hermes|openclaw|clawdbot|moltbot|gemini|opencode|copilot|goose|cursor/i;

const DETECT_HITS = AGENT_HITS.filter(([n]) => n !== 'node');

function baseName(s) {
  return String(s || '').toLowerCase().split(/[/\\]/).pop().replace(/\.exe$/, '');
}

export function commandAgent(cmd) {
  const s = String(cmd || '');
  if (!s || !AGENT_CMD.test(s)) return null;
  const low = s.toLowerCase();
  const base = low.split(/[/\\]/).pop();
  for (const [n, k] of DETECT_HITS) if (base.includes(n)) return k === 'agent' ? n : k;
  for (const [n, k] of DETECT_HITS) if (low.includes(n)) return k === 'agent' ? n : k;
  return null;
}

export function optionAgent(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  return commandAgent(s) || 'agent';
}

const ALWAYS_OPAQUE = new Set([
  'ssh', 'mosh', 'mosh-client', 'et', 'tmux', 'screen', 'zellij', 'dtach', 'abduco',
  'session-manager-plugin',
]);
const ARGV_OPAQUE = new Set(['docker', 'podman', 'kubectl', 'lxc', 'vagrant', 'gcloud', 'aws']);

function hasTty(args) {
  for (const raw of args) {
    const a = String(raw).toLowerCase();
    if (a === '--tty' || a === '-t' || a === '--tty=true' || a === '--tty=1') return true;
    if (a === '--tty=false' || a === '--tty=0') continue;
    if (/^-[a-z]+$/.test(a) && a.includes('t')) return true;
  }
  return false;
}

export function opaqueArgv(argv) {
  if (!argv || !argv.length) return false;
  const b0 = baseName(argv[0]);
  if (ALWAYS_OPAQUE.has(b0)) return true;
  const args = argv.slice(1).map((a) => String(a).toLowerCase());
  if ((b0 === 'docker' || b0 === 'podman') && args.includes('exec')) return true;
  if ((b0 === 'docker' || b0 === 'podman') && args.includes('run') && hasTty(argv.slice(1))) return true;
  if (b0 === 'kubectl' && args.includes('exec')) return true;
  if (b0 === 'lxc' && args.includes('exec')) return true;
  if (b0 === 'vagrant' && args.includes('ssh')) return true;
  if (b0 === 'gcloud' && args.includes('ssh')) return true;
  if (b0 === 'aws' && args.includes('ssm') && args.includes('start-session')) return true;
  return false;
}

function argvOf(p) {
  if (!p) return [];
  if (Array.isArray(p.argv)) return p.argv.map((a) => String(a));
  if (typeof p.command === 'string' && p.command) return p.command.trim().split(/\s+/);
  return [];
}

const SCRIPT_HOSTS = new Set([
  'node', 'nodejs', 'bun', 'deno', 'tsx', 'ts-node',
  'python', 'python2', 'python3', 'pypy', 'pypy3',
  'ruby', 'perl',
  'npx', 'npm', 'pnpm', 'yarn', 'bunx', 'corepack',
]);
const TAKES_VALUE = new Set([
  '-e', '--eval', '-p', '--print', '-c', '-r', '--require', '--import',
  '-C', '--conditions', '--loader', '--experimental-loader',
]);

function interpreterTarget(argv) {
  const host = baseName(argv[0]);
  const packageHost = host === 'npm' || host === 'pnpm' || host === 'yarn' || host === 'corepack';
  const args = argv.slice(1);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') return args[i + 1] || '';
    if (a === '-m' || a === '--module') return args[i + 1] || '';
    if (a.startsWith('-')) {
      if (!a.includes('=') && TAKES_VALUE.has(a)) i += 1;
      continue;
    }
    if (packageHost && (a === 'exec' || a === 'x' || a === 'dlx')) continue;
    return a;
  }
  return '';
}

function procAgent(p) {
  const argv = argvOf(p);
  if (!argv.length) return null;
  const from0 = commandAgent(argv[0]);
  if (from0) return from0;
  if (!SCRIPT_HOSTS.has(baseName(argv[0]))) return null;
  return commandAgent(interpreterTarget(argv));
}

function deepestFirst(procs) {
  if (!procs.length) return [];
  if (procs.some((p) => p.pid == null)) return [...procs].reverse();
  const byPid = new Map(procs.map((p) => [String(p.pid), p]));
  const depth = new Map();
  const visiting = new Set();
  function d(p) {
    const id = String(p.pid);
    if (depth.has(id)) return depth.get(id);
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const parent = byPid.get(String(p.ppid));
    const n = parent ? d(parent) + 1 : 0;
    visiting.delete(id);
    depth.set(id, n);
    return n;
  }
  return [...procs].sort((a, b) => d(b) - d(a));
}

function opaqueForeground(cmd, procs) {
  if (procs.some((p) => opaqueArgv(argvOf(p)))) return true;
  if (ALWAYS_OPAQUE.has(baseName(cmd))) return true;
  const named = baseName(cmd);
  if (!ARGV_OPAQUE.has(named)) return false;
  const saw = procs.some((p) => {
    const argv = argvOf(p);
    return argv.length > 0 && baseName(argv[0]) === named;
  });
  return !saw;
}

export function detectAgent(input = {}) {
  const procs = Array.isArray(input.procs) ? input.procs : [];
  const cmd = input.cmd;
  if (opaqueForeground(cmd, procs)) return { agent: 'opaque', via: 'opaque' };
  for (const p of deepestFirst(procs)) {
    const id = procAgent(p);
    if (id) return { agent: id, via: 'proc' };
  }
  const fromCmd = commandAgent(cmd);
  if (fromCmd) return { agent: fromCmd, via: 'cmd' };
  const fromOpt = optionAgent(input.ttAgent);
  if (fromOpt) return { agent: fromOpt, via: 'option' };
  return { agent: null, via: null };
}

export function treeFromRows(rootPid, rows) {
  const list = Array.isArray(rows) ? rows : [];
  const byParent = new Map();
  for (const r of list) {
    const k = String(r.ppid);
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k).push(r);
  }
  const seen = new Set();
  const out = [];
  const root = list.find((r) => String(r.pid) === String(rootPid));
  if (root) {
    seen.add(String(root.pid));
    out.push(root);
  }
  const walk = (pid) => {
    for (const c of byParent.get(String(pid)) || []) {
      const id = String(c.pid);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(c);
      walk(c.pid);
    }
  };
  walk(rootPid);
  return out;
}

export function parsePs(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*\S)\s*$/.exec(line);
    if (!m) continue;
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), argv: m[3].trim().split(/\s+/) });
  }
  return out;
}

export function ppidFromStat(stat) {
  const s = String(stat || '');
  const r = s.lastIndexOf(')');
  if (r < 0) return 0;
  const rest = s.slice(r + 2).trim().split(/\s+/);
  const n = Number(rest[1]);
  return Number.isFinite(n) ? n : 0;
}

export function argvFromCmdline(buf) {
  const s = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || '');
  return s.split('\0').filter((x) => x.length > 0);
}

export function linuxProcTree(rootPid, procRoot, readdir, readFile) {
  let names = [];
  try { names = readdir(procRoot); } catch { return []; }
  const rows = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    let stat, cmd;
    try {
      stat = readFile(`${procRoot}/${name}/stat`);
      cmd = readFile(`${procRoot}/${name}/cmdline`);
    } catch { continue; }
    rows.push({ pid: Number(name), ppid: ppidFromStat(stat), argv: argvFromCmdline(cmd) });
  }
  return treeFromRows(rootPid, rows);
}

export const MAC_PS_ARGS = Object.freeze(['-ax', '-o', 'pid=,ppid=,command=']);

export const TT_AGENT_OPTION = '@tt_agent';

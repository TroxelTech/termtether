
import { readFileSync } from 'node:fs';
import { readdir as readdirP, readFile as readFileP } from 'node:fs/promises';
import { execFile } from 'node:child_process';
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
const PY_RUNNERS = new Set(['uv', 'uvx', 'pipx']);

export function isScriptHost(cmdOrArgv0) {
  const b = baseName(cmdOrArgv0);
  if (!b) return false;
  return SCRIPT_HOSTS.has(b) || PY_RUNNERS.has(b) || /^python\d*(\.\d+)*$/.test(b) || /^pypy\d*(\.\d+)*$/.test(b);
}
const TAKES_VALUE = new Set([
  '-e', '--eval', '-p', '--print', '-c', '-r', '--require', '--import',
  '-C', '--conditions', '--loader', '--experimental-loader',
]);
const PY_TAKES_VALUE = new Set(['--with', '--from', '--python']);

function interpreterTarget(argv) {
  const host = baseName(argv[0]);
  const packageHost = host === 'npm' || host === 'pnpm' || host === 'yarn' || host === 'corepack';
  const pyRunner = PY_RUNNERS.has(host);
  const args = argv.slice(1);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') return args[i + 1] || '';
    if (a === '-m' || a === '--module') return args[i + 1] || '';
    if (a.startsWith('-')) {
      if (!a.includes('=') && (TAKES_VALUE.has(a) || (pyRunner && PY_TAKES_VALUE.has(a)))) i += 1;
      continue;
    }
    if (packageHost && (a === 'exec' || a === 'x' || a === 'dlx')) continue;
    if ((host === 'uv' || host === 'pipx') && (a === 'run' || a === 'tool')) continue;
    return a;
  }
  return '';
}

function procAgent(p) {
  const argv = argvOf(p);
  if (!argv.length) return null;
  const from0 = commandAgent(argv[0]);
  if (from0) return from0;
  if (!isScriptHost(argv[0])) return null;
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

export function hostedAgent(input = {}) {
  if (!isScriptHost(input.cmd)) return null;
  const procs = Array.isArray(input.procs) ? input.procs : [];
  for (const p of procs) {
    const id = procAgent(p);
    if (id) return id;
  }
  return null;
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
  return treeFromRows(rootPid, linuxProcRows(procRoot, readdir, readFile));
}

export function linuxProcRows(procRoot, readdir, readFile) {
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
  return rows;
}

const AGE_SLACK_S = 5;
export function agentStillRuns(rows, panePid, harness, ts, now = Date.now()) {
  return treeFromRows(panePid, rows).some((p) => procAgent(p) === harness
    && !(Number.isFinite(p.ageS) && now - (p.ageS + AGE_SLACK_S) * 1000 > ts));
}

export const MAC_PS_ARGS = Object.freeze(['-ax', '-o', 'pid=,ppid=,command=']);

export async function linuxProcRowsAsync(procRoot, readdir, readFile, batch = 64) {
  let names = [];
  try { names = (await readdir(procRoot)).filter((n) => /^\d+$/.test(n)); } catch { return []; }
  const one = async (name) => {
    try {
      const [stat, cmd] = await Promise.all([readFile(`${procRoot}/${name}/stat`), readFile(`${procRoot}/${name}/cmdline`)]);
      return { pid: Number(name), ppid: ppidFromStat(stat), argv: argvFromCmdline(cmd) };
    } catch { return null; }
  };
  const rows = [];
  for (let i = 0; i < names.length; i += batch) for (const r of await Promise.all(names.slice(i, i + batch).map(one))) if (r) rows.push(r);
  return rows;
}

export async function linuxProcSubtreeAsync(rootPid, { procRoot = '/proc', readdir = readdirP, readFile = readFileP, max = 4096 } = {}) {
  const root = String(rootPid);
  if (!/^\d+$/.test(root)) return null;
  const kids = async (pid) => {
    const tids = await readdir(`${procRoot}/${pid}/task`);
    const lists = await Promise.all(tids.filter((t) => /^\d+$/.test(t)).map((t) => readFile(`${procRoot}/${pid}/task/${t}/children`, 'utf8')));
    return [...new Set(lists.join(' ').split(/\s+/).filter((x) => /^\d+$/.test(x)))].sort((a, b) => Number(a) - Number(b));
  };
  let rootKids, rootRow;
  try {
    const [st, cmd] = await Promise.all([readFile(`${procRoot}/${root}/stat`), readFile(`${procRoot}/${root}/cmdline`)]);
    rootRow = { pid: Number(root), ppid: ppidFromStat(st), argv: argvFromCmdline(cmd) };
  } catch { return []; }
  try { rootKids = await kids(root); } catch { return null; }
  const out = [rootRow];
  const seen = new Set([root]);
  const walk = async (pid, list) => {
    for (const c of list) {
      if (seen.has(c) || out.length >= max) continue;
      seen.add(c);
      let argv, next;
      try { [argv, next] = await Promise.all([readFile(`${procRoot}/${c}/cmdline`).then(argvFromCmdline), kids(c)]); } catch { continue; }
      out.push({ pid: Number(c), ppid: Number(pid), argv });
      await walk(c, next);
    }
  };
  await walk(root, rootKids);
  return out;
}

export async function paneProcRowsAsync(platform = process.platform, { exec = execFile } = {}) {
  try {
    if (platform === 'linux') return await linuxProcRowsAsync('/proc', readdirP, readFileP);
    if (platform === 'darwin') {
      return await new Promise((resolve) => {
        exec('/bin/ps', MAC_PS_ARGS, { encoding: 'utf8', timeout: 3000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => resolve(err ? null : parsePs(out)));
      });
    }
  } catch { /* fall through */ }
  return null;
}

export const TT_AGENT_OPTION = '@tt_agent';

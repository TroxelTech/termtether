import * as nodeFs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { isShellName } from './box-mcp-proctree.mjs';

export const EDGE_MS = 2000;

let clkTck = null;
function ticksPerSecond() {
  if (clkTck != null) return clkTck;
  clkTck = 100;
  try {
    const n = Number(String(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] })).trim());
    if (Number.isSafeInteger(n) && n > 0 && n <= 10000) clkTck = n;
  } catch { /* empty */ }
  return clkTck;
}

export function parseStat(text, bootMs, hz) {
  const s = String(text || '');
  const l = s.indexOf('(');
  const r = s.lastIndexOf(')');
  if (l < 0 || r < l) return null;
  const pid = Number(s.slice(0, l).trim());
  const f = s.slice(r + 2).trim().split(/\s+/);
  const ppid = Number(f[1]);
  const ticks = Number(f[19]);
  if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) || !Number.isFinite(ticks)) return null;
  return { pid, ppid, comm: s.slice(l + 1, r), state: f[0], start: Math.floor(bootMs + (ticks * 1000) / hz) };
}

export function bootTimeMs({ procRoot = '/proc', fs = nodeFs, now = Date.now() } = {}) {
  let btime = null;
  try {
    const m = /^btime\s+(\d+)\s*$/m.exec(String(fs.readFileSync(`${procRoot}/stat`, 'utf8')));
    if (m && Number(m[1]) > 0) btime = Number(m[1]) * 1000;
  } catch { /* empty */ }
  let up = null;
  try {
    const u = Number(String(fs.readFileSync(`${procRoot}/uptime`, 'utf8')).split(/\s+/)[0]);
    if (Number.isFinite(u) && u > 0) up = now - u * 1000;
  } catch { /* empty */ }
  if (btime == null) return up;
  return up != null && up >= btime - 50 && up < btime + 1050 ? up : btime;
}

export function linuxSnapshot({ procRoot = '/proc', fs = nodeFs, now = Date.now(), hz = ticksPerSecond() } = {}) {
  const bootMs = bootTimeMs({ procRoot, fs, now });
  if (bootMs == null) return null;
  let names;
  try { names = fs.readdirSync(procRoot); } catch { return null; }
  const rows = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    let row = null;
    try { row = parseStat(fs.readFileSync(`${procRoot}/${name}/stat`, 'utf8'), bootMs, hz); } catch { continue; }
    if (!row || row.state === 'Z') continue;
    try { row.argv = String(fs.readFileSync(`${procRoot}/${name}/cmdline`, 'utf8')).split('\0').filter(Boolean).slice(0, 32); } catch { row.argv = []; }
    rows.push(row);
  }
  return rows;
}

export function etimeSeconds(v) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(v || '').trim());
  if (!m) return null;
  return (Number(m[1] || 0) * 86400) + (Number(m[2] || 0) * 3600) + (Number(m[3]) * 60) + Number(m[4]);
}

export function psSnapshot({ run = null, now = Date.now() } = {}) {
  let out;
  try {
    out = run ? run() : execFileSync('ps', ['-axo', 'pid=,ppid=,stat=,etime=,args='], { encoding: 'utf8', timeout: 3000, maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return null; }
  const rows = [];
  for (const line of String(out || '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const e = etimeSeconds(m[4]);
    if (e == null || m[3].startsWith('Z')) continue;
    const argv = m[5].trim().split(/\s+/).slice(0, 32);
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), comm: (argv[0] || '').split('/').pop().replace(/^-/, ''), argv, state: m[3], start: now - e * 1000 });
  }
  return rows;
}

const HOSTS = new Set(['node', 'nodejs', 'bun', 'deno', 'tsx', 'npx', 'npm', 'pnpm', 'yarn', 'bunx', 'uvx', 'uv', 'pipx',
  'python', 'python3', 'docker', 'podman']);
const HOST_VERBS = new Set(['run', 'exec', 'x', 'dlx', 'tool', 'start']);
const MCP_NAME = /^(mcp([-_.].*)?|.*[-_]mcp([-_.@].*)?|@modelcontextprotocol)$/i;
const base = (w) => String(w || '').split('/').pop().replace(/^-/, '');
const mcpWord = (w) => String(w || '').split('/').some((seg) => MCP_NAME.test(seg));
const ownBoxMcp = (script, sub) => base(script) === 'termtether.mjs' && sub === 'box-mcp';

const UV_VALUE = ['--project', '--directory', '--from', '--with', '--with-editable', '--with-requirements', '--python', '-p',
  '--package', '--index', '--default-index', '--index-url', '-i', '--extra-index-url', '--find-links', '-f', '--cache-dir',
  '--config-file', '--env-file', '--group', '--only-group', '--no-group', '--extra', '--color', '--index-strategy',
  '--keyring-provider', '--spec', '--resolution', '--prerelease', '--exclude-newer', '--link-mode', '--python-platform', '--allow-insecure-host'];
const NPM_VALUE = ['-p', '--package', '-w', '--workspace', '--prefix', '-C', '--dir', '--cwd', '--registry', '--userconfig', '--cache', '--loglevel'];
const PY_VALUE = ['-X', '-W', '-Q'];
const NODE_VALUE = ['-r', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '-C', '--conditions', '--input-type', '--title'];
const VALUE_FLAGS = new Map([
  ...['uv', 'uvx', 'pipx'].map((h) => [h, new Set(UV_VALUE)]),
  ...['npx', 'npm', 'pnpm', 'yarn', 'bunx'].map((h) => [h, new Set(NPM_VALUE)]),
  ...['python', 'python3'].map((h) => [h, new Set(PY_VALUE)]),
  ...['node', 'nodejs'].map((h) => [h, new Set(NODE_VALUE)]),
]);
const CODE_FLAGS = new Map([
  ...['npx', 'npm', 'pnpm', 'yarn', 'bunx'].map((h) => [h, new Set(['-c', '--call'])]),
  ...['python', 'python3'].map((h) => [h, new Set(['-c'])]),
]);
const NONE = new Set();

export function isMcpServer(row) {
  const argv = Array.isArray(row && row.argv) ? row.argv.map(String) : [];
  const prog = base(argv[0] || (row && row.comm));
  if (!prog || isShellName(prog)) return false;
  if (MCP_NAME.test(prog)) return true;
  if (argv[1] === 'mcp-server' || (argv[1] === 'mcp' && /^(serve|server|start)$/.test(argv[2] || ''))) return true;
  const host = prog.toLowerCase();
  if (!HOSTS.has(host)) return false;
  const docker = host === 'docker' || host === 'podman';
  const valued = VALUE_FLAGS.get(host) || NONE;
  const code = CODE_FLAGS.get(host) || NONE;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-m' || a === '--module') return mcpWord(argv[i + 1]);
    if (code.has(a)) return false;
    if (valued.has(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    if (HOST_VERBS.has(a)) continue;
    if (mcpWord(a) || ownBoxMcp(a, argv[i + 1])) return true;
    if (!docker) return false;
  }
  return false;
}

export function snapshot({ platform = process.platform, ...deps } = {}) {
  if (platform === 'linux') return linuxSnapshot(deps);
  if (platform === 'darwin') return psSnapshot(deps);
  return null;
}

const progName = (r) => String((r && r.comm) || '?').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 64) || '?';

export function backgroundProcs(rows, { panePid, from, to }) {
  if (!Array.isArray(rows) || !Number.isSafeInteger(panePid) || panePid <= 1) return [];
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  if (!byPid.has(panePid)) return [];
  const kids = new Map();
  for (const r of rows) {
    if (!kids.has(r.ppid)) kids.set(r.ppid, []);
    kids.get(r.ppid).push(r);
  }
  const out = [];
  const stack = (kids.get(panePid) || []).map((r) => ({ r, under: false, agent: false }));
  const seen = new Set([panePid]);
  while (stack.length) {
    const { r, under, agent } = stack.pop();
    if (seen.has(r.pid)) continue;
    seen.add(r.pid);
    if (agent && isMcpServer(r)) continue;
    if (under && r.start >= from && r.start < to) { out.push({ pid: r.pid, prog: progName(r), start: r.start }); continue; }
    const isAgent = !isShellName(r.comm) && (!under || agent);
    for (const k of kids.get(r.pid) || []) stack.push({ r: k, under: under || isAgent, agent: isAgent });
  }
  return out.sort((a, b) => a.pid - b.pid);
}

export function backgroundPids(rows, opts) {
  return backgroundProcs(rows, opts).map((p) => p.pid);
}

export const STALE_WORK_MS = 6 * 3600 * 1000;
export const LAUNCH_GRACE_MS = 60 * 1000;

export function agentStart(rows, panePid) {
  if (!Array.isArray(rows)) return null;
  const kids = new Map();
  for (const r of rows) {
    if (!r) continue;
    if (!kids.has(r.ppid)) kids.set(r.ppid, []);
    kids.get(r.ppid).push(r);
  }
  let latest = null;
  const stack = [...(kids.get(panePid) || [])];
  const seen = new Set([panePid]);
  while (stack.length) {
    const r = stack.pop();
    if (seen.has(r.pid)) continue;
    seen.add(r.pid);
    if (isShellName(r.comm)) { stack.push(...(kids.get(r.pid) || [])); continue; }
    if (Number.isFinite(r.start) && (latest === null || r.start > latest)) latest = r.start;
  }
  return latest;
}

export function staleProcs(rows, { panePid, now, minAgeMs = STALE_WORK_MS } = {}) {
  if (!Number.isFinite(now) || !Number.isFinite(minAgeMs)) return [];
  const born = agentStart(rows, panePid);
  if (born === null) return [];
  const from = born + LAUNCH_GRACE_MS, to = now - minAgeMs;
  return from < to ? backgroundProcs(rows, { panePid, from, to }) : [];
}

export function createBackgroundScanner(deps = {}) {
  return {
    snapshot: () => snapshot(deps),
    procs: (snap, opts) => (snap ? backgroundProcs(snap, opts) : null),
    pids: (snap, opts) => (snap ? backgroundPids(snap, opts) : null),
    stale: (snap, opts) => (snap ? staleProcs(snap, opts) : null),
  };
}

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

export function linuxSnapshot({ procRoot = '/proc', fs = nodeFs, now = Date.now(), hz = ticksPerSecond() } = {}) {
  let uptime;
  try { uptime = Number(String(fs.readFileSync(`${procRoot}/uptime`, 'utf8')).split(/\s+/)[0]); } catch { return null; }
  if (!Number.isFinite(uptime) || uptime <= 0) return null;
  const bootMs = now - uptime * 1000;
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

export function isMcpServer(row) {
  const argv = Array.isArray(row && row.argv) ? row.argv.map(String) : [];
  const prog = base(argv[0] || (row && row.comm));
  if (!prog || isShellName(prog)) return false;
  if (MCP_NAME.test(prog)) return true;
  if (argv[1] === 'mcp-server' || (argv[1] === 'mcp' && /^(serve|server|start)$/.test(argv[2] || ''))) return true;
  if (!HOSTS.has(prog.toLowerCase())) return false;
  const docker = prog === 'docker' || prog === 'podman';
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-m' || a === '--module') return mcpWord(argv[i + 1]);
    if (a.startsWith('-')) continue;
    if (HOST_VERBS.has(a)) continue;
    if (mcpWord(a)) return true;
    if (!docker) return false;
  }
  return false;
}

export function snapshot({ platform = process.platform, ...deps } = {}) {
  if (platform === 'linux') return linuxSnapshot(deps);
  if (platform === 'darwin') return psSnapshot(deps);
  return null;
}

export function backgroundPids(rows, { panePid, from, to }) {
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
    if (under && r.start >= from && r.start < to) { out.push(r.pid); continue; }
    const isAgent = !isShellName(r.comm) && (!under || agent);
    for (const k of kids.get(r.pid) || []) stack.push({ r: k, under: under || isAgent, agent: isAgent });
  }
  return out.sort((a, b) => a - b);
}

export function createBackgroundScanner(deps = {}) {
  return {
    snapshot: () => snapshot(deps),
    pids: (snap, opts) => (snap ? backgroundPids(snap, opts) : null),
  };
}

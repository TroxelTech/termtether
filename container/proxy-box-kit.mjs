import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, readlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

export const PROXY = fileURLToPath(new URL('./mobilebar/proxy.mjs', import.meta.url));
const STOP_GRACE_MS = 5000;

export function proxySkipReason(env = process.env) {
  try {
    createRequire(PROXY).resolve('web-push');
    return null;
  } catch {
    const why = 'container/mobilebar has no node_modules (npm ci there to start the proxy)';
    if (env.TT_TEST_REQUIRE_WS === '1') throw new Error(`${why}, and TT_TEST_REQUIRE_WS=1 requires it`);
    return why;
  }
}

function hexAddr(hex) {
  const bytes = (word) => word.match(/../g).reverse().map((b) => parseInt(b, 16));
  if (hex.length === 8) return bytes(hex).join('.');
  const b = [];
  for (let i = 0; i < 32; i += 8) b.push(...bytes(hex.slice(i, i + 8)));
  const groups = [];
  for (let i = 0; i < 16; i += 2) groups.push(((b[i] << 8) | b[i + 1]).toString(16));
  return groups.join(':');
}

export function listeningSockets(pid) {
  let fds;
  try { fds = readdirSync(`/proc/${pid}/fd`); } catch { return null; }
  const inodes = new Set();
  for (const fd of fds) {
    let link = '';
    try { link = readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { continue; }
    const m = /^socket:\[(\d+)\]$/.exec(link);
    if (m) inodes.add(m[1]);
  }
  const tcp = [];
  for (const table of ['tcp', 'tcp6']) {
    let text = '';
    try { text = readFileSync(`/proc/${pid}/net/${table}`, 'utf8'); } catch { continue; }
    for (const line of text.split('\n').slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length < 10 || f[3] !== '0A' || !inodes.has(f[9])) continue;
      const [addr, port] = f[1].split(':');
      tcp.push({ address: hexAddr(addr), port: parseInt(port, 16) });
    }
  }
  const unix = [];
  const ACCEPTCON = 0x10000;
  for (const line of readFileSync(`/proc/${pid}/net/unix`, 'utf8').split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 7 || !inodes.has(f[6]) || !(parseInt(f[3], 16) & ACCEPTCON)) continue;
    unix.push(f[7] || '');
  }
  return { tcp, unix };
}

const TICK_MS = 10;

export function groupCpuMs(pgid) {
  let pids;
  try { pids = readdirSync('/proc'); } catch { return null; }
  let ticks = 0;
  let found = false;
  for (const pid of pids) {
    if (!/^\d+$/.test(pid)) continue;
    let stat = '';
    try { stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); } catch { continue; }
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (Number(f[2]) !== pgid) continue;
    found = true;
    ticks += (Number(f[11]) || 0) + (Number(f[12]) || 0) + (Number(f[13]) || 0) + (Number(f[14]) || 0);
  }
  return found ? ticks * TICK_MS : null;
}

export function watchOutput(child, { name = 'proxy' } = {}) {
  let out = '';
  let exited = null;
  const waiters = new Set();
  const settle = () => { for (const w of [...waiters]) w(); };
  for (const s of [child.stdout, child.stderr]) s.on('data', (c) => { out += c; settle(); });
  const exitP = new Promise((resolve) => child.on('exit', (code, signal) => { exited = { code, signal }; settle(); resolve(); }));

  const waitFor = (re, ms = 20000, { maxMs = 180000 } = {}) => new Promise((resolve, reject) => {
    const started = Date.now();
    const cpu0 = groupCpuMs(child.pid);
    let lastCpu = cpu0, lastOut = out.length, lastProgress = started;
    let poll = null, cap = null;
    const fail = (why) => {
      done();
      const used = cpu0 == null ? '' : `, ${groupCpuMs(child.pid) ?? lastCpu} ms of its CPU`;
      reject(new Error(`${name} did not print ${re}: ${why} (${Date.now() - started} ms of wall time${used}):\n${out}`));
    };
    const check = () => {
      if (re.test(out)) { done(); resolve(out); return; }
      if (exited) { done(); reject(new Error(`${name} exited (${JSON.stringify(exited)}) before printing ${re}:\n${out}`)); }
    };
    const done = () => { waiters.delete(check); clearInterval(poll); clearTimeout(cap); };
    if (cpu0 == null) {
      cap = setTimeout(() => fail(`not within ${ms} ms`), ms);
    } else {
      cap = setTimeout(() => fail(`not within ${maxMs} ms`), maxMs);
      poll = setInterval(() => {
        const now = Date.now();
        const cpu = groupCpuMs(child.pid);
        if (cpu == null) return;
        if (cpu - cpu0 >= ms) return fail(`its process group used ${ms} ms of CPU without printing it`);
        if (cpu > lastCpu || out.length > lastOut) { lastCpu = cpu; lastOut = out.length; lastProgress = now; return; }
        if (now - lastProgress >= ms) fail(`no output and no CPU time for ${ms} ms`);
      }, Math.min(1000, Math.max(50, ms / 4)));
    }
    waiters.add(check);
    check();
  });

  return { output: () => out, exited: () => exited, exitP, waitFor };
}

const NETWORK_PRELOAD = `
const body = process.env.TT_TEST_SERVED_BOOTSTRAP;
const authz = process.env.TT_TEST_AUTHZ;
const realSetTimeout = globalThis.setTimeout;
// Only the start-up bootstrap check's own timer is brought forward; every other timer keeps its delay.
if (body != null) globalThis.setTimeout = (fn, ms, ...a) => realSetTimeout(fn, (ms === 60000 && String(fn).includes('assertBootstrapPin')) ? 0 : ms, ...a);
globalThis.fetch = async (url) => {
  const u = new URL(String(url));
  if (body != null && u.hostname.startsWith('sh.')) {
    process.stderr.write('[mock-sh] GET ' + u.host + u.pathname + '\\n');
    return new Response(body);
  }
  if (authz != null && u.pathname === '/__authz') {
    process.stderr.write('[mock-authz] GET ' + u.hostname + '\\n');
    return new Response(authz, { headers: { 'content-type': 'application/json' } });
  }
  throw new TypeError('network disabled in this test: ' + u.origin);
};
`;

export function startProxy({ relayEnv = '', env = {}, files = {}, tlsDir = false, servedBootstrap = null, authz = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tt-proxy-box-'));
  const home = join(root, 'home'), cfg = join(root, 'cfg'), bin = join(root, 'bin');
  for (const d of [home, cfg, bin, join(root, 'tmux')]) mkdirSync(d, { recursive: true, mode: 0o700 });
  for (const b of ['tmux', 'systemctl', 'sudo', 'launchctl']) writeFileSync(join(bin, b), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(cfg, 'relay.env'), relayEnv, { mode: 0o600 });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(cfg, name), text, { mode: 0o600 });
  if (tlsDir) {
    mkdirSync(join(cfg, 'tls'), { mode: 0o700 });
    writeFileSync(join(cfg, 'tls', 'fullchain.pem'), 'not used\n');
    writeFileSync(join(cfg, 'tls', 'privkey.pem'), 'not used\n', { mode: 0o600 });
  }
  const preload = [];
  if (servedBootstrap != null || authz != null) {
    writeFileSync(join(root, 'network.mjs'), NETWORK_PRELOAD);
    preload.push('--import', join(root, 'network.mjs'));
    if (servedBootstrap != null) env = { TT_TEST_SERVED_BOOTSTRAP: servedBootstrap, ...env };
    if (authz != null) env = { TT_TEST_AUTHZ: JSON.stringify(authz), ...env };
  }
  const child = spawn(process.execPath, [...preload, PROXY], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, TT_CONFIG_DIR: cfg, TT_RELAY_ENV: join(cfg, 'relay.env'), TT_SITE_ENV: '',
      LISTEN_PORT: '0', XDG_RUNTIME_DIR: join(root, 'run'), TMUX_TMPDIR: join(root, 'tmux'), TMUX: '', NO_COLOR: '1', ...env },
  });
  const { output, exited, exitP, waitFor } = watchOutput(child);

  let stopping = null;
  const stop = () => {
    if (!stopping) {
      stopping = (async () => {
        const kill = (sig) => { try { process.kill(-child.pid, sig); } catch { /* empty */ } };
        if (!exited()) {
          kill('SIGTERM');
          const killer = setTimeout(() => kill('SIGKILL'), STOP_GRACE_MS);
          await exitP;
          clearTimeout(killer);
        }
        kill('SIGKILL');
        rmSync(root, { recursive: true, force: true });
      })();
    }
    return stopping;
  };
  return { pid: child.pid, cfg, home, output, waitFor, stop };
}

import { readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

export const SHELL_NAMES = Object.freeze(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'tcsh', 'csh']);
const SHELLS = new Set(SHELL_NAMES);

export function isShellName(name) {
  if (typeof name !== 'string') return false;
  const base = name.trim().replace(/^-/, '').split('/').pop();
  return SHELLS.has(base);
}

function ppidFromStat(stat) {
  const s = String(stat || '');
  const r = s.lastIndexOf(')');
  if (r < 0) return null;
  const n = Number(s.slice(r + 2).trim().split(/\s+/)[1]);
  return Number.isSafeInteger(n) ? n : null;
}

export function exePath(target) {
  if (typeof target !== 'string' || !target.startsWith('/')) return null;
  return target.replace(/ \(deleted\)$/, '') || null;
}

export function exeName(target) {
  if (typeof target !== 'string' || !target) return null;
  const base = target.replace(/ \(deleted\)$/, '').split('/').pop();
  return base || null;
}

export const SYSTEM_SHELL_DIRS = Object.freeze([
  '/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin',
  '/run/current-system/sw/bin', '/nix/var/nix/profiles/default/bin',
]);

export function rootOwnedPath(real, stat = statSync) {
  if (typeof real !== 'string' || !real.startsWith('/')) return false;
  try {
    let p = real;
    let file = true;
    for (;;) {
      const st = stat(p);
      if (Number(st.uid) !== 0) return false;
      const writable = (st.mode & 0o022) !== 0;
      if (writable && (file || (st.mode & 0o1000) === 0)) return false;
      if (p === '/') return true;
      file = false;
      p = p.slice(0, p.lastIndexOf('/')) || '/';
    }
  } catch {
    return false;
  }
}

export function systemShellPaths({
  readFile = readFileSync, realpath = realpathSync, stat = statSync, shellsFile = '/etc/shells',
} = {}) {
  const candidates = [];
  try {
    for (const line of String(readFile(shellsFile)).split('\n')) {
      const entry = line.replace(/#.*/, '').trim();
      if (entry.startsWith('/') && isShellName(entry)) candidates.push(entry);
    }
  } catch { /* empty */ }
  for (const dir of SYSTEM_SHELL_DIRS) for (const name of SHELL_NAMES) candidates.push(`${dir}/${name}`);
  const out = new Set();
  for (const c of candidates) {
    let real;
    try { real = String(realpath(c)); } catch { continue; }
    if (!rootOwnedPath(real, stat)) continue;
    out.add(c);
    out.add(real);
  }
  return out;
}

export function procHidesPids(mountinfo, procRoot = '/proc') {
  if (typeof mountinfo !== 'string' && !Buffer.isBuffer(mountinfo)) return true;
  let found = false;
  for (const line of String(mountinfo).split('\n')) {
    const f = line.split(' ');
    const sep = f.indexOf('-');
    if (sep < 6 || f[4] !== procRoot || f[sep + 1] !== 'proc') continue;
    found = true;
    const opts = `${f[5] || ''},${f[sep + 3] || ''}`.split(',');
    for (const o of opts) {
      const m = /^hidepid=(.*)$/.exec(o);
      if (m && m[1] !== '0' && m[1] !== 'off') return true;
    }
  }
  return !found;
}

function readChildren(procRoot, pid, readdir, readFile) {
  try {
    const kids = [];
    for (const tid of readdir(`${procRoot}/${pid}/task`)) {
      if (!/^\d+$/.test(tid)) continue;
      for (const c of String(readFile(`${procRoot}/${pid}/task/${tid}/children`)).trim().split(/\s+/)) {
        if (/^\d+$/.test(c)) kids.push(Number(c));
      }
    }
    return kids;
  } catch {
    return null;
  }
}

export function readLinuxRows({
  procRoot = '/proc', readdir = readdirSync, readFile = readFileSync, readlink = readlinkSync,
} = {}) {
  let mountinfo;
  try { mountinfo = readFile(`${procRoot}/self/mountinfo`); } catch { return null; }
  if (procHidesPids(mountinfo, procRoot)) return null;
  let names;
  try { names = readdir(procRoot); } catch { return null; }
  const rows = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    let ppid;
    try { ppid = ppidFromStat(readFile(`${procRoot}/${name}/stat`)); } catch { continue; }
    if (ppid == null) continue;
    let argv = [];
    try { argv = String(readFile(`${procRoot}/${name}/cmdline`)).split('\0').filter((x) => x.length > 0); } catch { /* empty */ }
    let comm = null;
    let exe = null;
    try {
      const target = String(readlink(`${procRoot}/${name}/exe`));
      comm = exeName(target);
      exe = exePath(target);
    } catch { /* empty */ }
    const row = { pid: Number(name), ppid, argv, comm, exe };
    if (isShellName(comm)) row.children = readChildren(procRoot, name, readdir, readFile);
    rows.push(row);
  }
  return rows;
}

export const DARWIN_TREE_ARGS = Object.freeze(['-ax', '-o', 'pid=,ppid=,ucomm=']);
export const DARWIN_ARGV_ARGS = Object.freeze(['-ax', '-o', 'pid=,command=']);
export const DARWIN_LSOF = '/usr/sbin/lsof';
export const DARWIN_EXE_ARGS = Object.freeze(['-n', '-P', '-w', '-a', '-d', 'txt', '-F', 'pn', '-p']);

export function parseLsofExe(text) {
  const out = new Map();
  let pid = null;
  const lines = String(text || '').split('\n');
  lines.pop();
  for (const line of lines) {
    if (line.startsWith('p')) pid = /^p(\d+)$/.test(line) ? Number(line.slice(1)) : null;
    else if (line.startsWith('n') && pid != null && !out.has(pid) && line.length > 1) out.set(pid, line.slice(1));
  }
  return out;
}

export function parseDarwinPs(treeText, argvText) {
  const argvByPid = new Map();
  for (const line of String(argvText || '').split('\n')) {
    const m = /^\s*(\d+)\s+(.*\S)\s*$/.exec(line);
    if (m) argvByPid.set(m[1], m[2].trim().split(/\s+/));
  }
  const rows = [];
  for (const line of String(treeText || '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*\S)\s*$/.exec(line);
    if (!m) continue;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), argv: argvByPid.get(m[1]) || [], comm: m[3].trim(), exe: null });
  }
  return rows;
}

export function readDarwinRows({ run = defaultRun } = {}) {
  let rows;
  try {
    rows = parseDarwinPs(run('/bin/ps', DARWIN_TREE_ARGS), run('/bin/ps', DARWIN_ARGV_ARGS));
  } catch {
    return null;
  }
  if (!rows.length) return null;
  const shells = rows.filter((r) => isShellName(r.comm));
  if (shells.length) {
    let text = '';
    try {
      text = run(DARWIN_LSOF, [...DARWIN_EXE_ARGS, shells.map((r) => r.pid).join(',')]);
    } catch (e) {
      text = e && e.status === 1 && typeof e.stdout === 'string' ? e.stdout : '';
    }
    const paths = parseLsofExe(text);
    for (const r of shells) r.exe = paths.get(r.pid) || null;
  }
  return rows;
}

function defaultRun(file, args) {
  return execFileSync(file, [...args], {
    encoding: 'utf8', timeout: 3000, maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, LC_ALL: 'C' },
  });
}

export function markSystemShells(rows, allowed) {
  if (!Array.isArray(rows)) return rows;
  for (const r of rows) if (r) r.systemShell = typeof r.exe === 'string' && !!allowed && allowed.has(r.exe);
  return rows;
}

export function readProcRows(platform = process.platform, deps = {}) {
  let rows = null;
  if (platform === 'linux') rows = readLinuxRows(deps);
  else if (platform === 'darwin') rows = readDarwinRows(deps);
  if (!rows) return null;
  return markSystemShells(rows, deps.shells || systemShellPaths(deps));
}

export function isShellRow(row) {
  if (!row || !Array.isArray(row.argv) || !row.argv.length) return false;
  if (row.systemShell !== true || row.children === null) return false;
  return isShellName(String(row.argv[0])) && isShellName(row.comm);
}

export function onlyShells(rootPid, procs) {
  if (!Array.isArray(procs) || !procs.length) return false;
  if (!procs.some((p) => p && String(p.pid) === String(rootPid))) return false;
  if (!procs.every(isShellRow)) return false;
  const seen = new Set(procs.map((p) => String(p.pid)));
  return procs.every((p) => !Array.isArray(p.children) || p.children.every((c) => seen.has(String(c))));
}

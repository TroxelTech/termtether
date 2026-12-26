
import * as nodeFs from 'node:fs';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { readdir as readdirP, readFile as readFileP, stat as statP } from 'node:fs/promises';
import { writeFileAtomicWith } from './http-util.mjs';

export const RESTORE_LATE_S = 300;
export const RESTORE_STUCK_S = 600;
export const OUTCOME_FILE = 'termtether-restore-outcome.json';
export const HISTORY_FILE = 'termtether-restore-history.jsonl';
export const MAP_FILE = 'termtether-claude.map';
const MAX_LOST_NAMES = 20;
const UUID_RE = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;

function runsScript(path, args) {
  const a = Array.isArray(args) ? args : [];
  const hit = (v) => typeof v === 'string' && v.endsWith(path);
  if (hit(a[0])) return true;
  const base = String(a[0] || '').split('/').pop();
  return (base === 'bash' || base === 'sh') && hit(a[1]);
}
export const isRestoreScript = (args) => runsScript('/tmux-resurrect/scripts/restore.sh', args);
const isContinuumRestore = (args) => runsScript('/tmux-continuum/scripts/continuum_restore.sh', args);

const statFields = (stat) => stat.slice(stat.lastIndexOf(')') + 2).split(' ');
const HZ = 100;

export function foregroundJob(pid, { procDir = '/proc' } = {}) {
  try {
    const stat = (p) => statFields(readFileSync(`${procDir}/${p}/stat`, 'utf8'));
    const leader = Number(stat(pid)[5]);
    const boot = readFileSync(`${procDir}/sys/kernel/random/boot_id`, 'utf8').trim();
    const start = leader > 0 ? stat(leader)[19] : '';
    return boot && start ? `${boot} ${leader} ${start}` : '';
  } catch { return ''; }
}

export function recordedProcRuns(record, panePid, { procDir = '/proc' } = {}) {
  const m = /^([0-9a-f-]{36}) ([1-9]\d*) (\d+)$/.exec(String(record || ''));
  if (!m || !(panePid > 1)) return false;
  try {
    const stat = (p) => statFields(readFileSync(`${procDir}/${p}/stat`, 'utf8'));
    if (readFileSync(`${procDir}/sys/kernel/random/boot_id`, 'utf8').trim() !== m[1]) return false;
    const own = stat(m[2]);
    if (own[19] !== m[3] || !/^[RSDI]$/.test(own[0])) return false;
    for (let p = Number(m[2]), n = 0; p > 1 && n < 64; p = Number(stat(p)[1]), n++) if (p === panePid) return true;
  } catch { /* empty */ }
  return false;
}

export function readUserProcs({ procDir = '/proc', uptimeText, uid } = {}) {
  let ids;
  try { ids = readdirSync(procDir); } catch { return []; }
  const me = uid ?? (typeof process.getuid === 'function' ? process.getuid() : -1);
  const up = uptimeOf(procDir, uptimeText, (f) => readFileSync(f, 'utf8'));
  const out = [];
  for (const id of ids) {
    if (!/^\d+$/.test(id)) continue;
    try {
      if (me >= 0 && statSync(`${procDir}/${id}`).uid !== me) continue;
      out.push(procOf(id, readFileSync(`${procDir}/${id}/stat`, 'utf8'), readFileSync(`${procDir}/${id}/cmdline`), up));
    } catch { /* empty */ }
  }
  return out;
}

export const PROC_BATCH = 64;
export async function readUserProcsAsync({ procDir = '/proc', uptimeText, uid, batch = PROC_BATCH } = {}) {
  let ids;
  try { ids = (await readdirP(procDir)).filter((id) => /^\d+$/.test(id)); } catch { return []; }
  const me = uid ?? (typeof process.getuid === 'function' ? process.getuid() : -1);
  let up = NaN;
  try { up = uptimeOf(procDir, uptimeText, (f) => readFileSync(f, 'utf8')); } catch { /* empty */ }
  const one = async (id) => {
    try {
      if (me >= 0 && (await statP(`${procDir}/${id}`)).uid !== me) return null;
      const [stat, cmd] = await Promise.all([readFileP(`${procDir}/${id}/stat`, 'utf8'), readFileP(`${procDir}/${id}/cmdline`)]);
      return procOf(id, stat, cmd, up);
    } catch { return null; }
  };
  const out = [];
  for (let i = 0; i < ids.length; i += batch) for (const r of await Promise.all(ids.slice(i, i + batch).map(one))) if (r) out.push(r);
  return out;
}

export async function readRestoreProcsAsync({ procDir = '/proc', batch = PROC_BATCH, full = readUserProcsAsync, ...opts } = {}) {
  let ids;
  try { ids = (await readdirP(procDir)).filter((id) => /^\d+$/.test(id)); } catch { return []; }
  const runsRestore = (buf) => {
    if (!buf) return false;
    const a = Buffer.from(buf).toString('utf8').split('\0');
    if (a.length && a[a.length - 1] === '') a.pop();
    return isRestoreScript(a);
  };
  for (let i = 0; i < ids.length; i += batch) {
    const cmds = await Promise.all(ids.slice(i, i + batch).map((id) => readFileP(`${procDir}/${id}/cmdline`).catch(() => null)));
    if (cmds.some(runsRestore)) return full({ procDir, batch, ...opts });
  }
  return [];
}

function uptimeOf(procDir, uptimeText, read) {
  let up = NaN;
  if (uptimeText == null) {
    try { up = Number(statFields(read(`${procDir}/self/stat`))[19]) / HZ + process.uptime(); } catch { /* empty */ }
  }
  if (!Number.isFinite(up)) {
    try { up = parseFloat(String(uptimeText ?? read(`${procDir}/uptime`)).split(/\s+/)[0]); } catch { /* empty */ }
  }
  return up;
}

function procOf(id, statText, cmdline, up) {
  const rest = statFields(statText);
  const ppid = Number(rest[1]);
  const start = Number(rest[19]);
  const ageS = Number.isFinite(up) && Number.isFinite(start) ? Math.max(0, Math.floor(up - start / HZ)) : 0;
  const args = Buffer.from(cmdline).toString('utf8').split('\0');
  if (args.length && args[args.length - 1] === '') args.pop();
  return { pid: Number(id), ppid, ageS, args };
}

export function findStuckRestores(procs, { maxAgeS = RESTORE_STUCK_S } = {}) {
  const list = (Array.isArray(procs) ? procs : []).filter((p) => p && Number.isInteger(Number(p.pid)));
  const byPid = new Map(list.map((p) => [Number(p.pid), p]));
  const kids = new Map();
  for (const p of list) {
    const pp = Number(p.ppid);
    if (!kids.has(pp)) kids.set(pp, []);
    kids.get(pp).push(Number(p.pid));
  }
  const underRestore = (p) => {
    const seen = new Set();
    for (let q = byPid.get(Number(p.ppid)); q && !seen.has(q.pid); q = byPid.get(Number(q.ppid))) {
      seen.add(q.pid);
      if (isRestoreScript(q.args)) return true;
    }
    return false;
  };
  const out = [];
  for (const p of list) {
    if (!isRestoreScript(p.args) || !(Number(p.ageS) > maxAgeS) || underRestore(p)) continue;
    const kill = new Set([Number(p.pid)]);
    const todo = [Number(p.pid)];
    while (todo.length) {
      for (const c of kids.get(todo.pop()) || []) if (!kill.has(c)) { kill.add(c); todo.push(c); }
    }
    const parent = byPid.get(Number(p.ppid));
    if (parent && isContinuumRestore(parent.args)) kill.add(Number(parent.pid));
    out.push({ pid: Number(p.pid), ageS: Number(p.ageS), kill: [...kill].sort((a, b) => a - b) });
  }
  return out;
}

export function stuckRestoreLines(stuck) {
  const out = [];
  for (const s of Array.isArray(stuck) ? stuck : []) {
    out.push(`  ⚠ restore stuck: tmux-resurrect restore.sh (pid ${s.pid}) has been running for ${Math.floor(s.ageS / 60)} min — your sessions work, but the restore never finished and the status line keeps saying "Restoring...".`);
    out.push(`    The proxy ends it after ${Math.floor(RESTORE_STUCK_S / 60)} min; to end it now: kill -9 ${s.kill.join(' ')}`);
  }
  return out;
}

export function stuckRestoreRecord({ at, mapText, ageS }) {
  const lost = [];
  let n = 0;
  for (const raw of String(mapText || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const sp = line.lastIndexOf(' ');
    if (sp <= 0) continue;
    const target = line.slice(0, sp), sid = line.slice(sp + 1);
    if (!UUID_RE.test(sid)) continue;
    n += 1;
    const colon = target.lastIndexOf(':');
    const sess = colon >= 0 ? target.slice(0, colon) : target;
    if (!lost.includes(sess) && lost.length < MAX_LOST_NAMES) lost.push(sess);
  }
  return JSON.stringify({
    at, kind: 'conversation-resume', platform: 'linux', verified: true,
    mapEntries: n, resumed: 0, skippedMissingPane: 0, skippedMissingTranscript: 0, failed: n,
    notReady: 0, unverified: 0, stale: 0, stuck: n, restoreAgeS: Math.max(0, Math.floor(Number(ageS) || 0)),
    note: 'stuck', lostSessions: lost,
  });
}

export function reapStuckRestores({
  procs, maxAgeS = RESTORE_STUCK_S, kill, dir, now = () => new Date(), log = console,
  fsx = nodeFs,
} = {}) {
  const say = (m) => { try { log.error(m); } catch { /* empty */ } };
  const out = [];
  for (const s of findStuckRestores(procs, { maxAgeS })) {
    try { kill(s.pid, 'SIGKILL'); } catch { out.push({ ...s, killed: [], recorded: false }); continue; }
    const killed = [s.pid];
    for (const pid of s.kill) {
      if (pid === s.pid) continue;
      try { kill(pid, 'SIGKILL'); killed.push(pid); } catch { /* empty */ }
    }
    let recorded = false;
    if (dir) {
      let mapText = '';
      try { mapText = fsx.readFileSync(`${dir}/${MAP_FILE}`, 'utf8'); } catch { /* empty */ }
      const line = stuckRestoreRecord({ at: now().toISOString().replace(/\.\d{3}Z$/, 'Z'), mapText, ageS: s.ageS });
      try {
        writeFileAtomicWith(fsx, `${dir}/${OUTCOME_FILE}`, line + '\n');
        fsx.appendFileSync(`${dir}/${HISTORY_FILE}`, line + '\n');
        recorded = true;
      } catch (e) { say(`[termtether/restore] could not record the stuck restore in ${dir} (${e.message})`); }
    }
    say(`[termtether/restore] restore.sh pid ${s.pid} had run for ${Math.floor(s.ageS / 60)} min — stuck; ended it and ${killed.length - 1} helper process(es); its conversations were not resumed`);
    out.push({ ...s, killed, recorded });
  }
  return out;
}

export function makeRestoreWatchdogTick({ read = readRestoreProcsAsync, reap, log = console } = {}) {
  let reaping = false;
  return async () => {
    if (reaping) return;
    reaping = true;
    try { reap(await read()); } catch (e) {
      try { log.error(`[termtether/restore] stuck-restore check failed: ${e.message}`); } catch { /* empty */ }
    } finally { reaping = false; }
  };
}

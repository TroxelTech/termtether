
import { readdirSync, readFileSync, statSync, writeFileSync, renameSync, appendFileSync } from 'node:fs';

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
const isRestore = (args) => runsScript('/tmux-resurrect/scripts/restore.sh', args);
const isContinuumRestore = (args) => runsScript('/tmux-continuum/scripts/continuum_restore.sh', args);

const statFields = (stat) => stat.slice(stat.lastIndexOf(')') + 2).split(' ');
const HZ = 100;

export function readUserProcs({ procDir = '/proc', uptimeText, uid } = {}) {
  let ids;
  try { ids = readdirSync(procDir); } catch { return []; }
  const me = uid ?? (typeof process.getuid === 'function' ? process.getuid() : -1);
  let up = NaN;
  if (uptimeText == null) {
    try { up = Number(statFields(readFileSync(`${procDir}/self/stat`, 'utf8'))[19]) / HZ + process.uptime(); } catch { /* empty */ }
  }
  if (!Number.isFinite(up)) {
    try { up = parseFloat(String(uptimeText ?? readFileSync(`${procDir}/uptime`, 'utf8')).split(/\s+/)[0]); } catch { /* empty */ }
  }
  const out = [];
  for (const id of ids) {
    if (!/^\d+$/.test(id)) continue;
    try {
      if (me >= 0 && statSync(`${procDir}/${id}`).uid !== me) continue;
      const rest = statFields(readFileSync(`${procDir}/${id}/stat`, 'utf8'));
      const ppid = Number(rest[1]);
      const start = Number(rest[19]);
      const ageS = Number.isFinite(up) && Number.isFinite(start) ? Math.max(0, Math.floor(up - start / HZ)) : 0;
      const args = readFileSync(`${procDir}/${id}/cmdline`).toString('utf8').split('\0');
      if (args.length && args[args.length - 1] === '') args.pop();
      out.push({ pid: Number(id), ppid, ageS, args });
    } catch { /* empty */ }
  }
  return out;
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
      if (isRestore(q.args)) return true;
    }
    return false;
  };
  const out = [];
  for (const p of list) {
    if (!isRestore(p.args) || !(Number(p.ageS) > maxAgeS) || underRestore(p)) continue;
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
  fsx = { readFileSync, writeFileSync, renameSync, appendFileSync },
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
        const tmp = `${dir}/${OUTCOME_FILE}.tmp.${process.pid}`;
        fsx.writeFileSync(tmp, line + '\n');
        fsx.renameSync(tmp, `${dir}/${OUTCOME_FILE}`);
        fsx.appendFileSync(`${dir}/${HISTORY_FILE}`, line + '\n');
        recorded = true;
      } catch (e) { say(`[termtether/restore] could not record the stuck restore in ${dir} (${e.message})`); }
    }
    say(`[termtether/restore] restore.sh pid ${s.pid} had run for ${Math.floor(s.ageS / 60)} min — stuck; ended it and ${killed.length - 1} helper process(es); its conversations were not resumed`);
    out.push({ ...s, killed, recorded });
  }
  return out;
}

import * as nodeFs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import { AGENT_HARNESSES, AGENT_FIELDS_FMT, AGENT_FIELDS_N, parseAgentFields } from './agent-state.mjs';
import { launchArgv } from './agent-window.mjs';
import { tmuxLiteral, paneIdOk } from './pane-target.mjs';
import { SAVE_OUTCOME_FILE, parseSaveOutcome } from './save-gap.mjs';
import { HISTORY_FILE, HISTORY_MAX_LINES, HISTORY_KEEP_LINES } from './restore-alarm.mjs';
import { OUTCOME_FILE, MAP_FILE, RESTORE_LATE_S, readUserProcs, foregroundJob, recordedProcRuns, isRestoreScript } from './restore-watchdog.mjs';
import { writeFileAtomic } from './http-util.mjs';
import { syncBootUnit, isShell, readSpares, SPARE_MARK, SPARE_NAME } from './boot-unit.mjs';
import { isSysSession, readSys } from './sys-session.mjs';

export const LOG_FILE = 'termtether-claude.log';
export const PINS_FILE = 'termtether-pins.list';
export const LITERAL_STATE_FILE = 'termtether-literal.done';
export const SCREENS_DIR = 'termtether-restore-screens';
const LOG_MAX_LINES = 2000;
const LOG_KEEP_LINES = 1000;
const MAX_TARGETS = 20;
export const TMUX_TIMEOUT_MS = 10000;
export const VERIFY_WAIT_MS = 30000;
export const VERIFY_HOLD_MS = 2000;
export const CAT_WAIT_MS = 5000;
export const POLL_MS = 500;

export const UUID_RE = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
export const RESUME_ARGS = Object.freeze({
  claude: (id) => ['--resume', id],
  codex: (id) => ['resume', id],
  grok: (id) => ['--resume', id],
});

export function tmuxRunner({ bin = 'tmux', timeoutMs = TMUX_TIMEOUT_MS, spawn = spawnSync } = {}) {
  return (args) => {
    const r = spawn(bin, ['-u', ...args], { encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: !r.error && r.status === 0, out: String(r.stdout || ''), err: String((r.error && r.error.message) || r.stderr || '') };
  };
}

export function resurrectDir(tmux, home = homedir()) {
  const r = tmux(['show', '-gv', '@resurrect-dir']);
  let d = r.ok ? r.out.split('\n')[0].trim() : '';
  if (d.startsWith('~')) d = home + d.slice(1);
  return d || join(home, '.local/share/tmux/resurrect');
}

export function makeLog(dir, what, { fs = nodeFs, now = () => new Date(), echo = false } = {}) {
  const path = join(dir, LOG_FILE);
  const say = (msg) => {
    const line = `${now().toISOString().replace(/\.\d{3}Z$/, 'Z')} resurrect-${what}: ${msg}\n`;
    try { fs.appendFileSync(path, line); } catch (e) { process.stderr.write(`resurrect-${what}: cannot write ${path} (${e.code || e.message})\n`); }
    if (echo) process.stderr.write(line);
  };
  say.trim = () => {
    let text;
    try { text = fs.readFileSync(path, 'utf8'); } catch { return; }
    const lines = text.split('\n');
    if (lines.length - 1 <= LOG_MAX_LINES) return;
    writeFileAtomic(path, lines.slice(-LOG_KEEP_LINES - 1).join('\n'));
  };
  return say;
}

const isDir = (fs, p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (fs, p, nonEmpty = false) => { try { const s = fs.statSync(p); return s.isFile() && (!nonEmpty || s.size > 0); } catch { return false; } };
const subdirs = (fs, p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(p, d.name)); } catch { return []; } };

export function sessionStored(agent, id, { env = process.env, home = homedir(), fs = nodeFs } = {}) {
  if (!UUID_RE.test(String(id || ''))) return false;
  if (agent === 'claude') {
    const root = join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'projects');
    return subdirs(fs, root).some((d) => isFile(fs, join(d, `${id}.jsonl`), true));
  }
  if (agent === 'codex') {
    const root = join(env.CODEX_HOME || join(home, '.codex'), 'sessions');
    const tail = `-${id}.jsonl`;
    for (const y of subdirs(fs, root)) for (const m of subdirs(fs, y)) for (const d of subdirs(fs, m)) {
      let names = [];
      try { names = fs.readdirSync(d); } catch { continue; }
      if (names.some((n) => n.startsWith('rollout-') && n.endsWith(tail))) return true;
    }
    return false;
  }
  if (agent === 'grok') {
    const root = join(env.GROK_HOME || join(home, '.grok'), 'sessions');
    return subdirs(fs, root).some((d) => isDir(fs, join(d, id)));
  }
  return false;
}


export const KEPT_OPTION = '@tt_restore_kept';

export function launchedSession(args) {
  const a = Array.isArray(args) ? args : [];
  const id = a.at(-1);
  if (!UUID_RE.test(String(id || ''))) return null;
  for (const agent of AGENT_HARNESSES) {
    const want = launchArgv({ shell: a[3], bin: agent, args: RESUME_ARGS[agent](id) }).argv;
    if (want && want.length === a.length && want.every((w, i) => w === a[i])) return { agent, id };
  }
  return null;
}

export function parseKept(value, pid) {
  const [agent, id, at, session, ts, ...rest] = String(value || '').split(' ');
  if (rest.length || !AGENT_HARNESSES.includes(agent) || !UUID_RE.test(id || '') || !(Number(at) > 0) || Number(at) !== pid) return null;
  if (session === undefined) return { agent, id, rejected: null };
  return UUID_RE.test(session) && /^\d{1,16}$/.test(ts || '') ? { agent, id, rejected: { session, ts: Number(ts) } } : null;
}

export const SAVE_PANES_FMT = `#{pane_id}\t#{pane_pid}\t#{${KEPT_OPTION}}\t#{pane_current_command}\t${AGENT_FIELDS_FMT}\t#{session_name}:#{window_index}.#{pane_index}`;

export function parseSavePanes(text) {
  const rows = [];
  for (const line of String(text || '').split('\n')) {
    const c = line.split('\t');
    if (c.length < 4 + AGENT_FIELDS_N + 1) continue;
    const pane = c[0]; const pid = Number(c[1]);
    if (!paneIdOk(pane)) continue;
    const target = c.slice(4 + AGENT_FIELDS_N).join('\t');
    if (!target) continue;
    rows.push({ pane, pid, keptRaw: c[2], kept: parseKept(c[2], pid), fg: c[3], agent: parseAgentFields(c.slice(4, 4 + AGENT_FIELDS_N)), target });
  }
  return rows;
}

export { isShell };

const HOOKS_MISSING = 'no session id was recorded for it by a TermTether hook (the agent\'s hooks are not installed, '
  + 'or it was started before them: run `termtether update`; Codex also asks you to trust new hooks with /hooks, and reports '
  + 'its session only once a prompt is sent)';

const agentInFront = (r) => { const b = basename(String(r.fg || '')); return AGENT_HARNESSES.includes(b) ? b : null; };
const reportLive = (r, shell) => !!(r.agent && r.agent.harness && r.agent.state !== 'ended')
  && (agentInFront(r) ? agentInFront(r) === r.agent.harness : !isShell(r.fg, shell));

function claimOf(r, launched) {
  const { agent: a, kept } = r;
  if (a) {
    const j = kept && kept.rejected;
    const aside = j && launched && launched.agent === kept.agent && launched.id === kept.id
      && a.harness === kept.agent && a.session === j.session && a.ts === j.ts;
    return aside ? { agent: kept.agent, id: kept.id, record: true, why: `the restore asked for it; ${a.harness} opened session ${a.session} instead, and nothing has happened there since, so the next restart tries again` } : null;
  }
  if (launched) return { ...launched, record: false, why: 'the restore started it and it is still there; its hook has not reported, so the conversation is not confirmed' };
  if (kept && !kept.rejected && !agentInFront(r)) return { agent: kept.agent, id: kept.id, record: true, why: 'its last restore failed; kept so the next restart tries again' };
  return null;
}

export function planSave(rows, { stored, shell = '', argvOf = () => null, jobOf = () => '' }) {
  const counts = Object.fromEntries(AGENT_HARNESSES.map((h) => [h, { panes: 0, saved: 0, pending: 0, unsaved: 0, unsavedTargets: [], unsavedPanes: [] }]));
  const entries = []; const notes = []; const taken = new Set(); const release = []; const shared = [];
  const twins = [];
  const claims = new Map(rows.map((r) => [r, claimOf(r, launchedSession(argvOf(r.pid)))]));
  const reported = new Set(rows.filter((r) => !claims.get(r) && reportLive(r, shell)).map((r) => r.agent.session));
  for (const r of rows) {
    const a = r.agent;
    const harness = a && a.state !== 'ended' ? a.harness : null;
    const fgName = basename(String(r.fg || ''));
    const fgAgent = agentInFront(r);
    const claim = claims.get(r);
    const ours = claim && !reported.has(claim.id);
    if (r.keptRaw && !(ours && claim.record)) release.push(r.pane);
    if (ours && !taken.has(claim.id) && stored(claim.agent, claim.id)) {
      taken.add(claim.id);
      counts[claim.agent].panes += 1; counts[claim.agent].saved += 1;
      entries.push({ target: r.target, agent: claim.agent, id: claim.id, pane: r.pane });
      notes.push(`${r.target} (${r.pane}): saved ${claim.agent} ${claim.id} (${claim.why})`);
      continue;
    }
    if (!harness && !fgAgent) continue;
    const at = `${r.target} (${r.pane})`;
    const kind = fgAgent || harness;
    const c = counts[kind];
    c.panes += 1;
    const unsaved = (reason, why) => {
      c.unsaved += 1;
      if (c.unsavedTargets.length < MAX_TARGETS) c.unsavedTargets.push(r.target);
      const job = jobOf(r.pid);
      const who = job ? createHash('sha256').update(JSON.stringify([r.pane, job, (a && a.session) || ''])).digest('hex').slice(0, 32) : '';
      c.unsavedPanes.push({ target: r.target, reason, who });
      notes.push(`${at}: NOT SAVED (${kind}): ${why}`);
    };
    const twin = (agent, id, otherwise) => twins.push(() => {
      const e = entries.find((x) => x.agent === agent && x.id === id);
      if (!e) { otherwise(); return; }
      shared.push({ agent, target: r.target, with: e.target });
      notes.push(`${at}: its ${agent} conversation ${id} is saved through ${e.target} (${e.pane}). After a restart it opens there, and this pane comes back as a shell`);
    });
    if (harness && !fgAgent && isShell(r.fg, shell)) {
      twin(harness, a.session, () => unsaved('stopped', `${harness} is not in front there (its foreground is ${fgName}): it was killed or crashed, or was started some other way than in front of the shell`));
      continue;
    }
    if (!harness && a && a.state === 'ended') { unsaved('ended', `its recorded session has ended, and no hook has reported from the ${fgName} running there now`); continue; }
    if (!harness) {
      if (claim && claim.agent === fgAgent) twin(claim.agent, claim.id, () => unsaved('no-hook', HOOKS_MISSING));
      else unsaved('no-hook', HOOKS_MISSING);
      continue;
    }
    if (fgAgent && fgAgent !== harness) { unsaved('other-agent', `the session recorded on the pane is ${harness}'s, not ${fgAgent}'s; refusing to use it`); continue; }
    const id = a.session;
    if (!id || !UUID_RE.test(id)) { unsaved('bad-id', 'the recorded session id is not a UUID; refusing to use it'); continue; }
    if (taken.has(id)) { twin(harness, id, () => unsaved('other-agent', `session ${id} is saved as another agent's; refusing to use it`)); continue; }
    if (!stored(harness, id)) {
      c.pending += 1;
      notes.push(`${at}: ${harness} session ${id} has no stored conversation yet (nothing to resume) — counted pending, not unsaved`);
      continue;
    }
    taken.add(id);
    c.saved += 1;
    entries.push({ target: r.target, agent: harness, id, pane: r.pane });
    notes.push(`${at}: saved ${harness} ${id} (session id from the agent's hook for this pane)`);
  }
  for (const settle of twins) settle();
  return { entries, notes, counts, release, shared };
}

export function mapText(entries) {
  return entries.map((e) => (e.agent === 'claude' ? `${e.target} ${e.id}` : `${e.target} ${e.agent} ${e.id}`)).join('\n') + (entries.length ? '\n' : '');
}

export function saveOutcome({ counts, shared }, at, prev = null) {
  const { claude: c, codex: x, grok: g } = counts;
  const before = (p) => p.who && prev && prev.unsavedPanes.find((q) => q.who === p.who && q.reason === p.reason);
  return {
    at, kind: 'resurrect-save',
    claudePanes: c.panes, saved: c.saved, pending: c.pending, unsaved: c.unsaved, unsavedTargets: c.unsavedTargets,
    unsavedPanes: c.unsavedPanes.map((p) => ({ ...p, since: (before(p) || {}).since || at })),
    shared: shared.slice(0, MAX_TARGETS),
    codexPanes: x.panes, codexSaved: x.saved, codexPending: x.pending, codexUnsaved: x.unsaved, codexUnsavedTargets: x.unsavedTargets,
    grokPanes: g.panes, grokSaved: g.saved, grokPending: g.pending, grokUnsaved: g.unsaved, grokUnsavedTargets: g.unsavedTargets,
  };
}

export function windowShell(tmux, env = process.env) {
  const r = tmux(['show-options', '-gv', 'default-shell']);
  return (r.ok && r.out.trim()) || env.SHELL || '';
}

const isoNow = (now) => now().toISOString().replace(/\.\d{3}Z$/, 'Z');

export function runSave({ tmux = tmuxRunner(), env = process.env, home = homedir(), fs = nodeFs, now = () => new Date(), procs = readUserProcs(), jobOf = foregroundJob, keepSaved = true } = {}) {
  const dir = resurrectDir(tmux, home);
  fs.mkdirSync(dir, { recursive: true });
  const log = makeLog(dir, 'save', { fs, now, echo: true });
  const listed = tmux(['list-panes', '-a', '-F', SAVE_PANES_FMT]);
  if (!listed.ok) {
    log(`tmux list-panes failed (${listed.err.trim() || 'no output'}): map and save outcome left as they were`);
  } else {
    const argv = new Map(procs.map((p) => [p.pid, p.args]));
    const plan = planSave(parseSavePanes(listed.out), { stored: (agent, id) => sessionStored(agent, id, { env, home, fs }), shell: windowShell(tmux, env), argvOf: (pid) => argv.get(pid), jobOf });
    for (const pane of plan.release) tmux(['set-option', '-p', '-u', '-t', pane, KEPT_OPTION]);
    for (const n of plan.notes) log(n);
    for (const h of AGENT_HARNESSES) {
      const c = plan.counts[h];
      if (c.unsaved) log(`saved ${c.saved} of ${c.panes} ${h} pane(s) (${c.pending} with nothing to resume yet, ${c.unsaved} unsaved): see the lines above for why`);
    }
    writeFileAtomic(join(dir, MAP_FILE), mapText(plan.entries));
    const outcome = join(dir, SAVE_OUTCOME_FILE);
    let prev = null;
    try { prev = parseSaveOutcome(fs.readFileSync(outcome, 'utf8')); } catch { /* empty */ }
    writeFileAtomic(outcome, JSON.stringify(saveOutcome(plan, isoNow(now), prev)) + '\n');
  }
  const spares = new Set(readSpares(tmux).filter((x) => x.spare).map((x) => x.name));
  literalSaveFile(dir, log, fs, spares, { keepSaved, sys: readSys(tmux) });
  savePins(tmux, dir);
  try {
    const did = syncBootUnit({ home, fs });
    if (did === 'written' || did === 'removed') log(`boot unit: ${did} the drop-in that names the session a boot makes`);
  } catch (e) { log(`boot unit: could not update its drop-in (${e.code || e.message})`); }
  log.trim();
}

export function literalSaveText(text, spares = new Set(), sys = '') {
  const lines = String(text).split('\n');
  return lines.filter((line) => {
    const f = line.split('\t');
    return !((f[0] === 'pane' || f[0] === 'window') && (spares.has(f[1]) || isSysSession(f[1], sys)));
  }).map((line) => {
    const f = line.split('\t');
    if (f[0] === 'window' && f.length >= 4) f[3] = tmuxLiteral(f[3]);
    if (f[0] === 'pane' && f.length >= 8) { f[6] = tmuxLiteral(f[6]); f[7] = tmuxLiteral(f[7]); }
    if (f[0] === 'pane' && f.length >= 11) return [...f.slice(0, 10), ':'].join('\t');
    return f.join('\t');
  }).join('\n');
}

export const savedSessions = (text) => new Set(String(text).split('\n').filter((l) => l.startsWith('pane\t')).map((l) => l.split('\t')[1]));
const SAVE_FILE = /^tmux_resurrect_.*\.txt$/;

export function newestSave(dir, not, fs = nodeFs) {
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => SAVE_FILE.test(n) && n !== not).sort().reverse(); } catch { return ''; }
  for (const n of names) {
    try { if (fs.statSync(join(dir, n)).isFile() && /^pane\t/m.test(fs.readFileSync(join(dir, n), 'utf8'))) return n; } catch { /* empty */ }
  }
  return '';
}

export function relinkLast(dir, name, fs = nodeFs) {
  const tmp = join(dir, `.last.tt-${process.pid}`);
  fs.rmSync(tmp, { force: true });
  fs.symlinkSync(name, tmp);
  try { fs.renameSync(tmp, join(dir, 'last')); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

export function sparesToDrop(dir, prev, spares, fs = nodeFs, name = '') {
  if (!spares.size || !prev || prev.includes('/')) return spares;
  let text;
  try { text = fs.readFileSync(join(dir, prev), 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') return new Set();
    const other = newestSave(dir, name, fs);
    return other && other !== prev ? sparesToDrop(dir, other, spares, fs, name) : spares;
  }
  const saved = savedSessions(text);
  return new Set([...spares].filter((n) => !saved.has(n)));
}

export function literalSaveFile(dir, log, fs = nodeFs, spares = new Set(), { keepSaved = true, sys = '' } = {}) {
  const last = join(dir, 'last');
  let name;
  try { if (!fs.lstatSync(last).isSymbolicLink()) return; name = fs.readlinkSync(last); } catch { return; }
  if (!name || name.includes('/')) return;
  const file = join(dir, name);
  const state = join(dir, LITERAL_STATE_FILE);
  let prev = '';
  try { prev = fs.readFileSync(state, 'utf8').split('\n')[0]; } catch { /* empty */ }
  if (prev === name) return;
  let raw, st;
  try { st = fs.statSync(file); if (!st.isFile()) return; raw = fs.readFileSync(file, 'utf8'); } catch { return; }
  const out = literalSaveText(raw, keepSaved ? sparesToDrop(dir, prev || newestSave(dir, name, fs), spares, fs, name) : spares, sys);
  const panes = (t) => /^pane\t/m.test(t);
  if (panes(raw) && !panes(literalSaveText(raw, spares, sys))) {
    let back = '';
    try { if (prev && !prev.includes('/') && fs.statSync(join(dir, prev)).isFile()) back = prev; } catch { /* empty */ }
    if (!back) back = newestSave(dir, name, fs);
    try {
      if (back) relinkLast(dir, back, fs);
      else fs.unlinkSync(last);
      fs.rmSync(file, { force: true });
    } catch (e) { log(`could not drop the save of only the boot's spare session (${e.code || e.message})`); return; }
    log(`the save held only the boot's spare session: not kept, ${back ? `last is ${back} again` : 'no save yet'}`);
    return;
  }
  try {
    if (prev && !prev.includes('/') && prev !== name && fs.readFileSync(join(dir, prev), 'utf8') === out) {
      relinkLast(dir, prev, fs);
      fs.rmSync(file, { force: true });
      return;
    }
  } catch { /* empty */ }
  if (out !== raw) {
    try {
      writeFileAtomic(file, out);
      fs.utimesSync(file, st.atime, st.mtime);
    } catch (e) { log(`could not rewrite ${file} for literal restore (${e.code || e.message}): left as saved`); return; }
  }
  writeFileAtomic(state, name + '\n');
}

export function clearRestoredMarks(tmux, dir, fs = nodeFs) {
  let text;
  try { text = fs.readFileSync(join(dir, 'last'), 'utf8'); } catch { return []; }
  const names = [...savedSessions(text)].filter((n) => SPARE_NAME.test(n));
  for (const n of names) tmux(['set-option', '-u', '-t', `=${n}:`, SPARE_MARK]);
  return names;
}

export function savePins(tmux, dir) {
  const r = tmux(['list-windows', '-a', '-F', '#{@tt_pin}\t#{session_name}:#{window_index}']);
  if (!r.ok) return;
  const rows = r.out.split('\n').filter((l) => l.startsWith('1\t')).map((l) => l.slice(2));
  writeFileAtomic(join(dir, PINS_FILE), rows.map((t) => t + '\n').join(''));
}

const PIN_TARGET_RE = /^[A-Za-z0-9 ._-]{1,60}:[0-9]{1,4}$/;
export function restorePins(tmux, dir, fs = nodeFs) {
  let text;
  try { text = fs.readFileSync(join(dir, PINS_FILE), 'utf8'); } catch { return; }
  for (const t of text.split('\n')) if (PIN_TARGET_RE.test(t)) tmux(['set-option', '-w', '-t', t, '@tt_pin', '1']);
}


export function parseMap(text) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    const sp = line.lastIndexOf(' ');
    if (sp <= 0) continue;
    let target = line.slice(0, sp); const id = line.slice(sp + 1);
    let agent = 'claude';
    for (const h of ['codex', 'grok']) if (target.endsWith(` ${h}`)) { agent = h; target = target.slice(0, -h.length - 1); }
    if (target && id) out.push({ target, agent, id });
  }
  return out;
}

export function agentRunning(procs, pid, agent, id) {
  const tail = RESUME_ARGS[agent](id);
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const below = (p) => { const up = byPid.get(p.ppid); if (!up || up.pid === pid) return false; for (let q = up, n = 0; q && n < 64; q = byPid.get(q.ppid), n++) if (q.ppid === pid) return true; return false; };
  const is = (args) => tail.every((w, i) => args[args.length - tail.length + i] === w) || basename(String(args[0] || '').trim()) === agent;
  return procs.some((p) => is(p.args) && below(p));
}

const RESTORE_PANES_FMT = `#{pane_id}\t#{pane_pid}\t#{pane_current_command}\t#{@tt_agent_proc}\t${AGENT_FIELDS_FMT}\t#{session_name}:#{window_index}.#{pane_index}`;
function listRestorePanes(tmux) {
  const r = tmux(['list-panes', '-a', '-F', RESTORE_PANES_FMT]);
  const byTarget = new Map();
  if (!r.ok) return byTarget;
  for (const line of r.out.split('\n')) {
    const c = line.split('\t');
    if (c.length < 4 + AGENT_FIELDS_N + 1 || !paneIdOk(c[0])) continue;
    const target = c.slice(4 + AGENT_FIELDS_N).join('\t');
    byTarget.set(target, { pane: c[0], pid: Number(c[1]), fg: c[2], proc: c[3], hook: parseAgentFields(c.slice(4, 4 + AGENT_FIELDS_N)) });
  }
  return byTarget;
}
function agentFieldsByPane(tmux) {
  const r = tmux(['list-panes', '-a', '-F', `#{pane_id}\t${AGENT_FIELDS_FMT}`]);
  const m = new Map();
  if (r.ok) for (const line of r.out.split('\n')) { const c = line.split('\t'); if (paneIdOk(c[0])) m.set(c[0], parseAgentFields(c.slice(1))); }
  return m;
}

export function parentRestoreAgeS({ ppid = process.ppid, procs = readUserProcs() } = {}) {
  const p = procs.find((x) => x.pid === ppid);
  return p && isRestoreScript(p.args) ? p.ageS : -1;
}

export function openConversations(panes, { shell = '', runs = recordedProcRuns, procs = readUserProcs } = {}) {
  const open = new Map();
  const add = (agent, id, p, target) => {
    const key = `${agent} ${id}`;
    open.set(key, [...(open.get(key) || []), { pane: p.pane, target }]);
  };
  let list = null;
  for (const [target, p] of panes) {
    if (!p.hook && !p.proc && reportLive({ agent: { harness: 'codex' }, fg: p.fg }, shell)) {
      list = list || procs();
      const own = list.find((x) => x.pid === p.pid);
      const launched = own && launchedSession(own.args);
      if (launched && launched.agent === 'codex' && agentRunning(list, p.pid, 'codex', launched.id)) add('codex', launched.id, p, target);
      continue;
    }
    if (!p.hook || !p.hook.session || !reportLive({ agent: p.hook, fg: p.fg }, shell)) continue;
    const [id, ...proc] = p.proc.split(' ');
    if (id !== p.hook.session || !runs(proc.join(' '), p.pid)) continue;
    add(p.hook.harness, p.hook.session, p, target);
  }
  return open;
}

const sleepFor = (ms) => new Promise((r) => setTimeout(r, ms));
const HOOK_OPTIONS = ['@tt_agent', '@tt_agent_state', '@tt_agent_kind', '@tt_agent_ts', '@tt_agent_session', '@tt_agent_proc', '@tt_agent_limit'];
export function screenText(captured) {
  const lines = String(captured || '').split('\n');
  while (lines.length && lines[lines.length - 1].replace(/\x1b\[[0-9;:]*m/g, '').trim() === '') lines.pop();
  return lines.length ? lines.join('\n') + '\x1b[0m\n' : '';
}

export async function runRestore({
  tmux = tmuxRunner(), env = process.env, home = homedir(), fs = nodeFs, now = () => new Date(),
  restoreAgeS = -1, procs = [], maxAgeS = RESTORE_LATE_S,
  verifyWaitMs = VERIFY_WAIT_MS, verifyHoldMs = VERIFY_HOLD_MS, catWaitMs = CAT_WAIT_MS, pollMs = POLL_MS,
  clock = Date.now, sleep = sleepFor, procsNow = readUserProcs, runs = recordedProcRuns,
} = {}) {
  const dir = resurrectDir(tmux, home);
  fs.mkdirSync(dir, { recursive: true });
  const log = makeLog(dir, 'restore', { fs, now });
  const o = { at: isoNow(now), kind: 'conversation-resume', platform: process.platform === 'darwin' ? 'darwin' : 'linux', verified: true,
    mapEntries: 0, resumed: 0, skippedMissingPane: 0, skippedMissingTranscript: 0, failed: 0, notLaunched: 0, unverified: 0, unconfirmed: 0, stale: 0, alreadyOpen: 0, openIn: [],
    restoreAgeS, note: 'ok', lostSessions: [], codexEntries: 0, codexResumed: 0, grokEntries: 0, grokResumed: 0 };
  const lost = (target) => {
    const sess = target.slice(0, target.lastIndexOf(':') >= 0 ? target.lastIndexOf(':') : target.length);
    if (!o.lostSessions.includes(sess) && o.lostSessions.length < MAX_TARGETS) o.lostSessions.push(sess);
  };
  const finish = () => { writeRestoreOutcome(dir, o, fs); log.trim(); return o; };

  clearRestoredMarks(tmux, dir, fs);
  restorePins(tmux, dir, fs);
  let text;
  try { text = fs.readFileSync(join(dir, MAP_FILE), 'utf8'); } catch { o.note = 'no-map'; return finish(); }

  const entries = parseMap(text);
  let panes = listRestorePanes(tmux);
  if (!panes.size && entries.length) { await sleep(pollMs); panes = listRestorePanes(tmux); }
  const todo = [];
  for (const e of entries) {
    o.mapEntries += 1;
    if (e.agent === 'codex') o.codexEntries += 1;
    if (e.agent === 'grok') o.grokEntries += 1;
    const p = panes.get(e.target);
    if (!p) { o.skippedMissingPane += 1; lost(e.target); continue; }
    if (!UUID_RE.test(e.id) || !sessionStored(e.agent, e.id, { env, home, fs })) { o.skippedMissingTranscript += 1; continue; }
    if (todo.some((t) => t.target === e.target)) { log(`${e.target}: a second map entry (${e.agent} ${e.id}) ignored: one resume per pane`); continue; }
    todo.push({ ...e, ...p, state: 'launch', seen: 0 });
  }
  if (!todo.length) return finish();

  const ages = new Map(procs.map((p) => [p.pid, p.ageS]));
  const fresh = (t) => restoreAgeS >= 0 && ages.has(t.pid) && ages.get(t.pid) <= restoreAgeS + 1;
  const keep = (t, rejected = null) => {
    if (fresh(t)) tmux(['set-option', '-p', '-F', '-t', t.pane, KEPT_OPTION, `${t.agent} ${t.id} #{pane_pid}${rejected ? ` ${rejected.session} ${rejected.ts}` : ''}`]);
  };

  if (restoreAgeS < 0) log('restore age unknown (the parent is not tmux-resurrect restore.sh): not checked');
  if (restoreAgeS > maxAgeS) {
    for (const t of todo) { o.stale += 1; o.failed += 1; lost(t.target); keep(t); }
    o.note = 'stale';
    log(`restore finished ${restoreAgeS}s after it started (limit ${maxAgeS}s): restarted none of ${todo.length} pane(s); they may be in use now`);
    return finish();
  }

  const shell = windowShell(tmux, env);

  const catDeadline = clock() + catWaitMs;
  while (todo.some((t) => t.fg === 'cat') && clock() < catDeadline) {
    await sleep(pollMs);
    const now2 = listRestorePanes(tmux);
    for (const t of todo) if (now2.has(t.target)) t.fg = now2.get(t.target).fg;
  }

  const screens = join(dir, SCREENS_DIR);
  fs.rmSync(screens, { recursive: true, force: true });
  fs.mkdirSync(screens, { mode: 0o700 });
  const started = new Map();
  const open = openConversations(listRestorePanes(tmux), { shell, runs, procs: procsNow });
  try {
    for (const t of todo) {
      const twin = started.get(`${t.agent} ${t.id}`);
      if (twin) { t.state = 'done'; log(`${t.target} (${t.pane}): left as a shell: its ${t.agent} conversation ${t.id} was started in ${twin}`); continue; }
      const notLaunched = (m) => { t.state = 'done'; o.notLaunched += 1; o.failed += 1; lost(t.target); log(`${t.target} (${t.pane}): not restarted: ${m}`); };
      if (t.hook && t.hook.harness && t.hook.state !== 'ended') { notLaunched(`${t.hook.harness} is already running there`); continue; }
      const other = (open.get(`${t.agent} ${t.id}`) || []).find((p) => p.pane !== t.pane);
      if (other) {
        t.state = 'done'; o.alreadyOpen += 1;
        if (o.openIn.length < MAX_TARGETS) o.openIn.push({ target: t.target, with: other.target });
        log(`${t.target} (${t.pane}): left as it is: its ${t.agent} conversation ${t.id} is already open in ${other.target} (${other.pane})`);
        continue;
      }
      if (!fresh(t)) {
        notLaunched(restoreAgeS < 0
          ? 'this restore was not started by tmux-resurrect, so it cannot tell a pane it made from one in use'
          : 'the pane was open before this restore started, and may be in use');
        continue;
      }
      const launch = launchArgv({ shell, bin: t.agent, args: RESUME_ARGS[t.agent](t.id) });
      if (launch.error) { keep(t); notLaunched(`the tmux default-shell ${shell || '(none)'} is not a POSIX shell or fish (${launch.error})`); continue; }
      const cap = tmux(['capture-pane', '-p', '-e', '-t', t.pane]);
      const screen = join(screens, t.pane.slice(1));
      fs.writeFileSync(screen, cap.ok ? screenText(cap.out) : '', { mode: 0o600 });
      t.since = clock();
      const r = tmux(['respawn-pane', '-k', '-t', t.pane, '--',
        '/bin/sh', '-c', 'cat -- "$0" 2>/dev/null; exec "$@"', screen, ...launch.argv]);
      if (!r.ok) { keep(t); t.state = 'done'; o.failed += 1; lost(t.target); log(`${t.target} (${t.pane}): tmux refused respawn-pane (${r.err.trim()}): not resumed`); continue; }
      t.state = 'sent';
      started.set(`${t.agent} ${t.id}`, t.target);
      log(`${t.target} (${t.pane}): restarted with ${t.agent} ${RESUME_ARGS[t.agent](t.id).join(' ')} from ${shell}`);
    }

    const deadline = clock() + verifyWaitMs;
    while (todo.some((t) => t.state === 'sent') && clock() < deadline) {
      await sleep(pollMs);
      const fields = agentFieldsByPane(tmux);
      for (const t of todo) {
        if (t.state !== 'sent') continue;
        const h = fields.get(t.pane);
        const reporting = h && h.harness === t.agent && h.state !== 'ended' && h.ts >= t.since;
        if (reporting && h.session === t.id) { t.own = true; t.other = null; }
        const up = reporting && (t.own || !h.session);
        if (reporting && !up) { t.other = h.session; t.first = t.first || h; }
        if (!up) { t.seen = 0; continue; }
        if (!t.seen) t.seen = clock();
        if (clock() - t.seen >= verifyHoldMs) {
          t.state = 'done'; o.resumed += 1;
          if (t.agent === 'codex') o.codexResumed += 1;
          if (t.agent === 'grok') o.grokResumed += 1;
        }
      }
    }
    const late = todo.filter((t) => t.state === 'sent');
    const last = late.length ? procsNow() : [];
    const at = late.length ? new Map([...listRestorePanes(tmux).values()].map((p) => [p.pane, p])) : new Map();
    for (const t of late) {
      const cmd = `${t.target} (${t.pane}): started ${t.agent} ${RESUME_ARGS[t.agent](t.id).join(' ')}`;
      const { pid, fg } = at.get(t.pane) || {};
      const running = agentRunning(last, pid, t.agent, t.id);
      const own = last.find((p) => p.pid === pid);
      if (own && !launchedSession(own.args)) {
        if (isShell(fg, shell)) for (const f of HOOK_OPTIONS) tmux(['set-option', '-p', '-u', '-t', t.pane, f]);
        keep(t);
      } else if (t.other && t.first.kind === 'session-start' && t.first.state === 'idle' && UUID_RE.test(t.first.session)) keep(t, t.first);
      if (running && !t.other && t.agent === 'codex') {
        o.unconfirmed += 1;
        log(`${cmd}: it is running, but the conversation is not confirmed. Codex reports its session only once a prompt is sent; it may also be at a login, trust or update prompt`);
        continue;
      }
      o.unverified += 1; o.failed += 1; lost(t.target);
      if (t.other) { log(`${cmd}, but its hook reported session ${t.other}, not ${t.id}: the saved conversation was not resumed`); continue; }
      log(`${cmd}, but its hook did not report a running session within ${Math.round(verifyWaitMs / 1000)}s (${running ? `${t.agent} is running: a login, trust or update prompt, or its hooks are not installed` : 'a prompt in the shell\'s startup files waiting for input, a missing CLI, or a resume that failed'})`);
    }
  } finally {
    fs.rmSync(screens, { recursive: true, force: true });
  }
  return finish();
}

export function writeRestoreOutcome(dir, o, fs = nodeFs) {
  const line = JSON.stringify(o);
  writeFileAtomic(join(dir, OUTCOME_FILE), line + '\n');
  const hist = join(dir, HISTORY_FILE);
  fs.appendFileSync(hist, line + '\n');
  let buf;
  try { buf = fs.readFileSync(hist); } catch { return; }
  const text = buf.toString('utf8');
  const lines = text.split('\n');
  if (lines.length - 1 <= HISTORY_MAX_LINES) return;
  const kept = lines.slice(-HISTORY_KEEP_LINES - 1).join('\n');
  let tail = '';
  try { tail = fs.readFileSync(hist).subarray(buf.length).toString('utf8'); } catch { /* empty */ }
  writeFileAtomic(hist, kept + tail);
}

async function main(cmd) {
  if (cmd === 'save') return runSave();
  if (cmd === 'restore') {
    const procs = readUserProcs();
    return runRestore({ restoreAgeS: parentRestoreAgeS({ procs }), procs });
  }
  process.stderr.write('usage: resurrect.mjs save|restore\n');
  process.exitCode = 2;
  return null;
}
const invoked = (() => { try { return pathToFileURL(nodeFs.realpathSync(process.argv[1] || '')).href; } catch { return ''; } })();
if (invoked === import.meta.url) {
  main(process.argv[2]).catch((e) => { process.stderr.write(`resurrect ${process.argv[2]}: ${e && e.stack ? e.stack : e}\n`); process.exitCode = 1; });
}

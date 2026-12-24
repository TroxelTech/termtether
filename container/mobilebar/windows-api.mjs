import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync, statSync } from 'node:fs';
import process from 'node:process';
import { HOME, TMUX_SOCKET } from './config.mjs';
import { parseClientFile, clientTty, resolvePaneId, tmuxRun, tmuxOut, clientFormat, clientOut, switchClientTo, currentWin } from './tmux.mjs';
import { callerOwner } from './client-owner.mjs';
import { createRidCache } from './rid-cache.mjs';
import { createTabRecords, IDENT_FMT } from './tab-record.mjs';
import { createLastWinStore, winOk as lastWinOk } from './last-win.mjs';
import { chooseWorkspace, WS_NAME_OK, NAME_ROWS_FMT, parseNameRows, sessionDest } from './workspace.mjs';
import { paneIdOk, winTgtOk, joinDirFlag, parsePaneRows, layoutArgv, tmuxLiteral, PANE_ACTIONS, paneActionArgv, nextPaneId } from './pane-target.mjs';
import { winState, activityTs } from './win-state.mjs';
import { AGENT_FIELDS_FMT, AGENT_FIELDS_N, parseAgentFields, foldAgentStates, limitOver } from './agent-state.mjs';
import { runKind, exitCode, doneUnseen, lookedAfter, markSeen } from './win-glance.mjs';
import { logStr, logSecretText } from './log-safe.mjs';
import { JSON_HEADERS } from './http-util.mjs';
import { readNotifs, writeNotifs, broadcastNotifs, clearNotif } from './notifs.mjs';
import { registerRoutes } from './route-registry.mjs';
import { TAP_HEAD_FMT, TAP_GEOM_FMT, tapGeom } from './path-link.mjs';
import { agentCostFor } from './agent-cost.mjs';
import { isScriptHost, hostedAgent, linuxProcSubtreeAsync, paneProcRowsAsync, treeFromRows, agentStillRuns, commandAgent } from './agent-detect.mjs';
import { readUserProcsAsync } from './restore-watchdog.mjs';
import { AGENT_BINS, createEnvCache, shellFamily, agentWindowArgv } from './agent-window.mjs';
import { readSparesAsync, hiddenSpares } from './boot-unit.mjs';
import { isSysName, readSysAsync, readSysCb, sysLast } from './sys-session.mjs';
import { ROLE_OWNER } from './share-role-gate.mjs';
import { AGENT_IDS, installedShells, installedAgents, listChoices, parseWant, indexTaken, choiceCommand } from './new-window-choice.mjs';

export { serveWindows, servePanes, serveTapGeom, serveWinAction, selectWindow, jumpLastWindow, serveLastWs, serveWindowsData, resolveWorkspace };

let _started = false;

export function startWindowsApi({ sweepMs = 60_000, procRows, procTree } = {}) {
  if (_started) throw new Error('windows-api: startWindowsApi() called twice');
  _started = true;
  if (typeof procRows === 'function') readProcRows = procRows;
  if (procTree !== undefined) readProcTree = typeof procTree === 'function' ? procTree : null;
  setInterval(sweepStaleClients, sweepMs).unref();
  return sweepStaleClients();
}

const LASTWS_FILE = TMUX_SOCKET.lastWsFile;
function writeLastWs(s) { try { if (/^[A-Za-z0-9 ._-]{1,60}$/.test(s)) { mkdirSync(TMUX_SOCKET.termDir, { recursive: true }); writeFileSync(LASTWS_FILE, s); } } catch (e) {} }
const tabRecs = createTabRecords(TMUX_SOCKET.termDir);
function noteWs(s, cid, own) { writeLastWs(s);
  if (!tabRecs.note(cid, own, s)) return;
  const tty = clientTty(cid, own);
  if (tty) clientFormat(tty, IDENT_FMT, (e, at) => { if (!e && at) tabRecs.ident(cid, own, at, s); });
}
const CLIENTS_DIR = TMUX_SOCKET.clientsDir;

function resolveWorkspace(want, cb) {
  const named = WS_NAME_OK.test(String(want || ''));
  const list = (wantExists) => Promise.all([readSparesAsync(tmuxOut), readSysAsync(tmuxOut)])
    .then(([rows, sys]) => cb(chooseWorkspace(rows, named ? want : '', wantExists, sys)));
  if (!named) return list(false);
  tmuxRun(['has-session', '-t', '=' + want], (e) => list(!e));
}

const cap2lines = (cap) => cap.split('\n').map((s) => s.replace(/\s+$/, '')).filter((s) => /\w/.test(s));

const lastWins = createLastWinStore();

async function sweepStaleClients() {
  let names;
  try { names = readdirSync(CLIENTS_DIR); } catch (e) { return; }
  let rows = '';
  if (names.length) {
    try { rows = await tmuxOut(['list-clients', '-F', '#{client_tty}\t#{client_pid}']); } catch (e) {
      if (!e || e.code !== 'no-server') { console.error(`[termtether] client sweep skipped: ${(e && e.code) || e}`); return; }
    }
  }
  const live = new Set(rows.split('\n').map((l) => l.trim()).filter(Boolean));
  const kept = new Set();
  for (const cid of names) {
    const rec = parseClientFile(cid);
    if (!rec || !rec.pid || !live.has(`${rec.tty}\t${rec.pid}`)) { try { unlinkSync(`${CLIENTS_DIR}/${cid}`); } catch (e) {} }
    else kept.add(cid);
  }
  lastWins.retain((cid) => kept.has(cid));
}

const UP_WAIT_MS = 3000, UP_STEP_MS = 250;
const notUpYet = (e) => /no server running|error connecting to/i.test(String((e && e.message) || ''));
function listWindowsWhenUp(args) {
  const until = Date.now() + UP_WAIT_MS;
  return new Promise((resolve) => {
    const go = () => tmuxRun(args, (e, out) => {
      if (!e && out) return resolve(out);
      if ((!e || notUpYet(e)) && Date.now() < until) return setTimeout(go, UP_STEP_MS);
      resolve('');
    });
    go();
  });
}

let readProcRows = paneProcRowsAsync;
let readProcTree = process.platform === 'linux' ? (pid) => linuxProcSubtreeAsync(pid) : null;
const HOSTED_TTL = 10_000, HOSTED_MAX = 512;
const hostedCache = new Map();
async function hostedAgents(rows) {
  const now = Date.now();
  for (const [k, v] of hostedCache) if (now - v.at >= HOSTED_TTL) hostedCache.delete(k);
  const out = new Map();
  const todo = [];
  for (const r of rows) {
    if (!isScriptHost(r.cmd) || !/^\d+$/.test(String(r.pid))) continue;
    const k = r.pid + '|' + r.cmd, hit = hostedCache.get(k);
    if (hit) out.set(k, hit.agent);
    else todo.push([k, r]);
  }
  if (!todo.length) return out;
  let all = null;
  const table = () => (all ||= (async () => { try { return await readProcRows(); } catch (e) { return null; } })());
  const treeOf = async (pid) => {
    if (readProcTree) { try { const t = await readProcTree(pid); if (t) return t; } catch (e) { /* empty */ } }
    const rows = await table();
    return Array.isArray(rows) ? treeFromRows(pid, rows) : null;
  };
  const uniq = [...new Map(todo).entries()];
  const agents = await Promise.all(uniq.map(async ([, r]) => {
    const procs = await treeOf(r.pid);
    return procs ? hostedAgent({ cmd: r.cmd, procs }) : null;
  }));
  uniq.forEach(([k], i) => {
    out.set(k, agents[i]);
    if (hostedCache.size < HOSTED_MAX) hostedCache.set(k, { at: now, agent: agents[i] });
  });
  return out;
}

const limitCache = new Map();
async function deadLimits(rows) {
  const now = Date.now(), dead = new Set();
  for (const [k, v] of limitCache) if (now - v.at >= HOSTED_TTL) limitCache.delete(k);
  let all;
  for (const { pid, cmd, hook } of rows) {
    if (!hook || hook.state !== 'limited') continue;
    const k = [pid, cmd, hook.harness, hook.ts].join('|');
    if (!limitCache.has(k)) {
      if (all === undefined) {
        all = (await readUserProcsAsync()).map((p) => ({ pid: p.pid, ppid: p.ppid, ageS: p.ageS, argv: p.args }));
        if (!all.length) try { all = await readProcRows(); } catch (e) { all = null; }
      }
      const runs = Array.isArray(all) && all.length ? agentStillRuns(all, pid, hook.harness, hook.ts, now) : commandAgent(cmd) === hook.harness;
      limitCache.set(k, { at: now, runs });
    }
    if (!limitCache.get(k).runs) dead.add(hook);
  }
  return dead;
}

async function spareNames() {
  return hiddenSpares(await readSparesAsync(tmuxOut));
}

async function serveWindowsData(waitUp, got = {}) {
  const lw = ['list-windows', '-a', '-F', '#{session_name}\t#{window_index}\t#{window_name}\t#{window_active}\t#{window_panes}\t#{window_bell_flag}\t#{window_silence_flag}\t#{window_activity_flag}\t#{pane_current_command}\t#{window_activity}\t#{session_attached}\t#{@tt_exit}\t#{session_activity}\t#{pane_pid}\t#{@tt_pin}'];
  const out = waitUp ? await listWindowsWhenUp(lw) : await tmuxOut(lw).catch((e) => {
    if (!e || e.code !== 'no-server') console.error(`[termtether] list-windows: ${(e && e.code) || e}`);
    return null;
  });
  if (!out) return null;
  const spares = got.spares = await spareNames();
  const windows = out.split('\n').filter(Boolean).filter((l) => !spares.has(l.split('\t')[0])).map((l) => {
    const f = l.split('\t');
    return { session: f[0], index: Number(f[1]), name: f[2] || '', active: f[3] === '1', panes: Number(f[4]) || 1,
      bell: f[5] === '1', silence: f[6] === '1', activity: f[7] === '1', cmd: f[8] || '', activityTs: Number(f[9]) || 0,
      attached: Number(f[10]) > 0, exitRaw: f[11], sessionActivity: Number(f[12]) || 0, pid: f[13] || '',
      pinned: f[14] === '1' };
  });
  const hosted = await hostedAgents(windows);
  for (const w of windows) {
    const id = hosted.get(w.pid + '|' + w.cmd);
    if (id) w.agent = id;
    delete w.pid;
  }
  const noise = /auto[- ]?mode|shift\+tab|ctrl\+|esc to|⏵⏵|◯|› for|← for|tab to|tokens?\b|context left/i;
  const promptish = (s) => /[❯➜$#»λ%]\s*$/.test(s) || /\b\d{1,2}:\d{2}\s*$/.test(s);
  await Promise.all(windows.map(async (w) => {
    const all = cap2lines(await tmuxOut(['capture-pane', '-p', '-t', w.session + ':' + w.index]).catch(() => ''));
    const isShell = /sh$|fish$/.test(w.cmd);
    const meaty = all.filter((s) => !noise.test(s));
    let pool = meaty.length ? meaty : all;
    if (isShell) {
      let j = pool.length - 1;
      while (j > 0 && promptish(pool[j])) j--;
      pool = pool.slice(0, j + 1);
    }
    w.preview = ((pool.length ? pool : (meaty.length ? meaty : all)).pop() || '').replace(/^\s+/, '').slice(0, 100);
  }));
  const byWin = await agentStatesByWindow(await tmuxOut(['list-panes', '-a', '-F', '#{session_name}\t#{window_index}\t#{pane_pid}\t#{pane_current_command}\t' + AGENT_FIELDS_FMT]).catch((e) => {
    if (!e || e.code !== 'no-server') console.error(`[termtether] agent states: ${(e && e.code) || e}`);
    return '';
  }));
  const pending = readNotifs();
  const nowS = Math.floor(Date.now() / 1000);
  for (const w of windows) {
    const hook = foldAgentStates(byWin.get(w.session + ':' + w.index));
    if (hook) w.agentState = hook;
    if (hook && hook.state === 'limited' && !limitOver(hook, Date.now())) w.limitedUntil = hook.resets_at;
    w.state = winState(w, (pending[w.session + ':' + w.index] || {}).kind, nowS);
    w.run = runKind(w.cmd, hook, w.agent);
    w.activityTs = activityTs(w, hook);
    const code = w.run === 'shell' ? exitCode(w.exitRaw) : null;
    if (code !== null) w.exit = code;
    if (lookedAfter(w, hook)) markSeen(w.session + ':' + w.index);
    else if (doneUnseen(w, hook)) w.done = true;
    delete w.sessionActivity;
    delete w.exitRaw;
  }
  return windows;
}
async function serveWindows(req, res) {
  if (/[?&]names=1(&|$)/.test(req.url || '')) {
    let out = '', code = '';
    try { out = await tmuxOut(['list-windows', '-a', '-F', NAME_ROWS_FMT]); } catch (e) { code = (e && e.code) || 'tmux-failed'; }
    if (!out) { res.writeHead(500, { ...JSON_HEADERS }); return res.end(JSON.stringify({ windows: [], error: 'tmux unavailable', ...(code ? { code } : {}) })); }
    const spares = await spareNames();
    const rows = parseNameRows(out);
    rows.windows = rows.windows.filter((w) => !spares.has(w.session));
    const sys = await readSysAsync(tmuxOut);
    rows.sessions = sysLast(rows.sessions.filter((n) => !spares.has(n)), sys);
    if (sys && rows.sessions.includes(sys)) rows.sys = sys;
    res.writeHead(200, { ...JSON_HEADERS });
    return res.end(JSON.stringify(Object.assign({ names: true }, rows)));
  }
  const got = {};
  const windows = await serveWindowsData(true, got);
  if (!windows) { res.writeHead(500, { ...JSON_HEADERS }); return res.end('{"windows":[],"error":"tmux unavailable"}'); }
  let sessions;
  try { sessions = (await tmuxOut(['list-sessions', '-F', '#{session_name}'])).split('\n').filter(Boolean); } catch (e) {
    res.writeHead(500, { ...JSON_HEADERS });
    return res.end(JSON.stringify({ windows: [], error: 'tmux unavailable', code: (e && e.code) || 'tmux-failed' }));
  }
  const sys = await readSysAsync(tmuxOut);
  sessions = sysLast(sessions.filter((n) => !got.spares.has(n)), sys);
  let current = (await tmuxOut(['display-message', '-p', '#{client_session}']).catch(() => '')).trim();
  if (!current || !sessions.includes(current)) current = sessions[0] || 'main';
  res.writeHead(200, { ...JSON_HEADERS });
  const body = { windows, sessions, current, now: Math.floor(Date.now() / 1000) };
  if (sys && sessions.includes(sys)) body.sys = sys;
  if (agentCostFor(req)) body.agentCost = true;
  res.end(JSON.stringify(body));
}

const PANE_LIST_FMT = '#{session_name}\t#{window_index}\t#{window_name}\t#{pane_id}\t#{pane_index}\t#{pane_active}\t#{pane_current_command}\t#{window_panes}\t#{pane_pid}\t' + AGENT_FIELDS_FMT;
const PANE_LIST_N = 9;
async function agentStatesByWindow(out) {
  const m = new Map(), rows = [];
  for (const l of String(out || '').split('\n')) {
    if (!l) continue;
    const f = l.split('\t');
    const hook = parseAgentFields(f.slice(4, 4 + AGENT_FIELDS_N));
    if (hook) rows.push({ win: f[0] + ':' + f[1], pid: f[2], cmd: f[3], hook });
  }
  const dead = await deadLimits(rows);
  for (const r of rows) {
    if (dead.has(r.hook)) continue;
    if (!m.has(r.win)) m.set(r.win, []);
    m.get(r.win).push(r.hook);
  }
  return m;
}
function agentStatesByPane(out) {
  const m = new Map();
  for (const l of String(out || '').split('\n')) {
    const f = l.split('\t');
    const s = parseAgentFields(f.slice(PANE_LIST_N, PANE_LIST_N + AGENT_FIELDS_N));
    if (s && f[3]) m.set(f[3], s);
  }
  return m;
}
async function servePanes(req, res) {
  let out = '';
  let noServer = false;
  try { out = await tmuxOut(['list-panes', '-a', '-F', PANE_LIST_FMT]); } catch (e) {
    if (!e || e.code !== 'no-server') {
      res.writeHead(500, { ...JSON_HEADERS });
      return res.end(JSON.stringify({ panes: [], mine: '', error: 'tmux', code: (e && e.code) || 'tmux-failed' }));
    }
    noServer = true;
  }
  const panes = parsePaneRows(out);
  let serverStart = null;
  let serverPid = null;
  if (out) {
    try {
      const [s, p] = String(await tmuxOut(['display-message', '-p', '#{start_time} #{pid}'])).trim().split(' ').map(Number);
      if (Number.isSafeInteger(s) && s > 0) serverStart = s * 1000;
      if (serverStart && Number.isSafeInteger(p) && p > 1) serverPid = p;
    } catch (e) { serverStart = null; serverPid = null; }
  }
  const hooks = agentStatesByPane(out);
  const dead = await deadLimits(panes.map((p) => ({ pid: p.pane_pid, cmd: p.cmd, hook: hooks.get(p.id) })));
  for (const p of panes) { const s = hooks.get(p.id); if (s && !dead.has(s)) p.agentState = s; }
  let lite = false;
  try { lite = new URL(req.url, 'http://x').searchParams.get('lite') === '1'; } catch (e) { lite = false; }
  if (lite) {
    res.writeHead(200, { ...JSON_HEADERS });
    return res.end(JSON.stringify({ panes, mine: '', lite: true, send_expect: 2, ...(noServer ? { no_server: true } : {}), ...(serverStart ? { server_start: serverStart } : {}), ...(serverPid ? { server_pid: serverPid } : {}) }));
  }
  const hosted = await hostedAgents(panes.map((p) => ({ pid: p.pane_pid, cmd: p.cmd })));
  for (const p of panes) { const id = hosted.get(p.pane_pid + '|' + p.cmd); if (id) p.agent = id; }
  await Promise.all(panes.map(async (p) => {
    const all = cap2lines(await tmuxOut(['capture-pane', '-p', '-t', p.id]).catch(() => ''));
    p.preview = ((all.length ? all : ['']).pop() || '').replace(/^\s+/, '').slice(0, 100);
  }));
  let mine = '';
  try {
    const cid = new URL(req.url, 'http://x').searchParams.get('cid') || '';
    const tty = clientTty(cid, callerOwner(req));
    if (tty) mine = (await clientOut(tty, '#{pane_id}')).trim();
  } catch (e) { mine = ''; }
  if (!paneIdOk(mine)) mine = '';
  for (const p of panes) p.mine = p.id === mine;
  res.writeHead(200, { ...JSON_HEADERS });
  res.end(JSON.stringify({ panes, mine, send_expect: 2, ...(noServer ? { no_server: true } : {}), ...(serverStart ? { server_start: serverStart } : {}), ...(serverPid ? { server_pid: serverPid } : {}) }));
}

const TAP_GEOM_TTL = 300;
const tapGeomCache = new Map();
async function serveTapGeom(req, res) {
  let geom = { s: 'bottom', n: 0, p: [] };
  try {
    const cid = new URL(req.url, 'http://x').searchParams.get('cid') || '';
    const key = cid + '\n' + callerOwner(req), now = Date.now(), hit = tapGeomCache.get(key);
    if (hit && now - hit.at < TAP_GEOM_TTL) geom = hit.geom;
    else {
      const tty = clientTty(cid, callerOwner(req));
      let read = false;
      if (tty) {
        const head = (await clientOut(tty, TAP_HEAD_FMT)).trim();
        const w = head.split(/\s+/)[0] || '';
        if (/^@\d+$/.test(w)) {
          const rows = await tmuxOut(['list-panes', '-t', w, '-F', TAP_GEOM_FMT]);
          geom = tapGeom(head.slice(w.length), rows);
          read = !!rows.trim();
        }
      }
      for (const [k, v] of tapGeomCache) if (now - v.at >= TAP_GEOM_TTL) tapGeomCache.delete(k);
      if (read && Date.now() - now < TAP_GEOM_TTL && tapGeomCache.size < 256) tapGeomCache.set(key, { at: now, geom });
    }
  } catch (e) { geom = { s: 'bottom', n: 0, p: [] }; }
  res.writeHead(200, { ...JSON_HEADERS });
  res.end(JSON.stringify(geom));
}

function windowShell(cb) {
  tmuxRun(['show-options', '-gv', 'default-shell'], (e, out) => cb((!e && String(out || '').trim()) || process.env.SHELL || ''));
}
const shellEnvs = createEnvCache();
function newAgentWindow(agent, sName, cwd, name, done) {
  if (!WS_NAME_OK.test(sName) || (name && !/^[A-Za-z0-9._-]{1,40}$/.test(name))) return done(false);
  let isDir = false;
  try { isDir = cwd.startsWith('/') && statSync(cwd).isDirectory(); } catch (e) { isDir = false; }
  if (!isDir) return done(false, '', { error: 'bad-cwd' });
  windowShell(async (shell) => {
    if (!shellFamily(shell)) return done(false, '', { error: 'unsupported-shell' });
    const plan = async (fresh) => {
      const got = await shellEnvs.get(shell, { fresh });
      if (got.error) console.warn('[termtether/win] agent', agent, 'shell environment:', got.error);
      return { got, p: agentWindowArgv({ harness: agent, env: got.env, shell, dir: cwd, dest: sessionDest(sName), name, format: '#{session_name}:#{window_index}\t#{pane_id}' }) };
    };
    let { got, p } = await plan(false);
    if (p.error === 'cli-missing' && got.cached) ({ p } = await plan(true));
    if (p.error) return done(false, '', { error: p.error });
    tmuxRun(p.argv, (e, out) => {
      const [w, pid] = (out || '').trim().split('\t');
      if (e || !paneIdOk(pid)) return done(false, w || '', { error: 'tmux' });
      done(true, w, { pane: pid, agent });
    });
  });
}

function newWindowFacts(withAgents, cb) {
  windowShell(async (defaultShell) => {
    let etcShells = '';
    try { etcShells = readFileSync('/etc/shells', 'utf8'); } catch (e) { etcShells = ''; }
    const shells = installedShells({ etcShells, defaultShell });
    let agents = {};
    if (withAgents && shellFamily(defaultShell)) {
      const got = await shellEnvs.get(defaultShell);
      agents = installedAgents({ path: got.env && got.env.PATH });
    }
    cb({ shells, agents, defaultShell });
  });
}
function newWant(u, req) {
  const p = u.searchParams;
  const c = p.get('c'), name = p.get('wname'), n = p.get('n');
  if (c === null && name === null && n === null) return null;
  if (!req || req._ttMcp === true || req._ttRole !== ROLE_OWNER) return { error: 'owner-only' };
  return parseWant({ choice: c, name, index: n });
}
function planNew(want, target, cb) {
  if (!want) return cb({ at: '', name: '', cmd: [] });
  const at = want.index === null ? '' : String(want.index);
  if (at && !target) return cb({ error: 'no-workspace' });
  const go = () => newWindowFacts(AGENT_IDS.includes(want.choice), (f) => {
    const c = choiceCommand({ choice: want.choice, ...f });
    if (c.error) return cb({ error: c.error });
    cb({ at, name: want.name ? tmuxLiteral(want.name) : '', cmd: c.cmd });
  });
  if (!at) return go();
  tmuxRun(['list-windows', '-t', sessionDest(target), '-F', '#{window_index}'], (e, rows) => {
    if (e) return cb({ error: 'tmux' });
    return indexTaken(rows, want.index) ? cb({ error: 'number-taken' }) : go();
  });
}

const RID_TTL = 10000;
const recentNew = createRidCache({ ttl: RID_TTL });
function ridLookup(rid) { return recentNew.get(rid); }
function ridStore(rid, target) { recentNew.set(rid, target); }
const ridPending = new Map();
const ridKey = (op, own, cid, r) => (r ? [op, own, cid, r.slice(0, 64)].join('\n') : '');
function onceByRid(key, done, run) {
  if (!key) return run(done);
  const cached = ridLookup(key);
  if (cached) return done(true, cached);
  if (ridPending.has(key)) { ridPending.get(key).push(done); return; }
  const waiters = [];
  ridPending.set(key, waiters);
  run((ok, target, extra) => {
    ridPending.delete(key);
    done(ok, target, extra);
    for (const w of waiters) w(ok, target, extra);
  });
}
function serveWinAction(req, res) {
  const done = (ok, target, extra) => { res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify(Object.assign({ ok: !!ok, target: target || '' }, extra))); };
  if (req.method !== 'POST') return done(false);
  const u = new URL(req.url, 'http://x');
  const op = u.searchParams.get('op') || '', t = u.searchParams.get('t') || '';
  const own = callerOwner(req);
  if (op === 'kill' || op === 'new') console.log('[termtether/win]', op, logStr(t, 64) || '', '@' + new Date().toISOString());
  if (op === 'switch') {
    const s = (u.searchParams.get('s') || '').trim();
    if (!/^[A-Za-z0-9 ._-]{1,60}$/.test(s)) return done(false);
    const cid = u.searchParams.get('cid') || '';
    const tty = clientTty(cid, own);
    if (!tty) return done(false, '', { retry: true });
    const fin = (e) => { if (!e) noteWs(s, cid, own); done(!e, s, e && e.noClient ? { retry: true } : undefined); };
    return switchAndNote(cid, tty, s, fin);
  }
  if (op === 'newsession') {
    const name = (u.searchParams.get('name') || '').trim();
    if (!/^[A-Za-z0-9 ._-]{1,60}$/.test(name)) return done(false);
    if (isSysName(name)) return done(false, '', { error: 'reserved' });
    console.log('[termtether/win] newsession', name, '@' + new Date().toISOString());
    const nsCid = u.searchParams.get('cid') || '';
    const nsTty = clientTty(nsCid, own);
    return tmuxRun(['new-session', '-d', '-s', name, '-c', tmuxLiteral(HOME)], (e) => {
      if (e) return done(false);
      if (!nsTty) return done(true, name, { switched: false });
      switchAndNote(nsCid, nsTty, name, (err) => { if (err) return done(true, name, { switched: false }); noteWs(name, nsCid, own); done(true, name); });
    });
  }
  if (op === 'renamews') {
    const from = (u.searchParams.get('from') || '').trim();
    const name = (u.searchParams.get('name') || '').trim();
    if (!/^[A-Za-z0-9 ._-]{1,60}$/.test(from) || !/^[A-Za-z0-9 ._-]{1,60}$/.test(name)) return done(false);
    if (isSysName(name)) return done(false, '', { error: 'reserved' });
    console.log('[termtether/win] renamews', from, '->', name, '@' + new Date().toISOString());
    return tmuxRun(['display-message', '-p', '-t', from + ':', '#{session_name}'], (de, resolved) => readSysCb(tmuxRun, (sys) => {
      if (!de && sys && String(resolved || '').trim() === sys) return done(false, '', { error: 'reserved' });
      renameWs();
    }));
    function renameWs() { tmuxRun(['rename-session', '-t', from, '--', name], (e) => {
      if (!e) {
        try { if (readFileSync(LASTWS_FILE, 'utf8').trim() === from) writeLastWs(name); } catch (x) {}
        tabRecs.rename(from, name);
        try {
          const o = readNotifs(); let ch = false;
          for (const k of Object.keys(o)) { const c = k.lastIndexOf(':'); if (c > 0 && k.slice(0, c) === from) { const nk = name + k.slice(c); o[nk] = { ...o[k], win: nk }; delete o[k]; ch = true; } }
          if (ch) { writeNotifs(o); broadcastNotifs(); }
        } catch (x) {}
      }
      done(!e, name);
    }); }
  }
  if (op === 'choices') {
    if (req._ttMcp === true || req._ttRole !== ROLE_OWNER) return done(true, '', { choices: [] });
    return newWindowFacts(true, (f) => done(true, '', { choices: listChoices(f) }));
  }
  if (op === 'new') {
    const sName = (u.searchParams.get('s') || '').trim();
    const mcpNew = req._ttMcp === true;
    const nCid = mcpNew ? '' : (u.searchParams.get('cid') || '');
    const agent = u.searchParams.get('agent');
    if (agent !== null) {
      if (!mcpNew || !Object.prototype.hasOwnProperty.call(AGENT_BINS, agent)) return done(false);
      return newAgentWindow(agent, sName, u.searchParams.get('cwd') || '', u.searchParams.get('name') || '', done);
    }
    const want = newWant(u, req);
    if (want && want.error) return done(false, '', { error: want.error });
    const rid = ridKey('new', own, nCid, u.searchParams.get('rid') || '');
    return onceByRid(rid, done, (done) => {
      const create = (sess, from) => resolveWorkspace(sess, (target) => planNew(want, target, (plan) => {
        if (plan.error) return done(false, '', { error: plan.error });
        const args = ['new-window', ...(mcpNew ? ['-d'] : []), '-c', tmuxLiteral(HOME)];
        if (target) args.push('-t', sessionDest(target) + plan.at);
        if (plan.name) args.push('-n', plan.name);
        args.push('-P', '-F', mcpNew ? '#{session_name}:#{window_index}\t#{pane_id}' : '#{session_name}:#{window_index}');
        if (plan.cmd.length) args.push('--', ...plan.cmd);
        return tmuxRun(args, (e, out) => {
          const [w, pid] = (out || '').trim().split('\t');
          if (!e) { ridStore(rid, w); noteMove(nCid, from, w); }
          done(!e, w, mcpNew && paneIdOk(pid) ? { pane: pid } : undefined);
        });
      }));
      const tabOf = (from) => (from ? from.slice(0, from.lastIndexOf(':')) : '');
      const pick = (from, cb) => {
        const tab = tabOf(from);
        if (!sName || !tab) return cb(sName || tab);
        return tmuxRun(['has-session', '-t', '=' + sName], (e) => cb(e ? tab : sName));
      };
      const refuseGone = () => tmuxRun(['has-session', '-t', '=' + sName], (e) => (e ? done(false, '', { error: 'no-such-workspace' }) : create(sName, '')));
      const tty = clientTty(nCid, own);
      const noClient = () => (mcpNew ? create(sName, '') : sName ? refuseGone() : nCid ? done(false, '', { retry: true }) : create('', ''));
      if (tty) return currentWin(tty, (from) => (from ? pick(from, (sess) => create(sess, from)) : noClient()));
      return noClient();
    });
  }
  if (op === 'split') {
    const cmd = (u.searchParams.get('cmd') || '').replace(/[\n\r]/g, ' ').slice(0, 500);
    if (!cmd) return done(false);
    console.log('[termtether/win] split', logSecretText(cmd), '@' + new Date().toISOString());
    const run = (win) => tmuxRun(['split-window', '-t', win, '--', cmd], (e) => done(!e, win));
    if (/^[A-Za-z0-9 ._-]{1,60}:\d{1,4}$/.test(t)) return run(t);
    const ws = (u.searchParams.get('ws') || '').trim();
    const wsRun = () => /^[A-Za-z0-9 ._-]{1,60}$/.test(ws) ? run(ws) : done(false);
    const tty = clientTty(u.searchParams.get('cid') || '', own);
    if (tty) return clientFormat(tty, '#{session_name}:#{window_index}', (e0, w) => {
      const cw = (w || '').trim();
      return /^[A-Za-z0-9 ._-]{1,60}:\d{1,4}$/.test(cw) ? run(cw) : wsRun();
    });
    return wsRun();
  }
  if (op === 'break') {
    const rid = ridKey('break', own, u.searchParams.get('cid') || '', u.searchParams.get('rid') || '');
    console.log('[termtether/win] break', logStr(t, 64) || '', '@' + new Date().toISOString());
    return onceByRid(rid, done, (reply) => resolvePaneId(u.searchParams.get('cid') || '', t, own, (src) => {
      if (!src) return reply(false);
      const bCid = u.searchParams.get('cid') || '';
      const tty = clientTty(bCid, own);
      const run = (dest) => tmuxRun(['break-pane', '-d', '-s', src, ...dest, '-P', '-F', '#{session_name}:#{window_index}'], (e, out) => {
        const w = (out || '').trim();
        if (e) return reply(false);
        if (winTgtOk(w)) ridStore(rid, w);
        if (tty && winTgtOk(w)) return switchAndNote(bCid, tty, w, () => reply(true, w));
        reply(true, w);
      });
      if (!tty) return run([]);
      clientFormat(tty, '#{session_name}:#{window_index}', (e0, at) => {
        const sess = e0 ? '' : at.slice(0, Math.max(0, at.lastIndexOf(':')));
        return sess ? run(['-t', sessionDest(sess)]) : reply(false);
      });
    }));
  }
  if (op === 'join') {
    const dest = t;
    if (!winTgtOk(dest)) return done(false);
    const dir = joinDirFlag(u.searchParams.get('dir')) || '-v';
    const rid = ridKey('join', own, u.searchParams.get('cid') || '', u.searchParams.get('rid') || '');
    console.log('[termtether/win] join', dest, dir, '@' + new Date().toISOString());
    return onceByRid(rid, done, (reply) => resolvePaneId(u.searchParams.get('cid') || '', u.searchParams.get('src') || '', own, (src) => {
      if (!src) return reply(false);
      tmuxRun(['join-pane', dir, '-s', src, '-t', dest], (e) => {
        if (e) return reply(false);
        ridStore(rid, dest);
        const jCid = u.searchParams.get('cid') || '';
        const tty = clientTty(jCid, own);
        if (tty) return switchAndNote(jCid, tty, dest, () => reply(true, dest));
        reply(true, dest);
      });
    }));
  }
  if (op === 'pull') {
    if (!paneIdOk(t)) return done(false);
    const dir = joinDirFlag(u.searchParams.get('dir')) || '-v';
    const rid = ridKey('pull', own, u.searchParams.get('cid') || '', u.searchParams.get('rid') || '');
    console.log('[termtether/win] pull', t, dir, '@' + new Date().toISOString());
    return onceByRid(rid, done, (reply) => {
      const go = (dest) => {
        if (!winTgtOk(dest)) return reply(false);
        tmuxRun(['join-pane', dir, '-s', t, '-t', dest], (e) => {
          if (e) return reply(false);
          ridStore(rid, dest);
          reply(true, dest);
        });
      };
      const destParam = (u.searchParams.get('d') || '').trim();
      if (winTgtOk(destParam)) return go(destParam);
      const tty = clientTty(u.searchParams.get('cid') || '', own);
      if (!tty) return reply(false);
      return clientFormat(tty, '#{session_name}:#{window_index}', (e0, w) => (!e0 && winTgtOk(w) ? go(w) : reply(false)));
    });
  }
  if (op === 'swap') {
    if (!paneIdOk(t)) return done(false);
    console.log('[termtether/win] swap', t, '@' + new Date().toISOString());
    return resolvePaneId(u.searchParams.get('cid') || '', u.searchParams.get('src') || '', own, (src) => {
      if (!src) return done(false);
      if (src === t) return done(false);
      tmuxRun(['swap-pane', '-s', src, '-t', t], (e) => done(!e, t));
    });
  }
  if (op === 'pane') {
    const a = u.searchParams.get('a') || '';
    if (!PANE_ACTIONS.includes(a)) return done(false);
    const cid = u.searchParams.get('cid') || '';
    const rid = ridKey('pane', own, cid, u.searchParams.get('rid') || '');
    return onceByRid(rid, done, (reply) => {
      const tty = clientTty(cid, own);
      if (!tty) return reply(false, '', { retry: true });
      return clientFormat(tty, '#{pane_id}\t#{session_name}:#{window_index}\t#{window_panes}', (e0, out) => {
        const [pane, win, n] = String(out || '').split('\t');
        if (e0 || !paneIdOk(pane) || !winTgtOk(win)) return reply(false);
        console.log('[termtether/win] pane', a, pane, win, '@' + new Date().toISOString());
        const fin = (ok, target) => { if (ok) ridStore(rid, target); reply(ok, target); };
        if (a === 'next') {
          return tmuxRun(['list-panes', '-t', pane, '-F', '#{pane_id}'], (e1, ids) => {
            const to = e1 ? '' : nextPaneId(ids, pane);
            if (!to) return reply(false, pane);
            tmuxRun(['select-pane', '-t', to], (e2) => fin(!e2, to));
          });
        }
        tmuxRun(paneActionArgv(a, pane), (e) => {
          if (!e && a === 'kill' && Number(n) === 1) clearNotif(win);
          fin(!e, pane);
        });
      });
    });
  }
  if (op === 'layout' || op === 'panecount') {
    const l = u.searchParams.get('l') || '';
    if (op === 'layout' && !layoutArgv(l, 'x:0')) return done(false);
    const tty = clientTty(u.searchParams.get('cid') || '', own);
    if (!tty) return done(false);
    return clientFormat(tty, '#{session_name}:#{window_index}\t#{window_panes}', (e0, out) => {
      const [w, n] = String(out || '').split('\t');
      const panes = Number(n) || 0;
      if (e0 || !winTgtOk(w)) return done(false);
      if (op === 'panecount') return done(true, w, { panes });
      if (panes < 2) return done(false, w, { panes });
      console.log('[termtether/win] layout', l, w, '@' + new Date().toISOString());
      tmuxRun(layoutArgv(l, w), (e) => done(!e, w, { panes }));
    });
  }
  if (!/^[A-Za-z0-9 ._-]{1,60}:\d{1,4}$/.test(t)) return done(false);
  if (op === 'kill') return tmuxRun(['kill-window', '-t', t], (e) => { if (!e) clearNotif(t); done(!e); });
  if (op === 'rename') {
    const name = (u.searchParams.get('name') || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 40);
    if (!name) return done(false);
    return tmuxRun(['rename-window', '-t', t, '--', tmuxLiteral(name)], (e) => done(!e));
  }
  if (op === 'pin') {
    const on = u.searchParams.get('on') !== '0';
    return tmuxRun(on ? ['set-option', '-w', '-t', t, '@tt_pin', '1'] : ['set-option', '-w', '-u', '-t', t, '@tt_pin'], (e) => done(!e, t, { pinned: on }));
  }
  if (op === 'move') {
    const n = parseInt(u.searchParams.get('n') || '', 10);
    if (!(n >= 0 && n <= 999)) return done(false);
    return tmuxRun(['move-window', '-s', t, '-t', t.split(':')[0] + ':' + n], (e) => done(!e));
  }
  if (op === 'movews') {
    const s = (u.searchParams.get('s') || '').trim();
    if (!/^[A-Za-z0-9 ._-]{1,60}$/.test(s)) return done(false);
    console.log('[termtether/win] movews', t, '->', s, '@' + new Date().toISOString());
    return tmuxRun(['move-window', '-s', t, '-t', sessionDest(s)], (e) => done(!e));
  }
  done(false);
}
function noteMove(cid, from, to) {
  if (cid && lastWinOk(from) && lastWinOk(to)) lastWins.noteSwitch(cid, from, to);
}
function switchAndNote(cid, tty, target, cb) {
  currentWin(tty, (from) => switchClientTo(tty, target, (err) => {
    if (!err && lastWinOk(from)) markSeen(from);
    if (err || !cid || !lastWinOk(from)) return cb(err);
    currentWin(tty, (to) => { noteMove(cid, from, to); cb(err); });
  }));
}

function selectWindow(req, res) {
  if (req.method !== 'POST') { res.writeHead(405, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
  let t = '';
  try { t = new URL(req.url, 'http://x').searchParams.get('t') || ''; } catch (e) {}
  if (!winTgtOk(t)) { res.writeHead(400, { ...JSON_HEADERS }); return res.end('{"ok":false,"error":"bad target"}'); }
  const cid = new URL(req.url, 'http://x').searchParams.get('cid') || '';
  const tty = clientTty(cid, callerOwner(req));
  const notYet = () => { res.writeHead(409, { ...JSON_HEADERS }); res.end('{"ok":false,"retry":true,"error":"client not registered"}'); };
  if (!tty) return notYet();
  const q = new URL(req.url, 'http://x').searchParams, pane = q.get('pane') || '';
  const finish = (err) => {
    if (err && err.noClient) return notYet();
    if (!err) { noteWs(t.split(':')[0], cid, callerOwner(req)); clearNotif(t); markSeen(t); }
    res.writeHead(err ? 500 : 200, { ...JSON_HEADERS });
    res.end(JSON.stringify(!err && pane ? { ok: true, target: t } : { ok: !err }));
  };
  if (pane) {
    if (!paneIdOk(pane)) { res.writeHead(400, { ...JSON_HEADERS }); return res.end('{"ok":false,"error":"bad pane"}'); }
    return tmuxRun(['display-message', '-p', '-t', pane, '#{pane_id} #{pid} #{session_name}:#{window_index}'], (e, out) => {
      const [, id, pid, at] = /^(%\d+) (\d+) (.+)$/.exec(String(out || '').trim()) || [];
      if (e || id !== pane || (q.get('srv') || pid) !== pid || !winTgtOk(at)) { res.writeHead(410, { ...JSON_HEADERS }); return res.end('{"ok":false,"gone":true}'); }
      t = at;
      switchAndNote(cid, tty, pane, finish);
    });
  }
  switchAndNote(cid, tty, t, finish);
}

function jumpLastWindow(req, res) {
  if (req.method !== 'POST') { res.writeHead(405, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
  let cid = '';
  try { cid = new URL(req.url, 'http://x').searchParams.get('cid') || ''; } catch (e) {}
  const reply = (obj, code) => { res.writeHead(code || 200, { ...JSON_HEADERS }); res.end(JSON.stringify(obj)); };
  if (!cid) return reply({ ok: true, noop: true });
  const tty = clientTty(cid, callerOwner(req));
  if (!tty) return reply({ ok: true, noop: true });
  currentWin(tty, (here) => {
    if (!here) return reply({ ok: true, noop: true });
    tmuxRun(['list-windows', '-a', '-F', '#{session_name}:#{window_index}'], (e, out) => {
      const live = new Set(String(out || '').split('\n').map((s) => s.trim()).filter(lastWinOk));
      const t = lastWins.pickJump(cid, (x) => live.has(x), here);
      if (!t) return reply({ ok: true, noop: true });
      switchAndNote(cid, tty, t, (err) => {
        if (!err) { noteWs(t.split(':')[0], cid, callerOwner(req)); clearNotif(t); markSeen(t); }
        reply(err ? { ok: false } : { ok: true, target: t }, err ? 500 : 200);
      });
    });
  });
}

function serveLastWs(req, res) {
  const cid = new URL(req.url, 'http://x').searchParams.get('cid') || '', own = callerOwner(req);
  const tty = clientTty(cid, own);
  clientFormat(tty, '#{session_name}', (e, live) => {
    let ws = !e && live ? live : '', from = ws ? 'client' : '';
    if (from === 'client' && tabRecs.read(cid, own) !== live && tabRecs.note(cid, own, live)) {
      clientFormat(tty, IDENT_FMT, (e2, at) => { if (!e2 && at) tabRecs.ident(cid, own, at, live); });
    }
    if (!ws && (ws = tabRecs.read(cid, own))) from = 'record';
    if (!ws) { try { ws = readFileSync(LASTWS_FILE, 'utf8').trim(); } catch (x) {} if (ws) from = 'last-ws'; }
    res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify({ ws: ws || 'main', from: from || 'default' }));
  });
}

registerRoutes('windows-api.mjs', [
  { path: '/__termtether/windows', handler: serveWindows, async: true },
  { path: '/__termtether/panes', handler: servePanes, async: true },
  { path: '/__termtether/tapgeom', handler: serveTapGeom, async: true },
  { path: '/__termtether/select', handler: selectWindow },
  { path: '/__termtether/last', handler: jumpLastWindow },
  { path: '/__termtether/win', handler: serveWinAction },
  { path: '/__termtether/lastws', handler: serveLastWs },
]);

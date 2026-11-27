import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { HOME, TMUX_SOCKET } from './config.mjs';
import { parseClientFile, clientTty, resolvePaneId, tmuxRun, tmuxP, switchClientTo, currentWin } from './tmux.mjs';
import { callerOwner } from './client-owner.mjs';
import { createRidCache } from './rid-cache.mjs';
import { createTabRecords } from './tab-record.mjs';
import { createLastWinStore, winOk as lastWinOk } from './last-win.mjs';
import { chooseWorkspace, parseSessionRows, WS_NAME_OK, NAME_ROWS_FMT, parseNameRows, sessionDest } from './workspace.mjs';
import { paneIdOk, winTgtOk, joinDirFlag, parsePaneRows, layoutArgv, tmuxLiteral } from './pane-target.mjs';
import { isStatusLine, winState, activityTs } from './win-state.mjs';
import { AGENT_FIELDS_FMT, AGENT_FIELDS_N, parseAgentFields, foldAgentStates } from './agent-state.mjs';
import { runKind, exitCode, doneUnseen, lookedAfter, markSeen } from './win-glance.mjs';
import { logStr, logSecretText } from './log-safe.mjs';
import { JSON_HEADERS } from './http-util.mjs';
import { readNotifs, writeNotifs, broadcastNotifs, clearNotif } from './notifs.mjs';
import { registerRoutes } from './route-registry.mjs';
import { TAP_HEAD_FMT, TAP_GEOM_FMT, tapGeom } from './path-link.mjs';
import { agentCostFor } from './agent-cost.mjs';

export { serveWindows, servePanes, serveTapGeom, serveWinAction, selectWindow, jumpLastWindow, serveLastWs, serveWindowsData, resolveWorkspace };

let _started = false;

export function startWindowsApi({ sweepMs = 60_000 } = {}) {
  if (_started) throw new Error('windows-api: startWindowsApi() called twice');
  _started = true;
  setInterval(sweepStaleClients, sweepMs).unref();
  return sweepStaleClients();
}

const LASTWS_FILE = TMUX_SOCKET.lastWsFile;
function writeLastWs(s) { try { if (/^[A-Za-z0-9 ._-]{1,60}$/.test(s)) { mkdirSync(TMUX_SOCKET.termDir, { recursive: true }); writeFileSync(LASTWS_FILE, s); } } catch (e) {} }
const tabRecs = createTabRecords(TMUX_SOCKET.termDir);
function noteWs(s, cid, own) { writeLastWs(s); tabRecs.note(cid, own, s); }
const CLIENTS_DIR = TMUX_SOCKET.clientsDir;

function resolveWorkspace(want, cb) {
  const named = WS_NAME_OK.test(String(want || ''));
  const list = (wantExists) => tmuxRun(['list-sessions', '-F', '#{session_attached} #{session_name}'], (e, out) => {
    cb(chooseWorkspace(e ? [] : parseSessionRows(out), named ? want : '', wantExists));
  });
  if (!named) return list(false);
  tmuxRun(['has-session', '-t', '=' + want], (e) => list(!e));
}

const cap2lines = (cap) => cap.split('\n').map((s) => s.replace(/\s+$/, '')).filter((s) => /\w/.test(s));

const lastWins = createLastWinStore();

async function sweepStaleClients() {
  let names;
  try { names = readdirSync(CLIENTS_DIR); } catch (e) { return; }
  const live = names.length
    ? new Set((await tmuxP(['list-clients', '-F', '#{client_tty}\t#{client_pid}'])).split('\n').map((l) => l.trim()).filter(Boolean))
    : new Set();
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

async function serveWindowsData(waitUp) {
  const lw = ['list-windows', '-a', '-F', '#{session_name}\t#{window_index}\t#{window_name}\t#{window_active}\t#{window_panes}\t#{window_bell_flag}\t#{window_silence_flag}\t#{window_activity_flag}\t#{pane_current_command}\t#{window_activity}\t#{session_attached}\t#{@tt_exit}\t#{session_activity}'];
  const out = waitUp ? await listWindowsWhenUp(lw) : await tmuxP(lw);
  if (!out) return null;
  const windows = out.split('\n').filter(Boolean).map((l) => {
    const f = l.split('\t');
    return { session: f[0], index: Number(f[1]), name: f[2] || '', active: f[3] === '1', panes: Number(f[4]) || 1,
      bell: f[5] === '1', silence: f[6] === '1', activity: f[7] === '1', cmd: f[8] || '', activityTs: Number(f[9]) || 0,
      attached: Number(f[10]) > 0, exitRaw: f[11], sessionActivity: Number(f[12]) || 0 };
  });
  const noise = /auto[- ]?mode|shift\+tab|ctrl\+|esc to|⏵⏵|◯|› for|← for|tab to|tokens?\b|context left/i;
  const promptish = (s) => /[❯➜$#»λ%]\s*$/.test(s) || /\b\d{1,2}:\d{2}\s*$/.test(s);
  await Promise.all(windows.map(async (w) => {
    const all = cap2lines(await tmuxP(['capture-pane', '-p', '-t', w.session + ':' + w.index]));
    const isShell = /sh$|fish$/.test(w.cmd);
    if (!isShell) {
      for (let i = all.length - 1; i >= 0; i--) {
        if (isStatusLine(all[i])) { w.thinking = true; w.preview = all[i].replace(/^\s+/, '').slice(0, 100); return; }
      }
    }
    const meaty = all.filter((s) => !noise.test(s));
    let pool = meaty.length ? meaty : all;
    if (isShell) {
      let j = pool.length - 1;
      while (j > 0 && promptish(pool[j])) j--;
      pool = pool.slice(0, j + 1);
    }
    w.preview = ((pool.length ? pool : (meaty.length ? meaty : all)).pop() || '').replace(/^\s+/, '').slice(0, 100);
  }));
  const byWin = agentStatesByWindow(await tmuxP(['list-panes', '-a', '-F', '#{session_name}\t#{window_index}\t' + AGENT_FIELDS_FMT]));
  const pending = readNotifs();
  const nowS = Math.floor(Date.now() / 1000);
  for (const w of windows) {
    const hook = foldAgentStates(byWin.get(w.session + ':' + w.index));
    if (hook) w.agentState = hook;
    w.state = winState(w, (pending[w.session + ':' + w.index] || {}).kind, nowS);
    w.run = runKind(w.cmd, hook);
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
    const out = await tmuxP(['list-windows', '-a', '-F', NAME_ROWS_FMT]);
    if (!out) { res.writeHead(500, { ...JSON_HEADERS }); return res.end('{"windows":[],"error":"tmux unavailable"}'); }
    res.writeHead(200, { ...JSON_HEADERS });
    return res.end(JSON.stringify(Object.assign({ names: true }, parseNameRows(out))));
  }
  const windows = await serveWindowsData(true);
  if (!windows) { res.writeHead(500, { ...JSON_HEADERS }); return res.end('{"windows":[],"error":"tmux unavailable"}'); }
  const sessions = (await tmuxP(['list-sessions', '-F', '#{session_name}'])).split('\n').filter(Boolean);
  let current = (await tmuxP(['display-message', '-p', '#{client_session}'])).trim();
  if (!current || !sessions.includes(current)) current = sessions[0] || 'main';
  res.writeHead(200, { ...JSON_HEADERS });
  const body = { windows, sessions, current, now: Math.floor(Date.now() / 1000) };
  if (agentCostFor(req)) body.agentCost = true;
  res.end(JSON.stringify(body));
}

const PANE_LIST_FMT = '#{session_name}\t#{window_index}\t#{window_name}\t#{pane_id}\t#{pane_index}\t#{pane_active}\t#{pane_current_command}\t#{window_panes}\t#{pane_pid}\t' + AGENT_FIELDS_FMT;
const PANE_LIST_N = 9;
function agentStatesByWindow(out) {
  const m = new Map();
  for (const l of String(out || '').split('\n')) {
    if (!l) continue;
    const f = l.split('\t');
    const s = parseAgentFields(f.slice(2, 2 + AGENT_FIELDS_N));
    if (!s) continue;
    const k = f[0] + ':' + f[1];
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(s);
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
  const out = await tmuxP(['list-panes', '-a', '-F', PANE_LIST_FMT]);
  const panes = parsePaneRows(out);
  const hooks = agentStatesByPane(out);
  for (const p of panes) { const s = hooks.get(p.id); if (s) p.agentState = s; }
  await Promise.all(panes.map(async (p) => {
    const all = cap2lines(await tmuxP(['capture-pane', '-p', '-t', p.id]));
    p.preview = ((all.length ? all : ['']).pop() || '').replace(/^\s+/, '').slice(0, 100);
  }));
  let mine = '';
  try {
    const cid = new URL(req.url, 'http://x').searchParams.get('cid') || '';
    const tty = clientTty(cid, callerOwner(req));
    if (tty) mine = (await tmuxP(['display-message', '-c', tty, '-p', '#{pane_id}'])).trim();
  } catch (e) { mine = ''; }
  if (!paneIdOk(mine)) mine = '';
  for (const p of panes) p.mine = p.id === mine;
  res.writeHead(200, { ...JSON_HEADERS });
  res.end(JSON.stringify({ panes, mine }));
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
        const head = (await tmuxP(['display-message', '-c', tty, '-p', TAP_HEAD_FMT])).trim();
        const w = head.split(/\s+/)[0] || '';
        if (/^@\d+$/.test(w)) {
          const rows = await tmuxP(['list-panes', '-t', w, '-F', TAP_GEOM_FMT]);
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

const RID_TTL = 10000;
const recentNew = createRidCache({ ttl: RID_TTL });
function ridLookup(rid) { return recentNew.get(rid); }
function ridStore(rid, target) { recentNew.set(rid, target); }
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
    console.log('[termtether/win] renamews', from, '->', name, '@' + new Date().toISOString());
    return tmuxRun(['rename-session', '-t', from, '--', name], (e) => {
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
    });
  }
  if (op === 'new') {
    const sName = (u.searchParams.get('s') || '').trim();
    const rid = (u.searchParams.get('rid') || '').slice(0, 64);
    const cached = ridLookup(rid);
    if (cached) return done(true, cached);
    const mcpNew = req._ttMcp === true;
    const nCid = mcpNew ? '' : (u.searchParams.get('cid') || '');
    const create = (sess, from) => resolveWorkspace(sess, (target) => {
      const args = ['new-window', ...(mcpNew ? ['-d'] : []), '-c', tmuxLiteral(HOME)];
      if (target) args.push('-t', sessionDest(target));
      args.push('-P', '-F', mcpNew ? '#{session_name}:#{window_index}\t#{pane_id}' : '#{session_name}:#{window_index}');
      return tmuxRun(args, (e, out) => {
        const [w, pid] = (out || '').trim().split('\t');
        if (!e) { ridStore(rid, w); noteMove(nCid, from, w); }
        done(!e, w, mcpNew && paneIdOk(pid) ? { pane: pid } : undefined);
      });
    });
    const tabOf = (from) => (from ? from.slice(0, from.lastIndexOf(':')) : '');
    const pick = (from, cb) => {
      const tab = tabOf(from);
      if (!sName || !tab) return cb(sName || tab);
      return tmuxRun(['has-session', '-t', '=' + sName], (e) => cb(e ? tab : sName));
    };
    const tty = clientTty(nCid, own);
    if (tty) return currentWin(tty, (from) => pick(from, (sess) => create(sess, from)));
    return create(sName, '');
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
    if (tty) return tmuxRun(['display-message', '-c', tty, '-p', '#{session_name}:#{window_index}'], (e0, w) => {
      const cw = (w || '').trim();
      return /^[A-Za-z0-9 ._-]{1,60}:\d{1,4}$/.test(cw) ? run(cw) : wsRun();
    });
    return wsRun();
  }
  if (op === 'break') {
    const rid = (u.searchParams.get('rid') || '').slice(0, 64);
    const cached = ridLookup(rid);
    if (cached) return done(true, cached);
    console.log('[termtether/win] break', logStr(t, 64) || '', '@' + new Date().toISOString());
    return resolvePaneId(u.searchParams.get('cid') || '', t, own, (src) => {
      if (!src) return done(false);
      tmuxRun(['break-pane', '-d', '-s', src, '-P', '-F', '#{session_name}:#{window_index}'], (e, out) => {
        const w = (out || '').trim();
        if (e) return done(false);
        if (winTgtOk(w)) ridStore(rid, w);
        const bCid = u.searchParams.get('cid') || '';
        const tty = clientTty(bCid, own);
        if (tty && winTgtOk(w)) return switchAndNote(bCid, tty, w, () => done(true, w));
        done(true, w);
      });
    });
  }
  if (op === 'join') {
    const dest = t;
    if (!winTgtOk(dest)) return done(false);
    const dir = joinDirFlag(u.searchParams.get('dir')) || '-v';
    const rid = (u.searchParams.get('rid') || '').slice(0, 64);
    const cached = ridLookup(rid);
    if (cached) return done(true, cached);
    console.log('[termtether/win] join', dest, dir, '@' + new Date().toISOString());
    return resolvePaneId(u.searchParams.get('cid') || '', u.searchParams.get('src') || '', own, (src) => {
      if (!src) return done(false);
      tmuxRun(['join-pane', dir, '-s', src, '-t', dest], (e) => {
        if (e) return done(false);
        ridStore(rid, dest);
        const jCid = u.searchParams.get('cid') || '';
        const tty = clientTty(jCid, own);
        if (tty) return switchAndNote(jCid, tty, dest, () => done(true, dest));
        done(true, dest);
      });
    });
  }
  if (op === 'pull') {
    if (!paneIdOk(t)) return done(false);
    const dir = joinDirFlag(u.searchParams.get('dir')) || '-v';
    const rid = (u.searchParams.get('rid') || '').slice(0, 64);
    const cached = ridLookup(rid);
    if (cached) return done(true, cached);
    console.log('[termtether/win] pull', t, dir, '@' + new Date().toISOString());
    const go = (dest) => {
      if (!winTgtOk(dest)) return done(false);
      tmuxRun(['join-pane', dir, '-s', t, '-t', dest], (e) => {
        if (e) return done(false);
        ridStore(rid, dest);
        done(true, dest);
      });
    };
    const destParam = (u.searchParams.get('d') || '').trim();
    if (winTgtOk(destParam)) return go(destParam);
    const tty = clientTty(u.searchParams.get('cid') || '', own);
    if (!tty) return done(false);
    return tmuxRun(['display-message', '-c', tty, '-p', '#{session_name}:#{window_index}'], (e0, w) => {
      const dest = (w || '').trim();
      return winTgtOk(dest) ? go(dest) : done(false);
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
  if (op === 'layout' || op === 'panecount') {
    const l = u.searchParams.get('l') || '';
    if (op === 'layout' && !layoutArgv(l, 'x:0')) return done(false);
    const tty = clientTty(u.searchParams.get('cid') || '', own);
    if (!tty) return done(false);
    return tmuxRun(['display-message', '-c', tty, '-p', '#{session_name}:#{window_index}\t#{window_panes}'], (e0, out) => {
      const [w, n] = String(out || '').trim().split('\t');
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
  const finish = (err) => {
    if (err && err.noClient) return notYet();
    if (!err) { noteWs(t.split(':')[0], cid, callerOwner(req)); clearNotif(t); markSeen(t); }
    res.writeHead(err ? 500 : 200, { ...JSON_HEADERS });
    res.end(JSON.stringify({ ok: !err }));
  };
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
  let ws = 'main'; try { ws = readFileSync(LASTWS_FILE, 'utf8').trim() || 'main'; } catch (e) {}
  res.writeHead(200, { ...JSON_HEADERS }); return res.end(JSON.stringify({ ws }));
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

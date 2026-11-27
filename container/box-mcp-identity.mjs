import { execFile, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PANE_ID_RE = /^%\d{1,6}$/;

const SESSION_RE = /^[A-Za-z0-9 ._-]{1,60}$/;
const OWNER_TOOLS = Object.freeze([
  'share_list', 'share_remove', 'sign_out_all',
  'update_now', 'set_autoupdate', 'get_settings', 'set_setting',
]);
const OWNER_SET = new Set(OWNER_TOOLS);
const STATE_TOOLS = Object.freeze([
  'list_snippets', 'add_snippet', 'update_snippet', 'remove_snippet',
  'add_forward', 'set_forward', 'remove_forward',
]);
const STATE_SET = new Set(STATE_TOOLS);
const TMUX_TOOLS = Object.freeze(['tmux_info', 'tmux_set_option']);
const TMUX_SET = new Set(TMUX_TOOLS);
const PEOPLE_TOOLS = Object.freeze(['list_people', 'lookup_person', 'untrust_person', 'refuse_request']);
const PEOPLE_SET = new Set(PEOPLE_TOOLS);
const OWNER_GATED = (n) => OWNER_SET.has(n) || STATE_SET.has(n) || TMUX_SET.has(n) || PEOPLE_SET.has(n);

let detector = undefined;

function cleanLabel(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);
}

export function uidFromStatus(text) {
  const m = /^Uid:\s+(\d+)\s+(\d+)\s+/m.exec(String(text || ''));
  if (!m) return null;
  const real = Number(m[1]);
  const effective = Number(m[2]);
  if (!Number.isSafeInteger(real) || !Number.isSafeInteger(effective)) return null;
  return { real, effective };
}

export function ppidFromStat(stat) {
  const s = String(stat || '');
  const r = s.lastIndexOf(')');
  if (r < 0) return null;
  const rest = s.slice(r + 2).trim().split(/\s+/);
  const n = Number(rest[1]);
  return Number.isSafeInteger(n) ? n : null;
}

export function readProcLinux(pid, procRoot = '/proc', fs = nodeFs) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  const id = String(pid);
  if (!/^[1-9]\d*$/.test(id)) return null;
  let stat, status;
  try {
    stat = fs.readFileSync(`${procRoot}/${id}/stat`, 'utf8');
    status = fs.readFileSync(`${procRoot}/${id}/status`, 'utf8');
  } catch {
    return null;
  }
  const ppid = ppidFromStat(stat);
  const uid = uidFromStatus(status);
  if (ppid == null || !uid) return null;
  return { ppid, uid: uid.effective, realUid: uid.real };
}

const SS_ROW_RE = /^(u_str|u_dgr|u_seq)\s+([A-Z][A-Z0-9-]*)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(\S+)\s+(\d+)(?:\s+users:\(((?:\(".{0,15}?",pid=\d+,fd=\d+\),)*\(".{0,15}?",pid=\d+,fd=\d+\))\))?\s*$/;
const SS_CONTROL_RE = /[\u0000-\u0009\u000b-\u001f\u007f]/;

export function parseSsUnix(text) {
  const rows = [];
  for (const line of String(text || '').split('\n')) {
    if (line === '' || SS_CONTROL_RE.test(line)) continue;
    const m = SS_ROW_RE.exec(line);
    if (!m) continue;
    const pidM = m[9] ? /,pid=(\d+),fd=\d+\)/.exec(m[9]) : null;
    const pid = pidM ? Number(pidM[1]) : null;
    rows.push({
      netid: m[1],
      state: m[2],
      path: m[5],
      local: m[6],
      peer: m[8],
      pid: Number.isSafeInteger(pid) && pid > 1 ? pid : null,
    });
  }
  return rows;
}

export function ssSafePath(path) {
  return typeof path === 'string' && path !== '' && !/[\s\u0000-\u001f\u007f]/.test(path);
}

async function inodeOf(fd, readlink) {
  let text = '';
  try { text = String(await readlink(`/proc/self/fd/${fd}`)); } catch { return ''; }
  const m = /^socket:\[(\d+)\]$/.exec(text);
  return m ? m[1] : '';
}

async function holdsInode(pid, inode, procRoot, readdir, readlink) {
  const id = String(pid);
  if (!/^[1-9]\d*$/.test(id) || !/^\d+$/.test(String(inode))) return false;
  let fds;
  try { fds = await readdir(`${procRoot}/${id}/fd`); } catch { return false; }
  if (!Array.isArray(fds)) return false;
  for (const fd of fds) {
    if (!/^\d+$/.test(String(fd))) continue;
    try {
      if (String(await readlink(`${procRoot}/${id}/fd/${fd}`)) === `socket:[${inode}]`) return true;
    } catch { /* empty */ }
  }
  return false;
}

export async function findPeerPid({ peerInode, ssPid, hintPid, procRoot, readdir, readlink }) {
  if (!/^\d+$/.test(String(peerInode || ''))) return null;
  const tryPid = async (pid) => ((await holdsInode(pid, peerInode, procRoot, readdir, readlink)) ? Number(pid) : null);
  const fromSs = await tryPid(ssPid);
  if (fromSs) return fromSs;
  const fromHint = hintPid !== ssPid ? await tryPid(hintPid) : null;
  if (fromHint) return fromHint;
  let names;
  try { names = await readdir(procRoot); } catch { return null; }
  if (!Array.isArray(names)) return null;
  for (const name of names) {
    if (!/^[1-9]\d*$/.test(String(name))) continue;
    if (Number(name) === ssPid || Number(name) === hintPid) continue;
    const found = await tryPid(name);
    if (found) return found;
  }
  return null;
}

export const SS_MAX_BYTES = 16 * 1024 * 1024;
export const SS_TIMEOUT_MS = 2000;

export function runSsAsync(args, run = execFile) {
  return new Promise((resolve) => {
    try {
      run('ss', args, { encoding: 'utf8', timeout: SS_TIMEOUT_MS, maxBuffer: SS_MAX_BYTES, shell: false }, (err, stdout) => {
        if (err) resolve({ status: Number.isInteger(err.code) ? err.code : 1, stdout: String(stdout || ''), error: err });
        else resolve({ status: 0, stdout: String(stdout || '') });
      });
    } catch (e) {
      resolve({ status: 1, stdout: '', error: e });
    }
  });
}

export const PEER_QUEUE_MAX = 64;

export function createPeerQueue({ max = PEER_QUEUE_MAX } = {}) {
  let tail = Promise.resolve();
  let count = 0;
  return {
    get size() { return count; },
    run(fn) {
      if (count >= max) {
        const err = new Error('peer lookup queue is full');
        err.code = 'busy';
        return Promise.reject(err);
      }
      count++;
      const p = tail.then(() => fn());
      tail = p.then(() => {}, () => {});
      return p.finally(() => { count--; });
    },
  };
}

export async function linuxPeerCred({ fd, hintPid, socketPath, deps = {} } = {}) {
  const readlink = deps.readlink || nodeFs.promises.readlink;
  const readdir = deps.readdir || nodeFs.promises.readdir;
  const readProc = deps.readProc || ((pid) => readProcLinux(pid, deps.procRoot || '/proc', deps.fs || nodeFs));
  const spawn = deps.spawn || ((args) => runSsAsync(args));
  if (!Number.isInteger(fd) || fd < 0) return { unverifiable: true, reason: 'fd' };
  if (socketPath !== undefined && !ssSafePath(socketPath)) return { unverifiable: true, reason: 'socket-path' };
  const inode = await inodeOf(fd, readlink);
  if (!inode) return { unverifiable: true, reason: 'inode' };
  let ss;
  try { ss = await spawn(['-x', '-n', '-p', '-H']); } catch { return { unverifiable: true, reason: 'ss' }; }
  if (!ss || ss.error || ss.status !== 0 || typeof ss.stdout !== 'string') {
    return { unverifiable: true, reason: 'ss' };
  }
  const rows = parseSsUnix(ss.stdout);
  const pair = (r) => r.netid === 'u_str' && r.state === 'ESTAB';
  const ours = rows.filter((r) => r.local === inode);
  if (ours.length !== 1 || !pair(ours[0]) || !/^[1-9]\d*$/.test(ours[0].peer) || ours[0].peer === inode) {
    return { unverifiable: true, reason: 'peer' };
  }
  const peers = rows.filter((r) => r.local === ours[0].peer);
  if (peers.length !== 1 || !pair(peers[0]) || peers[0].peer !== inode) return { unverifiable: true, reason: 'peer' };
  const peerRow = peers[0];
  const pid = await findPeerPid({
    peerInode: peerRow.local,
    ssPid: peerRow.pid,
    hintPid,
    procRoot: deps.procRoot || '/proc',
    readdir,
    readlink,
  });
  if (!pid) return { unverifiable: true, reason: 'peer' };
  const proc = readProc(pid);
  if (!proc || !Number.isSafeInteger(proc.uid)) return { unverifiable: true, reason: 'uid' };
  return { pid, uid: proc.uid, realUid: Number.isSafeInteger(proc.realUid) ? proc.realUid : proc.uid };
}

const PEER_CRED_LINE = /^pid=([1-9]\d{0,9}) uid=(\d{1,10}) ruid=(\d{1,10})\n$/;

export function parsePeerCred(text) {
  const s = String(text ?? '');
  if (s.length === 0 || s.length > 80 || s.includes('\0')) return null;
  const m = PEER_CRED_LINE.exec(s);
  if (!m) return null;
  const pid = Number(m[1]);
  const uid = Number(m[2]);
  const realUid = Number(m[3]);
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  if (!Number.isSafeInteger(uid) || uid < 0) return null;
  if (!Number.isSafeInteger(realUid) || realUid < 0) return null;
  return { pid, uid, realUid };
}

function helperOk(helper) {
  return typeof helper === 'string' && helper.startsWith('/') && helper.length < 4096 && !helper.includes('\0');
}

export function peerCredHelperPath({ helper, env = process.env } = {}) {
  if (typeof helper === 'string' && helper.length) return helper;
  const fromEnv = env && typeof env.TT_BOX_MCP_PEERCRED === 'string' ? env.TT_BOX_MCP_PEERCRED : '';
  if (fromEnv) return fromEnv;
  return fileURLToPath(new URL('./box-mcp-peercred', import.meta.url));
}

export function darwinPeerCred({ fd, helper, deps = {} } = {}) {
  const exists = deps.existsSync || nodeFs.existsSync;
  if (!helperOk(helper) || !exists(helper)) return { unverifiable: true, reason: 'helper' };
  if (!Number.isInteger(fd) || fd < 0) return { unverifiable: true, reason: 'fd' };
  const spawn = deps.spawn || ((bin, args, opt) => spawnSync(bin, args, opt));
  let out;
  try {
    out = spawn(helper, ['3'], {
      encoding: 'utf8',
      timeout: 2000,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe', fd],
      windowsHide: true,
    });
  } catch {
    return { unverifiable: true, reason: 'helper' };
  }
  if (!out || out.error || out.status !== 0 || typeof out.stdout !== 'string') {
    return { unverifiable: true, reason: 'helper' };
  }
  const parsed = parsePeerCred(out.stdout);
  if (!parsed) return { unverifiable: true, reason: 'helper' };
  return parsed;
}

const PS_PROC_LINE = /^(\d+)\s+(\d+)\s+(\d+)$/;

export function parsePsProc(text) {
  const lines = String(text ?? '').split('\n').filter((l) => l.trim() !== '');
  if (lines.length !== 1) return null;
  const m = PS_PROC_LINE.exec(lines[0].trim());
  if (!m) return null;
  const ppid = Number(m[1]);
  const uid = Number(m[2]);
  const realUid = Number(m[3]);
  if (!Number.isSafeInteger(ppid) || ppid < 0) return null;
  if (!Number.isSafeInteger(uid) || uid < 0) return null;
  if (!Number.isSafeInteger(realUid) || realUid < 0) return null;
  return { ppid, uid, realUid };
}

export function readProcDarwin(pid, deps = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  const spawn = deps.spawn || ((args, opt) => spawnSync('ps', args, opt));
  let out;
  try {
    out = spawn(['-p', String(pid), '-o', 'ppid=,uid=,ruid='], {
      encoding: 'utf8',
      timeout: 2000,
      shell: false,
      windowsHide: true,
    });
  } catch {
    return null;
  }
  if (!out || out.error || out.status !== 0 || typeof out.stdout !== 'string') return null;
  return parsePsProc(out.stdout);
}

export function peerOfSocket(sock, opt = {}) {
  if (typeof opt.peerCred === 'function') {
    try { return opt.peerCred(sock) || { unverifiable: true, reason: 'peer' }; }
    catch { return { unverifiable: true, reason: 'peer' }; }
  }
  const platform = opt.platform || process.platform;
  const fd = sock && sock._handle ? sock._handle.fd : null;
  if (platform === 'linux') {
    const hintPid = Number.isSafeInteger(opt.hintPid) ? opt.hintPid : null;
    return linuxPeerCred({ fd, hintPid, socketPath: opt.socketPath, deps: opt.deps });
  }
  if (platform === 'darwin') {
    const helper = peerCredHelperPath({ helper: opt.helper, env: opt.env });
    return darwinPeerCred({ fd, helper, deps: opt.deps || {} });
  }
  return { unverifiable: true, reason: 'platform' };
}

function panePidOf(v) {
  if (typeof v === 'string' && !/^[1-9]\d{0,9}$/.test(v)) return null;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isSafeInteger(n) || n <= 1) return null;
  return n;
}

function windowOf(row) {
  const session = typeof row.session === 'string' ? row.session : '';
  const index = row.index;
  if (!SESSION_RE.test(session) || !Number.isInteger(index) || index < 0 || index > 9999) return null;
  return `${session}:${index}`;
}

export function normalizePanes(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const out = [];
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const id = typeof row.id === 'string' ? row.id : '';
    if (!PANE_ID_RE.test(id)) continue;
    out.push({
      id,
      pane_pid: panePidOf(row.pane_pid),
      window: windowOf(row),
      cmd: typeof row.cmd === 'string' ? row.cmd.slice(0, 256) : '',
    });
  }
  return out;
}

function coercePanes(r) {
  if (Array.isArray(r)) return { known: true, panes: normalizePanes(r) };
  if (r && r.known === false) return { known: false, panes: [] };
  if (r && Array.isArray(r.panes)) return { known: true, panes: normalizePanes(r.panes) };
  return { known: false, panes: [] };
}

function withTimeout(p, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

const paneTableLoads = new WeakMap();

async function loadPaneTableOnce(opt) {
  try {
    if (typeof opt.panes === 'function') return coercePanes(await opt.panes());
  } catch {
    return { known: false, panes: [] };
  }
  let token = '';
  try { token = typeof opt.readToken === 'function' ? String(opt.readToken() || '') : ''; } catch { token = ''; }
  if (!token || !opt.proxy || typeof opt.proxy.call !== 'function') return { known: false, panes: [] };
  try {
    const result = await withTimeout(opt.proxy.call('GET', '/__termtether/panes'), 1500);
    if (!result || result.status !== 200 || !result.json || !Array.isArray(result.json.panes)) {
      return { known: false, panes: [] };
    }
    return { known: true, panes: normalizePanes(result.json.panes) };
  } catch {
    return { known: false, panes: [] };
  }
}

export function loadPaneTable(opt = {}) {
  if (!opt || typeof opt !== 'object') return loadPaneTableOnce(opt);
  const pending = paneTableLoads.get(opt);
  if (pending) return pending;
  const run = loadPaneTableOnce(opt);
  paneTableLoads.set(opt, run);
  run.finally(() => {
    if (paneTableLoads.get(opt) === run) paneTableLoads.delete(opt);
  });
  return run;
}

export function walkToPane({ pid, panes, readProc, boxUid, maxHops = 64 } = {}) {
  const byPid = new Map();
  for (const pane of panes || []) {
    if (!pane || !Number.isSafeInteger(pane.pane_pid) || pane.pane_pid <= 1) continue;
    if (!byPid.has(pane.pane_pid)) byPid.set(pane.pane_pid, pane);
  }
  if (typeof readProc !== 'function') return { status: 'unverifiable', reason: 'unreadable' };
  const seen = new Set();
  let cur = pid;
  for (let hop = 0; hop < maxHops; hop++) {
    if (!Number.isSafeInteger(cur) || cur <= 1) return { status: 'done', pane: null };
    if (seen.has(cur)) return { status: 'unverifiable', reason: 'cycle' };
    seen.add(cur);
    let proc = null;
    try { proc = readProc(cur); } catch { proc = null; }
    if (!proc || !Number.isSafeInteger(proc.ppid) || proc.ppid < 0) {
      return { status: 'unverifiable', reason: 'unreadable' };
    }
    const uidForeign = (Number.isSafeInteger(proc.uid) && proc.uid !== boxUid)
      || (Number.isSafeInteger(proc.realUid) && proc.realUid !== boxUid);
    if (uidForeign) {
      if (hop === 0) return { status: 'refuse', reason: 'uid' };
      return { status: 'done', pane: null };
    }
    const hit = byPid.get(cur);
    if (hit) return { status: 'done', pane: hit, matchedPid: cur };
    if (proc.ppid <= 1) return { status: 'done', pane: null };
    cur = proc.ppid;
  }
  return { status: 'unverifiable', reason: 'deep' };
}

export function readCmdLinux(pid, procRoot = '/proc', fs = nodeFs) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return '';
  const id = String(pid);
  if (!/^[1-9]\d*$/.test(id)) return '';
  try {
    return fs.readFileSync(`${procRoot}/${id}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
  } catch {
    return '';
  }
}

export function ancestorPids(pid, readProc, boxUid, maxHops = 64) {
  const out = [];
  const seen = new Set();
  let cur = pid;
  for (let hop = 0; hop < maxHops; hop++) {
    if (!Number.isSafeInteger(cur) || cur <= 1 || seen.has(cur)) break;
    seen.add(cur);
    out.push(cur);
    let proc = null;
    try { proc = readProc(cur); } catch { break; }
    if (!proc || !Number.isSafeInteger(proc.ppid) || proc.ppid < 0) break;
    const foreign = (Number.isSafeInteger(proc.uid) && proc.uid !== boxUid)
      || (Number.isSafeInteger(proc.realUid) && proc.realUid !== boxUid);
    if (foreign) break;
    if (proc.ppid <= 1) break;
    cur = proc.ppid;
  }
  return out;
}

export function isCodexCmd(cmd) {
  return /(?:^|[/\s])codex(?:\s|$)/.test(String(cmd || '').replace(/\0/g, ' ').trim());
}

export function isCodexTuiCmd(cmd) {
  const s = String(cmd || '').replace(/\0/g, ' ').trim();
  const argv0 = s.split(/\s+/)[0] || '';
  return argv0.slice(argv0.lastIndexOf('/') + 1) === 'codex' && !isCodexDaemonCmd(s);
}

export function isCodexDaemonCmd(cmd) {
  const s = String(cmd || '').replace(/\0/g, ' ').trim();
  if (!isCodexCmd(s)) return false;
  return /app-server/.test(s) || /managed-daemon/.test(s);
}

export function pidsLinkedTo(daemonPids, ssText) {
  const want = new Set(daemonPids);
  const all = parseSsUnix(ssText).filter((r) => r.netid === 'u_str' && r.pid);
  const listening = new Set(all.filter((r) => r.state === 'LISTEN' && want.has(r.pid) && r.path && r.path !== '*').map((r) => r.path));
  const rows = all.filter((r) => r.state === 'ESTAB');
  const byLocal = new Map();
  for (const r of rows) {
    if (!byLocal.has(r.local)) byLocal.set(r.local, []);
    byLocal.get(r.local).push(r);
  }
  const linked = new Set();
  for (const r of rows) {
    if (!want.has(r.pid) || !r.path || r.path === '*' || !listening.has(r.path)) continue;
    for (const other of byLocal.get(r.peer) || []) {
      if (other.peer === r.local && other.pid && !want.has(other.pid) && other.path === '*') linked.add(other.pid);
    }
  }
  return [...linked];
}

export function codexPanesForPeer({ pid, panes, readProc, boxUid, readCmd, ssText } = {}) {
  if (typeof readProc !== 'function' || typeof readCmd !== 'function') return { daemon: false, panes: [] };
  const ancestors = ancestorPids(pid, readProc, boxUid);
  const daemons = ancestors.filter((p) => isCodexDaemonCmd(readCmd(p)));
  if (!daemons.length) return { daemon: false, panes: [] };
  if (typeof ssText !== 'string') return { daemon: true, panes: [] };
  const found = [];
  const seen = new Set();
  let outside = false;
  for (const client of pidsLinkedTo(daemons, ssText)) {
    const tui = isCodexTuiCmd(readCmd(client));
    const walk = tui ? walkToPane({ pid: client, panes, readProc, boxUid }) : null;
    if (walk && walk.status === 'done' && walk.pane) {
      if (!seen.has(walk.pane.id)) {
        seen.add(walk.pane.id);
        found.push(walk.pane);
      }
    } else {
      outside = true;
    }
  }
  if (outside) return { daemon: true, panes: [] };
  return { daemon: true, panes: found };
}

export function attachCodexCaller(caller, info, detect) {
  if (!caller || caller.verification !== 'attested' || caller.pane) return caller;
  if (!info || info.daemon !== true) return caller;
  if (!Array.isArray(info.panes) || info.panes.length !== 1) {
    return { ...caller, reason: 'codex-daemon' };
  }
  const pane = info.panes[0];
  const agent = agentOf(pane, detect);
  return {
    ...caller,
    pane: Object.freeze({ id: pane.id, window: pane.window, claim: false, cmd: pane.cmd }),
    agent: agent.agent,
    agentKnown: agent.known,
    reason: '',
  };
}

export const CODEX_UNATTACHED_MSG = 'This Codex server is the managed daemon, not a process in a tmux pane, so it is not attested to a pane. Cross-agent sends stay refused. Use one Codex pane in tmux (it must be the daemon\'s only client), or set daemon_auto_start = false in ~/.codex/config.toml so the server starts inside the pane.';

function agentOf(pane, detect) {
  if (!pane) return { agent: null, known: true };
  if (typeof detect !== 'function') return { agent: null, known: false };
  try {
    const a = detect(pane);
    if (a === null || typeof a === 'string') return { agent: a, known: true };
    return { agent: null, known: false };
  } catch {
    return { agent: null, known: false };
  }
}

function makeCaller(fields) {
  return {
    verification: fields.verification,
    pane: fields.pane,
    agent: fields.agent,
    agentKnown: fields.agentKnown,
    product: fields.product || '',
    scope: fields.scope || null,
    tokenName: fields.tokenName || null,
    client: null,
    peer: fields.peer,
    hintDisagreements: Object.freeze([...(fields.hintDisagreements || [])]),
    reason: fields.reason || '',
    keyClaim: typeof fields.keyClaim === 'string' ? fields.keyClaim : '',
  };
}

function declaredKeyClaim(hint) {
  if (PANE_ID_RE.test(hint.tmuxPane || '')) return hint.tmuxPane;
  return `conn-${randomBytes(8).toString('hex')}`;
}

function declaredCaller({ hint, scope, product, reason }) {
  return makeCaller({
    verification: 'declared',
    pane: null,
    agent: null,
    agentKnown: false,
    product,
    scope,
    peer: null,
    hintDisagreements: [],
    reason,
    keyClaim: declaredKeyClaim(hint),
  });
}

function uidVerdict(peer, boxUid) {
  const hasUid = !!(peer && Number.isSafeInteger(peer.uid) && peer.uid >= 0);
  const hasBox = Number.isSafeInteger(boxUid) && boxUid >= 0;
  if (hasUid && !hasBox) return 'refuse';
  if (!hasUid || !hasBox) return 'unknown';
  if (peer.uid !== boxUid) return 'refuse';
  if (Number.isSafeInteger(peer.realUid) && peer.realUid !== boxUid) return 'refuse';
  return 'match';
}

function hintFields(hints) {
  const src = hints && typeof hints === 'object' ? hints : {};
  return {
    pid: Number.isSafeInteger(src.pid) && src.pid >= 0 ? src.pid : null,
    ppid: Number.isSafeInteger(src.ppid) && src.ppid >= 0 ? src.ppid : null,
    tmuxPane: typeof src.tmuxPane === 'string' ? src.tmuxPane : '',
  };
}

function logDisagreement(log, fields) {
  if (!fields.length) return;
  const line = `box-mcp: hello hint disagrees with the process tree (${fields.join(', ')})`;
  if (typeof log === 'function') log(line);
  else console.error(line);
}

export function resolveSocketCaller({
  peer, boxUid, hints, panesKnown, panes, readProc, scope, product, detect, log,
} = {}) {
  const hint = hintFields(hints);
  const verdict = uidVerdict(peer, boxUid);
  if (verdict === 'refuse') return { refused: true, reason: 'uid' };
  const peerOk = verdict === 'match'
    && peer.unverifiable !== true
    && Number.isSafeInteger(peer.pid)
    && peer.pid > 1;
  if (!peerOk || panesKnown !== true) {
    return {
      refused: false,
      caller: declaredCaller({
        hint, scope, product,
        reason: peerOk ? 'panes' : (peer && peer.reason) || 'unverifiable',
      }),
    };
  }
  const walk = walkToPane({ pid: peer.pid, panes, readProc, boxUid });
  if (walk.status === 'refuse') return { refused: true, reason: 'uid' };
  if (walk.status !== 'done') {
    return {
      refused: false,
      caller: declaredCaller({ hint, scope, product, reason: walk.reason || 'unverifiable' }),
    };
  }
  let ppid = null;
  try {
    const proc = readProc(peer.pid);
    if (proc && Number.isSafeInteger(proc.ppid)) ppid = proc.ppid;
  } catch { /* empty */ }
  const disagreements = [];
  if (hint.pid != null && hint.pid !== peer.pid) disagreements.push('pid');
  if (hint.ppid != null && ppid != null && hint.ppid !== ppid) disagreements.push('ppid');
  const foundId = walk.pane ? walk.pane.id : '';
  if (hint.tmuxPane && hint.tmuxPane !== foundId) disagreements.push('tmuxPane');
  logDisagreement(log, disagreements);
  const agent = agentOf(walk.pane, detect);
  return {
    refused: false,
    caller: makeCaller({
      verification: 'attested',
      pane: walk.pane ? Object.freeze({ id: walk.pane.id, window: walk.pane.window, claim: false, cmd: walk.pane.cmd }) : null,
      agent: walk.pane ? agent.agent : null,
      agentKnown: walk.pane ? agent.known : true,
      product,
      scope,
      peer: Object.freeze({ pid: peer.pid, uid: peer.uid }),
      hintDisagreements: disagreements,
      reason: '',
    }),
  };
}

export async function loadDetector(env = process.env) {
  if (detector !== undefined) return detector;
  const candidates = [new URL('./mobilebar/agent-detect.mjs', import.meta.url).href];
  if (env && env.TT_INSTALL_ROOT) {
    candidates.push(pathToFileURL(join(env.TT_INSTALL_ROOT, 'mobilebar', 'agent-detect.mjs')).href);
  }
  for (const href of candidates) {
    try {
      const mod = await import(href);
      if (mod && typeof mod.detectAgent === 'function') {
        detector = (pane) => {
          const found = mod.detectAgent({ cmd: pane && pane.cmd, procs: [] });
          return found && (found.agent === null || typeof found.agent === 'string') ? found.agent : undefined;
        };
        return detector;
      }
    } catch { /* empty */ }
  }
  detector = null;
  return null;
}

export function keyPaneOf(caller) {
  if (!caller || typeof caller !== 'object') return '';
  if (caller.pane && typeof caller.pane.id === 'string') return caller.pane.id;
  if (caller.verification === 'declared' && typeof caller.keyClaim === 'string') return caller.keyClaim;
  return '';
}

export function callerFromToken(row, scopes, product) {
  if (!row || typeof row !== 'object' || typeof row.name !== 'string' || typeof row.scope !== 'string') return null;
  if (!scopes || typeof scopes !== 'object') return null;
  const scope = scopes[row.scope];
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return null;
  return makeCaller({
    verification: 'token',
    pane: null,
    agent: null,
    agentKnown: false,
    product: typeof product === 'string' ? product : '',
    scope,
    tokenName: row.name,
    peer: null,
    hintDisagreements: [],
    reason: '',
  });
}

export function noteClient(caller, params) {
  if (!caller || caller.client) return caller;
  const info = params && typeof params === 'object' && !Array.isArray(params) ? params.clientInfo : null;
  if (!info || typeof info !== 'object' || Array.isArray(info)) return caller;
  const name = cleanLabel(info.name, 80);
  const version = cleanLabel(info.version, 40);
  if (!name && !version) return caller;
  caller.client = Object.freeze({ name, version });
  return caller;
}

export function mayRequest(scope, name) {
  if (!scope || typeof scope !== 'object' || typeof name !== 'string') return false;
  if (name === 'send_to_pane' && scope.write !== true) return false;
  if (name === 'get_recap' && scope.recap !== true) return false;
  if (OWNER_GATED(name) && scope.ownerOnly !== 'allow') return false;
  if (scope.tools === '*') return true;
  return Array.isArray(scope.tools) && scope.tools.includes(name);
}

export function gatedTools(scope) {
  const out = [];
  if (mayRequest(scope, 'send_to_pane')) out.push('send_to_pane');
  if (mayRequest(scope, 'get_recap')) out.push('get_recap');
  for (const name of OWNER_TOOLS) if (mayRequest(scope, name)) out.push(name);
  for (const name of STATE_TOOLS) if (mayRequest(scope, name)) out.push(name);
  for (const name of TMUX_TOOLS) if (mayRequest(scope, name)) out.push(name);
  for (const name of PEOPLE_TOOLS) if (mayRequest(scope, name)) out.push(name);
  return out;
}

function publicScope(scope) {
  if (!scope || typeof scope !== 'object') return null;
  const cross = scope.crossAgent === 'allow' || scope.crossAgent === 'attested' ? scope.crossAgent : 'deny';
  return {
    name: typeof scope.name === 'string' ? scope.name : '',
    workspaces: scope.workspaces === '*' ? '*' : (Array.isArray(scope.workspaces) ? [...scope.workspaces] : []),
    tools: scope.tools === '*' ? '*' : (Array.isArray(scope.tools) ? [...scope.tools] : []),
    write: scope.write === true,
    crossAgent: cross,
    ownerOnly: scope.ownerOnly === 'allow' ? 'allow' : 'off',
    recap: scope.recap === true,
  };
}

export function ownPaneExempt(caller, targetPaneId) {
  if (!caller || caller.verification !== 'attested') return false;
  const pane = caller.pane;
  if (!pane || pane.claim === true) return false;
  if (typeof targetPaneId !== 'string' || !PANE_ID_RE.test(targetPaneId)) return false;
  return pane.id === targetPaneId;
}

export function paneSelf(caller, paneId) {
  return ownPaneExempt(caller, paneId);
}

function attestedOwnPane(caller) {
  const pane = caller && caller.pane;
  return !!(caller && caller.verification === 'attested' && pane && pane.claim !== true
    && typeof pane.id === 'string' && PANE_ID_RE.test(pane.id));
}

export function crossAgentPolicy(caller) {
  const scope = caller && caller.scope;
  const stored = scope && (scope.crossAgent === 'allow' || scope.crossAgent === 'attested') ? scope.crossAgent : 'deny';
  if (stored !== 'attested') return stored;
  return attestedOwnPane(caller) ? 'allow' : 'deny';
}

export function ownerOnlyPolicy(caller) {
  const scope = caller && caller.scope;
  if (!scope || scope.ownerOnly !== 'allow') return 'off';
  return attestedOwnPane(caller) ? 'allow' : 'off';
}

export function sendDecision(caller, target) {
  if (!caller || (caller.verification !== 'attested' && caller.verification !== 'declared' && caller.verification !== 'token')) {
    return { ok: false, reason: 'no-caller' };
  }
  if (!target || typeof target !== 'object' || typeof target.id !== 'string' || !PANE_ID_RE.test(target.id)) {
    return { ok: false, reason: 'bad-target' };
  }
  if (!Object.prototype.hasOwnProperty.call(target, 'agent') || (target.agent !== null && typeof target.agent !== 'string')) {
    return { ok: false, reason: 'unknown-target' };
  }
  if (!mayRequest(caller.scope, 'send_to_pane')) return { ok: false, reason: 'scope' };
  if (ownPaneExempt(caller, target.id)) return { ok: true, reason: 'own-pane' };
  if (target.agent === null) return { ok: true, reason: 'shell' };
  const policy = crossAgentPolicy(caller);
  if (policy === 'allow') return { ok: true, reason: 'cross-agent-allowed' };
  return { ok: false, reason: caller.scope.crossAgent === 'attested' ? 'not-attested' : 'cross-agent' };
}

export function whoami(caller) {
  if (!caller) return null;
  const pane = caller.pane;
  const scope = publicScope(caller.scope);
  return {
    pane: pane ? pane.id : null,
    window: pane ? pane.window : null,
    claim: false,
    agent: caller.agent == null ? null : caller.agent,
    verification: caller.verification,
    client: caller.client || null,
    product: caller.product || '',
    tokenName: caller.tokenName || null,
    scope,
    note: caller.reason === 'codex-daemon' ? CODEX_UNATTACHED_MSG : null,
    gatedTools: gatedTools(caller.scope).filter((n) => !OWNER_GATED(n) || ownerOnlyPolicy(caller) === 'allow'),
    policy: {
      crossAgent: crossAgentPolicy(caller),
      ownPaneExempt: !!(pane && ownPaneExempt(caller, pane.id)),
      ownerOnly: ownerOnlyPolicy(caller),
    },
  };
}

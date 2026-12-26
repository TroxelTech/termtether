import { createServer as createHttp } from 'node:http';
import { createServer as createNet } from 'node:net';
import * as nodeFs from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { resolveDaemonConfig, parseEnvFile } from './box-mcp-bind.mjs';
import { readBody, BodyError } from './body-reader.mjs';
import { resolveSocketPaths, legacySocketPaths, SCOPES_FILE } from './box-mcp-path.mjs';
import { parseScopes, matchBearer, AGENT_SCOPE, AGENT_SCOPE_NAME } from './box-mcp-scopes.mjs';
import { FrameParser, encodeFrame, isHello } from './box-mcp-frame.mjs';
import { createProxyClient, loadProxyAllowlist, readTokenFile } from './box-mcp-proxy.mjs';
import { readCollabSelf } from './box-mcp-channels.mjs';
import {
  peerOfSocket, loadPaneTable, resolveSocketCaller, callerFromToken, noteClient, loadDetector,
  readProcLinux, readProcDarwin, readCmdLinux, createPeerQueue, runSsAsync,
  peerCredHelperPath, peerCredHelperState,
  codexPanesForPeer, attachCodexCaller,
} from './box-mcp-identity.mjs';
import { createAudit, HOUR_MS } from './box-mcp-audit.mjs';
import { eventsDir, clearSeen, trackConnection } from './box-mcp-agent-events.mjs';
import { createFleet } from './box-mcp-fleet.mjs';
import { createBackgroundScanner } from './box-mcp-fleet-bg.mjs';
import { createCancelTable, cancelledRequestId } from './box-mcp-cancel.mjs';
import {
  INSTRUCTIONS, listTools, callTool, toolAllowed, toolContext, createToolRuntime, loadDetectorModule, noteMcpSeen,
} from './box-mcp-tools.mjs';

export const PROTOCOL_VERSION = '2025-06-18';
export const SERVER_INFO = Object.freeze({ name: 'termtether-box-mcp', version: '1' });
export const MAX_BODY = 1 << 20;
export const SESSIONS_PER_TOKEN = 32;
export const SESSION_IDLE_MS = 24 * 60 * 60 * 1000;

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } });

export function dispatchRpc(msg, ctx) {
  if (msg == null || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(msg && typeof msg === 'object' ? msg.id : null, -32600, 'Invalid Request');
  }
  const { id, method } = msg;
  const note = id === undefined || id === null;
  if (method === 'initialize') {
    return rpcResult(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER_INFO,
      instructions: INSTRUCTIONS,
    });
  }
  if (method === 'ping') return rpcResult(id, {});
  if (method.startsWith('notifications/')) return null;
  if (method === 'tools/list') {
    const scope = ctx && ctx.caller ? ctx.caller.scope : null;
    noteMcpSeen(ctx);
    return rpcResult(id, { tools: listTools(scope, ctx && ctx.caller) });
  }
  if (method === 'tools/call') { noteMcpSeen(ctx); return callToolRpc(id, msg.params, ctx); }
  if (method === 'resources/list') return rpcResult(id, { resources: [] });
  if (method === 'resources/templates/list') return rpcResult(id, { resourceTemplates: [] });
  if (method === 'prompts/list') return rpcResult(id, { prompts: [] });
  if (method === 'logging/setLevel') return note ? null : rpcResult(id, {});
  if (note) return null;
  return rpcError(id, -32601, `Method not found: ${method}`);
}

function callToolRpc(id, params, ctx) {
  const name = params && typeof params === 'object' && typeof params.name === 'string' ? params.name : '';
  const scope = ctx && ctx.caller ? ctx.caller.scope : null;
  if (!toolAllowed(scope, name, ctx && ctx.caller)) return rpcError(id, -32602, 'Unknown tool');
  const args = params.arguments === undefined ? {} : params.arguments;
  return callTool(name, args, ctx).then((out) => {
    const result = {
      content: [{ type: 'text', text: out.text }],
      structuredContent: out.data,
    };
    if (out.isError) result.isError = true;
    return rpcResult(id, result);
  }, (e) => (e && Number.isInteger(e.rpcCode)
    ? rpcError(id, e.rpcCode, String(e.message || 'Internal error').slice(0, 2000))
    : rpcError(id, -32603, 'Internal error')));
}

export function originAllowed(origin, port) {
  if (origin == null || origin === '') return true;
  let u;
  try { u = new URL(String(origin)); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname === '[::1]' ? '::1' : u.hostname;
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return false;
  const originPort = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
  return originPort === Number(port);
}

function scopeTableOf(scopes) {
  if (scopes && typeof scopes === 'object' && !Array.isArray(scopes)) return scopes;
  return { [AGENT_SCOPE_NAME]: AGENT_SCOPE };
}

export function createHttpHandler({
  tokens = [], scopes, product = '', state = { port: 0 }, tools = null,
  now = Date.now, perToken = SESSIONS_PER_TOKEN, idleMs = SESSION_IDLE_MS,
} = {}) {
  const sessions = new Map();
  const idle = (cur, t) => !cur.stream && t - cur.used >= idleMs;
  const endStream = (cur) => {
    const stream = cur.stream;
    cur.stream = null;
    if (stream) { try { stream.end(); } catch { /* empty */ } }
  };
  const sweep = (t) => {
    for (const [id, cur] of sessions) if (idle(cur, t)) sessions.delete(id);
  };
  const makeRoom = (name) => {
    const mine = [...sessions].filter(([, cur]) => cur.name === name).sort((a, b) => a[1].used - b[1].used);
    while (mine.length >= perToken) {
      const [id, cur] = mine.shift();
      sessions.delete(id);
      endStream(cur);
    }
  };
  const scopeTable = scopeTableOf(scopes);
  const send = (res, code, obj, extra) => {
    if (res.writableEnded) return;
    const body = obj === undefined ? '' : (typeof obj === 'string' ? obj : JSON.stringify(obj));
    res.writeHead(code, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...(extra || {}),
    });
    res.end(body);
  };

  function handler(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const row = matchBearer(req.headers.authorization, tokens);
    const tokenCaller = row ? callerFromToken(row, scopeTable, product) : null;
    if (!row || !tokenCaller) {
      req.resume();
      return send(res, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' });
    }
    if (!originAllowed(req.headers.origin, state.port)) {
      req.resume();
      return send(res, 403, { error: 'origin' });
    }
    if (url.pathname !== '/mcp') {
      req.resume();
      return send(res, 404, { error: 'not found' });
    }
    const sid = req.headers['mcp-session-id'];
    const t = now();
    sweep(t);
    const openSession = (id) => {
      if (typeof id !== 'string' || !row || typeof row.name !== 'string') return undefined;
      const cur = sessions.get(id);
      if (!cur || cur.name !== row.name) return undefined;
      cur.used = t;
      return cur;
    };
    const noSession = () => (typeof sid === 'string'
      ? send(res, 404, { error: 'unknown or expired mcp-session-id' })
      : send(res, 400, { error: 'mcp-session-id required' }));
    if (req.method === 'DELETE') {
      req.resume();
      const cur = openSession(sid);
      if (!cur) return send(res, 404, { error: 'no session' });
      sessions.delete(sid);
      endStream(cur);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET') {
      req.resume();
      const accept = String(req.headers.accept || '');
      if (!accept.includes('text/event-stream')) return send(res, 406, { error: 'Accept must include text/event-stream' });
      const cur = openSession(sid);
      if (!cur) return noSession();
      endStream(cur);
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      res.write(': connected\n\n');
      cur.stream = res;
      res.on('close', () => {
        if (cur.stream !== res) return;
        cur.stream = null;
        cur.used = now();
      });
      return;
    }
    if (req.method !== 'POST') {
      req.resume();
      return send(res, 405, { error: 'method not allowed' }, { allow: 'POST' });
    }
    const accept = String(req.headers.accept || '');
    if (accept && !accept.includes('application/json') && !accept.includes('text/event-stream')) {
      req.resume();
      return send(res, 406, { error: 'Accept must include application/json or text/event-stream' });
    }
    readBody(req, { max: MAX_BODY }).then((text) => {
      let parsed;
      try { parsed = JSON.parse(text || ''); } catch { return send(res, 400, rpcError(null, -32700, 'Parse error')); }
      if (Array.isArray(parsed)) return send(res, 400, rpcError(null, -32600, 'Batching is not supported'));
      const isInit = parsed && parsed.method === 'initialize';
      const session = isInit ? null : openSession(sid);
      if (!isInit && !session) return noSession();
      const caller = isInit ? tokenCaller : session.caller;
      const gone = new AbortController();
      res.on('close', () => { if (!res.writableFinished) gone.abort(); });
      return Promise.resolve(dispatchRpc(parsed, toolContext(tools, caller, { signal: gone.signal }))).then((out) => {
        if (!out) return send(res, 202, '');
        let sessionHeader = {};
        if (isInit && out.result) {
          const id = randomBytes(16).toString('hex');
          noteClient(tokenCaller, parsed.params);
          makeRoom(row.name);
          sessions.set(id, { scope: row.scope, name: row.name, stream: null, caller: tokenCaller, used: now() });
          sessionHeader = { 'mcp-session-id': id };
        } else if (typeof sid === 'string') {
          sessionHeader = { 'mcp-session-id': sid };
        }
        if (accept.includes('text/event-stream') && !accept.includes('application/json')) {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', ...sessionHeader });
          res.end(`event: message\ndata: ${JSON.stringify(out)}\n\n`);
          return;
        }
        return send(res, 200, out, sessionHeader);
      }, () => {
        if (!res.writableEnded) send(res, 200, rpcError(parsed && parsed.id, -32603, 'Internal error'));
      });
    }).catch((e) => {
      if (res.writableEnded) return;
      if (e instanceof BodyError && e.status === 413) send(res, 413, rpcError(null, -32600, 'Request body too large'), { connection: 'close' });
      else send(res, 400, rpcError(null, -32700, 'Parse error'));
    });
  }
  handler.sessions = sessions;
  return handler;
}

const MAX_QUEUED = 32;
export const HALF_OPEN_MS = 30 * 1000;

function boxUidOf(opt) {
  if (Number.isSafeInteger(opt.boxUid) && opt.boxUid >= 0) return opt.boxUid;
  return typeof process.getuid === 'function' ? process.getuid() : null;
}

function readProcFor(opt) {
  if (typeof opt.readProc === 'function') return opt.readProc;
  if ((opt.identityPlatform || process.platform) === 'darwin') return (pid) => readProcDarwin(pid);
  return (pid) => readProcLinux(pid);
}

const sharedPeerQueue = createPeerQueue();

async function lookupPeer(sock, opt) {
  if (sock.destroyed) return { unverifiable: true, reason: 'closed' };
  try {
    return await peerOfSocket(sock, {
      peerCred: opt.peerCred,
      platform: opt.identityPlatform || process.platform,
      deps: opt.deps,
      helper: opt.helper,
      env: opt.env,
    });
  } catch {
    return { unverifiable: true, reason: 'peer' };
  }
}

function logDeclared(opt, caller, hints) {
  const claim = hints && typeof hints.tmuxPane === 'string' && /^%\d{1,6}$/.test(hints.tmuxPane) ? `; it says it is pane ${hints.tmuxPane}` : '';
  const line = `box-mcp: a socket caller is declared, not attested to its pane (reason: ${String(caller.reason || 'unknown').slice(0, 40)})${claim}`;
  try { if (typeof opt.log === 'function') opt.log(line); else console.error(line); } catch { /* empty */ }
}

async function settleCaller(sock, hints, opt) {
  const queue = opt.peerQueue || sharedPeerQueue;
  const peer = await queue.run(() => lookupPeer(sock, opt));
  if (sock.destroyed) return null;
  const table = await loadPaneTable(opt);
  const detect = typeof opt.detect === 'function' ? opt.detect : await loadDetector(opt.env);
  const readProc = readProcFor(opt);
  const resolved = resolveSocketCaller({
    peer,
    boxUid: boxUidOf(opt),
    hints,
    panesKnown: table.known,
    panes: table.panes,
    readProc,
    scope: opt.scope,
    product: opt.product,
    detect: detect || undefined,
    log: opt.log,
  });
  const caller = resolved && resolved.caller;
  if (caller && caller.verification === 'declared') logDeclared(opt, caller, hints);
  if (!caller || caller.verification !== 'attested' || caller.pane || !caller.peer) return resolved;
  const readCmd = typeof opt.readCmd === 'function' ? opt.readCmd : (pid) => readCmdLinux(pid);
  const boxUid = boxUidOf(opt);
  const probe = codexPanesForPeer({
    pid: caller.peer.pid, panes: table.panes, readProc, boxUid, readCmd,
  });
  if (!probe.daemon) return resolved;
  let info = null;
  try {
    info = await queue.run(async () => {
      if (sock.destroyed) return null;
      const spawn = opt.deps && opt.deps.spawn;
      const ss = spawn ? await spawn(['-x', '-a', '-n', '-p', '-H']) : await runSsAsync(['-x', '-a', '-n', '-p', '-H']);
      const ssText = ss && ss.status === 0 && typeof ss.stdout === 'string' ? ss.stdout : null;
      return codexPanesForPeer({
        pid: caller.peer.pid, panes: table.panes, readProc, boxUid, readCmd, ssText,
      });
    });
  } catch {
    info = null;
  }
  if (sock.destroyed) return null;
  if (!info) info = { daemon: true, panes: [] };
  return { ...resolved, caller: attachCodexCaller(caller, info, detect || undefined) };
}

export const DETACHED_WAITS_MAX = 4;
export const PANE_WAITS_MAX = 64;
export const PANE_WAITS_FULL_MSG = `Too many wait_for_pane calls are already waiting on this connection (${PANE_WAITS_MAX}). Let one return, or wait on fewer panes at once.`;
export function isPaneWait(msg) {
  const p = msg && msg.method === 'tools/call' && msg.params && typeof msg.params === 'object' ? msg.params : null;
  return !!(p && (p.name === 'wait_for_pane' || p.name === 'wait') && msg.id != null);
}
export function isLongWait(msg) {
  const p = msg && msg.method === 'tools/call' && msg.params && typeof msg.params === 'object' ? msg.params : null;
  if (isPaneWait(msg)) return true;
  if (p && p.name === 'spawn_agent') return true;
  const a = p && p.name === 'channel_read' && p.arguments && typeof p.arguments === 'object' ? p.arguments : null;
  return !!(a && Number.isSafeInteger(a.wait_s) && a.wait_s > 0);
}

function writeRpc(sock, msg, caller, opt) {
  if (msg && msg.method === 'initialize') noteClient(caller, msg.params);
  if (!sock.boxMcpCancels) sock.boxMcpCancels = createCancelTable();
  const cancels = sock.boxMcpCancels;
  const cancelId = cancelledRequestId(msg);
  if (cancelId !== undefined) cancels.cancel(cancelId);
  const isCall = !!(msg && msg.method === 'tools/call' && msg.id != null);
  const signal = isCall ? cancels.begin(msg.id) : null;
  const prev = sock.boxMcpChain || Promise.resolve();
  const paneWait = isCall && isPaneWait(msg);
  if (paneWait && (sock.boxMcpPaneWaits || 0) >= PANE_WAITS_MAX) {
    cancels.end(msg.id, signal);
    const full = rpcResult(msg.id, { content: [{ type: 'text', text: PANE_WAITS_FULL_MSG }], structuredContent: { ok: false, error: PANE_WAITS_FULL_MSG }, isError: true });
    try { sock.write(encodeFrame(full)); } catch { sock.destroy(); }
    return;
  }
  const detach = paneWait || (isCall && isLongWait(msg) && (sock.boxMcpDetached || 0) < DETACHED_WAITS_MAX);
  if (paneWait) sock.boxMcpPaneWaits = (sock.boxMcpPaneWaits || 0) + 1;
  else if (detach) sock.boxMcpDetached = (sock.boxMcpDetached || 0) + 1;
  const run = prev.then(() => Promise.resolve(dispatchRpc(msg, toolContext(opt && opt.tools, caller, { signal, sock })))).then((out) => {
    if (isCall) cancels.end(msg.id, signal);
    if (!out || sock.destroyed) return;
    try { sock.write(encodeFrame(out)); } catch { sock.destroy(); }
  }, () => {
    if (isCall) cancels.end(msg.id, signal);
    if (sock.destroyed) return;
    const id = msg && typeof msg === 'object' ? msg.id : null;
    try { sock.write(encodeFrame(rpcError(id, -32603, 'Internal error'))); } catch { sock.destroy(); }
  });
  if (!detach) { sock.boxMcpChain = run; return; }
  sock.boxMcpChain = prev;
  const settled = run.finally(() => { if (paneWait) sock.boxMcpPaneWaits -= 1; else sock.boxMcpDetached -= 1; });
  sock.boxMcpDetachedAll = Promise.all([sock.boxMcpDetachedAll, settled]);
}

export function handleSocketConnection(sock, opt = {}) {
  const parser = new FrameParser();
  let ready = false;
  let failed = false;
  const hints = {};
  const queue = [];
  sock.on('error', () => {});
  sock.boxMcpHints = hints;
  sock.boxMcpCaller = null;
  if (typeof opt.onSocket === 'function') opt.onSocket(sock);

  let peerEnded = false;
  let untrack = () => {};
  let endTimer = null;
  const fail = () => {
    failed = true;
    queue.length = 0;
    sock.boxMcpCaller = null;
    sock.destroy();
  };
  const endWhenSettled = () => {
    if (!peerEnded || failed || sock.destroyed) return;
    if (!ready) { sock.end(); return; }
    if (!sock.boxMcpCaller) return;
    const chain = sock.boxMcpChain || Promise.resolve();
    const detached = sock.boxMcpDetachedAll;
    Promise.all([chain, detached]).then(() => {
      if (sock.destroyed) return;
      if ((sock.boxMcpChain && sock.boxMcpChain !== chain) || sock.boxMcpDetachedAll !== detached) { endWhenSettled(); return; }
      sock.end();
    });
  };
  const flush = (caller) => {
    if (failed || sock.destroyed) return;
    sock.boxMcpCaller = caller;
    if (opt.tools) untrack = trackConnection(opt.tools.agentEventsDir, caller, opt.tools.mcpMarks);
    while (queue.length) writeRpc(sock, queue.shift(), caller, opt);
    endWhenSettled();
  };

  sock.on('end', () => {
    peerEnded = true;
    const ms = Number.isFinite(opt.halfOpenMs) && opt.halfOpenMs >= 0 ? opt.halfOpenMs : HALF_OPEN_MS;
    endTimer = setTimeout(() => sock.destroy(), ms);
    if (typeof endTimer.unref === 'function') endTimer.unref();
    endWhenSettled();
  });
  sock.on('close', () => {
    if (endTimer) clearTimeout(endTimer);
    if (!sock.boxMcpCancels) sock.boxMcpCancels = createCancelTable();
    sock.boxMcpCancels.cancelAll();
    untrack();
  });

  sock.on('data', (chunk) => {
    if (failed) { sock.destroy(); return; }
    let msgs;
    try { msgs = parser.push(chunk); } catch { sock.destroy(); return; }
    for (const msg of msgs) {
      if (!ready) {
        if (!isHello(msg)) { sock.destroy(); return; }
        ready = true;
        if (msg.pid != null) hints.pid = msg.pid;
        if (msg.ppid != null) hints.ppid = msg.ppid;
        if (msg.tmuxPane != null) hints.tmuxPane = msg.tmuxPane;
        settleCaller(sock, hints, opt).then((result) => {
          if (!result || result.refused) { fail(); return; }
          flush(result.caller);
        }, () => fail());
        continue;
      }
      if (sock.boxMcpCaller) { writeRpc(sock, msg, sock.boxMcpCaller, opt); continue; }
      if (queue.length >= MAX_QUEUED) { fail(); return; }
      queue.push(msg);
    }
  });
  return hints;
}

export function prepareSocketDir(dir, fs = nodeFs) {
  let st = null;
  try { st = fs.lstatSync(dir); } catch (e) {
    if (!e || e.code !== 'ENOENT') return `socket directory: ${e && e.message}`;
  }
  if (st && st.isSymbolicLink()) return 'socket directory is a symlink; refusing';
  if (st && !st.isDirectory()) return 'socket directory is not a directory; refusing';
  try {
    if (!st) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    const now = fs.statSync(dir);
    if ((now.mode & 0o077) !== 0) return 'socket directory is not mode 0700; refusing';
  } catch (e) {
    return `socket directory: ${e && e.message}`;
  }
  return '';
}

export function removeLegacyRunFiles(paths, product, fs = nodeFs) {
  const legacy = legacySocketPaths(paths, product);
  if (!legacy) return [];
  const removed = [];
  for (const [file, ok] of [[legacy.socket, (st) => st.isSocket()], [legacy.portFile, (st) => st.isFile()]]) {
    let st = null;
    try { st = fs.lstatSync(file); } catch { continue; }
    if (!ok(st)) continue;
    try { fs.unlinkSync(file); removed.push(file); } catch { /* empty */ }
  }
  return removed;
}

export function prepareSocketFile(socketPath, fs = nodeFs) {
  let st = null;
  try { st = fs.lstatSync(socketPath); } catch (e) {
    if (!e || e.code !== 'ENOENT') return `socket: ${e && e.message}`;
    return '';
  }
  if (st.isSymbolicLink()) return 'socket path is a symlink; refusing';
  if (!st.isSocket()) return 'socket path exists and is not a socket; refusing';
  try { fs.unlinkSync(socketPath); } catch (e) { return `socket: ${e && e.message}`; }
  return '';
}

function readText(fs, file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function readScopesFile(fs, file) {
  let st;
  try { st = fs.lstatSync(file); } catch (e) {
    if (e && e.code === 'ENOENT') return { text: null };
    return { text: null, error: `box-mcp.json: ${e && e.message ? e.message : 'unreadable'}; HTTP tokens are off` };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { text: null, error: 'box-mcp.json is not a regular file; HTTP tokens are off' };
  }
  if ((st.mode & 0o077) !== 0) {
    try { fs.chmodSync(file, 0o600); } catch {
      return { text: null, error: 'box-mcp.json is not mode 0600; HTTP tokens are off' };
    }
    try { st = fs.lstatSync(file); } catch (e) {
      return { text: null, error: `box-mcp.json: ${e && e.message ? e.message : 'unreadable'}; HTTP tokens are off` };
    }
    if (st.isSymbolicLink() || !st.isFile() || (st.mode & 0o077) !== 0) {
      return { text: null, error: 'box-mcp.json is not mode 0600; HTTP tokens are off' };
    }
  }
  let fd;
  try {
    const flags = nodeFs.constants.O_RDONLY | (nodeFs.constants.O_NOFOLLOW || 0);
    fd = fs.openSync(file, flags);
    return { text: fs.readFileSync(fd, 'utf8') };
  } catch (e) {
    return { text: null, error: `box-mcp.json: ${e && e.message ? e.message : 'unreadable'}; HTTP tokens are off` };
  } finally {
    if (fd != null) { try { fs.closeSync(fd); } catch { /* empty */ } }
  }
}

export function prepareDaemon(opt = {}) {
  const fs = opt.fs || nodeFs;
  const configDir = opt.configDir;
  const siteText = opt.siteText !== undefined ? opt.siteText : readText(fs, `${configDir}/site.env`);
  const relayText = opt.relayText !== undefined ? opt.relayText : readText(fs, `${configDir}/relay.env`);
  let scopesText;
  let scopesFileError = '';
  if (opt.scopesText !== undefined) scopesText = opt.scopesText;
  else {
    const read = readScopesFile(fs, `${configDir}/${SCOPES_FILE}`);
    scopesText = read.text;
    scopesFileError = read.error || '';
  }
  const cfg = resolveDaemonConfig({
    product: opt.product,
    env: opt.env || {},
    site: parseEnvFile(siteText == null ? '' : siteText),
    relay: parseEnvFile(relayText == null ? '' : relayText),
  });
  const sockets = resolveSocketPaths({
    platform: opt.platform || 'linux',
    uid: opt.uid,
    product: opt.product,
    home: opt.home,
    existsSync: opt.existsSync || fs.existsSync,
    spawn: opt.spawn,
    runtimeRoot: opt.runtimeRoot || '',
    darwinTemp: opt.darwinTemp || '',
  });
  if (sockets.error && !cfg.error) cfg.error = sockets.error;
  const scopes = parseScopes(scopesText);
  if (scopesFileError) {
    scopes.scopes = parseScopes(null).scopes;
    scopes.tokens = [];
    scopes.error = scopesFileError;
  }
  return { ...cfg, paths: sockets.paths || null, scopes, configDir };
}

function listen(server, args) {
  return new Promise((resolve, reject) => {
    const onErr = (e) => { server.removeListener('listening', onOk); reject(e); };
    const onOk = () => { server.removeListener('error', onErr); resolve(); };
    server.once('error', onErr);
    server.once('listening', onOk);
    server.listen(...args);
  });
}

async function startHttp(httpServer, prepared, state, fs) {
  if (!prepared.scopes.tokens.length) return { port: null, error: '' };
  try {
    await listen(httpServer, [prepared.port, prepared.bind]);
  } catch (e) {
    return { port: null, error: `HTTP listener ${prepared.bind}:${prepared.port}: ${e && e.message}; the socket still serves` };
  }
  try {
    fs.writeFileSync(prepared.paths.portFile, `${state.port}\n`, { mode: 0o600 });
  } catch (e) {
    await new Promise((r) => { try { httpServer.close(() => r()); } catch { r(); } });
    return { port: null, error: `HTTP listener closed: ${prepared.paths.portFile}: ${e && e.message}` };
  }
  return { port: state.port, error: '' };
}

export function warnMissingPeerCredHelper(opt = {}) {
  if (typeof opt.peerCred === 'function') return false;
  const platform = opt.identityPlatform || process.platform;
  if (platform !== 'linux' && platform !== 'darwin') return false;
  const helper = peerCredHelperPath({ helper: opt.helper, env: opt.env || process.env });
  const state = peerCredHelperState(helper, opt.deps && opt.deps.fs);
  if (state === 'ok') return false;
  const fix = platform === 'darwin'
    ? 'install the command line tools (xcode-select --install) and run the update'
    : 'run the update to reinstall it from the signed release';
  const what = state === 'missing' ? 'is missing' : 'is not an executable file';
  const line = `box-mcp: the peer-credential helper ${helper} ${what}, so every socket caller is declared, not attested to its pane: ${fix}`;
  if (typeof opt.log === 'function') opt.log(line);
  else console.error(line);
  return true;
}

export async function startDaemon(opt = {}) {
  const prepared = prepareDaemon(opt);
  if (prepared.error) return { error: prepared.error, prepared };
  const fs = opt.fs || nodeFs;
  const dirErr = prepareSocketDir(prepared.paths.runDir, fs);
  if (dirErr) return { error: dirErr, prepared };
  const sockErr = prepareSocketFile(prepared.paths.socket, fs);
  if (sockErr) return { error: sockErr, prepared };
  const legacyRemoved = removeLegacyRunFiles(prepared.paths, prepared.product, fs);
  warnMissingPeerCredHelper(opt);

  await loadProxyAllowlist(opt.env || process.env);
  const proxy = createProxyClient({
    base: prepared.proxyBase,
    readToken: () => readTokenFile(prepared.configDir, fs),
    configDir: prepared.configDir,
    fetch: opt.fetch,
  });
  const detector = typeof opt.detect === 'function' ? null : await loadDetectorModule(opt.env || process.env);
  const fleet = opt.home ? createFleet({
    dir: join(opt.home, '.local', 'state', prepared.product, 'fleet'), eventsDir: eventsDir(opt.home), now: opt.now, log: opt.log,
    home: opt.home, env: { CODEX_HOME: (opt.env || process.env).CODEX_HOME || '' },
    background: opt.fleetBackground !== undefined ? opt.fleetBackground : createBackgroundScanner(),
    cli: prepared.product || 'termtether',
  }) : null;
  const tools = createToolRuntime({
    detect: typeof opt.detect === 'function' ? opt.detect : null,
    detector,
    audit: opt.audit || null,
    log: opt.log,
    proxy,
    now: opt.now,
    agentEventsDir: opt.home ? eventsDir(opt.home) : '',
    product: prepared.product,
    fleet,
    collabSelf: () => readCollabSelf({ configDir: prepared.configDir, product: prepared.product, fs }),
  });
  if (fleet) fleet.attach(tools);
  const state = { port: prepared.port };
  const httpHandler = createHttpHandler({
    tokens: prepared.scopes.tokens,
    scopes: prepared.scopes.scopes,
    product: prepared.product,
    state,
    tools,
    now: opt.now,
  });
  const httpServer = createHttp(httpHandler);
  const sockets = new Set();
  const socketOpt = {
    boxUid: opt.boxUid,
    identityPlatform: opt.identityPlatform,
    product: prepared.product,
    scope: prepared.scopes.scopes[AGENT_SCOPE_NAME] || AGENT_SCOPE,
    proxy,
    readToken: () => readTokenFile(prepared.configDir, fs),
    env: opt.env || process.env,
    log: opt.log,
    peerCred: opt.peerCred,
    readProc: opt.readProc,
    helper: opt.helper,
    panes: opt.panes,
    detect: opt.detect,
    tools,
    deps: opt.deps,
    onSocket: opt.onSocket,
    halfOpenMs: opt.halfOpenMs,
    peerQueue: createPeerQueue(),
  };
  const netServer = createNet({ allowHalfOpen: true }, (sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    handleSocketConnection(sock, socketOpt);
  });
  httpServer.on('listening', () => {
    const addr = httpServer.address();
    if (addr && typeof addr === 'object') state.port = addr.port;
  });
  const closeServer = (server) => new Promise((resolve) => {
    try {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close(() => resolve());
    } catch { resolve(); }
  });
  let audit = null;
  const shut = async () => {
    try { if (audit) audit.close(); } catch { /* empty */ }
    if (fleet) fleet.stop();
    for (const sock of sockets) {
      try { sock.destroy(); } catch { /* empty */ }
    }
    await closeServer(httpServer);
    await closeServer(netServer);
    clearSeen(tools.agentEventsDir, tools.mcpMarks);
    try { fs.unlinkSync(prepared.paths.socket); } catch { /* empty */ }
    try { fs.unlinkSync(prepared.paths.portFile); } catch { /* empty */ }
  };
  try {
    audit = createAudit({
      configDir: prepared.configDir,
      platform: opt.platform || 'linux',
      product: opt.product,
      stdout: opt.stdout,
      fs,
      now: opt.now,
      readJournal: opt.readJournal,
      journal: opt.journal === true,
      rotateBytes: opt.rotateBytes,
    });
    if (opt.journal === true) {
      const seen = audit.view();
      if (seen.truncated || seen.chain === 'broken' || seen.mirror === 'mismatch') audit.noteMismatch(seen);
    }
    if (opt.auditIntervalMs !== 0) {
      const hour = Number.isFinite(opt.auditIntervalMs) && opt.auditIntervalMs > 0 ? opt.auditIntervalMs : HOUR_MS;
      audit.startHourly(hour);
    }
    if (!tools.audit) tools.audit = audit;
    clearSeen(tools.agentEventsDir, tools.mcpMarks);
    await listen(netServer, [prepared.paths.socket]);
    try { fs.chmodSync(prepared.paths.socket, 0o600); } catch { /* empty */ }
    try { fs.unlinkSync(prepared.paths.portFile); } catch { /* empty */ }
    const http = await startHttp(httpServer, prepared, state, fs);
    return {
      error: '',
      httpError: http.error,
      prepared,
      port: http.port,
      legacyRemoved,
      proxy,
      httpServer,
      netServer,
      scopes: prepared.scopes,
      audit,
      close: shut,
    };
  } catch (e) {
    await shut();
    return { error: `listen: ${e && e.message}`, prepared };
  }
}

import { randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import {
  DEFAULT_LOCAL_PORT, LOCAL_HOST, LOCAL_PORT_SPAN,
  deleteSecrets, ensureToken, localUrl, mintCode, newLocalName, proofFor, readLocalState, readToken, rotateToken, validPort, writeLocalState,
} from './local-mode.mjs';
import { safeEqual } from './http-util.mjs';

export const LOCAL_SUBS = Object.freeze(['on', 'off', 'open', 'status', 'rotate']);
export const SAFARI_NOTE = 'Safari opens *.localhost names only on macOS 26 or later. On an older macOS, use Chrome, Firefox or Edge.';

export function localUsage(cli) {
  return `usage: ${cli} local <on [--port N] | off | open [--print] | status | rotate>\n`
    + '  on      use TermTether in a browser on this machine, with no account\n'
    + '  open    open the browser at a one-time link (--print: print the link instead)\n'
    + '  off     stop the local listener and end every link, session and bookmark\n'
    + '  rotate  end every browser session; the next `open` still works\n'
    + '  status  whether local mode is on, its port, and whether the listener answers';
}

export function parseLocalArgs(argv) {
  const [sub, ...rest] = argv;
  if (!LOCAL_SUBS.includes(sub)) return { error: sub ? `unknown subcommand: ${sub}` : 'missing subcommand' };
  const out = { sub, print: false, port: null };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--print' && sub === 'open') out.print = true;
    else if (a === '--port' && sub === 'on') {
      const n = Number(rest[++i]);
      if (!validPort(n)) return { error: `--port needs a number from 1024 to 65535, not ${rest[i] ?? 'nothing'}` };
      out.port = n;
    } else return { error: `unexpected argument: ${a}` };
  }
  return out;
}

export function portFree(port, host = LOCAL_HOST) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, host, () => s.close(() => resolve(true)));
  });
}

export async function pickPort({ from = DEFAULT_LOCAL_PORT, span = LOCAL_PORT_SPAN, free = portFree } = {}) {
  for (let p = from; p < from + span; p++) if (await free(p)) return p;
  return null;
}

export function hostGet(port, name, path, { address = LOCAL_HOST, timeoutMs = 1500 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: address, family: address.includes(':') ? 6 : 4, port, path, method: 'GET', headers: { host: `${name}:${port}` }, timeout: timeoutMs, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 4096) body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

const ABSENT = new Set(['ECONNREFUSED', 'EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH', 'EHOSTUNREACH']);

export const PROBE_ADDRESSES = Object.freeze([LOCAL_HOST, '::1']);
export async function probeListener(port, name, token, { get = hostGet, timeoutMs = 1500, addresses = PROBE_ADDRESSES } = {}) {
  let ok = 0;
  for (const address of addresses) {
    const nonce = randomBytes(16).toString('hex');
    let r;
    try { r = await get(port, name, `/__local/proof?n=${nonce}`, { address, timeoutMs }); } catch (e) {
      if (e && ABSENT.has(e.code)) continue;
      return 'foreign';
    }
    if (!(r.status === 200 && safeEqual(String(r.body).trim(), proofFor(token, nonce)))) return 'foreign';
    ok++;
  }
  return ok ? 'ok' : 'down';
}

export function opener({ platform = process.platform, env = process.env } = {}) {
  if (platform === 'darwin') return 'open';
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return 'xdg-open';
  return null;
}

function openBrowser(cmd, url) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(cmd, [url], { stdio: 'ignore', detached: true }); } catch { resolve(false); return; }
    child.once('error', () => resolve(false));
    child.once('spawn', () => { child.unref(); resolve(true); });
  });
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

export async function localCommand(argv, deps) {
  const {
    configDir, cliName = 'termtether', restart,
    out = (s) => console.log(s), err = (s) => console.error(s),
    probe = probeListener, pick = pickPort, open = openBrowser, openerCmd = opener(), platform = process.platform,
    waitTries = 10, waitMs = 500,
  } = deps;
  const waitProbe = async (port, name, tok) => {
    let v = 'down';
    for (let i = 0; i < waitTries; i++) {
      v = await probe(port, name, tok);
      if (v !== 'down') break;
      await sleepMs(waitMs);
    }
    return v;
  };
  const p = parseLocalArgs(argv);
  if (p.error) { err(`${cliName} local: ${p.error}`); err(localUsage(cliName)); return 2; }
  const st = readLocalState(configDir);

  if (p.sub === 'status') {
    if (!st.enabled) { out(`local mode: off (turn it on: ${cliName} local on)`); return 0; }
    const tok = readToken(configDir);
    const v = tok ? await probe(st.port, st.name, tok) : 'no token';
    const say = { ok: 'answering', down: 'not answering (is the proxy running?)', foreign: 'ANOTHER process holds this port', 'no token': `no token (run: ${cliName} local on)` }[v];
    out(`local mode: on, http://${st.name}:${st.port}/ (bound to ${LOCAL_HOST}, this machine only)`);
    out(`  listener: ${say}`);
    return v === 'ok' ? 0 : 1;
  }

  if (p.sub === 'on') {
    ensureToken(configDir);
    let port = p.port || st.port;
    if (!port) port = await pick();
    if (!port) { err(`${cliName} local: no free port from ${DEFAULT_LOCAL_PORT} to ${DEFAULT_LOCAL_PORT + LOCAL_PORT_SPAN - 1}; pick one with --port N`); return 1; }
    const name = st.name || newLocalName();
    writeLocalState(configDir, { enabled: true, port, name });
    const why = restart ? await restart() : null;
    if (why) { err(`${cliName} local: local mode is set, but the proxy did not restart: ${why}`); return 1; }
    const v = restart ? await waitProbe(port, name, readToken(configDir)) : 'ok';
    if (v === 'foreign') { err(`${cliName} local: another process answers on port ${port} (127.0.0.1 or [::1]). Local mode is NOT serving. Stop it, or move: ${cliName} local on --port N`); return 1; }
    if (v !== 'ok') { err(`${cliName} local: nothing answers on port ${port} after the restart. Local mode is NOT serving; check the proxy log.`); return 1; }
    out(`local mode: on, http://${name}:${port}/ (bound to ${LOCAL_HOST}, this machine only, no account)`);
    out(`  open it:   ${cliName} local open`);
    out(`  anyone who reaches this port with a link can use your shell; keep it on this machine.`);
    return 0;
  }

  if (p.sub === 'off') {
    writeLocalState(configDir, { enabled: false, port: st.port, name: st.name });
    deleteSecrets(configDir);
    const why = restart ? await restart() : null;
    if (why) { err(`${cliName} local: local mode is off, but the proxy did not restart: ${why}`); return 1; }
    out('local mode: off. Every link, session and bookmark stops working.');
    return 0;
  }

  if (p.sub === 'rotate') {
    if (!st.enabled) { err(`${cliName} local: local mode is off`); return 1; }
    rotateToken(configDir);
    out(`local mode: new token, every browser session ended. Run \`${cliName} local open\` to start a new one.`);
    return 0;
  }

  if (!st.enabled) { err(`${cliName} local: local mode is off. Turn it on first: ${cliName} local on`); return 1; }
  const tok = readToken(configDir);
  if (!tok) { err(`${cliName} local: no token. Run: ${cliName} local on`); return 1; }
  const v = await waitProbe(st.port, st.name, tok);
  if (v === 'foreign') { err(`${cliName} local: another process is listening on port ${st.port} (127.0.0.1 or [::1]). No link was handed out. Stop it, or move: ${cliName} local on --port N`); return 1; }
  if (v !== 'ok') { err(`${cliName} local: nothing answers on ${LOCAL_HOST}:${st.port}. Is the proxy running? Try: ${cliName} status`); return 1; }
  const url = localUrl(st.name, st.port, mintCode(configDir));
  if (platform === 'darwin') err(SAFARI_NOTE);
  if (!p.print && openerCmd && await open(openerCmd, url)) {
    out(`opened TermTether (local) in your browser. The link works once, for 2 minutes.`);
    return 0;
  }
  out(url);
  if (!p.print) out('(no browser to open: open this link on this machine. It works once, for 2 minutes.)');
  return 0;
}

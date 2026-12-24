import { execFile } from 'node:child_process';
import { JSON_HEADERS } from './http-util.mjs';
import { clientTty, clientFormatArgs, clientFormatValue, tmuxRun } from './tmux.mjs';
import { callerOwner } from './client-owner.mjs';
import { registerRoutes } from './route-registry.mjs';

export const PANE_FMT = '#{alternate_on}\t#{pane_in_mode}\t#{pane_tty}\t#{pane_current_command}';
export const REMOTE_RELAYS = Object.freeze(new Set(['ssh', 'mosh', 'mosh-client', 'docker', 'podman', 'kubectl', 'lxc', 'incus', 'et', 'telnet', 'tsh', 'sudo']));
export const isRemoteRelay = (cmd) => REMOTE_RELAYS.has(String(cmd || ''));
export const psArgs = (tty) => ['-t', String(tty).replace(/^\/dev\//, ''), '-o', 'comm='];
export const runPs = (tty, cb) => execFile('ps', psArgs(tty), { timeout: 1500, maxBuffer: 262144 }, (e, out) => cb(e, String(out || '')));
export function relayOnTty(out) {
  return String(out || '').split('\n').some((l) => isRemoteRelay(l.trim().replace(/^.*\//, '').replace(/^-/, '')));
}
export const PANE_TTY_RE = /^\/dev\/(pts\/\d{1,6}|ttys\d{1,6})$/;

export function parsePaneLine(out) {
  const f = String(out || '').replace(/\r?\n$/, '').split('\t');
  if (f.length < 4 || !PANE_TTY_RE.test(f[2])) return null;
  return { alt: f[0] === '1', mode: f[1] === '1', tty: f[2], cmd: f.slice(3).join('\t') };
}

export function parseSttyFlags(out) {
  let icanon = null, echo = null;
  for (const t of String(out || '').split(/[\s;]+/)) {
    if (t === 'icanon') icanon = true; else if (t === '-icanon') icanon = false;
    else if (t === 'echo') echo = true; else if (t === '-echo') echo = false;
  }
  return icanon === null || echo === null ? null : { icanon, echo };
}

export const isSecretInput = (f) => !!(f && f.icanon === true && f.echo === false);

export const sttyArgs = (tty, platform) => [platform === 'linux' ? '-F' : '-f', tty, '-a'];

export const runStty = (tty, cb) => execFile('stty', sttyArgs(tty, process.platform), { timeout: 1500, maxBuffer: 16384 }, (e, out) => cb(e, String(out || '')));

export function createImeStateRoute({ clientTty: tty0 = clientTty, tmuxRun: tmux = tmuxRun, stty = runStty, ps = runPs, owner = callerOwner } = {}) {
  return function serveImeState(req, res) {
    const send = (o) => { res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify(o)); };
    if (req.method !== 'GET') { res.writeHead(405, { ...JSON_HEADERS, allow: 'GET' }); return res.end('{"ok":false,"error":"method"}'); }
    let cid = '';
    try { cid = new URL(req.url, 'http://x').searchParams.get('cid') || ''; } catch (e) {}
    const ctty = tty0(cid, owner(req));
    if (!ctty) return send({ ok: true, known: false });
    const args = clientFormatArgs(ctty, PANE_FMT);
    if (!args) return send({ ok: true, known: false });
    tmux(args, (e, out) => {
      const p = e ? null : parsePaneLine(clientFormatValue(out, ctty));
      if (!p) return send({ ok: true, known: false });
      const relay = () => send({ ok: true, known: true, alt: p.alt, mode: p.mode, secret: true, relay: true });
      if (isRemoteRelay(p.cmd)) return relay();
      ps(p.tty, (e1, po) => {
        if (e1) return send({ ok: true, known: false });
        if (relayOnTty(po)) return relay();
        stty(p.tty, (e2, so) => {
          const f = e2 ? null : parseSttyFlags(so);
          if (!f) return send({ ok: true, known: false });
          send({ ok: true, known: true, alt: p.alt, mode: p.mode, secret: isSecretInput(f), relay: false });
        });
      });
    });
  };
}

registerRoutes('ime-state-route.mjs', [
  { path: '/__termtether/ime-state', handler: createImeStateRoute() },
]);

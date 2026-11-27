import { statSync, fstatSync, closeSync, constants as FS } from 'node:fs';
import nodePath from 'node:path';
import { userInfo } from 'node:os';
import { HOME } from './config.mjs';
import { jailPath, openJailed, fsJailRoot } from './fs-jail.mjs';
import { winTgtOk, tmuxLiteral } from './pane-target.mjs';
import { logStr } from './log-safe.mjs';
import { JSON_HEADERS } from './http-util.mjs';

export const OPEN_WHERE = Object.freeze(['window', 'right', 'below']);
export const OPEN_SCRIPT = 'f=$1; for e in "${VISUAL-}" "${EDITOR-}" "${VISUAL:-${EDITOR:-less}}"; do [ -n "$e" ] || continue; '
  + 't=$(printf %s "$e" | sed "s/^[[:space:]]*//;s/[[:space:]]*$//"); '
  + 'case $t in /*) if [ -f "$t" ] && [ -x "$t" ]; then exec "$t" "$f"; fi;; esac; '
  + 'eval "set -- $e"; [ -n "${1-}" ] && command -v "$1" >/dev/null 2>&1 && exec "$@" "$f"; done; '
  + 'echo "No editor found (set \\$VISUAL or \\$EDITOR)"; read -r _; exit 127';
export const OPEN_ARG0 = 'termtether-open';
const CTL = /[\u0000-\u001f\u007f]/;
const WS_OK = /^[A-Za-z0-9 ._-]{1,60}$/;
const POSIX_SHELLS = new Set(['bash', 'zsh', 'ksh', 'mksh', 'dash', 'sh']);
const RC_SHELLS = new Set(['bash', 'zsh']);

export function pathRefusal(raw) {
  const s = String(raw == null ? '' : raw);
  if (!s) return 'no path';
  if (s.length > 4096) return 'path too long';
  if (CTL.test(s)) return 'control character in path';
  return '';
}

export function openerShell(shell) {
  const s = String(shell || '');
  const base = nodePath.basename(s);
  if (!s.startsWith('/') || CTL.test(s) || !POSIX_SHELLS.has(base)) return { sh: '/bin/sh', flags: '-lc' };
  return { sh: s, flags: RC_SHELLS.has(base) ? '-lic' : '-lc' };
}

export function openArgv({ where, win, dir, file, shell }) {
  const sess = win.slice(0, win.lastIndexOf(':'));
  const head = where === 'window'
    ? ['new-window', '-t', '=' + sess + ':']
    : ['split-window', where === 'right' ? '-h' : '-v', '-t', '=' + win];
  const argv = [...head, '-P', '-F', '#{session_name}:#{window_index}', '-c', tmuxLiteral(dir)];
  if (file) {
    const { sh, flags } = openerShell(shell);
    argv.push('--', sh, flags, OPEN_SCRIPT, OPEN_ARG0, file);
  }
  return argv;
}

const send = (res, status, o, extra = {}) => { res.writeHead(status, { ...JSON_HEADERS, ...extra }); res.end(JSON.stringify(o)); };
const refuse = (res, status, error, extra) => send(res, status, { ok: false, error }, extra);

export function makeServeOpen(deps) {
  const jailRoot = deps.jailRoot !== undefined ? deps.jailRoot : fsJailRoot(process.env, HOME);
  const shell = () => (deps.shell !== undefined ? deps.shell : (() => { try { return userInfo().shell; } catch (e) { return process.env.SHELL || ''; } })());
  return function serveOpen(req, res) {
    if (req.method !== 'POST') return refuse(res, 405, 'POST only', { allow: 'POST' });
    let q; try { q = new URL(req.url, 'http://x').searchParams; } catch (e) { return refuse(res, 400, 'bad request'); }
    const raw = q.get('path') || '';
    const where = q.get('where') || '';
    if (!OPEN_WHERE.includes(where)) return refuse(res, 400, 'bad where');
    const bad = pathRefusal(raw);
    if (bad) return refuse(res, 400, bad);
    const v = jailPath(jailRoot, raw);
    if (!v.ok) return refuse(res, v.status, v.reason);
    const full = v.path;
    if (pathRefusal(full)) return refuse(res, 400, 'control character in path');
    let pre; try { pre = statSync(full); } catch (e) { return refuse(res, 404, 'not found'); }
    if (!pre.isFile() && !pre.isDirectory()) return refuse(res, 400, 'not a regular file or directory');
    let o; try { o = openJailed(jailRoot, full, FS.O_RDONLY | FS.O_NONBLOCK); } catch (e) { return refuse(res, 404, 'not found'); }
    if (!o.ok) return refuse(res, o.status, o.reason);
    let st; try { st = fstatSync(o.fd); } finally { try { closeSync(o.fd); } catch (e) { /* empty */ } }
    const isDir = st.isDirectory();
    if (!isDir && !st.isFile()) return refuse(res, 400, 'not a regular file or directory');
    const dir = isDir ? full : nodePath.dirname(full);
    const file = isDir ? '' : full;

    const go = (win) => {
      const argv = openArgv({ where, win, dir, file, shell: shell() });
      console.log('[termtether/open]', where, isDir ? 'shell' : 'file', logStr(full, 200), '->', logStr(win, 64), '@' + new Date().toISOString());
      deps.tmuxRun(argv, (e, out) => {
        if (e) return refuse(res, 500, 'tmux could not open it');
        send(res, 200, { ok: true, target: String(out || '').trim(), kind: isDir ? 'dir' : 'file' });
      });
    };
    const fallback = () => {
      const ws = (q.get('ws') || '').trim();
      if (!WS_OK.test(ws)) return refuse(res, 404, 'unknown session');
      deps.tmuxRun(['has-session', '-t', '=' + ws], (e) => (e ? refuse(res, 404, 'unknown session') : go(ws + ':')));
    };
    const owner = deps.owner(req);
    const tty = deps.clientTty(q.get('cid') || '', owner);
    if (!tty) return fallback();
    deps.currentWin(tty, (w) => (winTgtOk(w) ? go(w) : fallback()));
  };
}

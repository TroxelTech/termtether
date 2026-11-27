import { readFileSync, writeFileSync, appendFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { userInfo } from 'node:os';

export const HOOK_MARK = '# termtether: last exit status for the Workspaces tree';
export const HOOK_LINE = '[ -r "$HOME/.local/bin/termtether-shell-hook" ] && . "$HOME/.local/bin/termtether-shell-hook"';
export const SHELL_HOOK_KEY = 'shell.exitHook';

const trimSlash = (s) => String(s || '').replace(/\/+$/, '');

export function rcFileFor(home, shell) {
  const h = trimSlash(home);
  const name = String(shell || '/bin/sh').split('/').pop();
  if (name === 'zsh') return h + '/.zshrc';
  if (name === 'bash') return h + '/.bashrc';
  return h + '/.profile';
}
export const standardRcFiles = (home) => ['.bashrc', '.zshrc', '.profile'].map((f) => trimSlash(home) + '/' + f);
export function markerPath(home, env = {}) {
  const state = trimSlash(env.XDG_STATE_HOME) || trimSlash(home) + '/.local/state';
  return state + '/termtether/shell-hook-rc';
}

export const hasHook = (text) => String(text || '').split('\n').includes(HOOK_LINE);
export function addHook(text) {
  const t = String(text || '');
  if (hasHook(t)) return t;
  return t + (t && !t.endsWith('\n') ? '\n' : '') + '\n' + HOOK_MARK + '\n' + HOOK_LINE + '\n';
}
export function stripHook(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  for (const l of lines) {
    if (l !== HOOK_LINE) { out.push(l); continue; }
    if (out.length && out[out.length - 1] === HOOK_MARK) {
      out.pop();
      if (out.length && out[out.length - 1] === '') out.pop();
    }
  }
  return out.join('\n');
}

function read(f) { try { return readFileSync(f, 'utf8'); } catch (e) { return null; } }
function markerList(file) {
  const t = read(file);
  return t == null ? [] : t.split('\n').filter((l) => l.startsWith('/'));
}
function boxCtx(o = {}) {
  const env = o.env || process.env;
  let shell = o.shell;
  if (shell === undefined) { try { shell = userInfo().shell; } catch (e) { shell = ''; } }
  return { home: o.home, env, shell: shell || env.SHELL || '/bin/sh' };
}
const rcCandidates = (c) => [...new Set([...standardRcFiles(c.home), ...markerList(markerPath(c.home, c.env))])];

export function shellHookOn(o) {
  const c = boxCtx(o);
  if (!c.home) return false;
  return rcCandidates(c).some((f) => hasHook(read(f)));
}

export function setShellHook(on, o) {
  const c = boxCtx(o);
  if (!c.home) return { ok: false, error: 'no home directory' };
  const mark = markerPath(c.home, c.env);
  if (on) {
    if (shellHookOn(c)) return { ok: true };
    const rc = rcFileFor(c.home, c.shell);
    const cur = read(rc) ?? '';
    try { appendFileSync(rc, addHook(cur).slice(cur.length)); } catch (e) { return { ok: false, error: 'could not write ' + rc }; }
    try {
      const have = markerList(mark);
      if (!have.includes(rc)) { mkdirSync(mark.slice(0, mark.lastIndexOf('/')), { recursive: true }); writeFileSync(mark, have.concat(rc).join('\n') + '\n'); }
    } catch (e) { /* empty */ }
    return { ok: true };
  }
  let failed = '';
  for (const f of rcCandidates(c)) {
    const cur = read(f);
    if (cur == null || !hasHook(cur)) continue;
    try { writeFileSync(f, stripHook(cur)); } catch (e) { failed = failed || f; }
  }
  if (failed) return { ok: false, error: 'could not write ' + failed };
  try { unlinkSync(mark); } catch (e) { /* empty */ }
  return { ok: true };
}

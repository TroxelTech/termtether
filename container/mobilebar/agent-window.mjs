import * as nodeFs from 'node:fs';
import { spawn } from 'node:child_process';
import { isAbsolute, join, basename } from 'node:path';
import process from 'node:process';
import { AGENT_HARNESSES } from './agent-state.mjs';
import { tmuxLiteral } from './pane-target.mjs';

export const AGENT_BINS = Object.freeze(Object.fromEntries(AGENT_HARNESSES.map((h) => [h, h])));
export const SHELL_ENV_MS = 5000;
export const ENV_TTL_MS = 60 * 1000;
export const SHELL_ENV_MAX = 1024 * 1024;
export const POSIX_SHELLS = Object.freeze(['bash', 'zsh', 'sh', 'dash', 'ksh', 'mksh', 'yash', 'ash']);
export const MAX_AGENT_ARGS = 7;
const OPEN = '<tt-shell-env>';
const CLOSE = '</tt-shell-env>';
const ENV_JS = "const m = 'tt-shell-' + 'env'; delete process.env.TT_ENV_JS; delete process.env.TT_NODE;"
  + " process.stdout.write('<' + m + '>' + JSON.stringify(process.env) + '</' + m + '>')";
const DROP = new Set(['PWD', 'OLDPWD', 'SHLVL', '_', 'TMUX', 'TMUX_PANE', 'TERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION',
  'COLUMNS', 'LINES', 'TT_NODE', 'TT_ENV_JS']);
const NAME_OK = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function shellFamily(shell) {
  if (typeof shell !== 'string' || !isAbsolute(shell)) return null;
  const b = basename(shell);
  if (POSIX_SHELLS.includes(b)) return 'posix';
  return b === 'fish' ? 'fish' : null;
}

export function shellEnv({ shell, env = process.env, spawnFn = spawn, timeoutMs = SHELL_ENV_MS, node = process.execPath, maxBytes = SHELL_ENV_MAX } = {}) {
  if (!shellFamily(shell)) return Promise.resolve({ error: 'no-shell' });
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    let child = null;
    let timer = null;
    const killGroup = () => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* empty */ }
    };
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child && child.pid) killGroup();
      resolve(r);
    };
    const parse = () => {
      const a = out.lastIndexOf(OPEN);
      const b = out.lastIndexOf(CLOSE);
      if (a < 0 || b < a) return null;
      let o;
      try { o = JSON.parse(out.slice(a + OPEN.length, b)); } catch { return { error: 'no-env' }; }
      if (!o || typeof o !== 'object' || Array.isArray(o)) return { error: 'no-env' };
      const clean = {};
      for (const [k, v] of Object.entries(o)) if (NAME_OK.test(k) && !DROP.has(k) && typeof v === 'string') clean[k] = v;
      return { env: clean };
    };
    try {
      child = spawnFn(shell, ['-l', '-i', '-c', 'exec "$TT_NODE" -e "$TT_ENV_JS"'], {
        env: { ...env, TT_NODE: node, TT_ENV_JS: ENV_JS }, detached: true, stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      return finish({ error: 'shell-failed' });
    }
    timer = setTimeout(() => finish({ error: 'shell-failed' }), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      out += d;
      if (out.length > maxBytes) return finish({ error: 'no-env' });
      if (out.includes(CLOSE)) finish(parse() || { error: 'no-env' });
    });
    child.on('error', () => finish({ error: 'shell-failed' }));
    child.on('close', (code) => finish(parse() || { error: code === 0 ? 'no-env' : 'shell-failed' }));
  });
}

export function findOnPath(name, path, fs = nodeFs) {
  for (const dir of String(path || '').split(':')) {
    if (!dir || !isAbsolute(dir)) continue;
    const file = join(dir, name);
    try {
      if (!fs.statSync(file).isFile()) continue;
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch { /* empty */ }
  }
  return null;
}

export function createEnvCache({ ttlMs = ENV_TTL_MS, read = shellEnv, now = Date.now } = {}) {
  const kept = new Map();
  return {
    async get(shell, { fresh = false } = {}) {
      const k = kept.get(shell);
      if (!fresh && k && now() - k.at < ttlMs) return { env: k.env, cached: true };
      const got = await read({ shell });
      if (got.env) kept.set(shell, { at: now(), env: got.env });
      return got;
    },
  };
}

export function agentWindowArgv({ harness, env, shell, dir, dest = '', name = '', format, fs = nodeFs }) {
  const word = AGENT_BINS[harness];
  if (!word) return { error: 'bad-harness' };
  if (!shellFamily(shell)) return { error: 'unsupported-shell' };
  if (!env || typeof env.PATH !== 'string' || !env.PATH) return { error: 'no-env' };
  const bin = findOnPath(word, env.PATH, fs);
  if (!bin) return { error: 'cli-missing' };
  const argv = ['new-window', '-d', '-c', tmuxLiteral(dir)];
  if (dest) argv.push('-t', dest);
  if (name) argv.push('-n', name);
  argv.push('-P', '-F', format, '--', ...launchArgv({ shell, bin }).argv);
  return { argv, bin };
}

export function launchScript(family, nargs = 0) {
  if (!Number.isInteger(nargs) || nargs < 0 || nargs > MAX_AGENT_ARGS) return null;
  const n = Array.from({ length: nargs }, (_, i) => i + 1);
  if (family === 'posix') return ['"$0"', ...n.map((i) => `"$${i}"`)].join(' ') + '; :';
  if (family === 'fish') return ['status job-control full; command $argv[1]', ...n.map((i) => `$argv[${i + 1}]`)].join(' ');
  return null;
}
const AFTER = '"$@"; exec "$0" -l -i';

export function launchArgv({ shell, bin, args = [] }) {
  const family = shellFamily(shell);
  if (!family) return { error: 'unsupported-shell' };
  if (typeof bin !== 'string' || !bin || !Array.isArray(args) || args.some((a) => typeof a !== 'string')) return { error: 'bad-args' };
  const script = launchScript(family, args.length);
  if (!script) return { error: 'bad-args' };
  return { argv: ['/bin/sh', '-c', AFTER, shell, shell, '-l', '-i', '-c', script, bin, ...args] };
}

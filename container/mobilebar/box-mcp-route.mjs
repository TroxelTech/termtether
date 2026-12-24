import { execFile } from 'node:child_process';
import * as nodeFs from 'node:fs';
import { join, delimiter } from 'node:path';
import { JSON_HEADERS, json, jsonFail } from './http-util.mjs';
import { loadLazyShared } from './shared-modules.mjs';

const CLI_RE = /^[A-Za-z0-9._-]{1,64}$/;
const RUN_TIMEOUT_MS = 5000;
export const CACHE_MS = 5000;
export const MAX_CONFIG_BYTES = 4 * 1024 * 1024;
const MAX_REPLAY_PASSES = 4;
const TOO_LARGE = 'ETOOLARGE';

export function safeCliName(cliName, product) {
  const c = String(cliName || '');
  if (CLI_RE.test(c)) return c;
  const p = String(product || '');
  return CLI_RE.test(p) ? p : 'termtether';
}

export function boxMcpView({ cli, shipped, off, status, registrations, agentClis, hint }) {
  const known = new Set(agentClis);
  const rows = (Array.isArray(registrations) ? registrations : []).filter((r) => r && known.has(r.cli));
  const offWhy = off === 'flag' || off === 'site.env' ? off : '';
  let state;
  if (!shipped) state = 'unavailable';
  else if (offWhy) state = 'off';
  else if (!status || !status.installed) state = 'not-installed';
  else state = status.active ? 'running' : 'stopped';
  return {
    ok: true,
    on: shipped && !offWhy,
    running: state === 'running',
    state,
    off: offWhy,
    registered: rows.filter((r) => r.state === 'registered').map((r) => r.cli),
    installed: rows.filter((r) => r.installed).map((r) => r.cli),
    unknown: rows.filter((r) => r.state === 'unreadable').map((r) => r.cli),
    cli,
    register: `${cli} box-mcp register`,
    hint,
    enable: offWhy ? `${cli} box-mcp enable` : '',
  };
}

export function execRun(cmd, args, { timeout = RUN_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 1 << 20, windowsHide: true }, (err, stdout, stderr) => {
        const status = !err ? 0 : (typeof err.code === 'number' ? err.code : -1);
        resolve({ status, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err && typeof err.code !== 'number' ? (err.message || 'spawn failed') : '' });
      });
    } catch (e) {
      resolve({ status: -1, stdout: '', stderr: '', error: e && e.message ? e.message : 'spawn failed' });
    }
  });
}

export async function replayRun(fn, runAsync, maxPasses = MAX_REPLAY_PASSES) {
  const answers = new Map();
  const failed = { status: -1, stdout: '', stderr: '', error: 'not run' };
  for (let pass = 0; ; pass++) {
    const missing = new Map();
    const run = (cmd, args) => {
      const key = JSON.stringify([cmd, ...(args || [])]);
      if (answers.has(key)) return answers.get(key);
      missing.set(key, [cmd, args || []]);
      return failed;
    };
    const out = fn(run);
    if (!missing.size || pass + 1 >= maxPasses) return out;
    await Promise.all([...missing].map(async ([key, [cmd, args]]) => {
      let r;
      try { r = await runAsync(cmd, args); } catch (e) { r = { ...failed, error: e && e.message ? e.message : 'failed' }; }
      answers.set(key, r || failed);
    }));
  }
}

function errno(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

export async function snapshotFs({ files = [], probes = [], maxBytes = MAX_CONFIG_BYTES, fsp = nodeFs.promises } = {}) {
  const lstats = new Map();
  const texts = new Map();
  const access = new Map();
  const stats = new Map();
  await Promise.all([...new Set(files)].map(async (file) => {
    try { lstats.set(file, await fsp.lstat(file)); } catch (e) { lstats.set(file, e); return; }
    let fh;
    try {
      fh = await fsp.open(file, 'r');
      const st = await fh.stat();
      if (st.size > maxBytes) { texts.set(file, errno(TOO_LARGE)); return; }
      const buf = Buffer.alloc(Math.min(st.size, maxBytes) + 1);
      let n = 0;
      while (n < buf.length) {
        const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
        if (!bytesRead) break;
        n += bytesRead;
      }
      texts.set(file, n > maxBytes ? errno(TOO_LARGE) : buf.toString('utf8', 0, n));
    } catch (e) {
      texts.set(file, e);
    } finally {
      if (fh) await fh.close().catch(() => {});
    }
  }));
  await Promise.all([...new Set(probes)].map(async (p) => {
    try { await fsp.access(p, nodeFs.constants.X_OK); access.set(p, true); } catch (e) { access.set(p, e); return; }
    try { stats.set(p, await fsp.stat(p)); } catch (e) { stats.set(p, e); }
  }));
  const from = (m, p) => {
    const v = m.get(p);
    if (v === undefined) throw errno('ENOENT');
    if (v instanceof Error) throw v;
    return v;
  };
  return {
    lstatSync: (p) => from(lstats, p),
    readFileSync: (p) => from(texts, p),
    accessSync: (p) => { from(access, p); },
    statSync: (p) => from(stats, p),
  };
}

export function hooksView(checks) {
  const STATES = new Set(['ok', 'missing', 'replaced', 'unreadable']);
  return (Array.isArray(checks) ? checks : []).filter((r) => r && STATES.has(r.state))
    .map((r) => ({ harness: r.harness, state: r.state, changed: r.changed === true }));
}

function cliProbes(clis, { home, env }) {
  const dirs = [...String((env && env.PATH) || '').split(delimiter).filter(Boolean), join(home, '.local', 'bin')];
  return clis.flatMap((cli) => dirs.map((d) => join(d, cli)));
}

export function createBoxMcpRoute(deps = {}) {
  const load = deps.load || loadLazyShared;
  const now = deps.now || Date.now;
  const cacheMs = deps.cacheMs != null ? deps.cacheMs : CACHE_MS;
  const runAsync = deps.run ? async (cmd, args) => deps.run(cmd, args) : (cmd, args) => execRun(cmd, args, { timeout: RUN_TIMEOUT_MS });
  let cached = null, cachedAt = 0, inflight = null;

  async function compute(install, register) {
    const platform = deps.platform || process.platform;
    const { home, configDir, product } = deps;
    const env = deps.env || process.env;
    const cli = safeCliName(deps.cliName, product);
    const shipped = install.unitTarget({ platform, home, product }).body != null;
    let siteText = null;
    if (configDir) { try { siteText = await nodeFs.promises.readFile(join(configDir, 'site.env'), 'utf8'); } catch { /* empty */ } }
    const off = install.offSwitch({ configDir, siteText });
    const harnesses = typeof register.agentHooksCheck === 'function' ? register.HOOK_HARNESSES : [];
    const fs = await snapshotFs({
      files: [...register.AGENT_CLIS.map((c) => register.configFile(c, { home, env })),
        ...harnesses.flatMap((h) => [register.hookFile(h, home, env), register.hookRecordFile(h, home, env)])],
      probes: [...cliProbes(register.AGENT_CLIS, { home, env }), ...harnesses.map((h) => register.hookRoot(h, home, env))],
      maxBytes: deps.maxConfigBytes || MAX_CONFIG_BYTES,
    });
    const registrations = register.registrationStatus({ home, product, env, fs });
    const status = shipped && !off
      ? (await replayRun((run) => install.boxMcpStatus({ platform, home, product, configDir, cliName: cli, uid: deps.uid, run, registrations, siteText }), runAsync)).state
      : null;
    const view = boxMcpView({ cli, shipped, off, status, registrations, agentClis: register.AGENT_CLIS, hint: install.registerHint(cli) });
    const hooks = hooksView(harnesses.map((h) => register.agentHooksCheck(h, { home, env, fs })));
    return hooks.length ? { ...view, hooks } : view;
  }

  return async function serveBoxMcp(req, res) {
    if (req.method !== 'GET') {
      res.writeHead(405, { ...JSON_HEADERS, allow: 'GET' });
      return res.end('{"ok":false}');
    }
    let install, register;
    try {
      [install, register] = await Promise.all([load('box-mcp-install.mjs'), load('box-mcp-register.mjs')]);
    } catch (err) {
      return jsonFail(res, 503, 'box-mcp-missing', { tag: 'box-mcp', err });
    }
    let body;
    try {
      if (cached && now() - cachedAt < cacheMs) body = cached;
      else {
        if (!inflight) {
          inflight = compute(install, register).then((b) => { cached = b; cachedAt = now(); return b; })
            .finally(() => { inflight = null; });
        }
        body = await inflight;
      }
    } catch (err) {
      return jsonFail(res, 500, 'box-mcp', { tag: 'box-mcp', err });
    }
    json(res, body);
  };
}

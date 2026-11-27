#!/usr/bin/env node
import * as nodeFs from 'node:fs';
import { readFileSync, realpathSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { productFromBase } from './product.mjs';
import { parseEnvFile } from './box-mcp-bind.mjs';
import { defaultHttpPort } from './box-mcp-path.mjs';
import { helloFrom, runShim } from './box-mcp-frame.mjs';
import { prepareDaemon, startDaemon } from './box-mcp-serve.mjs';
import { runAuditCli } from './box-mcp-audit.mjs';
import {
  installBoxMcp, enableBoxMcp, disableBoxMcp, boxMcpStatus, offSwitch, unitTarget, registerHint, updateRegisterHint,
} from './box-mcp-install.mjs';
import { AGENT_CLIS, registerAll, unregisterAll, registrationStatus, resultLines } from './box-mcp-register.mjs';

export { registerHelpLine } from './box-mcp-install.mjs';

const LIFECYCLE = new Set(['install', 'enable', 'disable', 'status', 'register', 'unregister']);

export function usage(cli = 'termtether') {
  return `usage: ${cli} box-mcp [--daemon|audit|install|enable|disable|status|register|unregister]\n`
    + '  box-mcp           stdio shim: one hello frame, then JSON-RPC both ways\n'
    + '  box-mcp --daemon  this product\'s box MCP daemon (the user unit / LaunchAgent runs this)\n'
    + '  box-mcp audit [--since <iso>] [--limit <n>]   print the audit log\n'
    + '  box-mcp install   enable the unit if the proxy denies its port and the audit log is writable (install/update run this)\n'
    + '  box-mcp enable    remove the off flag, then install\n'
    + '  box-mcp disable   write the off flag, stop the unit and remove it\n'
    + '  box-mcp status    running?, socket modes, audit log, registered agent CLIs\n'
    + `  box-mcp register [--${AGENT_CLIS.join('|--')}]    add this server to the installed agent CLIs (opt-in)\n`
    + `  box-mcp unregister [--${AGENT_CLIS.join('|--')}]  remove it where register added it`;
}

function relayBase(configDir) {
  if (!configDir) return '';
  try { return parseEnvFile(readFileSync(`${configDir}/relay.env`, 'utf8')).RELAY_BASE_DOMAIN || ''; } catch { return ''; }
}

export async function boxMcpMain(argv, opt = {}) {
  const stderr = opt.stderr || process.stderr;
  const stdout = opt.stdout || process.stdout;
  const args = Array.isArray(argv) ? [...argv] : [];
  const env = opt.env || process.env;
  const cli = opt.cliName || 'termtether';
  if (args.includes('-h') || args.includes('--help')) {
    stdout.write(`${usage(cli)}\n`);
    return 0;
  }
  const daemon = args.includes('--daemon');
  const rest = args.filter((a) => a !== '--daemon');
  const auditCmd = rest[0] === 'audit';
  if (!daemon && LIFECYCLE.has(rest[0])) return lifecycleMain(rest, { ...opt, stdout, stderr, env, cli });
  if (daemon && rest.length) {
    stderr.write(`${usage(cli)}\n`);
    return 2;
  }
  if (rest.length && !auditCmd) {
    stderr.write(`${usage(cli)}\n`);
    return 2;
  }
  if (!auditCmd && args.some((a) => a.startsWith('-') && a !== '--daemon')) {
    stderr.write(`${usage(cli)}\n`);
    return 2;
  }
  const home = opt.home || env.TT_HOME || env.HOME || homedir();
  const configDir = opt.configDir || env.TT_CONFIG_DIR || '';
  const product = opt.product || productFromBase(env.RELAY_BASE_DOMAIN || relayBase(configDir) || 'termtether.io');
  const resolvedConfig = configDir || `${home}/.config/${product}`;
  const common = {
    product,
    home,
    configDir: resolvedConfig,
    uid: opt.uid !== undefined ? opt.uid : (typeof process.getuid === 'function' ? process.getuid() : null),
    platform: opt.platform || process.platform,
    env,
    runtimeRoot: opt.runtimeRoot || '',
    darwinTemp: opt.darwinTemp || '',
    existsSync: opt.existsSync,
    spawn: opt.spawn,
    siteText: opt.siteText,
    relayText: opt.relayText,
    scopesText: opt.scopesText,
    fetch: opt.fetch,
    fs: opt.fs,
  };
  if (auditCmd) {
    const ran = runAuditCli(rest, {
      configDir: resolvedConfig,
      platform: common.platform,
      product,
      stdout,
      readJournal: opt.readJournal,
      now: opt.now,
      fs: opt.fs,
    });
    if (ran.code === 2) stderr.write(`${usage(cli)}\n`);
    else if (ran.text) stdout.write(ran.text);
    else if (ran.error) stderr.write(`box-mcp: ${ran.error}\n`);
    return ran.code;
  }
  if (daemon) {
    const started = await startDaemon({
      ...common,
      stdout,
      readJournal: opt.readJournal,
      now: opt.now,
      journal: opt.journal !== false,
      rotateBytes: opt.rotateBytes,
      auditIntervalMs: opt.auditIntervalMs,
    });
    if (started.error) {
      stderr.write(`box-mcp: ${started.error}\n`);
      return 1;
    }
    if (started.scopes && started.scopes.error) stderr.write(`box-mcp: ${started.scopes.error}\n`);
    if (started.httpError) stderr.write(`box-mcp: ${started.httpError}\n`);
    for (const f of started.legacyRemoved || []) stderr.write(`box-mcp: removed ${f} (the old run dir)\n`);
    if (opt.hold === false) {
      await started.close();
      return 0;
    }
    process.title = 'termtether-box-mcp';
    return await new Promise((resolve) => {
      let stopping = false;
      let watch = null;
      const stop = (code = 0) => {
        if (stopping) return;
        stopping = true;
        if (watch) clearInterval(watch);
        started.close().then(() => resolve(code), () => resolve(code));
      };
      process.once('SIGINT', () => stop(0));
      process.once('SIGTERM', () => stop(0));
      const sock = started.prepared && started.prepared.paths ? started.prepared.paths.socket : '';
      const every = opt.socketCheckMs === undefined ? 5000 : opt.socketCheckMs;
      if (sock && every > 0) {
        watch = setInterval(() => {
          let ok = false;
          try { ok = lstatSync(sock).isSocket(); } catch { ok = false; }
          if (!ok) {
            stderr.write(`box-mcp: ${sock} is gone; exiting so the unit restarts on a fresh socket\n`);
            stop(1);
          }
        }, every);
      }
      if (typeof opt.onReady === 'function') opt.onReady(started);
    });
  }
  const prepared = prepareDaemon(common);
  if (prepared.error) {
    stderr.write(`box-mcp: ${prepared.error}\n`);
    return 1;
  }
  const hello = helloFrom({
    pid: opt.pid !== undefined ? opt.pid : process.pid,
    ppid: opt.ppid !== undefined ? opt.ppid : process.ppid,
    tmuxPane: opt.tmuxPane !== undefined ? opt.tmuxPane : env.TMUX_PANE,
  });
  return runShim({
    socketPath: prepared.paths.socket,
    stdin: opt.stdin || process.stdin,
    stdout,
    stderr,
    hello,
    createConnection: opt.createConnection,
  });
}

function lifecycleContext(opt) {
  const env = opt.env;
  const home = opt.home || env.TT_HOME || env.HOME || homedir();
  const configDir = opt.configDir || env.TT_CONFIG_DIR || '';
  const product = opt.product || productFromBase(env.RELAY_BASE_DOMAIN || relayBase(configDir) || 'termtether.io');
  const resolvedConfig = configDir || `${home}/.config/${product}`;
  const uid = opt.uid !== undefined ? opt.uid : (typeof process.getuid === 'function' ? process.getuid() : null);
  const platform = opt.platform || process.platform;
  const dflt = defaultHttpPort(product);
  const prepared = prepareDaemon({
    product, home, configDir: resolvedConfig, uid, platform,
    env: { TT_BOX_MCP_BIND: '127.0.0.1', ...(dflt != null ? { TT_BOX_MCP_PORT: String(dflt) } : {}) },
    runtimeRoot: opt.runtimeRoot || '', darwinTemp: opt.darwinTemp || '',
    existsSync: opt.existsSync, spawn: opt.spawn, fs: opt.fs,
    siteText: opt.siteText, relayText: opt.relayText, scopesText: opt.scopesText !== undefined ? opt.scopesText : '',
  });
  return {
    product, home, configDir: resolvedConfig, uid, platform, cliName: opt.cliName || product,
    installRoot: opt.installRoot || env.TT_INSTALL_ROOT || `${home}/.local/share/${product}`,
    port: prepared.port, proxyBase: prepared.proxyBase, paths: prepared.paths,
    fs: opt.fs, run: opt.run, fetch: opt.fetch, importModule: opt.importModule, siteText: opt.siteText,
    healthTries: opt.healthTries, healthWaitMs: opt.healthWaitMs, env, now: opt.now,
  };
}

function cliFlags(words) {
  const only = [];
  for (const w of words) {
    const m = /^--([a-z]+)$/.exec(w);
    if (!m || !AGENT_CLIS.includes(m[1])) return null;
    only.push(m[1]);
  }
  return only;
}

async function lifecycleMain(rest, opt) {
  const { stdout, stderr, cli } = opt;
  const word = rest[0];
  const extra = rest.slice(1);
  const only = word === 'register' || word === 'unregister' ? cliFlags(extra) : (extra.length ? null : []);
  if (only === null) { stderr.write(`${usage(cli)}\n`); return 2; }
  const ctx = lifecycleContext({ ...opt, cliName: cli });
  const say = (lines) => { for (const l of lines) stdout.write(`${l}\n`); };
  if (word === 'install' || word === 'enable') {
    const r = word === 'install' ? await installBoxMcp(ctx) : await enableBoxMcp(ctx);
    say(r.lines);
    if (r.status === 'enabled') say([`box MCP is on. Agent CLIs are not registered automatically. ${registerHint(cli)}`]);
    return r.code;
  }
  if (word === 'disable') {
    say(disableBoxMcp(ctx).lines);
    say([`box MCP is off. Turn it back on: ${cli} box-mcp enable`]);
    return 0;
  }
  if (word === 'status') {
    const registrations = registrationStatus({ home: ctx.home, product: ctx.product, env: ctx.env, fs: ctx.fs });
    say(boxMcpStatus({ ...ctx, registrations }).lines);
    return 0;
  }
  const fn = word === 'register' ? registerAll : unregisterAll;
  let res;
  try { res = fn({ home: ctx.home, product: ctx.product, env: ctx.env, fs: ctx.fs, run: ctx.run, only, now: ctx.now }); } catch (e) { stderr.write(`box-mcp: ${e.message}\n`); return 2; }
  say([`${word === 'register' ? 'registering' : 'unregistering'} "${ctx.product}" (${ctx.home}/.local/bin/${ctx.product} box-mcp):`, ...resultLines(res)]);
  return res.ok ? 0 : 1;
}

export function updateHintLine(opt = {}) {
  try {
    const env = opt.env || process.env;
    const fs = opt.fs || nodeFs;
    const home = opt.home || env.TT_HOME || env.HOME || homedir();
    const configDir = opt.configDir || env.TT_CONFIG_DIR || '';
    const product = opt.product || productFromBase(env.RELAY_BASE_DOMAIN || relayBase(configDir) || 'termtether.io');
    const target = unitTarget({ platform: opt.platform || process.platform, home, product });
    let unitInstalled = false;
    try { unitInstalled = target.body != null && fs.existsSync(target.file); } catch { unitInstalled = false; }
    return updateRegisterHint({
      cli: opt.cliName || product,
      off: offSwitch({ configDir: configDir || `${home}/.config/${product}`, fs, siteText: opt.siteText }),
      unitInstalled,
      registrations: registrationStatus({ home, product, env, fs }),
    });
  } catch {
    return '';
  }
}

function invokedDirectly() {
  const arg = process.argv[1];
  if (!arg) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(arg)).href; } catch { return false; }
}

if (invokedDirectly()) {
  const code = await boxMcpMain(process.argv.slice(2));
  process.exit(code);
}

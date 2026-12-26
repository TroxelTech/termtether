import * as nodeFs from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { defaultHttpPort, unitNames, socketPaths, proxySocketPaths, checkProxySocketDir } from './box-mcp-path.mjs';
import { systemdUnit, launchdPlist } from './box-mcp-unit.mjs';
import { AUDIT_FILE } from './box-mcp-audit.mjs';
import { peerCredHelperPath, peerCredHelperState } from './box-mcp-identity.mjs';
import { parseEnvFile } from './box-mcp-bind.mjs';
import { createSocketFetch } from './box-mcp-listener.mjs';
import { loadedDomain, chooseDomain, bootstrapOrder, sessionTypeFor, serviceState, guiDomain } from './box-mcp-launchd.mjs';

export const DISABLE_FLAG = 'box-mcp.disabled';
export const SITE_SWITCH = 'TT_BOX_MCP';
const OFF_WORDS = new Set(['0', 'off', 'false', 'no', 'disabled']);

export const INSTALL_EXIT = Object.freeze({ enabled: 0, failed: 1, off: 3 });

export function defaultRun(cmd, args, opts = {}) {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30000, ...opts });
    return { status: r.status == null ? -1 : r.status, stdout: String(r.stdout || ''), stderr: String(r.stderr || ''), error: r.error ? r.error.message : '' };
  } catch (e) {
    return { status: -1, stdout: '', stderr: '', error: e && e.message ? e.message : 'spawn failed' };
  }
}

function readText(fs, file) {
  try { return String(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function exists(fs, file) {
  try { fs.lstatSync(file); return true; } catch { return false; }
}

export function offSwitch({ configDir, fs = nodeFs, siteText } = {}) {
  if (configDir && exists(fs, join(configDir, DISABLE_FLAG))) return 'flag';
  const text = siteText !== undefined ? siteText : (configDir ? readText(fs, join(configDir, 'site.env')) : null);
  const v = parseEnvFile(text == null ? '' : text)[SITE_SWITCH];
  if (v != null && OFF_WORDS.has(String(v).trim().toLowerCase())) return 'site.env';
  return '';
}

export function unitTarget({ platform = process.platform, home, product } = {}) {
  const names = unitNames(product);
  const known = defaultHttpPort(product) != null;
  if (platform === 'darwin') {
    const dir = join(home, 'Library', 'LaunchAgents');
    return { kind: 'launchd', dir, file: join(dir, `${names.launchd}.plist`), name: names.launchd, product, body: known ? launchdPlist(product) : null };
  }
  const dir = join(home, '.config', 'systemd', 'user');
  return { kind: 'systemd', dir, file: join(dir, names.systemd), name: names.systemd, body: known ? systemdUnit(product) : null };
}

export function auditWritable({ configDir, fs = nodeFs } = {}) {
  const file = join(configDir, AUDIT_FILE);
  try {
    if (exists(fs, file)) { fs.accessSync(file, nodeFs.constants.W_OK); return { ok: true, file }; }
    const st = fs.statSync(configDir);
    if (!st.isDirectory()) return { ok: false, file, why: `${configDir} is not a directory` };
    fs.accessSync(configDir, nodeFs.constants.W_OK);
    return { ok: true, file };
  } catch (e) {
    return { ok: false, file, why: e && e.code ? e.code : 'not writable' };
  }
}

async function defaultImport(file) {
  return import(pathToFileURL(file).href);
}

async function proxyAnswers(base, doFetch, tries, waitMs) {
  let last = 'down';
  for (let i = 0; i < tries; i++) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 3000);
      try {
        const r = await doFetch(`${base}/__termtether/health`, { signal: ctl.signal });
        if (r && r.ok) return 'up';
      } finally { clearTimeout(t); }
    } catch (e) {
      last = e && e.code === 'proxy-identity' ? 'foreign' : 'down';
    }
    if (i + 1 < tries && waitMs > 0) await new Promise((res) => setTimeout(res, waitMs));
  }
  return last;
}

const PROBE_PORT = 65432;

export function denyReadsRunDir(deny, { product, platform = process.platform } = {}) {
  try {
    const darwin = platform === 'darwin';
    const root = '/box-mcp-gate-probe';
    const p = socketPaths({
      platform: darwin ? 'darwin' : 'linux', product, home: '/nonexistent',
      runtimeRoot: darwin ? '' : root, darwinTemp: darwin ? root : '',
    });
    const missing = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    const fakeFs = {
      readdirSync: (d) => { if (d === dirname(p.runDir)) return [basename(p.runDir)]; throw missing(); },
      readFileSync: (f) => { if (f === p.portFile) return `${PROBE_PORT}\n`; throw missing(); },
    };
    const out = deny.boxPortDeny({
      listen: 0, upPort: null, home: '', etcDir: '', fs: fakeFs, platform: darwin ? 'darwin' : 'linux', uid: 0,
      runtimeRoot: darwin ? false : root, darwinTemp: darwin ? root : false,
    });
    return [...(out || [])].includes(PROBE_PORT);
  } catch { return false; }
}

export async function enablementGate({
  product, installRoot, configDir, port, proxyBase, uid = null, fs = nodeFs, platform = process.platform,
  importModule = defaultImport, fetch: doFetch = createSocketFetch({ configDir, uid: uid == null ? undefined : uid }), healthTries = 5, healthWaitMs = 1000,
} = {}) {
  const failures = [];
  if (uid === 0) failures.push('running as root: the box MCP is a user service and is never installed for root');
  const dflt = defaultHttpPort(product);
  let denied = false;
  let readsRunDir = false;
  try {
    const deny = await importModule(join(installRoot, 'mobilebar', 'fwd-deny.mjs'));
    const list = Array.isArray(deny.DEFAULT_DENY) ? deny.DEFAULT_DENY : [];
    const parses = typeof deny.portsInText === 'function'
      && deny.portsInText(`Environment=TT_BOX_MCP_PORT=${port}\n`).includes(port);
    denied = dflt != null && list.includes(dflt) && parses && typeof deny.boxPortDeny === 'function';
    readsRunDir = denied && denyReadsRunDir(deny, { product, platform });
  } catch { denied = false; }
  if (!denied) failures.push(`the proxy's forward deny list does not cover :${port} (an older proxy): ${installRoot}/mobilebar/fwd-deny.mjs`);
  else if (!readsRunDir) failures.push(`the proxy's forward deny list does not read the box MCP's run dir (an older proxy): ${installRoot}/mobilebar/fwd-deny.mjs`);
  if (!proxyBase) failures.push('no proxy address for this product (relay.env TT_LISTEN_PORT)');
  else {
    const seen = typeof doFetch === 'function' ? await proxyAnswers(proxyBase, doFetch, healthTries, healthWaitMs) : 'down';
    const sock = proxySocketLabel(configDir);
    if (seen === 'foreign') failures.push(`the proxy's control socket ${sock} is not private to this user, so the token is not sent there`);
    else if (seen !== 'up') failures.push(`the proxy is not answering on its control socket ${sock}, so its deny list is not in force yet (restart the proxy: a proxy that does not open a control socket)`);
  }
  const audit = auditWritable({ configDir, fs });
  if (!audit.ok) failures.push(`the audit log ${audit.file} cannot be written (${audit.why})`);
  return { ok: failures.length === 0, failures };
}

export function writeIfChanged(fs, file, body, mode = 0o644) {
  if (readText(fs, file) === body) return false;
  const tmp = `${file}.tt-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, body, { mode, flag: 'wx' });
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch { /* empty */ } throw e; }
  return true;
}

export function unitActive({ target, run = defaultRun, uid = null } = {}) {
  if (target.kind === 'systemd') return run('systemctl', ['--user', 'is-active', '--quiet', target.name]).status === 0;
  return serviceState(run, uid, target.name).running;
}

export function removeUnit({ target, run = defaultRun, fs = nodeFs, uid = null } = {}) {
  const lines = [];
  const had = exists(fs, target.file);
  if (target.kind === 'systemd') {
    if (had || unitActive({ target, run })) {
      run('systemctl', ['--user', 'disable', '--now', target.name]);
      lines.push(`stopped and disabled ${target.name}`);
    }
    if (had) {
      try { fs.unlinkSync(target.file); lines.push(`removed ${target.file}`); } catch (e) { lines.push(`could not remove ${target.file}: ${e.code || e.message}`); }
      run('systemctl', ['--user', 'daemon-reload']);
    }
  } else {
    const d = loadedDomain(run, uid, target.name);
    if (d) { run('launchctl', ['bootout', `${d}/${target.name}`]); lines.push(`unloaded ${target.name} from ${d}`); }
    if (had) {
      try { fs.unlinkSync(target.file); lines.push(`removed ${target.file}`); } catch (e) { lines.push(`could not remove ${target.file}: ${e.code || e.message}`); }
    }
  }
  return lines;
}

function plistFor(target, domain) {
  return launchdPlist(target.product, { sessionType: sessionTypeFor(domain) });
}

function startLaunchd({ target, run, fs, uid }) {
  const lines = [];
  fs.mkdirSync(target.dir, { recursive: true });
  const loaded = loadedDomain(run, uid, target.name);
  const choice = chooseDomain({ run, uid, loaded });
  if (!choice.domain) {
    const changed = writeIfChanged(fs, target.file, target.body);
    lines.push(changed ? `wrote ${target.file}` : `${target.file} is current`);
    return { ok: false, lines: [...lines, `the box MCP is NOT running: neither launchd domain gui/${uid} nor user/${uid} is available to load ${target.name} into`] };
  }
  const first = plistFor(target, choice.domain);
  const changed = writeIfChanged(fs, target.file, first);
  lines.push(changed ? `wrote ${target.file}` : `${target.file} is current`);
  if (loaded === choice.domain && !changed) {
    const k = run('launchctl', ['kickstart', '-k', `${loaded}/${target.name}`]);
    if (k.status === 0) { lines.push(`restarted ${target.name} in ${loaded}`); return { ok: true, lines }; }
  }
  if (loaded) run('launchctl', ['bootout', `${loaded}/${target.name}`]);
  const errors = [];
  for (const d of bootstrapOrder(choice, uid)) {
    writeIfChanged(fs, target.file, plistFor(target, d));
    const r = run('launchctl', ['bootstrap', d, target.file]);
    if (r.status === 0) {
      const why = d === guiDomain(uid) ? '' : ' (no console login for this user, so it runs in the background session; it survives logouts)';
      lines.push(`loaded ${target.name} into ${d}${why}`);
      return { ok: true, lines };
    }
    if (loadedDomain(run, uid, target.name) === d) {
      lines.push(`${target.name} is already loaded in ${d}`);
      return { ok: true, lines };
    }
    errors.push(`${d}: ${(r.stderr || r.error || `exit ${r.status}`).trim()}`);
  }
  writeIfChanged(fs, target.file, first);
  const later = choice.domain === guiDomain(uid) ? '; it loads at your next console login' : '';
  return { ok: false, lines: [...lines, `launchctl bootstrap ${target.name} failed (${errors.join('; ')}): the box MCP is NOT running${later}`] };
}

function startUnit({ target, run, fs, uid }) {
  if (target.kind === 'launchd') return startLaunchd({ target, run, fs, uid });
  const lines = [];
  fs.mkdirSync(target.dir, { recursive: true });
  const changed = writeIfChanged(fs, target.file, target.body);
  lines.push(changed ? `wrote ${target.file}` : `${target.file} is current`);
  if (changed) run('systemctl', ['--user', 'daemon-reload']);
  const en = run('systemctl', ['--user', 'enable', target.name]);
  if (en.status !== 0) return { ok: false, lines: [...lines, `systemctl --user enable ${target.name} failed: ${(en.stderr || en.error).trim()}`] };
  const rs = run('systemctl', ['--user', 'restart', target.name]);
  if (rs.status !== 0) return { ok: false, lines: [...lines, `systemctl --user restart ${target.name} failed: ${(rs.stderr || rs.error).trim()}`] };
  lines.push(`enabled and (re)started ${target.name}`);
  return { ok: true, lines };
}

export async function installBoxMcp(opt = {}) {
  const fs = opt.fs || nodeFs;
  const run = opt.run || defaultRun;
  const target = unitTarget({ platform: opt.platform, home: opt.home, product: opt.product });
  try {
    const off = offSwitch({ configDir: opt.configDir, fs, siteText: opt.siteText });
    if (off) {
      const lines = removeUnit({ target, run, fs, uid: opt.uid });
      return { status: 'off', code: INSTALL_EXIT.off, lines: [`box MCP is off (${off === 'flag' ? `${join(opt.configDir, DISABLE_FLAG)} exists` : `${SITE_SWITCH}=0 in site.env`}); not enabling it`, ...lines] };
    }
    if (target.body == null) {
      return { status: 'blocked', code: INSTALL_EXIT.failed, lines: [`box MCP not enabled: ${opt.product} has no default port, so there is no unit to ship for it`] };
    }
    const gate = await enablementGate({ ...opt, fs });
    if (!gate.ok) {
      return {
        status: 'blocked',
        code: INSTALL_EXIT.failed,
        lines: ['box MCP not enabled on this run; the next install or update tries again:', ...gate.failures.map((f) => `  - ${f}`)],
      };
    }
    if (offSwitch({ configDir: opt.configDir, fs, siteText: opt.siteText })) {
      return { status: 'off', code: INSTALL_EXIT.off, lines: ['box MCP was switched off meanwhile; not enabling it'] };
    }
    const r = startUnit({ target, run, fs, uid: opt.uid });
    return { status: r.ok ? 'enabled' : 'failed', code: r.ok ? INSTALL_EXIT.enabled : INSTALL_EXIT.failed, lines: r.lines };
  } catch (e) {
    return { status: 'failed', code: INSTALL_EXIT.failed, lines: [`box MCP install failed: ${e && e.message ? e.message : e}`] };
  }
}

export function updateDoneLine({ cliName, isMac, boxMcpCode = null }) {
  const head = `${cliName} updated${isMac ? ` (code-only). If the service definition (plist) ever changes, run \`${cliName} repair\` once.` : '.'}`;
  if (boxMcpCode == null || boxMcpCode === INSTALL_EXIT.enabled || boxMcpCode === INSTALL_EXIT.off) return `✓ ${head}`;
  return `⚠ ${head}\n  The box MCP is NOT running (see "box MCP" above). Check: ${cliName} box-mcp status`;
}

export function disableBoxMcp(opt = {}) {
  const fs = opt.fs || nodeFs;
  const target = unitTarget({ platform: opt.platform, home: opt.home, product: opt.product });
  const lines = [];
  try {
    fs.mkdirSync(opt.configDir, { recursive: true, mode: 0o700 });
    const flag = join(opt.configDir, DISABLE_FLAG);
    if (!exists(fs, flag)) {
      fs.writeFileSync(flag, 'The box MCP is off. `<cli> box-mcp enable` removes this file and turns it back on.\n', { mode: 0o600 });
      lines.push(`wrote ${flag}`);
    }
  } catch (e) {
    lines.push(`could not write the off flag: ${e.code || e.message}`);
  }
  lines.push(...removeUnit({ target, run: opt.run || defaultRun, fs, uid: opt.uid }));
  return { lines };
}

export async function enableBoxMcp(opt = {}) {
  const fs = opt.fs || nodeFs;
  const flag = join(opt.configDir, DISABLE_FLAG);
  const lines = [];
  if (exists(fs, flag)) {
    try { fs.unlinkSync(flag); lines.push(`removed ${flag}`); } catch (e) { lines.push(`could not remove ${flag}: ${e.code || e.message}`); }
  }
  const r = await installBoxMcp(opt);
  return { ...r, lines: [...lines, ...r.lines] };
}

export const REGISTER_LEAD = 'Add it to your agent CLIs';

export function registerHint(cli) {
  return `${REGISTER_LEAD}: ${cli} box-mcp register`;
}

export function registerHelpLine(cli) {
  return `  ${cli} box-mcp register   add the box MCP to your agent CLIs (Claude Code, Codex, Grok, Gemini); opt-in`;
}

export function updateRegisterHint({ cli, off = '', unitInstalled = false, registrations = [] } = {}) {
  if (off || !unitInstalled) return '';
  const regs = Array.isArray(registrations) ? registrations : [];
  if (!regs.some((r) => r && r.installed)) return '';
  if (regs.some((r) => r && r.state === 'registered')) return '';
  return `box MCP: no agent CLI uses it yet. ${registerHint(cli)}`;
}

function proxySocketLabel(configDir) {
  try { return proxySocketPaths(configDir).socket; } catch { return `(none: config dir ${JSON.stringify(String(configDir || ''))} is not absolute)`; }
}

function proxySocketLine({ configDir, uid, fs, platform }) {
  let paths;
  try { paths = proxySocketPaths(configDir); } catch (e) { return `    proxy control socket: ${e.message}`; }
  const why = checkProxySocketDir(paths, { uid: uid == null ? undefined : uid, fs, platform });
  if (why) return `    proxy control socket: ${paths.socket} NOT usable (${why}); the daemon sends nothing until the proxy restarts and opens it`;
  let isSock = false;
  try { isSock = fs.lstatSync(paths.socket).isSocket(); } catch { /* empty */ }
  return isSock
    ? `    proxy control socket: ${paths.socket} (private)`
    : `    proxy control socket: ${paths.socket} is missing; restart the proxy (one that does not open a control socket)`;
}

function peerCredLine({ platform, helper, env, fs }) {
  if (platform !== 'linux' && platform !== 'darwin') return null;
  const path = peerCredHelperPath({ helper, env });
  const state = peerCredHelperState(path, fs);
  if (state === 'ok') return { ok: true, line: `    caller identity: ${path}` };
  const fix = platform === 'darwin'
    ? 'install the command line tools (xcode-select --install), then update'
    : 'update, which reinstalls it from the signed release';
  return {
    ok: false,
    line: `  ⚠ box MCP caller identity: ${path} is ${state === 'missing' ? 'MISSING' : 'NOT EXECUTABLE'}, so every agent is declared: no sends into its own pane, no cross-agent sends, no owner-only tools. Fix: ${fix}`,
  };
}

function modeOf(fs, p) {
  try { return fs.lstatSync(p).mode & 0o777; } catch { return null; }
}

export function boxMcpStatus(opt = {}) {
  const fs = opt.fs || nodeFs;
  const run = opt.run || defaultRun;
  const target = unitTarget({ platform: opt.platform, home: opt.home, product: opt.product });
  const cli = opt.cliName || opt.product;
  const lines = [];
  const off = offSwitch({ configDir: opt.configDir, fs, siteText: opt.siteText });
  const installed = exists(fs, target.file);
  const svc = installed && target.kind === 'launchd' ? serviceState(run, opt.uid, target.name) : null;
  const active = installed ? (svc ? svc.running : unitActive({ target, run, uid: opt.uid })) : false;
  const sock = opt.paths ? opt.paths.socket : '';
  const dirMode = opt.paths ? modeOf(fs, opt.paths.runDir) : null;
  const sockMode = sock ? modeOf(fs, sock) : null;
  const audit = auditWritable({ configDir: opt.configDir, fs });
  if (target.body == null) {
    lines.push(`  - box MCP: not shipped for ${opt.product} (no default port)`);
    return { lines, state: { off, installed: false, active: false, audit: false, registered: [] } };
  }
  if (off) lines.push(`  - box MCP: off (${off === 'flag' ? DISABLE_FLAG : `${SITE_SWITCH}=0 in site.env`}). Turn it on: ${cli} box-mcp enable`);
  else if (!installed) lines.push(`  ? box MCP: not installed yet (${target.name}). The next install or update enables it; or run: ${cli} box-mcp install`);
  else if (active) lines.push(`  ✓ box MCP: running (${target.name}${svc ? ` in ${svc.domain}` : ''})`);
  else if (!svc) lines.push(`  ✗ box MCP: ${target.name} is installed but not running. Check: journalctl --user -u ${target.name}`);
  else if (svc.domain) lines.push(`  ✗ box MCP: ${target.name} is loaded in ${svc.domain} but NOT running (state = ${svc.state || '?'}). Check: launchctl print ${svc.domain}/${target.name}`);
  else lines.push(`  ✗ box MCP: ${target.name} is installed but NOT running: it is not loaded in gui/${opt.uid} or user/${opt.uid}. Start it: ${cli} box-mcp install`);
  if (!off && installed) {
    if (sockMode == null) lines.push(`    socket: ${sock || '(unknown path)'} is missing`);
    else {
      const okModes = dirMode === 0o700 && sockMode === 0o600;
      lines.push(`    socket: ${sock} (dir ${dirMode == null ? '?' : dirMode.toString(8)}, socket ${sockMode.toString(8)})${okModes ? '' : ' — expected dir 700, socket 600'}`);
    }
  }
  if (!off && installed) lines.push(proxySocketLine({ configDir: opt.configDir, uid: opt.uid, fs, platform: opt.platform }));
  lines.push(`    audit log: ${audit.file} ${audit.ok ? 'writable' : `NOT writable (${audit.why})`}`);
  const peerCred = off ? null : peerCredLine({ platform: opt.platform || process.platform, helper: opt.peerCredHelper, env: opt.env, fs });
  if (peerCred) lines.push(peerCred.line);
  const regs = Array.isArray(opt.registrations) ? opt.registrations : [];
  const reg = regs.filter((r) => r.state === 'registered').map((r) => r.cli);
  const more = reg.length < regs.filter((r) => r.installed).length ? `. ${reg.length ? `Add the rest: ${cli} box-mcp register` : registerHint(cli)}` : '';
  lines.push(`    registered with: ${reg.length ? reg.join(', ') : 'no agent CLI'}${more}`);
  for (const r of regs) {
    if (r.state === 'different') lines.push(`    ${r.cli}: has a different "${r.name}" entry in ${r.file}; left alone`);
    if (r.state === 'unreadable') lines.push(`    ${r.cli}: ${r.file} could not be read (${r.why})`);
  }
  return { lines, state: { off, installed, active, domain: svc ? svc.domain : '', sockMode, dirMode, audit: audit.ok, peerCred: peerCred ? peerCred.ok : null, registered: reg } };
}


export const TTYD_SOCKET_REL_MAC = '.config/termtether/run/ttyd.sock';
export function ttydSocketFor(home, { platform = process.platform, uid = (process.getuid ? process.getuid() : null), runtimeBase = null, product = 'termtether' } = {}) {
  if (platform === 'darwin') return `${home}/${TTYD_SOCKET_REL_MAC}`;
  return `${runtimeBase || `/run/user/${uid}`}/${product || 'termtether'}/ttyd.sock`;
}

function afterKey(xml, key) {
  const re = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`);
  const m = re.exec(String(xml == null ? '' : xml));
  return m ? m[1].trim() : null;
}

export function plistUser(xml) { return afterKey(xml, 'UserName') || null; }

export function plistEnvPort(xml, key) {
  const v = afterKey(xml, key);
  return v && /^\d+$/.test(v) ? Number(v) : null;
}

export function termPlistPort(xml) {
  const m = /<string>--port<\/string>\s*<string>(\d+)<\/string>/.exec(String(xml == null ? '' : xml));
  return m ? Number(m[1]) : null;
}

export const LEGACY_TERM_LABEL = 'io.termtether.term';
export function perUserTermLabel(user) { return `${LEGACY_TERM_LABEL}-${user}`; }

export function unitEnv(text) {
  const out = Object.create(null);
  for (const m of String(text == null ? '' : text).matchAll(/^\s*Environment="?([A-Za-z_][A-Za-z0-9_]*)=([^"\n]*)"?\s*$/gm)) {
    out[m[1]] = m[2].trim();
  }
  return out;
}

export function proxyPointer(env) {
  if (env == null) return null;
  const socket = String(env.TTYD_SOCKET || '').trim() || null;
  const p = String(env.TTYD_PORT || '').trim();
  const port = /^\d{1,5}$/.test(p) ? Number(p) : null;
  return { socket, port };
}

export function socketToStat(pointer, home, where = {}) {
  return (pointer && pointer.socket) || ttydSocketFor(home, where);
}

export function termDaemonState({ user = '', uid = null, home = '', pointer = null, sock = null, dir = null, daemons = [], platform = process.platform, runtimeBase = null, product = 'termtether' } = {}) {
  const socket = socketToStat(pointer, home, { platform, uid, runtimeBase, product });
  const base = { user, uid, socket, port: null, owner: null, label: null, sockMode: null, dirMode: null };
  if (pointer == null || uid == null) return { ...base, state: 'unknown' };
  const ownSock = Boolean(sock && sock.isSocket && sock.uid === uid);
  if (!pointer.socket && pointer.port != null && !ownSock) {
    const hit = (daemons || []).find((d) => d && d.port != null && Number(d.port) === Number(pointer.port));
    return {
      ...base, state: 'tcp', port: pointer.port,
      owner: hit ? (hit.user || null) : null, label: hit ? (hit.label || null) : null,
    };
  }
  if (!dir || !dir.isDir || dir.isSymlink || dir.uid !== uid || (dir.mode & 0o777) !== 0o700) {
    if (dir) return { ...base, state: 'exposed', dirMode: dir.mode & 0o777, owner: dir.uid, isSymlink: Boolean(dir.isSymlink), isDir: Boolean(dir.isDir) };
    return { ...base, state: 'missing' };
  }
  if (!sock) return { ...base, state: 'missing', dirMode: 0o700 };
  if (!sock.isSocket) return { ...base, state: 'exposed', dirMode: 0o700, notSocket: true, owner: sock.uid };
  if (sock.uid !== uid) return { ...base, state: 'foreign', owner: sock.uid, dirMode: 0o700 };
  return { ...base, state: 'ok', owner: uid, sockMode: sock.mode & 0o777, dirMode: 0o700 };
}

const oct = (m) => (m == null ? '?' : `0${(m & 0o777).toString(8)}`);

export function termDaemonReport(r, { cliName = 'termtether', isMac = true, termUnit = 'termtether-term' } = {}) {
  const lines = [];
  const fixMac = `      Fix: \`${cliName} repair\` (re-runs the installer's service-definition step once, with sudo).`;
  const fixLinux = `      Fix: \`${cliName} update\` — it moves the terminal onto its socket, or says what stopped it.`;
  if (!r || r.state === 'unknown') {
    lines.push('  ? terminal daemon: could not read where this product\'s proxy reaches ttyd — skipping the check');
    return { lines, degraded: false };
  }
  if (r.state === 'ok') {
    lines.push(`  ✓ terminal daemon: ttyd serves ${r.socket} — yours, in a 0700 directory, no TCP port`);
    if (r.sockMode != null && (r.sockMode & 0o077)) {
      lines.push(`  ! the socket itself is ${oct(r.sockMode)} (want 0600). The 0700 directory still keeps other`);
      lines.push('      accounts out; restarting the terminal re-applies 0600.');
    }
    return { lines, degraded: false };
  }
  if (r.state === 'missing') {
    lines.push(`  ✗ terminal daemon: nothing is serving ${r.socket} — the terminal is down.`);
    if (isMac) {
      lines.push(`      Re-run the installer's service step: \`${cliName} repair\`.`);
    } else {
      lines.push(`      ${termUnit} is not running (systemd removes its socket directory when it stops).`);
      lines.push(`      Try: systemctl --user restart ${termUnit}; journalctl --user -u ${termUnit}`);
    }
    return { lines, degraded: true };
  }
  if (r.state === 'tcp') {
    const who = r.label ? `${r.label} (ttyd TCP 127.0.0.1:${r.port})` : `ttyd on TCP 127.0.0.1:${r.port}`;
    lines.push(`  ✗ terminal daemon: ${who} — NOT on its private socket.`);
    lines.push('      ttyd authenticates nobody. On TCP, any web page open in a browser on this machine, and any');
    lines.push('      local process or account, can reach it. This release\'s attach helper refuses them a shell');
    lines.push('      (no one-time grant from the proxy); an older helper does not. Move it off the port:');
    if (r.owner && r.owner !== r.user) {
      lines.push(`      And it runs as ${r.owner}, not ${r.user}: connecting opens a shell as ${r.owner}.`);
    }
    lines.push(isMac ? fixMac : fixLinux);
    if (isMac) lines.push('      `update` cannot fix it: it is code-only on macOS and never rewrites a (root-owned) LaunchDaemon plist.');
    return { lines, degraded: true };
  }
  if (r.state === 'foreign') {
    lines.push(`  ✗ terminal daemon: ${r.socket} belongs to uid ${r.owner}, but you are uid ${r.uid} (${r.user}).`);
    lines.push('      Connecting to this box\'s handle would open a shell as that account.');
    lines.push(isMac ? fixMac : fixLinux);
    return { lines, degraded: true };
  }
  const dirPath = r.socket.slice(0, r.socket.lastIndexOf('/'));
  if (r.notSocket) {
    lines.push(`  ✗ terminal daemon: ${r.socket} is not a socket — something else holds the terminal's path.`);
  } else if (r.isSymlink || r.isDir === false) {
    lines.push(`  ✗ terminal daemon: ${dirPath} is not a real directory — refusing to trust what it points at.`);
  } else {
    lines.push(`  ✗ terminal daemon: ${dirPath} is ${oct(r.dirMode)}, owner uid ${r.owner} — it must be 0700 and yours.`);
    lines.push('      That directory is what keeps other accounts away from ttyd\'s socket.');
  }
  lines.push(`      Fix: chmod 700 ${dirPath} (if it is yours), then ${isMac ? `\`${cliName} repair\`` : `\`${cliName} update\``}.`);
  return { lines, degraded: true };
}

export function lingerReport(value, { user = '', isMac = false, pid1 = '' } = {}) {
  const lines = [];
  if (isMac) return { lines, degraded: false };
  const v = value == null ? '' : String(value).trim();
  if (v === 'yes') { lines.push('  ✓ linger: on — the terminal survives logout and starts at boot'); return { lines, degraded: false }; }
  const comm = String(pid1 || '').replace(/\0/g, '').trim();
  if (comm && comm !== 'systemd') {
    lines.push(`  ✗ linger: systemd is not running (PID 1 is ${comm}). The terminal's user service cannot stay up.`);
    lines.push('      Linger cannot be enabled here. TermTether needs systemd as PID 1.');
    return { lines, degraded: true };
  }
  if (v === 'no') {
    lines.push('  ✗ linger: OFF — /run/user/<uid>, and the terminal\'s socket in it, go away when you log out.');
    lines.push(`      Fix: sudo loginctl enable-linger ${user || '$(id -un)'}`);
    return { lines, degraded: true };
  }
  lines.push('  ? linger: could not ask loginctl — skipping the check');
  return { lines, degraded: false };
}

const SAFE_USER = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

export function doctorFixes({ lingerValue = null, daemonState = '', helpersFixable = false, hooksFixable = false, hooksOk = null, user = '', cliName = 'termtether', isMac = false, termUnit = 'termtether-term', selfArgv = null } = {}) {
  const fixes = [];
  if (!isMac && String(lingerValue == null ? '' : lingerValue).trim() === 'no' && SAFE_USER.test(user)) {
    fixes.push({ id: 'linger', title: 'Enable linger now?', display: `sudo loginctl enable-linger ${user}`, argv: ['sudo', 'loginctl', 'enable-linger', user], sudo: true });
  }
  if (helpersFixable) {
    fixes.push({ id: 'helpers', title: 'Refresh the helper scripts now?', display: `${cliName} update`, argv: selfArgv ? [...selfArgv, 'update'] : [cliName, 'update'], sudo: false });
  }
  if (hooksFixable && !helpersFixable) {
    fixes.push({ id: 'agent-hooks', title: 'Re-install TermTether\'s agent hooks now?', display: `${cliName} update`, argv: selfArgv ? [...selfArgv, 'update'] : [cliName, 'update'], sudo: false, ...(typeof hooksOk === 'function' ? { check: hooksOk } : {}) });
  }
  if (!isMac && daemonState === 'missing' && /^[A-Za-z0-9_.@-]+$/.test(termUnit)) {
    fixes.push({ id: 'terminal', title: 'Restart the terminal now?', display: `systemctl --user restart ${termUnit}`, argv: ['systemctl', '--user', 'restart', `${termUnit}.service`], sudo: false });
  }
  return fixes;
}

export async function offerDoctorFixes({ fixes = [], interactive = false, ask, run, print = () => {} } = {}) {
  const out = { offered: 0, ran: [], failed: [], skipped: [] };
  if (!fixes.length) return out;
  if (!interactive) {
    print('');
    print('  To fix what doctor found, run:');
    for (const f of fixes) print(`      ${f.display}`);
    return out;
  }
  print('');
  print('  doctor can fix some of this for you. It asks before each step and runs nothing without a yes.');
  for (const f of fixes) {
    out.offered++;
    const a = await ask(`  ${f.title} (runs ${f.display}) [Y/n] `);
    const yes = a != null && /^(|y|yes)$/i.test(String(a).trim());
    if (!yes) { out.skipped.push(f.id); print(`  - skipped. To do it later: ${f.display}`); continue; }
    const ran = run(f.argv);
    if (ran && (!f.check || f.check())) { out.ran.push(f.id); print(`  ✓ ${f.display}: done`); }
    else if (ran) { out.failed.push(f.id); print(`  ✗ ${f.display}: it ran, but the problem is still there.`); }
    else { out.failed.push(f.id); print(`  ✗ ${f.display}: failed (its error is above). Run it yourself to see why.`); }
  }
  if (out.ran.length) print('  Run doctor again to confirm.');
  return out;
}

export const TTYD_PKG_PORT = 7681;

export function ttydTcpPort(argv) {
  const a = Array.isArray(argv) ? argv.slice(1).map(String) : [];
  let port = TTYD_PKG_PORT;
  let iface = '';
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    let m;
    if (x === '-p' || x === '--port') port = Number(a[++i]);
    else if ((m = /^--port=(.*)$/.exec(x)) || (m = /^-p(\d+)$/.exec(x))) port = Number(m[1]);
    else if (x === '-i' || x === '--interface') iface = String(a[++i] || '');
    else if ((m = /^--interface=(.*)$/.exec(x))) iface = m[1];
    else if (!x.startsWith('-')) break;
  }
  if (/\.sock(et)?$/.test(iface)) return null;
  return Number.isInteger(port) ? port : null;
}

export function listenPorts(text) {
  const out = new Set();
  for (const line of String(text == null ? '' : text).split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 4 || f[3] !== '0A') continue;
    const port = parseInt(f[1].split(':').pop(), 16);
    if (Number.isInteger(port)) out.add(port);
  }
  return out;
}

export function distroTtydState({ unit = null, listening = new Set(), ttyds = [] } = {}) {
  const active = Boolean(unit && /^(active|activating|reloading|deactivating)$/.test(String(unit.ActiveState || '')));
  const pids = listening.has(TTYD_PKG_PORT) ? ttyds.filter((t) => ttydTcpPort(t.argv) === TTYD_PKG_PORT).map((t) => t.pid) : [];
  return { on: active || pids.length > 0, unitActive: active, pids };
}

export function distroTtydReport(r, { isMac = false } = {}) {
  if (isMac || !r || !r.on) return { lines: [], degraded: false };
  return { lines: [`  · a distro ttyd service is running on 127.0.0.1:${TTYD_PKG_PORT} (not ours).`], degraded: false };
}

export const TTYD_FLOOR = '1.7.7';
export const TTYD_SOCKET_MIN = '1.4.0';

export function ttydVersionOf(text) {
  let v = String(text ?? '').split('\n')[0].trim();
  v = v.replace(/^ttyd /, '').replace(/^version /, '').replace(/^v/, '').split(/\s+/)[0] || '';
  if (!/-rc/i.test(v)) v = v.replace(/-.*$/, '');
  return /^\d+(\.\d+)*(-rc\d*)?$/i.test(v) ? v : null;
}

export function ttydVersionGe(a, b) {
  const parse = (s) => { const [n, rc] = String(s).split(/-(?=rc)/i); return { p: n.split('.').map(Number), rc: !!rc }; };
  const x = parse(a); const y = parse(b);
  for (let i = 0; i < Math.max(x.p.length, y.p.length); i++) {
    const d = (x.p[i] || 0) - (y.p[i] || 0);
    if (d) return d > 0;
  }
  return !(x.rc && !y.rc);
}

export function ttydBinFromUnit(text) {
  const m = /^ExecStart=(\S+)/m.exec(String(text ?? ''));
  return m ? m[1] : null;
}
export function ttydBinFromPlist(xml) {
  for (const m of String(xml ?? '').matchAll(/<string>([^<]*\/ttyd)<\/string>/g)) return m[1];
  return null;
}

export function ttydVersionReport({ bin, versionText, floor = TTYD_FLOOR, socketMin = TTYD_SOCKET_MIN, isMac = false, setup = '' } = {}) {
  const lines = [];
  if (!bin) { lines.push('  ? ttyd version: no terminal service definition to read the ttyd from'); return { lines, degraded: false }; }
  const v = ttydVersionOf(versionText);
  if (!v) { lines.push(`  ? ttyd version: could not read \`${bin} --version\``); return { lines, degraded: false }; }
  const upgrade = isMac
    ? 'brew update && brew upgrade ttyd, then re-run the installer'
    : 'upgrade it with your package manager';
  const fetch = isMac ? null
    : `or let termtether fetch the pinned, verified ${floor}: ${setup || 're-run the installer\'s container/setup.sh'} and answer y (TERMTETHER_YES=1 answers for you)`;
  if (!ttydVersionGe(v, socketMin)) {
    lines.push(`  ✗ ttyd ${v} [${bin}]: older than ${socketMin}, so it cannot serve the terminal's Unix socket.`);
    lines.push(`      Fix: ${upgrade}${fetch ? `; ${fetch}` : ''}.`);
    return { lines, degraded: true };
  }
  if (!ttydVersionGe(v, floor)) {
    lines.push(`  ! ttyd ${v} [${bin}]: below the ${floor} floor — it serves the socket, on a version this project has not run.`);
    lines.push(`      Fix: ${upgrade}${fetch ? `; ${fetch}` : ''}.`);
    return { lines, degraded: false };
  }
  lines.push(`  ✓ ttyd ${v} [${bin}] (floor ${floor})`);
  return { lines, degraded: false };
}

export function parseTermShow(text) {
  const t = String(text ?? '');
  const pid = /^MainPID=(\d+)$/m.exec(t);
  const path = /^ExecStart=\{ path=([^ ;]+) /m.exec(t);
  return { pid: pid ? Number(pid[1]) : null, path: path ? path[1] : null };
}

export function runningTtydReport({ pid = null, path = null, bin = null, same = null, previous = false, termUnit = 'termtether-term', cliName = 'termtether', isMac = false } = {}) {
  const back = previous && !isMac ? [
    '  ! running ttyd: an update put the terminal back on its previous ttyd, because the new one did not come up.',
    `      The next release's update tries the new one again. To try now: TT_ALLOW_DOWNGRADE=1 ${cliName} update`,
  ] : [];
  const say = (...lines) => ({ lines: [...lines, ...back], degraded: false });
  if (isMac || !bin || pid === 0) return say();
  if (pid == null) return say(`  ? running ttyd: could not ask systemd which process ${termUnit} runs`);
  if (path && path !== bin) return say(`  · running ttyd: a local override makes ${termUnit} run ${path}, not ${bin}`);
  if (same == null) return say(`  ? running ttyd: could not compare the running terminal (pid ${pid}) with ${bin}`);
  if (same) return say(`  ✓ running ttyd: the terminal (pid ${pid}) runs that file`);
  return say(
    `  ! running ttyd: the terminal (pid ${pid}) still runs a different ttyd than the one on disk [${bin}].`,
    `      Fix: systemctl --user restart ${termUnit}   (tmux sessions keep running; open terminals reconnect)`,
  );
}

export function prereqReport({ hasTerminal, tmux, ttydBin, ttydExists, cliName = 'termtether', base = 'termtether.io' } = {}) {
  const lines = [];
  if (!hasTerminal) { lines.push('  ? prerequisites: no terminal service definition here — nothing to check'); return { lines, degraded: false }; }
  const missing = [];
  if (!tmux) missing.push('tmux');
  if (!ttydBin || !ttydExists) missing.push(ttydBin ? `ttyd (${ttydBin})` : 'ttyd');
  if (!missing.length) { lines.push(`  ✓ prerequisites: tmux [${tmux}] and ttyd [${ttydBin}] are here`); return { lines, degraded: false }; }
  lines.push(`  ✗ prerequisites: missing ${missing.join(', ')} — the terminal cannot run without it.`);
  lines.push('      Nothing installs it without your yes. Fix: re-run the installer from a terminal and answer y, or');
  lines.push(`      curl -fsSL https://${base}/install | TERMTETHER_YES=1 bash   (or: TERMTETHER_YES=1 ${cliName} update)`);
  return { lines, degraded: true };
}

export const TERM_NOTICE_FILE = 'term-notice.json';
export const TERM_NOTICE_KINDS = ['term-down', 'tcp-exposed'];

export function parseTermNotice(text) {
  let o;
  try { o = JSON.parse(String(text == null ? '' : text)); } catch { return null; }
  if (!o || typeof o !== 'object' || !TERM_NOTICE_KINDS.includes(o.kind) || typeof o.summary !== 'string' || !o.summary) return null;
  return { kind: o.kind, summary: o.summary, fix: typeof o.fix === 'string' ? o.fix : '', at: typeof o.at === 'string' ? o.at : '', key: typeof o.key === 'string' ? o.key : '' };
}

export function termNoticeReport(notice, { cliName = 'termtether' } = {}) {
  if (!notice) return { lines: ['  ✓ terminal notice: none pending'], degraded: false };
  const lines = [`  ✗ terminal notice (${notice.kind}${notice.at ? `, ${notice.at}` : ''}): ${notice.summary}`];
  if (notice.fix) lines.push(`      Fix: ${notice.fix}`);
  lines.push(`      The page shows this as a red bar until it clears; \`${cliName} update\` or \`${cliName} repair\` clears it when the terminal is back on its socket.`);
  return { lines, degraded: true };
}

const GATE_RE = /tt_argv_tcp_listener|tt_parent_tcp_ttyd/;
export function helperHasGate(text) { return GATE_RE.test(String(text == null ? '' : text)); }

export function helperGateReport({ state = 'ok', helperText = null, helperPath = '~/.local/bin/termtether-attach', refreshed = true, cliName = 'termtether', isMac = false } = {}) {
  if (state !== 'tcp') return { lines: [], degraded: false, exposed: false };
  const gated = helperHasGate(helperText);
  if (gated && refreshed) return { lines: [`  ✓ attach helper: ${helperPath} refuses a shell to anything without the proxy's grant`], degraded: false, exposed: false };
  const lines = [];
  if (!refreshed) lines.push('  ✗ attach helper: this update could NOT refresh it, and the terminal is on TCP.');
  if (helperText == null) lines.push(`  ✗ attach helper: ${helperPath} cannot be read — nothing is known to refuse a web page a shell.`);
  else if (!gated) lines.push(`  ✗ attach helper: ${helperPath} has NO grant gate — any web page on this machine can open your shell.`);
  lines.push(`      Fix NOW: \`${cliName} repair\`${isMac ? ' (sudo: moves the LaunchDaemon onto the socket)' : ''}, or \`bash <install dir>/container/${isMac ? 'install-helpers-macos.sh' : 'install-helpers.sh'}\` to refresh the helper alone.`);
  return { lines, degraded: true, exposed: true };
}

export function exposedNotice({ exposed, port = null, cliName = 'termtether', now = new Date(), key = '' } = {}) {
  if (!exposed) return null;
  return {
    kind: 'tcp-exposed',
    summary: `The terminal is on TCP 127.0.0.1:${port || 4021} and the attach helper is not gating it: any web page on this machine can open your shell`,
    fix: `run \`${cliName} repair\` on the box now`,
    at: now.toISOString(), key,
  };
}

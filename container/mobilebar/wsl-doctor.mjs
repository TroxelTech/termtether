
export const WSL1_UPGRADE_URL = 'https://learn.microsoft.com/en-us/windows/wsl/install#upgrade-version-from-wsl-1-to-wsl-2';
export const SKEW_LIMIT_S = 30;
export const WSL_CONF = '/etc/wsl.conf';
const INTEROP_FILES = ['/proc/sys/fs/binfmt_misc/WSLInterop', '/proc/sys/fs/binfmt_misc/WSLInterop-late'];

export function ttWslDetect({ osrelease = '', env = {} } = {}) {
  const rel = String(osrelease || '').trim();
  const relWsl = /microsoft|wsl/i.test(rel);
  const envWsl = Boolean(env.WSL_DISTRO_NAME || env.WSL_INTEROP);
  if (!relWsl && !envWsl) return 'none';
  if (/Microsoft/.test(rel) && !/microsoft-standard|WSL2/i.test(rel) && !env.WSL_INTEROP) return 'wsl1';
  return 'wsl2';
}

const SID_RE = /^S-1-[0-9]+(?:-[0-9]+)+$/;
export function ttWslTaskName(distro, sid) {
  const old = ttWslOldTaskName(distro);
  return old && SID_RE.test(String(sid || '')) ? `${old}-${sid}` : '';
}
export function ttWslOldTaskName(distro) {
  const clean = String(distro || '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '').trim();
  return clean ? `\\TermTether\\KeepAlive-${clean}` : '';
}

export function parseWhoami(text) {
  const m = /^\s*"([^"]+)","(S-1-[0-9-]+)"\s*$/.exec(String(text || ''));
  return m && SID_RE.test(m[2]) ? { name: m[1], sid: m[2] } : null;
}

export function taskRunsAs(xml, me) {
  const p = /<Principal\b[^>]*>[\s\S]*?<UserId>([^<]*)<\/UserId>/.exec(String(xml || ''));
  const id = p ? p[1].trim() : '';
  return id !== '' && (id === me.sid || id.toLowerCase() === me.name.toLowerCase());
}

export function mergeWslConf(text, section, key, value) {
  const src = String(text || '').replace(/\r\n/g, '\n');
  const lines = src === '' ? [] : src.replace(/\n$/, '').split('\n');
  const want = `${key}=${value}`;
  const hdr = (l) => { const m = /^\s*\[([^\]]*)\]\s*$/.exec(l); return m ? m[1].trim().toLowerCase() : null; };
  const isKey = (l) => new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=`, 'i').test(l);
  let start = -1;
  for (let i = 0; i < lines.length; i++) if (hdr(lines[i]) === section.toLowerCase()) { start = i; break; }
  if (start < 0) {
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('');
    lines.push(`[${section}]`, want);
    return lines.join('\n') + '\n';
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (hdr(lines[i]) !== null) { end = i; break; }
  for (let i = start + 1; i < end; i++) if (isKey(lines[i])) { lines[i] = want; return lines.join('\n') + '\n'; }
  let at = end;
  while (at > start + 1 && lines[at - 1].trim() === '') at--;
  lines.splice(at, 0, want);
  return lines.join('\n') + '\n';
}

export const WSL_CONF_AWK = [
  String.raw`function ishdr(l) { return l ~ /^[ \t]*\[[^]]*\][ \t]*$/ }`,
  String.raw`function hname(l) { sub(/^[ \t]*\[/, "", l); sub(/\][ \t]*$/, "", l); gsub(/^[ \t]+|[ \t]+$/, "", l); return tolower(l) }`,
  String.raw`function blank(l) { return l ~ /^[ \t]*$/ }`,
  String.raw`function out(i) { for (i = 1; i <= n; i++) print L[i] }`,
  String.raw`{ sub(/\r$/, ""); L[++n] = $0 }`,
  String.raw`END { w = K "=" V; s = tolower(S); st = 0;`,
  String.raw`for (i = 1; i <= n; i++) if (ishdr(L[i]) && hname(L[i]) == s) { st = i; break };`,
  String.raw`if (!st) { if (n && !blank(L[n])) L[++n] = ""; L[++n] = "[" S "]"; L[++n] = w; out(); exit };`,
  String.raw`e = n + 1; for (i = st + 1; i <= n; i++) if (ishdr(L[i])) { e = i; break };`,
  String.raw`for (i = st + 1; i < e; i++) if (tolower(L[i]) ~ ("^[ \t]*" tolower(K) "[ \t]*=")) { L[i] = w; out(); exit };`,
  String.raw`a = e; while (a > st + 1 && blank(L[a - 1])) a--;`,
  String.raw`for (i = n; i >= a; i--) L[i + 1] = L[i]; L[a] = w; n++; out() }`,
].join(' ');
export const WSL_CONF_SH = [
  'f=$1; a=$2; shift 2;',
  'if [ -e "$f" ]; then t=$(cat -- "$f" && echo x) || exit 1; else t=x; fi; t=${t%x};',
  'while [ $# -ge 3 ]; do t=$(printf %s "$t" | awk -v S="$1" -v K="$2" -v V="$3" "$a" && echo x) || exit 1; t=${t%x}; shift 3; done;',
  'printf %s "$t" | tee -- "$f" >/dev/null',
].join(' ');
export const wslConfArgv = (pairs, file = WSL_CONF) => ['sudo', 'sh', '-c', WSL_CONF_SH, 'sh', file, WSL_CONF_AWK, ...pairs.flat()];

const shq = (s) => (/^[A-Za-z0-9_/.:=@%+,-]+$/.test(String(s)) ? String(s) : `'${String(s).replace(/'/g, `'\\''`)}'`);
export const shellJoin = (argv) => argv.map(shq).join(' ');

export const REPAIR_DISTRO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const repairOneLiner = (base, distro, extra = '') => (REPAIR_DISTRO_RE.test(distro)
  ? `& ([scriptblock]::Create((irm https://${base}/install.ps1))) -Repair -Distro ${distro}${extra ? ` ${extra}` : ''}` : '');

function readText(fs, path) {
  try { return { ok: true, text: String(fs.readFile(path)) }; } catch (e) { return { ok: false, missing: Boolean(e && e.code === 'ENOENT') }; }
}
function execOut(exec, file, args) {
  try { const r = exec(file, args); return r && typeof r === 'object' ? r : null; } catch { return null; }
}

export function winSystem32({ fs, exec, env = {} } = {}) {
  const holds = (dir) => { try { return Boolean(dir) && typeof fs.exists === 'function' && Boolean(fs.exists(`${dir}/cmd.exe`)); } catch { return false; } };
  const root = String(env.SystemRoot || env.SYSTEMROOT || env.windir || env.WINDIR || '').trim();
  if (root) {
    const r = execOut(exec, 'wslpath', ['-u', root]);
    const dir = r && r.code === 0 ? String(r.stdout || '').trim().replace(/\/+$/, '') : '';
    if (dir && holds(`${dir}/System32`)) return `${dir}/System32`;
  }
  const mounts = [];
  const m = readText(fs, '/proc/mounts');
  if (m.ok) {
    for (const line of m.text.split('\n')) {
      const [, mp, type, opts = ''] = line.split(' ');
      if (mp && (type === 'drvfs' || (type === '9p' && /(^|[,;])aname=drvfs([,;]|$)/.test(opts)))) mounts.push(mp.replace(/\\040/g, ' '));
    }
  }
  for (const mp of [...mounts, '/mnt/c']) {
    const dir = `${mp.replace(/\/+$/, '')}/Windows/System32`;
    if (holds(dir)) return dir;
  }
  return '';
}
export const winExe = (sys32, rel) => (sys32 ? `${sys32}/${rel}` : rel.split('/').pop());

function wslConfInteropOff(fs) {
  const r = readText(fs, WSL_CONF);
  if (!r.ok) return false;
  let section = '';
  let off = false;
  for (const line of r.text.split(/\r?\n/)) {
    const bare = line.replace(/#.*/, '');
    const h = /^\s*\[([^\]]*)\]\s*$/.exec(bare);
    if (h) { section = h[1].trim().toLowerCase(); continue; }
    if (section !== 'interop') continue;
    const m = /^\s*enabled\s*=\s*(.*?)\s*$/i.exec(bare);
    if (!m) continue;
    const v = m[1].trim().toLowerCase().replace(/^['"]|['"]$/g, '');
    if (v === 'false' || v === '0' || v === 'no') off = true;
    else if (v === 'true' || v === '1' || v === 'yes') off = false;
  }
  return off;
}

export function interopState(fs, env = {}) {
  const confOff = wslConfInteropOff(fs);
  let unreadable = false;
  let binfmt = '';
  for (const p of INTEROP_FILES) {
    const r = readText(fs, p);
    if (r.ok) {
      const first = r.text.split('\n')[0].trim().toLowerCase();
      if (first === 'enabled') { binfmt = 'on'; break; }
      if (first === 'disabled') { binfmt = 'off'; break; }
      unreadable = true;
    } else if (!r.missing) unreadable = true;
  }
  if (confOff) return 'off';
  if (binfmt === 'on' || binfmt === 'off') return binfmt;
  if (unreadable) return 'unknown';
  return env.WSL_INTEROP ? 'on' : 'off';
}

export async function wslDoctorReport({ fs, exec, fetchDate = async () => null, now = () => Date.now(), env = {}, base = 'termtether.io', cliName = 'termtether', installRoot = '', home = '' } = {}) {
  const out = { kind: 'none', lines: [], degraded: false, fixes: [], after: {} };
  const osr = readText(fs, '/proc/sys/kernel/osrelease');
  out.kind = ttWslDetect({ osrelease: osr.ok ? osr.text : '', env });
  if (out.kind === 'none') return out;
  const L = (l) => out.lines.push(l);
  const distro = String(env.WSL_DISTRO_NAME || '').trim();

  if (out.kind === 'wsl1') {
    L(`  ✗ WSL: this distro${distro ? ` (${distro})` : ''} runs under WSL 1, which cannot run TermTether.`);
    L(`      Upgrade it to WSL 2 per Microsoft's instructions: ${WSL1_UPGRADE_URL}`);
    out.degraded = true;
    return out;
  }

  const interop = interopState(fs, env);
  let winBuild = '';
  const sys32 = interop === 'on' ? winSystem32({ fs, exec, env }) : '';
  if (interop === 'on') {
    const r = execOut(exec, winExe(sys32, 'cmd.exe'), ['/c', 'ver']);
    const m = r && r.code === 0 ? /Version\s+([\d.]+)/i.exec(String(r.stdout || '')) : null;
    if (m) winBuild = m[1];
  }
  L(`  - WSL: WSL 2, distro ${distro || '(unknown)'}, Windows ${winBuild || '(build unknown)'}`);

  const p1 = readText(fs, '/proc/1/comm');
  const systemdOff = p1.ok && p1.text.trim() !== 'systemd';
  if (!p1.ok) L('  ? systemd: could not read /proc/1/comm');
  else if (!systemdOff) L('  ✓ systemd: running as PID 1');
  else {
    out.degraded = true;
    L(`  ✗ systemd: not running as PID 1 (PID 1 is ${p1.text.trim() || 'unknown'}); the box's services cannot start.`);
    L(`      Fix: add [boot] systemd=true to ${WSL_CONF}, then run \`wsl --shutdown\` in Windows (closes every open WSL session).`);
  }

  const onWin = [installRoot, home].find((p) => /^\/mnt\/[A-Za-z](\/|$)/.test(String(p || '')));
  if (onWin) {
    out.degraded = true;
    L(`  ✗ install location: ${onWin} is on a Windows drive, where file permissions (0700/0600) do not hold.`);
    L('      Reinstall on the Linux filesystem: make sure $HOME is under /home (not /mnt/<drive>),');
    L(`      run the install command from your dashboard again in this distro, then delete the old copy at ${onWin}.`);
  } else if (installRoot || home) L('  ✓ install location: on the Linux filesystem');

  const why = 'the keep-alive check and running Windows .exe programs from a pane need it';
  if (interop === 'on') L('  ✓ WSL interop: on');
  else if (interop === 'unknown') L(`  ? WSL interop: could not read ${INTEROP_FILES[0]}; ${why}`);
  else {
    L(`  ⚠ WSL interop: off; ${why}.`);
    L(`      Fix: add [interop] enabled=true to ${WSL_CONF}, then run \`wsl --terminate ${distro || '<distro>'}\` in Windows (closes open sessions in this distro).`);
  }

  const interopOff = interop === 'off';
  if (systemdOff || interopOff) {
    const conf = readText(fs, WSL_CONF);
    if (conf.ok || conf.missing) {
      const pairs = [];
      if (systemdOff) pairs.push(['boot', 'systemd', 'true']);
      if (interopOff) pairs.push(['interop', 'enabled', 'true']);
      const what = pairs.map(([s, k, v]) => `[${s}] ${k}=${v}`);
      const argv = wslConfArgv(pairs);
      out.fixes.push({ id: 'wsl-conf', title: `Write ${what.join(' and ')} to ${WSL_CONF}?`, display: shellJoin(argv), argv, sudo: true });
      out.after['wsl-conf'] = systemdOff
        ? ['  Now run `wsl --shutdown` in Windows (PowerShell or cmd), then open this distro again. This closes every open WSL session.']
        : [`  Now run \`wsl --terminate ${distro || '<distro>'}\` in Windows (PowerShell or cmd), then open this distro again. This closes open sessions in this distro.`];
    } else L(`      (${WSL_CONF} could not be read, so doctor will not offer to edit it.)`);
  }

  const oldTask = ttWslOldTaskName(distro);
  if (!oldTask) L('  ? keep-alive task: WSL_DISTRO_NAME is not set, so doctor cannot tell which task to look for');
  else if (interop !== 'on') L(`  ? keep-alive task: cannot check ${oldTask} without WSL interop`);
  else {
    const who = execOut(exec, winExe(sys32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh']);
    const me = who && who.code === 0 ? parseWhoami(who.stdout) : null;
    const task = me ? ttWslTaskName(distro, me.sid) : '';
    const query = (name) => {
      const r = execOut(exec, winExe(sys32, 'schtasks.exe'), ['/Query', '/TN', name, '/FO', 'CSV', '/NH']);
      if (!r) return 'unknown';
      if (r.code !== 0) return 'missing';
      return /disabled/i.test(String(r.stdout || '')) ? 'disabled' : 'ok';
    };
    const xmlOf = (name) => {
      const x = execOut(exec, winExe(sys32, 'schtasks.exe'), ['/Query', '/TN', name, '/XML']);
      return x && x.code === 0 ? String(x.stdout || '').replace(/\0/g, '') : '';
    };
    let found = task;
    let xml = '';
    const look = () => {
      found = task;
      const state = query(task);
      if (state === 'unknown') return state;
      if (state !== 'missing') {
        xml = xmlOf(task);
        return xml && !taskRunsAs(xml, me) ? 'foreign' : state;
      }
      if (query(oldTask) !== 'ok') return state;
      xml = xmlOf(oldTask);
      if (!taskRunsAs(xml, me)) return state;
      found = oldTask;
      return 'ok';
    };
    const state = me ? look() : 'no-user';
    if (state === 'no-user') L('  ? keep-alive task: could not read your Windows account with whoami.exe');
    else if (state === 'unknown') L('  ? keep-alive task: could not run schtasks.exe');
    else if (state === 'foreign') {
      L(`  ⚠ keep-alive task: ${task} belongs to another Windows account, so it does not keep this box running and the installer cannot replace it.`);
      L('      Fix: ask an admin of this PC to remove that task in Task Scheduler, then run doctor again.');
    }
    else {
      if (state === 'ok') {
        const when = /<BootTrigger\b/.test(xml) ? ' (starts with Windows, before anyone logs on)'
          : /<LogonTrigger\b/.test(xml) ? ' (starts when you log on to Windows)' : '';
        L(`  ✓ keep-alive task: ${found}${when}`);
      }
      else {
        L(`  ⚠ keep-alive task: ${task} is ${state}; WSL stops this box when no Windows terminal is open.`);
        const ps = repairOneLiner(base, distro);
        if (!ps) L('      The Windows installer does not support this distro name. Keep a Windows terminal open on this distro.');
        else {
          L(`      Fix (Windows PowerShell): ${ps}`);
          const argv = [winExe(sys32, 'WindowsPowerShell/v1.0/powershell.exe'), '-NoProfile', '-Command', `${ps}; exit $LASTEXITCODE`];
          out.fixes.push({ id: 'wsl-keepalive', title: `Repair the keep-alive task for ${distro} with the Windows installer?`, display: shellJoin(argv), argv, sudo: false, check: () => look() === 'ok' });
        }
      }
    }
  }

  let d = null;
  try { d = await fetchDate(); } catch { d = null; }
  const serverMs = d && d.date ? Date.parse(d.date) : NaN;
  if (!Number.isFinite(serverMs)) L(`  ? clock: could not get the time from auth.${base}`);
  else {
    const at = Number.isFinite(d.at) ? d.at : now();
    const skew = Math.round((at - serverMs) / 1000);
    if (Math.abs(skew) <= SKEW_LIMIT_S) L(`  ✓ clock: within ${SKEW_LIMIT_S} s of auth.${base}`);
    else {
      L(`  ⚠ clock: ${Math.abs(skew)} s ${skew > 0 ? 'ahead of' : 'behind'} auth.${base} (WSL's clock drifts after the PC sleeps); sign-in can fail.`);
      L('      Fix: sudo hwclock -s   (if Windows itself is off too: `w32tm /resync` in an elevated Windows prompt)');
      out.fixes.push({ id: 'wsl-clock', title: 'Set the clock from the hardware clock?', display: 'sudo hwclock -s', argv: ['sudo', 'hwclock', '-s'], sudo: true });
    }
  }

  const nm = execOut(exec, 'wslinfo', ['--networking-mode']);
  const mode = nm && nm.code === 0 ? String(nm.stdout || '').trim().toLowerCase() : '';
  if (!mode) L('  ? networking: could not ask `wslinfo --networking-mode`');
  else if (mode === 'nat') {
    L('  - networking: NAT. LAN-direct connections are not possible in NAT mode; connections use STUN/TURN.');
    const ps = repairOneLiner(base, distro, '-Mirrored');
    L(ps ? `      Mirrored mode (Windows 11 22H2+), in Windows PowerShell: ${ps}`
      : '      Mirrored mode (Windows 11 22H2+): set networkingMode=mirrored under [wsl2] in %UserProfile%\\.wslconfig, then run `wsl --shutdown`.');
  } else L(`  ✓ networking: ${mode}`);

  return out;
}

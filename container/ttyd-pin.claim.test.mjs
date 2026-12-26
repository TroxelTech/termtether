import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(join(HERE, f), 'utf8');
const linuxOnly = { skip: process.platform !== 'linux' && 'Linux-only check' };

const code = (src) => src.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

test('claim (SH-2): no installer asks a package manager for ttyd, or changes a system service', () => {
  for (const f of ['setup.sh', 'install-mobilebar.sh', 'ttyd-socket.sh', 'ttyd-pin.sh', 'ttyd-acquire.sh', '../install.sh']) {
    const src = code(read(f));
    assert.doesNotMatch(src, /\b(apt-get|dnf|pacman|apk|zypper)\b[^\n]*\binstall\b[^\n]*\bttyd\b/, `${f}: a package install of ttyd`);
    assert.doesNotMatch(src, /\bPKGS="[^"]*\bttyd\b/, `${f}: ttyd in a package list`);
    assert.doesNotMatch(src, /systemctl(?! --user)[^\n]*\b(mask|unmask|disable|enable|stop|start|restart)\b[^\n]*\bttyd\b/, `${f}: a system-service change to ttyd`);
    assert.doesNotMatch(src, /ttyd-pkg\.state|tt_ttyd_pkg_/, `${f}: the old ttyd-package ownership machinery`);
  }
});

test('SH-2: the pin is Linux-only — an Intel Mac (uname -m x86_64) has none, so its ttyd stays a prerequisite', () => {
  const T = mkdtempSync(join(tmpdir(), 'tt-pin-os-'));
  try {
    writeFileSync(join(T, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo "$FAKE_OS" ;; *) echo x86_64 ;; esac\n', { mode: 0o755 });
    const ask = (os) => spawnSync('bash', ['-c', `. ${JSON.stringify(join(HERE, 'ttyd-pin.sh'))}; ttyd_pin_sha; echo "RC $?"`],
      { encoding: 'utf8', env: { PATH: `${T}:${process.env.PATH}`, FAKE_OS: os } }).stdout;
    assert.match(ask('Linux'), /^[0-9a-f]{64}\nRC 0$/m);
    assert.match(ask('Darwin'), /^RC 1$/m);
  } finally { rmSync(T, { recursive: true, force: true }); }
});

const PIN = '#!/bin/sh\ncase "$1" in --version) echo "ttyd version 1.7.7" ;; --probe) exit 0 ;; esac\nexit 2\n';
const PIN_SHA = createHash('sha256').update(PIN).digest('hex');

function adopt({ unitBin = '/usr/bin/ttyd', answers = 'pin', pinBin = true } = {}) {
  const T = mkdtempSync(join(tmpdir(), 'tt-pin-adopt-'));
  try {
    const home = join(T, 'home');
    const ud = join(home, '.config', 'systemd', 'user');
    const rt = join(T, 'rt');
    mkdirSync(ud, { recursive: true });
    mkdirSync(join(home, '.local', 'bin'), { recursive: true });
    mkdirSync(rt, { recursive: true });
    const pin = join(home, '.local', 'bin', 'ttyd');
    writeFileSync(pin, PIN); chmodSync(pin, 0o755);
    writeFileSync(join(T, 'systemctl'), `#!/bin/sh\necho "SYSTEMCTL $*" >> "${T}/calls"\nexit 0\n`); chmodSync(join(T, 'systemctl'), 0o755);
    writeFileSync(join(T, 'calls'), '');
    const script = `set -uo pipefail
HOME=${JSON.stringify(home)}; T=${JSON.stringify(T)}
. ${JSON.stringify(join(HERE, 'product.sh'))}
. ${JSON.stringify(join(HERE, 'ttyd-socket.sh'))}
. ${JSON.stringify(join(HERE, 'ttyd-pin.sh'))}
tt_ok(){ echo "OK $*"; }; tt_warn(){ echo "WARN $*"; }; tt_err(){ echo "ERR $*"; }; tt_hint(){ echo "HINT $*"; }
ttyd_pin_sha() { echo ${PIN_SHA}; }
tt_ttyd_socket_probe() { [ "$1" = "$HOME/.local/bin/ttyd" ] || [ "$1" = /usr/bin/ttyd ]; }
# The socket answers on whichever ttyd the unit names now, per the row.
tt_ttyd_socket_answers() {
  local b; b="$(tt_unit_ttyd_bin "$UD/$(tt_term_unit termtether)")"
  case "$ANSWERS" in pin) [ "$b" = "$HOME/.local/bin/ttyd" ] ;; old) [ "$b" != "$HOME/.local/bin/ttyd" ] ;; *) return 1 ;; esac
}
UD=${JSON.stringify(ud)}
UNITBIN=${JSON.stringify(unitBin)}; [ "$UNITBIN" = PIN ] && UNITBIN="$HOME/.local/bin/ttyd"
tt_linux_term_unit "$UNITBIN" "$(tt_ttyd_socket_linux "" termtether)" termtether > "$UD/$(tt_term_unit termtether)"
cp "$UD/$(tt_term_unit termtether)" "$T/before"
${pinBin ? 'TT_TTYD_PIN_BIN="$HOME/.local/bin/ttyd"' : 'TT_TTYD_PIN_BIN=""'}
tt_ttyd_pin_adopt "$UD" "$HOME" termtether; echo "RC $?"
`;
    const r = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, TT_SYSTEMCTL: join(T, 'systemctl'), TT_TTYD_RUNTIME_BASE: rt, ANSWERS: answers },
    });
    const unitFile = join(ud, 'termtether-term.service');
    return {
      out: r.stdout + r.stderr,
      rc: Number((r.stdout.match(/^RC (\d+)$/m) || [])[1]),
      calls: readFileSync(join(T, 'calls'), 'utf8'),
      unit: readFileSync(unitFile, 'utf8'),
      before: readFileSync(join(T, 'before'), 'utf8'),
      pin,
      bak: existsSync(`${unitFile}.pre-pin`),
      notice: existsSync(join(home, '.config', 'termtether', 'term-notice.json')),
    };
  } finally { rmSync(T, { recursive: true, force: true }); }
}

test('claim (SH-2): an update moves the box\'s own terminal unit from /usr/bin/ttyd to the pinned ttyd — its user unit only', linuxOnly, () => {
  const o = adopt();
  assert.equal(o.rc, 0, o.out);
  assert.match(o.unit, new RegExp(`^ExecStart=${o.pin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} --interface `, 'm'), o.unit);
  assert.match(o.out, /OK the terminal runs termtether's pinned ttyd 1\.7\.7/);
  assert.deepEqual(o.calls.trim().split('\n').filter((l) => !l.includes(' --user show ')), ['SYSTEMCTL --user daemon-reload', 'SYSTEMCTL --user restart termtether-term.service'],
    'one reload and one restart of this product\'s terminal; no system service');
  assert.equal(o.bak, false, 'no backup left behind');
});

test('SH-2: a unit already on the pinned ttyd, or no pinned build to move to, is left alone', linuxOnly, () => {
  for (const o of [adopt({ unitBin: 'PIN' }), adopt({ pinBin: false })]) {
    assert.equal(o.rc, 0, o.out);
    assert.doesNotMatch(o.calls, /daemon-reload|restart/, 'no reload, no restart');
  }
});

test('SH-2: a pinned ttyd that does not come up puts the previous unit back, and the terminal keeps answering', linuxOnly, () => {
  const o = adopt({ answers: 'old' });
  assert.equal(o.rc, 0, o.out);
  assert.equal(o.unit, o.before, 'the previous unit, byte for byte');
  assert.match(o.out, /WARN the pinned ttyd did not come up on .* — the terminal is back on \/usr\/bin\/ttyd/);
  assert.equal(o.bak, false);
  assert.equal(o.notice, false, 'not down, so no notice');
});

test('SH-2: when neither comes up, the terminal is reported DOWN (notice written), with the previous unit back', linuxOnly, () => {
  const o = adopt({ answers: 'never' });
  assert.equal(o.rc, 1, o.out);
  assert.equal(o.unit, o.before);
  assert.match(o.out, /ERR the terminal is DOWN/);
  assert.equal(o.notice, true);
});

test('SH-2: install-mobilebar.sh installs the shipped pin and adopts it on every install and update, after the move', () => {
  const mb = code(read('install-mobilebar.sh'));
  const ensure = mb.indexOf('tt_ttyd_pin_ensure "$HOME/.local/bin" "$SRC/ttyd"');
  const migrate = mb.indexOf('tt_linux_term_migrate "$UNIT_DIR"');
  const adoptAt = mb.indexOf('tt_ttyd_pin_adopt "$UNIT_DIR" "$HOME" "$PRODUCT"');
  assert.ok(ensure > 0 && migrate > ensure && adoptAt > migrate, `order: ensure ${ensure}, migrate ${migrate}, adopt ${adoptAt}`);
});

function installRow({ shipped }) {
  const T = mkdtempSync(join(tmpdir(), 'tt-pin-install-'));
  try {
    const dir = join(T, 'bin');
    mkdirSync(dir);
    writeFileSync(join(dir, 'ttyd'), 'OLD'); chmodSync(join(dir, 'ttyd'), 0o755);
    if (shipped !== null) {
      mkdirSync(join(T, 'rel', 'ttyd', 'linux-x64'), { recursive: true });
      writeFileSync(join(T, 'rel', 'ttyd', 'linux-x64', 'ttyd'), shipped);
    }
    for (const n of ['curl', 'wget']) writeFileSync(join(T, n), `#!/bin/sh\necho "NETWORK ${n}"\nexit 97\n`, { mode: 0o755 });
    const r = spawnSync('bash', ['-c', `. ${JSON.stringify(join(HERE, 'product.sh'))}; . ${JSON.stringify(join(HERE, 'ttyd-pin.sh'))}
ttyd_pin_sha() { echo ${PIN_SHA}; }; ttyd_pin_dir() { echo linux-x64; }
tt_ttyd_pin_ensure ${JSON.stringify(dir)} ${JSON.stringify(join(T, 'rel', 'ttyd'))}; echo "RC $?"`], { encoding: 'utf8', env: { PATH: `${T}:${process.env.PATH}` } });
    return { out: r.stdout + r.stderr, rc: Number((r.stdout.match(/^RC (\d+)$/m) || [])[1]), now: readFileSync(join(dir, 'ttyd'), 'utf8'), files: readdirSync(dir).sort() };
  } finally { rmSync(T, { recursive: true, force: true }); }
}

test('claim (SH-2): ttyd comes from the signed release, never the network — a tampered or missing copy leaves the old ttyd and no temp file', linuxOnly, () => {
  const bad = installRow({ shipped: PIN.replace('exit 2', 'exit 3') });
  assert.equal(bad.rc, 1, bad.out);
  assert.match(bad.out, /shipped ttyd SHA256 mismatch/);
  assert.equal(bad.now, 'OLD');
  assert.deepEqual(bad.files, ['ttyd']);
  const none = installRow({ shipped: null });
  assert.equal(none.rc, 1, none.out);
  assert.match(none.out, /this release carries no pinned ttyd/);
  assert.equal(none.now, 'OLD');
  const good = installRow({ shipped: PIN });
  assert.equal(good.rc, 0, good.out);
  assert.equal(good.now, PIN);
  assert.deepEqual(good.files, ['ttyd']);
  for (const o of [bad, none, good]) assert.doesNotMatch(o.out, /NETWORK/, 'no download');
  assert.doesNotMatch(code(read('ttyd-pin.sh')), /\b(curl|wget)\b/, 'ttyd-pin.sh has no download at all');
});

function doctorWith({ active, procs }) {
  const home = mkdtempSync(join(tmpdir(), 'tt-pin-doctor-'));
  try {
    const proc = join(home, '_proc');
    mkdirSync(join(proc, 'net'), { recursive: true });
    writeFileSync(join(proc, 'net', 'tcp'), `  sl  local_address rem_address   st
   0: 0100007F:1E01 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1 0\n`);
    writeFileSync(join(proc, 'net', 'tcp6'), '');
    for (const [pid, argv] of procs) {
      mkdirSync(join(proc, String(pid)));
      writeFileSync(join(proc, String(pid), 'comm'), 'ttyd\n');
      writeFileSync(join(proc, String(pid), 'cmdline'), argv.join('\0') + '\0');
    }
    writeFileSync(join(home, 'systemctl'), `#!/bin/sh\nprintf 'ActiveState=%s\\n' ${JSON.stringify(active)}\n`, { mode: 0o755 });
    const r = spawnSync(process.execPath, [join(HERE, 'termtether.mjs'), 'doctor'], {
      encoding: 'utf8', input: '', timeout: 60_000,
      env: {
        ...process.env, HOME: home, TERMTETHER_SRC: join(home, '_src'), RELAY_BASE_DOMAIN: 'termtether.io',
        TT_INSTALL_ROOT: join(home, '.local', 'share', 'termtether'), TT_CONFIG_DIR: join(home, '.config', 'termtether'),
        TT_RELAY_ENV: join(home, '.config', 'termtether', 'relay.env'), TT_TMUX_SOCKET: '',
        TT_PROC_ROOT: proc, TT_SYSTEMCTL: join(home, 'systemctl'),
      },
    });
    return (r.stdout || '') + (r.stderr || '');
  } finally { rmSync(home, { recursive: true, force: true }); }
}
const DISTRO = [5855, ['/usr/bin/ttyd', '-i', 'lo', '-p', '7681', '-O', 'login']];
const OURS = [77, ['/home/u/.local/bin/ttyd', '--interface', '/run/user/1000/termtether/ttyd.sock', '--writable', 'x']];

test('claim (SH-2): doctor, end to end — a running distro ttyd is one informational line, never a failure', linuxOnly, () => {
  const out = doctorWith({ active: 'active', procs: [DISTRO, OURS] });
  assert.match(out, /checking for a distro ttyd service \(TCP :7681\)/);
  const block = out.slice(out.indexOf('checking for a distro ttyd service'), out.indexOf('checking linger'));
  assert.deepEqual(block.trim().split('\n').slice(1), ['  · a distro ttyd service is running on 127.0.0.1:7681 (not ours).'], block);
  assert.doesNotMatch(out, /disable --now ttyd\.service|mask ttyd\.service/, 'and no command to turn it off');
});

test('SH-2: doctor runs the distro-ttyd check on Linux only, and never fails over it', () => {
  const cli = read('termtether.mjs');
  const at = cli.indexOf("console.log('checking for a distro ttyd service (TCP :7681)…');");
  assert.ok(at > 0, 'doctor must announce the check');
  assert.ok(cli.lastIndexOf('if (!IS_MAC) {', at) > cli.lastIndexOf('if (IS_MAC)', at), 'inside the Linux-only block');
  assert.doesNotMatch(read('term-daemon.mjs'), /degraded: true[^\n]*\n[^\n]*TTYD_PKG_PORT|ttyd-pkg\.state/);
});

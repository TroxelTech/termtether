import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync, chmodSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { ttydOwnerConfig } from './term-daemon.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SETUP = readFileSync(join(HERE, 'setup.sh'), 'utf8');
const MOBILEBAR = readFileSync(join(HERE, 'install-mobilebar.sh'), 'utf8');
const LIB = [
  `. ${JSON.stringify(join(HERE, 'product.sh'))}`,
  `. ${JSON.stringify(join(HERE, 'ttyd-socket.sh'))}`,
  'tt_step() { echo "STEP: $*"; }; tt_ok() { echo "OK: $*"; }; tt_warn() { echo "WARN: $*"; }; tt_err() { echo "ERR: $*"; }; tt_hint() { echo "HINT: $*"; }',
].join('\n');

const SYSTEMCTL = `#!/usr/bin/env bash
echo "systemctl $*" >> "$STUB_DIR/calls"
st="$STUB_DIR/state"
set_kv() { sed -i "s#^$1=.*#$1=$2#" "$st"; }
case "$1" in
  show) [ -n "\${STUB_SHOW_FAIL:-}" ] && { echo "System has not been booted with systemd" >&2; exit 1; }
        cat "$st" ;;
  disable) grep -q '^LoadState=masked$' "$st" && { echo "Unit file ttyd.service is masked." >&2; exit 1; }
           set_kv UnitFileState disabled; [ "$2" = --now ] && set_kv ActiveState inactive; exit 0 ;;
  mask) set_kv LoadState masked; set_kv FragmentPath ""; set_kv UnitFileState masked
        [ "$2" = --now ] && set_kv ActiveState inactive; exit 0 ;;
  *) exit 0 ;;
esac
`;
const SUDO = `#!/bin/sh
echo "sudo $*" >> "$STUB_DIR/calls"
if [ "$1" = -n ]; then
  [ -n "\${SUDO_DENY:-}" ] && { echo "sudo: a password is required" >&2; exit 1; }
  shift
fi
exec "$@"
`;
const DPKG_QUERY = `#!/bin/sh
case "$*" in
  *Status*) [ -e "$STUB_DIR/pkg" ] && { printf 'install ok installed'; exit 0; }
            echo "dpkg-query: no packages found matching ttyd" >&2; exit 1 ;;
  *Conffiles*) [ -e "$STUB_DIR/pkg" ] && printf ' /etc/default/ttyd %s\\n' "$(cat "$STUB_DIR/conffile-md5")"; exit 0 ;;
esac
exit 1
`;
const NOPE = '#!/bin/sh\nexit 1\n';

const PKG_DEFAULT = '# Options to pass to ttyd\nTTYD_OPTIONS="-i lo -p 7681 -O login"\n';
const PKG_DEFAULT_MD5 = createHash('md5').update(PKG_DEFAULT).digest('hex');
const PACKAGED = { LoadState: 'loaded', ActiveState: 'active', UnitFileState: 'enabled', FragmentPath: '/usr/lib/systemd/system/ttyd.service' };
const UNUSED = { ...PACKAGED, ActiveState: 'inactive', UnitFileState: 'disabled' };

function fixture(state, { pkg = true, etcDefault = PKG_DEFAULT, dropIn = null, etcUnit = null, marker = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tt-pkgunit-'));
  const bin = join(dir, 'bin');
  const root = join(dir, 'root');
  const home = join(dir, 'home');
  mkdirSync(bin); mkdirSync(join(root, 'etc', 'default'), { recursive: true }); mkdirSync(join(root, 'etc', 'systemd', 'system'), { recursive: true }); mkdirSync(home);
  writeFileSync(join(dir, 'systemctl'), SYSTEMCTL, { mode: 0o755 });
  writeFileSync(join(dir, 'sudo'), SUDO, { mode: 0o755 });
  writeFileSync(join(bin, 'dpkg-query'), DPKG_QUERY, { mode: 0o755 });
  for (const n of ['rpm', 'pacman', 'apk']) writeFileSync(join(bin, n), NOPE, { mode: 0o755 });
  writeFileSync(join(dir, 'conffile-md5'), PKG_DEFAULT_MD5);
  if (pkg) writeFileSync(join(dir, 'pkg'), '');
  if (etcDefault !== null) writeFileSync(join(root, 'etc', 'default', 'ttyd'), etcDefault);
  if (dropIn) { mkdirSync(join(root, 'etc', 'systemd', 'system', 'ttyd.service.d'), { recursive: true }); writeFileSync(join(root, 'etc', 'systemd', 'system', 'ttyd.service.d', dropIn), '[Service]\nExecStart=\nExecStart=/usr/bin/ttyd -p 7681 bash\n'); }
  if (etcUnit === 'mask') symlinkSync('/dev/null', join(root, 'etc', 'systemd', 'system', 'ttyd.service'));
  else if (etcUnit) writeFileSync(join(root, 'etc', 'systemd', 'system', 'ttyd.service'), etcUnit);
  if (marker !== null) { mkdirSync(join(home, '.config', 'termtether'), { recursive: true }); writeFileSync(join(home, '.config', 'termtether', 'ttyd-pkg.state'), marker); }
  writeFileSync(join(dir, 'state'), Object.entries(state).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  writeFileSync(join(dir, 'calls'), '');
  const env = { ...process.env, STUB_DIR: dir, TT_SYSTEMCTL: join(dir, 'systemctl'), TT_TTYD_SYSROOT: root, HOME: home, PATH: `${bin}:${process.env.PATH}` };
  const sh = (script, extra = {}) => spawnSync('bash', ['-c', `set -uo pipefail\n${LIB}\n${script}`], {
    encoding: 'utf8', env: { ...env, ...extra }, timeout: 30_000,
  });
  const calls = () => readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter((l) => l && !/ show /.test(l));
  const stateOf = () => Object.fromEntries(readFileSync(join(dir, 'state'), 'utf8').trim().split('\n').map((l) => l.split('=')));
  const markerPath = join(home, '.config', 'termtether', 'ttyd-pkg.state');
  const markerOf = () => (existsSync(markerPath) ? readFileSync(markerPath, 'utf8') : null);
  const install = (before, extra = {}, ...sudo) => sh(`tt_ttyd_pkg_unit_install ${before} "${join(dir, 'sudo')}" ${sudo.join(' ')}`, extra);
  return { dir, root, home, sh, calls, stateOf, markerOf, markerPath, install, sudo: join(dir, 'sudo'), done: () => rmSync(dir, { recursive: true, force: true }) };
}
const OURS_MARK = 'package_installed_by=termtether\n';
const FIX = /sudo systemctl disable --now ttyd\.service && sudo systemctl mask ttyd\.service/;
function armOurs(f) {
  const r = f.sh('rm -f "$STUB_DIR/pkg"; tt_ttyd_pkg_pending no; : > "$STUB_DIR/pkg"');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(f.markerOf() || '', /package_pending_by=termtether/);
}


test('claim: the distro ttyd.service is masked when termtether installed the package, and left alone when the owner did — installed by this run, untouched: disabled --now AND masked, and both facts recorded', () => {
  const f = fixture(PACKAGED);
  try {
    assert.equal(f.sh('tt_ttyd_pkg_unit_state').stdout.trim(), 'on');
    armOurs(f);
    const r = f.install('no');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const sc = f.dir + '/systemctl';
    assert.deepEqual(f.calls(), [
      'sudo true',
      `sudo ${sc} disable --now ttyd.service`, `systemctl disable --now ttyd.service`,
      `sudo ${sc} mask --now ttyd.service`, `systemctl mask --now ttyd.service`,
    ]);
    assert.equal(f.stateOf().LoadState, 'masked', 'mask, not only disable: a package upgrade re-enables a disabled unit');
    assert.equal(f.stateOf().ActiveState, 'inactive');
    assert.equal(f.markerOf(), 'package_installed_by=termtether\nunit_masked_by=termtether\n');
    assert.match(r.stdout, /STEP: The system ttyd package's own service \(ttyd\.service\) — separate from termtether's terminal/);
    assert.match(r.stdout, /OK: turned off ttyd\.service: termtether's installer installed the ttyd package, and the package started its own service, a root login prompt on localhost:7681/);
    assert.match(r.stdout, /To undo: sudo systemctl unmask ttyd\.service/);
    assert.doesNotMatch(r.stdout, /fetch/i, 'nothing in it reads as a consequence of fetching termtether\'s ttyd');
  } finally { f.done(); }
});

test('idempotent: a re-run of setup.sh runs nothing — no sudo, so never a prompt — and says nothing', () => {
  const f = fixture(PACKAGED);
  try {
    armOurs(f);
    f.install('no');
    const before = f.calls().length;
    const r = f.install('yes');
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    assert.equal(f.calls().length, before);
    assert.equal(f.sh('tt_ttyd_pkg_unit_state').stdout.trim(), 'masked');
  } finally { f.done(); }
});

test('a later setup.sh run still treats a package an EARLIER termtether run installed (recorded) as termtether\'s', () => {
  const f = fixture(PACKAGED, { marker: OURS_MARK });
  try {
    assert.equal(f.install('yes').status, 0);
    assert.equal(f.stateOf().LoadState, 'masked');
    assert.match(f.markerOf(), /unit_masked_by=termtether/);
  } finally { f.done(); }
});

test('termtether\'s package, but the owner has since changed /etc/default/ttyd: left alone, with the risk and the command', () => {
  const f = fixture(PACKAGED, { marker: OURS_MARK, etcDefault: 'TTYD_OPTIONS="-p 7681 -c u:p bash"\n' });
  try {
    const r = f.install('yes');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(f.calls(), []);
    assert.equal(f.stateOf().LoadState, 'loaded');
    assert.match(r.stdout, /WARN: ttyd\.service is active and has your configuration \(\/etc\/default\/ttyd changed from the package's copy\): a root-run ttyd that listens on TCP/);
    assert.match(r.stdout, /termtether leaves it alone/);
    assert.match(r.stdout, FIX);
    assert.doesNotMatch(f.markerOf(), /unit_masked_by/);
  } finally { f.done(); }
});

test('termtether\'s package with a drop-in under /etc/systemd/system/ttyd.service.d: left alone', () => {
  const f = fixture(PACKAGED, { marker: OURS_MARK, dropIn: 'proxy.conf' });
  try {
    const r = f.install('yes');
    assert.equal(r.status, 0);
    assert.deepEqual(f.calls(), []);
    assert.match(r.stdout, /has your configuration \(drop-in \/etc\/systemd\/system\/ttyd\.service\.d\/proxy\.conf\)/);
  } finally { f.done(); }
});

test('setup.sh reached from an update (TT_UPDATE) or the unattended auto-update (TT_AUTO_UPDATE): no system-service change, even for termtether\'s own package — the state and the command are printed', () => {
  for (const [flag, before, extra, pending] of [
    ['TT_UPDATE', 'no', {}, true],
    ['TT_UPDATE', 'yes', { TERMTETHER_YES: '1' }, false],
    ['TT_AUTO_UPDATE', 'no', { TERMTETHER_YES: '1' }, true],
  ]) {
    const f = fixture(PACKAGED, before === 'yes' ? { marker: OURS_MARK } : {});
    try {
      if (pending) armOurs(f);
      const r = f.install(before, { [flag]: '1', ...extra });
      assert.equal(r.status, 0, flag + r.stdout + r.stderr);
      assert.deepEqual(f.calls(), [], `${flag}: no sudo, no systemctl`);
      assert.equal(f.stateOf().LoadState, 'loaded');
      assert.match(r.stdout, /An update changes no system service, so it is left on/, flag);
      assert.match(r.stdout, FIX, flag);
      assert.equal(f.markerOf(), OURS_MARK, 'recorded, not masked, so the next install knows');
    } finally { f.done(); }
  }
});

test('a `update` without TERMTETHER_YES after a cut-off install records the package and leaves it on; a later TERMTETHER_YES update still leaves it on; only a plain install masks it', () => {
  const f = fixture(PACKAGED, { pkg: false });
  try {
    f.sh('tt_ttyd_pkg_pending no');
    writeFileSync(join(f.dir, 'pkg'), '');
    const u1 = f.install('no', { TT_UPDATE: '1' });
    assert.equal(u1.status, 0, u1.stdout + u1.stderr);
    assert.deepEqual(f.calls(), []);
    assert.equal(f.stateOf().LoadState, 'loaded');
    assert.equal(f.markerOf(), OURS_MARK, 'settled, pending cleared, unit left on');
    assert.match(u1.stdout, /An update changes no system service, so it is left on/);
    const u2 = f.install('yes', { TT_UPDATE: '1', TERMTETHER_YES: '1' });
    assert.equal(u2.status, 0, u2.stdout + u2.stderr);
    assert.deepEqual(f.calls(), [], 'probe is yes now: TERMTETHER_YES does not mask');
    assert.equal(f.stateOf().LoadState, 'loaded');
    assert.match(u2.stdout, /An update changes no system service, so it is left on/);
    const inst = f.install('yes');
    assert.equal(inst.status, 0, inst.stdout + inst.stderr);
    assert.equal(f.stateOf().LoadState, 'masked', 'only a plain install masks it');
  } finally { f.done(); }
});

test('a manual `TERMTETHER_YES=1 <cli> update` whose own package step installed the package masks the listener that install started, like an install', () => {
  const f = fixture(PACKAGED);
  try {
    armOurs(f);
    const r = f.install('no', { TT_UPDATE: '1', TERMTETHER_YES: '1' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(f.stateOf().LoadState, 'masked');
    assert.equal(f.markerOf(), OURS_MARK + 'unit_masked_by=termtether\n');
  } finally { f.done(); }
});

test('termtether\'s package and sudo refused: left on, non-zero, the exact fix printed, and no "masked" recorded', () => {
  const f = fixture(PACKAGED);
  try {
    armOurs(f);
    const r = f.install('no', { SUDO_DENY: '1' }, '-n');
    assert.equal(r.status, 1);
    assert.deepEqual(f.calls(), ['sudo -n true'], 'asked once, and nothing tried after a refusal');
    assert.equal(f.stateOf().LoadState, 'loaded');
    assert.match(r.stdout, /WARN: could not turn off ttyd\.service, which the ttyd package termtether installed started/);
    assert.match(r.stdout, /HINT: Fix: sudo systemctl disable --now ttyd\.service && sudo systemctl mask ttyd\.service/);
    assert.equal(f.markerOf(), OURS_MARK);
  } finally { f.done(); }
});

test('termtether\'s package, enabled but not running, is still turned off — it would start at the next boot', () => {
  const f = fixture({ ...PACKAGED, ActiveState: 'inactive' });
  try {
    armOurs(f);
    assert.equal(f.install('no').status, 0);
    assert.equal(f.stateOf().LoadState, 'masked');
  } finally { f.done(); }
});

test('termtether\'s package, masked by hand but still running: mask --now stops it', () => {
  const f = fixture({ LoadState: 'masked', ActiveState: 'active', UnitFileState: 'masked', FragmentPath: '' }, { marker: OURS_MARK });
  try {
    assert.equal(f.sh('tt_ttyd_pkg_unit_state').stdout.trim(), 'on');
    const r = f.install('yes');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(f.calls().includes(`sudo ${f.dir}/systemctl mask --now ttyd.service`));
    assert.equal(f.stateOf().ActiveState, 'inactive');
  } finally { f.done(); }
});


test('the package was there before termtether and the service is active/enabled: no call at all, a warning naming the TCP risk and the command, nothing recorded', () => {
  for (const state of [PACKAGED, { ...PACKAGED, ActiveState: 'inactive' }, { ...PACKAGED, UnitFileState: 'disabled' }]) {
    const f = fixture(state);
    try {
      const r = f.install('yes');
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual(f.calls(), [], JSON.stringify(state));
      assert.equal(f.stateOf().LoadState, 'loaded');
      assert.match(r.stdout, /WARN: ttyd\.service is (active|enabled): a root-run ttyd that listens on TCP \(the package default is a login prompt on localhost:7681\)/);
      assert.match(r.stdout, /The ttyd package was already installed when this install began, and termtether has no record of installing it, so termtether leaves its service alone/);
      assert.match(r.stdout, FIX);
      assert.equal(f.markerOf(), null, 'not termtether\'s package, so nothing recorded');
    } finally { f.done(); }
  }
});

test('the package was there before termtether, unused (installed, neither running nor enabled): nothing run, nothing said', () => {
  const f = fixture(UNUSED);
  try {
    const r = f.install('yes');
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    assert.deepEqual(f.calls(), []);
    assert.equal(f.markerOf(), null);
  } finally { f.done(); }
});

test('pre-existing with /etc/default/ttyd changed, or with a drop-in, or masked by hand and still running: no call', () => {
  for (const [why, state, opts] of [
    ['/etc/default changed', PACKAGED, { etcDefault: 'TTYD_OPTIONS="-p 8080 login"\n' }],
    ['/etc/default removed', PACKAGED, { etcDefault: null }],
    ['drop-in', PACKAGED, { dropIn: 'override.conf' }],
    ['masked, running', { LoadState: 'masked', ActiveState: 'active', UnitFileState: 'masked', FragmentPath: '' }, {}],
  ]) {
    const f = fixture(state, opts);
    try {
      const r = f.install('yes');
      assert.equal(r.status, 0, why);
      assert.deepEqual(f.calls(), [], why);
      assert.match(r.stdout, FIX, why);
    } finally { f.done(); }
  }
});

test('no unit, no systemd, or an admin\'s own unit under /etc: nothing is run', () => {
  for (const [why, state, extra] of [
    ['not installed', { LoadState: 'not-found', ActiveState: 'inactive', UnitFileState: '', FragmentPath: '' }, {}],
    ['no systemd', PACKAGED, { STUB_SHOW_FAIL: '1' }],
    ['admin-written', { ...PACKAGED, FragmentPath: '/etc/systemd/system/ttyd.service' }, {}],
  ]) {
    const f = fixture(state);
    try {
      assert.equal(f.sh('tt_ttyd_pkg_unit_state', extra).stdout.trim(), 'none', why);
      const r = f.install('no', extra);
      assert.equal(r.status, 0, why);
      assert.equal(r.stdout, '', why);
      assert.deepEqual(f.calls(), [], why);
    } finally { f.done(); }
  }
});

test('a box the older, unconditional mask reached (masked, no record, owner drop-in): left exactly as it is, silently', () => {
  const f = fixture({ LoadState: 'masked', ActiveState: 'inactive', UnitFileState: 'masked', FragmentPath: '' }, { etcUnit: 'mask', dropIn: 'proxy.conf' });
  try {
    for (const before of ['yes', 'no']) {
      const r = f.install(before);
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '', 'no guidance, no nagging');
    }
    assert.deepEqual(f.calls(), [], 'and no unmask');
    assert.equal(f.stateOf().LoadState, 'masked');
  } finally { f.done(); }
});

test('an install that stops after its package step (no at the fetch prompt, Ctrl-C, a failed fetch): the package is already recorded as termtether\'s, so the next run masks it', () => {
  const f = fixture(PACKAGED, { pkg: false });
  try {
    f.sh('tt_ttyd_pkg_pending no');
    writeFileSync(join(f.dir, 'pkg'), '');
    f.sh('tt_ttyd_pkg_settle no');
    assert.equal(f.markerOf(), OURS_MARK);
    const r = f.install('yes');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(f.stateOf().LoadState, 'masked');
    assert.equal(f.markerOf(), OURS_MARK + 'unit_masked_by=termtether\n');
  } finally { f.done(); }
});

test('setup.sh\'s early EXIT trap settles the record: a run killed between the package step and the ttyd.service step still leaves it', () => {
  const trapFn = SETUP.match(/^tt_setup_early_exit\(\) \{.*\}$/m);
  assert.ok(trapFn, 'setup.sh defines tt_setup_early_exit');
  assert.match(SETUP, /^trap 'tt_setup_early_exit \$\?' EXIT$/m);
  const f = fixture(PACKAGED, { pkg: false });
  try {
    const r = f.sh(`tt_ui_on_exit() { echo "EXIT $1"; }\n${trapFn[0]}\ntrap 'tt_setup_early_exit $?' EXIT\nTTYD_PKG_BEFORE=no\ntt_ttyd_pkg_pending no\ntouch "$STUB_DIR/pkg"\nexit 7`);
    assert.equal(r.status, 7, 'the exit status is kept');
    assert.match(r.stdout, /EXIT 7/);
    assert.equal(f.markerOf(), OURS_MARK);
  } finally { f.done(); }
});

test('settle never claims a package that was here before the run, nor one that never arrived — so a declined or failed run leaves nothing stale', () => {
  const f = fixture(PACKAGED, { pkg: false });
  try {
    f.sh('tt_ttyd_pkg_settle no');
    assert.equal(f.markerOf(), null, 'nothing installed: nothing recorded');
    writeFileSync(join(f.dir, 'pkg'), '');
    f.sh('tt_ttyd_pkg_settle no');
    assert.equal(f.markerOf(), null, 'no package_pending_by: not claimed');
    const r = f.install('no');
    assert.deepEqual(f.calls(), [], 'declined run does not mask a ttyd that arrived on its own');
    assert.match(r.stdout, /already installed when this install began/);
    assert.equal(f.markerOf(), null);
    const r2 = f.install('yes');
    assert.equal(r2.status, 0);
    assert.deepEqual(f.calls(), [], 'the owner\'s package is not masked');
    assert.equal(f.markerOf(), null);
    f.sh('tt_ttyd_pkg_settle yes');
    assert.equal(f.markerOf(), null);
  } finally { f.done(); }
});

test('termtether masked it once, the owner unmasked it and turned it on: a later install leaves it alone', () => {
  const f = fixture(PACKAGED, { marker: OURS_MARK + 'unit_masked_by=termtether\n' });
  try {
    const r = f.install('yes');
    assert.equal(r.status, 0);
    assert.deepEqual(f.calls(), []);
    assert.match(r.stdout, /termtether masked it once, and it has since been unmasked, so termtether leaves it alone/);
    assert.match(r.stdout, FIX);
  } finally { f.done(); }
});

test('a leftover "masked once" record from an earlier, since-removed package does not stop this run masking the package IT just installed', () => {
  const f = fixture(PACKAGED, { marker: OURS_MARK + 'unit_masked_by=termtether\n' });
  try {
    const r = f.install('no');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(f.stateOf().LoadState, 'masked');
    assert.doesNotMatch(r.stdout, /has since been unmasked/);
    assert.match(r.stdout, /OK: turned off ttyd\.service/);
    assert.equal(f.markerOf(), OURS_MARK + 'unit_masked_by=termtether\n');
  } finally { f.done(); }
});

test('settle runs once per run: the EXIT trap after a mask in the same run keeps the "masked" record', () => {
  const f = fixture(PACKAGED, { pkg: false });
  try {
    const trapFn = SETUP.match(/^tt_setup_early_exit\(\) \{.*\}$/m)[0];
    const r = f.sh(`tt_ui_on_exit() { :; }\n${trapFn}\ntrap 'tt_setup_early_exit $?' EXIT\nTTYD_PKG_BEFORE=no\ntt_ttyd_pkg_pending no\ntouch "$STUB_DIR/pkg"\ntt_ttyd_pkg_settle no\ntt_ttyd_pkg_unit_install no "${f.sudo}"`);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(f.stateOf().LoadState, 'masked');
    assert.equal(f.markerOf(), OURS_MARK + 'unit_masked_by=termtether\n');
  } finally { f.done(); }
});

test('termtether\'s mask still in force after the owner removed and reinstalled-by-termtether the package: the record is kept, so the owner\'s later unmask + enable is left alone', () => {
  const f = fixture({ LoadState: 'masked', ActiveState: 'inactive', UnitFileState: 'masked', FragmentPath: '' }, { pkg: false, marker: OURS_MARK + 'unit_masked_by=termtether\n' });
  try {
    writeFileSync(join(f.dir, 'pkg'), '');
    assert.equal(f.install('no').status, 0);
    assert.equal(f.markerOf(), OURS_MARK + 'unit_masked_by=termtether\n', 'the mask that still holds the unit is still termtether\'s');
    writeFileSync(join(f.dir, 'state'), Object.entries(PACKAGED).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
    const r = f.install('yes');
    assert.equal(r.status, 0);
    assert.deepEqual(f.calls(), []);
    assert.match(r.stdout, /has since been unmasked, so termtether leaves it alone/);
  } finally { f.done(); }
});

test('a stale "masked once" record beside a package this run installed is dropped at settle: if this run\'s mask fails, the NEXT run still masks termtether\'s listener', () => {
  const f = fixture(PACKAGED, { marker: OURS_MARK + 'unit_masked_by=termtether\n' });
  try {
    armOurs(f);
    const r1 = f.install('no', { SUDO_DENY: '1' }, '-n');
    assert.equal(r1.status, 1);
    assert.equal(f.markerOf(), OURS_MARK, 'the old mask record described another install of the package');
    const r2 = f.install('yes');
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.equal(f.stateOf().LoadState, 'masked', 'not mistaken for the owner\'s unmask');
  } finally { f.done(); }
});

test('an ssh drop / Ctrl-C while apt is still running (apt outlives setup.sh and installs ttyd): the pending record makes the next run treat it as termtether\'s', () => {
  const f = fixture(PACKAGED, { pkg: false });
  try {
    assert.equal(f.sh('tt_ttyd_pkg_before').stdout.trim(), 'no');
    f.sh('tt_ttyd_pkg_pending no');
    assert.equal(f.markerOf(), 'package_pending_by=termtether\n');
    f.sh('tt_ttyd_pkg_settle no');
    assert.equal(f.markerOf(), 'package_pending_by=termtether\n', 'absent at exit: kept, apt may still be running');
    writeFileSync(join(f.dir, 'pkg'), '');
    assert.equal(f.sh('tt_ttyd_pkg_before').stdout.trim(), 'no');
    const r = f.install('no');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(f.stateOf().LoadState, 'masked');
    assert.equal(f.markerOf(), OURS_MARK + 'unit_masked_by=termtether\n');
  } finally { f.done(); }
});

test('a pending record whose package step never installed ttyd is dropped by the next probe — an owner\'s later manual install stays theirs', () => {
  const f = fixture(PACKAGED, { pkg: false });
  try {
    f.sh('tt_ttyd_pkg_pending no');
    assert.equal(f.sh('tt_ttyd_pkg_before').stdout.trim(), 'no');
    assert.equal(f.markerOf(), null, 'absent at the next probe: dropped');
    writeFileSync(join(f.dir, 'pkg'), '');
    assert.equal(f.sh('tt_ttyd_pkg_before').stdout.trim(), 'yes');
    assert.equal(f.install('yes').status, 0);
    assert.deepEqual(f.calls(), []);
    f.sh('tt_ttyd_pkg_pending yes'); f.sh('tt_ttyd_pkg_pending no');
    assert.equal(f.markerOf(), null);
  } finally { f.done(); }
});

test('a package step that FAILED and ended (apt-get update failing, a refused sudo, a timeout) leaves no pending line: an owner\'s later manual install stays theirs', () => {
  const f = fixture(PACKAGED, { pkg: false });
  try {
    const trapFn = SETUP.match(/^tt_setup_early_exit\(\) \{.*\}$/m)[0];
    const r = f.sh(`tt_ui_on_exit() { :; }\n${trapFn}\ntrap 'tt_setup_early_exit $?' EXIT\nTTYD_PKG_BEFORE=no\ntt_ttyd_pkg_pending no\n[ -s "$HOME/.config/termtether/ttyd-pkg.state" ] || echo NO-PENDING\nTT_PKG_CPID=""\nexit 1`);
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.stdout, /NO-PENDING/);
    assert.equal(f.markerOf(), null, 'dropped at exit: nothing is still running');
    writeFileSync(join(f.dir, 'pkg'), '');
    assert.equal(f.sh('tt_ttyd_pkg_before').stdout.trim(), 'yes');
    assert.equal(f.install('yes').status, 0);
    assert.deepEqual(f.calls(), []);
  } finally { f.done(); }
});

test('the EXIT trap keeps the pending line while the package manager it started is still running (it may yet install ttyd)', () => {
  const f = fixture(PACKAGED, { pkg: false });
  try {
    const trapFn = SETUP.match(/^tt_setup_early_exit\(\) \{.*\}$/m)[0];
    const r = f.sh(`tt_ui_on_exit() { :; }\n${trapFn}\ntrap 'tt_setup_early_exit $?' EXIT\nTTYD_PKG_BEFORE=no\ntt_ttyd_pkg_pending no\nsleep 30 >/dev/null 2>&1 & TT_PKG_CPID=$!\necho "CPID $TT_PKG_CPID"\nexit 129`);
    assert.equal(r.status, 129);
    const cpid = Number((r.stdout.match(/CPID (\d+)/) || [])[1]);
    try { process.kill(cpid); } catch { /* empty */ }
    assert.equal(f.markerOf(), `package_pending_by=termtether\npackage_pending_pid=${cpid}\n`);
  } finally { f.done(); }
});

test('tt_pkg_run publishes the running package manager\'s pid for the trap, and clears it once it has ended', () => {
  const PKGRUN = readFileSync(join(HERE, 'pkg-run.sh'), 'utf8');
  assert.match(PKGRUN, /cpid=\$!\n(?: {2}#[^\n]*\n)* {2}TT_PKG_CPID="\$cpid"/);
  assert.match(PKGRUN, /wait "\$cpid" \|\| rc=\$\?\n(?: {2}#[^\n]*\n)* {2}TT_PKG_CPID=""/);
});

test('an earlier run cut off mid-install, and a re-run that stops while THAT apt is still going: the pending line survives, so termtether\'s listener is still masked later', () => {
  const f = fixture(PACKAGED, { pkg: false });
  let cpid = 0;
  try {
    const trapFn = SETUP.match(/^tt_setup_early_exit\(\) \{.*\}$/m)[0];
    const started = f.sh(`cat > "$STUB_DIR/sleepcmd" << 'EOF'
#!/bin/sh
sleep 30
EOF
chmod +x "$STUB_DIR/sleepcmd"
tt_ui_on_exit() { :; }
${trapFn}
trap 'tt_setup_early_exit $?' EXIT
TTYD_PKG_BEFORE=no
tt_ttyd_pkg_pending no
"$STUB_DIR/sleepcmd" apt-get install ttyd >/dev/null 2>&1 &
TT_PKG_CPID=$!
echo "CPID $TT_PKG_CPID"
exit 129`);
    assert.equal(started.status, 129, started.stdout + started.stderr);
    cpid = Number((started.stdout.match(/CPID (\d+)/) || [])[1]);
    assert.equal(f.markerOf(), `package_pending_by=termtether\npackage_pending_pid=${cpid}\n`);
    const busy = 'tt_pkg_lock_holders() { echo "999 unattended-upgr"; }\n';
    assert.equal(f.sh(`${busy}tt_ttyd_pkg_before`).stdout.trim(), 'no');
    assert.equal(f.markerOf(), `package_pending_by=termtether\npackage_pending_pid=${cpid}\n`, 'kept: that pid is still alive');
    assert.equal(f.sh(`${busy}TTYD_PKG_CARRIED=1\ntt_ttyd_pkg_unit_install no`).status, 0);
    assert.equal(f.markerOf(), `package_pending_by=termtether\npackage_pending_pid=${cpid}\n`, 'and the step keeps it too while it runs');
    const t = f.sh(`${busy}tt_ui_on_exit() { :; }\n${trapFn}\ntrap 'tt_setup_early_exit $?' EXIT\nTTYD_PKG_BEFORE=no\nTTYD_PKG_CARRIED=1\nTT_PKG_CPID=""\nexit 1`);
    assert.equal(t.status, 1);
    assert.equal(f.markerOf(), `package_pending_by=termtether\npackage_pending_pid=${cpid}\n`, 'the re-run\'s exit keeps it while that pid runs');
    writeFileSync(join(f.dir, 'pkg'), '');
    assert.equal(f.sh('tt_ttyd_pkg_before').stdout.trim(), 'no');
    const r = f.install('no');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(f.stateOf().LoadState, 'masked');
  } finally {
    try { if (cpid) process.kill(cpid); } catch { /* empty */ }
    f.done();
  }
});

test('Ctrl-C during apt-get update drops the pending line while update is still running: a later hand install stays the owner\'s', () => {
  const f = fixture(PACKAGED, { pkg: false });
  let cpid = 0;
  try {
    const trapFn = SETUP.match(/^tt_setup_early_exit\(\) \{.*\}$/m)[0];
    const r = f.sh(`cat > "$STUB_DIR/sleepcmd" << 'EOF'
#!/bin/sh
sleep 30
EOF
chmod +x "$STUB_DIR/sleepcmd"
tt_ui_on_exit() { :; }
${trapFn}
trap 'tt_setup_early_exit $?' EXIT
TTYD_PKG_BEFORE=no
tt_ttyd_pkg_pending no
"$STUB_DIR/sleepcmd" apt-get -q -y update >/dev/null 2>&1 &
TT_PKG_CPID=$!
echo "CPID $TT_PKG_CPID"
exit 130`);
    assert.equal(r.status, 130, r.stdout + r.stderr);
    cpid = Number((r.stdout.match(/CPID (\d+)/) || [])[1]);
    assert.ok(cpid > 0);
    assert.equal(f.markerOf(), null, 'update cannot install ttyd, so the line does not outlive the run');
    writeFileSync(join(f.dir, 'pkg'), '');
    assert.equal(f.sh('tt_ttyd_pkg_before').stdout.trim(), 'yes');
    assert.equal(f.install('yes').status, 0);
    assert.deepEqual(f.calls(), []);
  } finally {
    try { if (cpid) process.kill(cpid); } catch { /* empty */ }
    f.done();
  }
});

test('an orphaned apt that has died does not keep a pending line just because another package manager holds the lock', () => {
  const f = fixture(PACKAGED, { pkg: false });
  let cpid = 0;
  try {
    const trapFn = SETUP.match(/^tt_setup_early_exit\(\) \{.*\}$/m)[0];
    const started = f.sh(`cat > "$STUB_DIR/sleepcmd" << 'EOF'
#!/bin/sh
sleep 30
EOF
chmod +x "$STUB_DIR/sleepcmd"
tt_ui_on_exit() { :; }
${trapFn}
trap 'tt_setup_early_exit $?' EXIT
TTYD_PKG_BEFORE=no
tt_ttyd_pkg_pending no
"$STUB_DIR/sleepcmd" apt-get install ttyd >/dev/null 2>&1 &
TT_PKG_CPID=$!
echo "CPID $TT_PKG_CPID"
exit 129`);
    cpid = Number((started.stdout.match(/CPID (\d+)/) || [])[1]);
    assert.match(f.markerOf() || '', /package_pending_by=termtether/);
    process.kill(cpid);
    cpid = 0;
    const busy = 'tt_pkg_lock_holders() { echo "999 unattended-upgr"; }\n';
    const dropped = f.sh(`${busy}for i in 1 2 3 4 5 6 7 8 9 10; do tt_ttyd_pkg_before >/dev/null; [ -e "$HOME/.config/termtether/ttyd-pkg.state" ] || { echo DROPPED; exit 0; }; sleep 0.05; done; echo STILL; exit 1`);
    assert.match(dropped.stdout, /DROPPED/, dropped.stdout + dropped.stderr);
    writeFileSync(join(f.dir, 'pkg'), '');
    assert.equal(f.sh('tt_ttyd_pkg_before').stdout.trim(), 'yes');
    assert.equal(f.install('yes').status, 0);
    assert.deepEqual(f.calls(), [], 'the hand install inside the old window is not masked');
  } finally {
    try { if (cpid) process.kill(cpid); } catch { /* empty */ }
    f.done();
  }
});

test('apt-get update is not an install; apt-get install is', () => {
  const f = fixture(PACKAGED, { pkg: false });
  try {
    const say = (cmd, want) => {
      const r = f.sh(`tt_ttyd_pkg_cmdline_installs ${JSON.stringify(cmd)}; echo $?`);
      assert.equal(r.stdout.trim().split('\n').pop(), want, cmd);
    };
    say('sudo DEBIAN_FRONTEND=noninteractive apt-get -q -y -o DPkg::Lock::Timeout=600 update', '1');
    say('sudo apt-get -q -y install curl ca-certificates ttyd', '0');
    say('sudo dnf install -y ttyd', '0');
    say('sudo pacman -S --noconfirm --needed ttyd', '0');
  } finally { f.done(); }
});

test('this run\'s OWN pending line is not kept for an unrelated busy package manager (Ctrl-C during the lock wait for unattended-upgrades): the owner\'s later manual install stays theirs', () => {
  const f = fixture(PACKAGED, { pkg: false });
  try {
    const trapFn = SETUP.match(/^tt_setup_early_exit\(\) \{.*\}$/m)[0];
    const busy = 'tt_pkg_lock_holders() { echo "777 unattended-upgr"; }\n';
    const r = f.sh(`${busy}tt_ui_on_exit() { :; }\n${trapFn}\ntrap 'tt_setup_early_exit $?' EXIT\nTTYD_PKG_BEFORE=no\nTTYD_PKG_CARRIED=""\ntt_ttyd_pkg_pending no\nTT_PKG_CPID=""\nexit 130`);
    assert.equal(r.status, 130);
    assert.equal(f.markerOf(), null, 'dropped: an unrelated holder is no reason to keep this run\'s own line');
    f.sh('tt_ttyd_pkg_pending no');
    f.sh(`${busy}TTYD_PKG_CARRIED=""\ntt_ttyd_pkg_unit_install no`);
    assert.equal(f.markerOf(), null);
    writeFileSync(join(f.dir, 'pkg'), '');
    assert.equal(f.sh('tt_ttyd_pkg_before').stdout.trim(), 'yes');
    assert.equal(f.install('yes').status, 0);
    assert.deepEqual(f.calls(), []);
  } finally { f.done(); }
});

test('setup.sh marks a pending line that survived the probe as carried in, and hands that to the EXIT trap', () => {
  assert.match(SETUP, /\nTTYD_PKG_BEFORE="\$\(tt_ttyd_pkg_before\)"\n(?:#[^\n]*\n)*TTYD_PKG_CARRIED=""; if tt_ttyd_pkg_mark_has package_pending_by; then TTYD_PKG_CARRIED=1; fi\n/);
  assert.match(SETUP, /tt_ttyd_pkg_exit "\$\{TTYD_PKG_BEFORE:-yes\}" "\$\{TTYD_PKG_CARRIED:-\}"/);
});

test('dpkg states between unpack and installed count as present (a postinst may already have started the service)', () => {
  const f = fixture(PACKAGED, { pkg: false });
  try {
    for (const [st, present] of [['install ok half-configured', 0], ['install ok unpacked', 0], ['install ok installed', 0], ['deinstall ok config-files', 1], ['unknown ok not-installed', 1]]) {
      writeFileSync(join(f.dir, 'bin', 'dpkg-query'), `#!/bin/sh\ncase "$*" in *Status*) printf '${st}' ;; esac\n`, { mode: 0o755 });
      assert.equal(f.sh('tt_ttyd_pkg_present').status, present, st);
    }
  } finally { f.done(); }
});

test('an unreadable /etc/default/ttyd is not counted as the owner\'s configuration', { skip: process.getuid && process.getuid() === 0 && 'root reads anything' }, () => {
  const f = fixture(PACKAGED, { marker: OURS_MARK });
  try {
    chmodSync(join(f.root, 'etc', 'default', 'ttyd'), 0o000);
    assert.equal(f.sh('tt_ttyd_pkg_owner_config').status, 1);
    f.install('yes');
    assert.equal(f.stateOf().LoadState, 'masked');
  } finally { f.done(); }
});

test('the owner removed the package: termtether drops its record of it', () => {
  const f = fixture({ LoadState: 'not-found', ActiveState: 'inactive', UnitFileState: '', FragmentPath: '' }, { pkg: false, marker: OURS_MARK });
  try {
    assert.equal(f.install('no').status, 0);
    assert.equal(f.markerOf(), null);
  } finally { f.done(); }
});

test('tt_ttyd_pkg_present asks the package database, not PATH: a ttyd binary alone is not the package', () => {
  const f = fixture(PACKAGED, { pkg: false });
  try {
    assert.equal(f.sh('tt_ttyd_pkg_present').status, 1);
    writeFileSync(join(f.dir, 'pkg'), '');
    assert.equal(f.sh('tt_ttyd_pkg_present').status, 0);
  } finally { f.done(); }
});

test('the owner-configuration signs: drop-ins under /etc and /run, an /etc unit file (not a mask link), /etc/default/ttyd changed or removed', () => {
  const f = fixture(PACKAGED);
  try {
    assert.equal(f.sh('tt_ttyd_pkg_owner_config').status, 1, 'a fresh package: none');
    symlinkSync('/dev/null', join(f.root, 'etc', 'systemd', 'system', 'ttyd.service'));
    assert.equal(f.sh('tt_ttyd_pkg_owner_config').status, 1, 'a mask link is not the owner\'s unit');
    mkdirSync(join(f.root, 'run', 'systemd', 'system', 'ttyd.service.d'), { recursive: true });
    writeFileSync(join(f.root, 'run', 'systemd', 'system', 'ttyd.service.d', 'x.conf'), '');
    writeFileSync(join(f.root, 'etc', 'default', 'ttyd'), 'TTYD_OPTIONS="bash"\n');
    const r = f.sh('tt_ttyd_pkg_owner_config');
    assert.equal(r.status, 0);
    assert.deepEqual(r.stdout.trim().split('\n'), ['drop-in /run/systemd/system/ttyd.service.d/x.conf', '/etc/default/ttyd changed from the package\'s copy']);
    assert.deepEqual(ttydOwnerConfig({ dropIns: ['/run/systemd/system/ttyd.service.d/x.conf'], etcUnitLink: '/dev/null', conffileMd5: PKG_DEFAULT_MD5, defaultMd5: createHash('md5').update('TTYD_OPTIONS="bash"\n').digest('hex') }), r.stdout.trim().split('\n'));
    mkdirSync(join(f.root, 'etc', 'systemd', 'system', 'ttyd.service.d'), { recursive: true });
    symlinkSync('/no/such/ttyd-drop-in.conf', join(f.root, 'etc', 'systemd', 'system', 'ttyd.service.d', 'broken.conf'));
    mkdirSync(join(f.root, 'run', 'systemd', 'system.control', 'ttyd.service.d'), { recursive: true });
    writeFileSync(join(f.root, 'run', 'systemd', 'system.control', 'ttyd.service.d', 'cpu.conf'), '[Service]\nCPUQuota=20%\n');
    const r2 = f.sh('tt_ttyd_pkg_owner_config');
    assert.equal(r2.status, 0);
    const lines = r2.stdout.trim().split('\n');
    assert.deepEqual(lines, [
      'drop-in /etc/systemd/system/ttyd.service.d/broken.conf',
      'drop-in /run/systemd/system/ttyd.service.d/x.conf',
      'drop-in /run/systemd/system.control/ttyd.service.d/cpu.conf',
      '/etc/default/ttyd changed from the package\'s copy',
    ]);
    assert.deepEqual(ttydOwnerConfig({
      dropIns: lines.filter((l) => l.startsWith('drop-in ')).map((l) => l.slice('drop-in '.length)),
      etcUnitLink: '/dev/null',
      conffileMd5: PKG_DEFAULT_MD5,
      defaultMd5: createHash('md5').update('TTYD_OPTIONS="bash"\n').digest('hex'),
    }), lines);
  } finally { f.done(); }
});

test('a system.control drop-in or a dangling one stops the mask: that unit is the owner\'s', () => {
  const f = fixture(PACKAGED, { marker: OURS_MARK });
  try {
    mkdirSync(join(f.root, 'etc', 'systemd', 'system.control', 'ttyd.service.d'), { recursive: true });
    writeFileSync(join(f.root, 'etc', 'systemd', 'system.control', 'ttyd.service.d', 'override.conf'), '[Service]\n');
    const r = f.install('yes');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(f.calls(), []);
    assert.equal(f.stateOf().LoadState, 'loaded');
    assert.match(r.stdout, /drop-in \/etc\/systemd\/system\.control\/ttyd\.service\.d\/override\.conf/);
  } finally { f.done(); }
});


test('setup.sh asks whether the package was there BEFORE its package step, and acts after the ttyd tier, with plain sudo', () => {
  const pre = SETUP.indexOf('\nTTYD_PKG_BEFORE="$(tt_ttyd_pkg_before)"\n');
  assert.ok(pre > 0, 'setup.sh must record TTYD_PKG_BEFORE');
  assert.ok(pre < SETUP.indexOf('\n  pkgs_install\n'), 'before the package list can install it');
  assert.ok(pre < SETUP.indexOf('\ntt_ttyd_acquire || TTYD_ACQ_OK=""'), 'and before ttyd_pkg_install can');
  const at = SETUP.indexOf('\ntt_ttyd_pkg_unit_install "$TTYD_PKG_BEFORE" sudo || true\n');
  assert.ok(at > 0, 'setup.sh must call tt_ttyd_pkg_unit_install');
  assert.ok(at > SETUP.indexOf('\ntt_ttyd_acquire || TTYD_ACQ_OK=""'), 'after anything that can install the package');
  assert.ok(at < SETUP.indexOf('tt_linux_term_unit "$TTYD_BIN"'), 'and before the terminal unit is written');
  assert.doesNotMatch(SETUP, /tt_ttyd_pkg_unit_(quiet|off)\b/, 'the unconditional mask is gone');
  assert.match(SETUP, /say_installing\(\) \{[\s\S]*?\n {2}tt_ttyd_pkg_pending "\$\{TTYD_PKG_BEFORE:-yes\}"\n\}/, 'every package step records pending after the owner\'s yes, before the package manager runs');
  assert.match(SETUP, /\n {2}pkgs_install\n {2}tt_ttyd_pkg_settle "\$TTYD_PKG_BEFORE"/, 'settled right after the package list');
  assert.match(SETUP, /ttyd_pkg_install \|\| rc=\$\?\n {2}tt_ttyd_pkg_settle "\$TTYD_PKG_BEFORE"/, 'and right after the ttyd-only package step');
});

test('install-mobilebar.sh (every update, often unattended) makes no system-service change: no mask, disable or unmask, no sudo for it', () => {
  assert.doesNotMatch(MOBILEBAR, /^[^#\n]*tt_ttyd_pkg_unit_/m, 'no call outside a comment');
  assert.doesNotMatch(MOBILEBAR, /^[^#\n]*systemctl (?!--user)[^\n]*\b(mask|unmask|disable|enable)\b[^\n]*ttyd/m);
  const from = MOBILEBAR.indexOf('case "$TT_TTYD_UPSTREAM" in');
  const to = MOBILEBAR.indexOf('\nif tt_term_proxy_keep ', from);
  assert.ok(from >= 0 && to > from, 'could not find the step between the upstream check and tt_term_proxy_keep — update this extractor');
  const region = MOBILEBAR.slice(from, to);
  assert.match(region, /\nesac(\n|$)/, 'the region ends after the upstream check');
  for (const marker of [null, OURS_MARK]) {
    const f = fixture(PACKAGED, { marker });
    try {
      const r = f.sh(`TT_TTYD_UPSTREAM=socket:/x.sock\n${region}\necho DONE`);
      assert.match(r.stdout, /DONE/);
      assert.deepEqual(f.calls(), []);
      assert.equal(f.stateOf().LoadState, 'loaded');
    } finally { f.done(); }
  }
});

test('the package list asks ttyd_pin_sha, which knows exactly the arches install_ttyd_static can fetch', () => {
  const fn = SETUP.match(/^ttyd_pin_sha\(\) \{[\s\S]*?\n\}$/m);
  assert.ok(fn, 'could not find ttyd_pin_sha() — update this extractor');
  const r = (arch) => spawnSync('bash', ['-c', `${fn[0]}\nttyd_pin_sha ${arch} && echo PINNED || echo NONE`], { encoding: 'utf8' }).stdout.trim();
  assert.match(r('x86_64'), /^[0-9a-f]{64}\nPINNED$/);
  assert.match(r('aarch64'), /^[0-9a-f]{64}\nPINNED$/);
  assert.equal(r('riscv64'), 'NONE', 'an arch with no pin gets the distro package — and its unit masked');
  assert.equal(r('armv7l'), 'NONE');
});

test('doctor runs the distro-ttyd check on Linux, and a red result fails doctor', () => {
  const cli = readFileSync(join(HERE, 'termtether.mjs'), 'utf8');
  const at = cli.indexOf("console.log('checking for the ttyd package\\'s own listener (TCP :7681)…');");
  assert.ok(at > 0, 'doctor must announce the check');
  const block = cli.slice(at, cli.indexOf('checking linger', at));
  assert.match(block, /const r = distroTtydCheck\(\);/);
  assert.match(block, /if \(r\.degraded\) bad = true;/);
  assert.match(cli, /'-p', 'UnitFileState'/, 'doctor asks whether the unit is enabled, not only whether it is running');
  assert.match(cli, /system\.control\/ttyd\.service\.d/, 'doctor counts a system.control drop-in as the owner\'s');
  assert.ok(cli.lastIndexOf('if (!IS_MAC) {', at) > cli.lastIndexOf('if (IS_MAC)', at), 'inside the Linux-only block');
});

function doctorWith({ unit, tcp, procs, marker = null, dropIn = null, etcDefault = PKG_DEFAULT, controlDropIn = null, brokenDropIn = false }) {
  const home = mkdtempSync(join(tmpdir(), 'tt-pkgunit-doctor-'));
  const proc = join(home, '_proc');
  const root = join(home, '_root');
  const bin = join(home, '_bin');
  mkdirSync(join(proc, 'net'), { recursive: true });
  mkdirSync(join(root, 'etc', 'default'), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(proc, 'net', 'tcp'), tcp);
  writeFileSync(join(proc, 'net', 'tcp6'), '');
  for (const [pid, comm, argv] of procs) {
    mkdirSync(join(proc, String(pid)));
    writeFileSync(join(proc, String(pid), 'comm'), comm + '\n');
    writeFileSync(join(proc, String(pid), 'cmdline'), argv.join('\0') + '\0');
  }
  if (etcDefault !== null) writeFileSync(join(root, 'etc', 'default', 'ttyd'), etcDefault);
  if (dropIn) { mkdirSync(join(root, 'etc', 'systemd', 'system', 'ttyd.service.d'), { recursive: true }); writeFileSync(join(root, 'etc', 'systemd', 'system', 'ttyd.service.d', dropIn), ''); }
  if (brokenDropIn) {
    mkdirSync(join(root, 'etc', 'systemd', 'system', 'ttyd.service.d'), { recursive: true });
    symlinkSync('/no/such/ttyd-drop-in.conf', join(root, 'etc', 'systemd', 'system', 'ttyd.service.d', 'broken.conf'));
  }
  if (controlDropIn) {
    const d = join(root, 'run', 'systemd', 'system.control', 'ttyd.service.d');
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, controlDropIn), '[Service]\n');
  }
  if (marker !== null) { mkdirSync(join(home, '.config', 'termtether'), { recursive: true }); writeFileSync(join(home, '.config', 'termtether', 'ttyd-pkg.state'), marker); }
  writeFileSync(join(home, 'pkg'), '');
  writeFileSync(join(home, 'conffile-md5'), PKG_DEFAULT_MD5);
  writeFileSync(join(bin, 'dpkg-query'), DPKG_QUERY, { mode: 0o755 });
  const main = unit.length > 2 ? String(unit[2]) : (/^(active|activating|reloading|deactivating)$/.test(unit[1]) ? '5855' : '0');
  const ufs = unit.length > 3 ? String(unit[3]) : '';
  writeFileSync(join(home, 'systemctl'), `#!/bin/sh\nprintf 'LoadState=%s\\nActiveState=%s\\nUnitFileState=%s\\nMainPID=%s\\n' ${JSON.stringify(unit[0])} ${JSON.stringify(unit[1])} ${JSON.stringify(ufs)} ${JSON.stringify(main)}\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [join(HERE, 'termtether.mjs'), 'doctor'], {
    encoding: 'utf8', input: '', timeout: 60_000,
    env: {
      ...process.env, HOME: home, TERMTETHER_SRC: join(home, '_src'), RELAY_BASE_DOMAIN: 'termtether.io',
      TT_INSTALL_ROOT: join(home, '.local', 'share', 'termtether'), TT_CONFIG_DIR: join(home, '.config', 'termtether'),
      TT_RELAY_ENV: join(home, '.config', 'termtether', 'relay.env'), TT_TMUX_SOCKET: '',
      TT_PROC_ROOT: proc, TT_SYSTEMCTL: join(home, 'systemctl'), TT_TTYD_SYSROOT: root,
      STUB_DIR: home, PATH: `${bin}:${process.env.PATH}`,
    },
  });
  rmSync(home, { recursive: true, force: true });
  return (r.stdout || '') + (r.stderr || '');
}
const LISTEN_7681 = `  sl  local_address rem_address   st
   0: 0100007F:1E01 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1 0\n`;
const PKG = [5855, 'ttyd', ['/usr/bin/ttyd', '-i', 'lo', '-p', '7681', '-O', 'login']];
const OURS = [77, 'ttyd', ['/home/u/.local/bin/ttyd', '--interface', '/run/user/1000/termtether/ttyd.sock', '--writable', 'x']];
const linuxOnly = { skip: process.platform !== 'linux' && 'Linux-only check' };

test('doctor, end to end: the unit of the package termtether installed, live on :7681, is red', linuxOnly, () => {
  const out = doctorWith({ unit: ['loaded', 'active'], tcp: LISTEN_7681, procs: [PKG, OURS], marker: OURS_MARK });
  assert.match(out, /checking for the ttyd package's own listener \(TCP :7681\)/);
  assert.match(out, /✗ distro ttyd: the system ttyd\.service, from the ttyd package termtether installed, is running — a terminal login on TCP :7681/, out);
});

test('doctor, end to end: the owner\'s own ttyd.service (termtether did not install it) is stated as theirs, amber, not red', linuxOnly, () => {
  const out = doctorWith({ unit: ['loaded', 'active'], tcp: LISTEN_7681, procs: [PKG, OURS] });
  assert.match(out, /! distro ttyd: the system ttyd\.service is active on TCP :7681 \(termtether has no record of installing the ttyd package; termtether leaves it alone\)/, out);
  assert.match(out, /If you do not use it: sudo systemctl disable --now ttyd\.service && sudo systemctl mask ttyd\.service/);
  assert.doesNotMatch(out, /✗ distro ttyd/);
});

test('doctor, end to end: termtether\'s package that the owner configured (a drop-in) is theirs too', linuxOnly, () => {
  const out = doctorWith({ unit: ['loaded', 'active'], tcp: LISTEN_7681, procs: [PKG, OURS], marker: OURS_MARK, dropIn: 'proxy.conf' });
  assert.match(out, /! distro ttyd: the system ttyd\.service is active on TCP :7681 \(owner-managed — your configuration: drop-in \/etc\/systemd\/system\/ttyd\.service\.d\/proxy\.conf; termtether leaves it alone\)/, out);
});

test('doctor, end to end: the owner\'s unit does not excuse a SEPARATE ttyd on :7681 — that one is red by pid', linuxOnly, () => {
  const out = doctorWith({ unit: ['loaded', 'active', '9001'], tcp: LISTEN_7681, procs: [[9001, 'ttyd', ['/usr/bin/ttyd', '-p', '8080', 'login']], [4242, 'ttyd', ['ttyd', 'login']], OURS] });
  assert.match(out, /! distro ttyd: the system ttyd\.service is active \(termtether has no record/, out);
  assert.match(out, /✗ distro ttyd: ttyd \(pid 4242\) is listening/, out);
});

test('doctor, end to end: a hand-started ttyd on :7681 is red by pid, read from /proc', linuxOnly, () => {
  const out = doctorWith({ unit: ['not-found', 'inactive'], tcp: LISTEN_7681, procs: [[4242, 'ttyd', ['ttyd', 'login']], OURS] });
  assert.match(out, /✗ distro ttyd: ttyd \(pid 4242\) is listening/, out);
});

test('doctor, end to end: masked, and only our socket ttyd running, is green — and says who masked it when termtether did', linuxOnly, () => {
  assert.match(doctorWith({ unit: ['masked', 'inactive'], tcp: '', procs: [OURS] }), /✓ distro ttyd: nothing on TCP :7681 \(the package's ttyd\.service is masked\)/);
  assert.match(doctorWith({ unit: ['masked', 'inactive'], tcp: '', procs: [OURS], marker: OURS_MARK + 'unit_masked_by=termtether\n' }),
    /✓ distro ttyd: nothing on TCP :7681 \(ttyd\.service is masked by termtether, which installed the ttyd package\)/);
});

test('doctor, end to end: MainPID 0 does not excuse a ttyd on :7681', linuxOnly, () => {
  const out = doctorWith({ unit: ['loaded', 'active', '0'], tcp: LISTEN_7681, procs: [PKG, OURS] });
  assert.match(out, /! distro ttyd: the system ttyd\.service is active \(termtether has no record/, out);
  assert.match(out, /✗ distro ttyd: ttyd \(pid 5855\) is listening/, out);
});

test('doctor, end to end: deactivating is still the unit up — termtether\'s package is red', linuxOnly, () => {
  const out = doctorWith({ unit: ['loaded', 'deactivating', '5855'], tcp: LISTEN_7681, procs: [PKG, OURS], marker: OURS_MARK });
  assert.match(out, /✗ distro ttyd: the system ttyd\.service, from the ttyd package termtether installed, is running/, out);
});

test('doctor, end to end: enabled but not running is not green — red for ours, amber for the owner\'s, until the next boot', linuxOnly, () => {
  const ours = doctorWith({ unit: ['loaded', 'inactive', '0', 'enabled'], tcp: '', procs: [OURS], marker: OURS_MARK });
  assert.match(ours, /✗ distro ttyd: the system ttyd\.service, from the ttyd package termtether installed, is enabled but not running/, ours);
  assert.match(ours, /Fix: sudo systemctl disable --now ttyd\.service && sudo systemctl mask ttyd\.service/);
  const owner = doctorWith({ unit: ['loaded', 'inactive', '0', 'enabled'], tcp: '', procs: [OURS] });
  assert.match(owner, /! distro ttyd: the system ttyd\.service is enabled but not running \(termtether has no record/, owner);
  assert.doesNotMatch(owner, /✗ distro ttyd/);
});

test('doctor, end to end: a system.control drop-in or a dangling drop-in is the owner\'s configuration', linuxOnly, () => {
  const control = doctorWith({ unit: ['loaded', 'active'], tcp: LISTEN_7681, procs: [PKG, OURS], marker: OURS_MARK, controlDropIn: 'cpu.conf' });
  assert.match(control, /owner-managed — your configuration: drop-in \/run\/systemd\/system\.control\/ttyd\.service\.d\/cpu\.conf/, control);
  assert.doesNotMatch(control, /✗ distro ttyd/);
  const broken = doctorWith({ unit: ['loaded', 'active'], tcp: LISTEN_7681, procs: [PKG, OURS], marker: OURS_MARK, brokenDropIn: true });
  assert.match(broken, /drop-in \/etc\/systemd\/system\/ttyd\.service\.d\/broken\.conf/, broken);
  assert.doesNotMatch(broken, /✗ distro ttyd/);
});

test('doctor, end to end: a box the older mask reached, with the owner\'s drop-in: one quiet factual line, no call to action', linuxOnly, () => {
  const out = doctorWith({ unit: ['masked', 'inactive'], tcp: '', procs: [OURS], dropIn: 'proxy.conf' });
  assert.match(out, /✓ distro ttyd: nothing on TCP :7681 \(the package's ttyd\.service is masked; it has local configuration: drop-in \/etc\/systemd\/system\/ttyd\.service\.d\/proxy\.conf\)/, out);
  assert.doesNotMatch(out, /unmask/);
});

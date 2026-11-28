import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { updateEnvPrefix, attendedUpdateEnvPrefix } from './mobilebar/autoupdate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SETUP = readFileSync(join(HERE, 'setup.sh'), 'utf8');
const MAC = readFileSync(join(HERE, 'setup-macos.sh'), 'utf8');

function region(src, from, to, name) {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a + 1);
  assert.ok(a >= 0 && b > a, `could not find ${JSON.stringify(from)} .. ${JSON.stringify(to)} in ${name} — update this extractor`);
  return src.slice(a, b);
}
const LINUX_FETCH = region(SETUP, '\nsha256_of() {', '\ntmux_kept() {', 'setup.sh');
const LINUX_ACQ = region(SETUP, '\nttyd_pkg_install() {', '\necho "==> tmux"', 'setup.sh');
const MAC_ACQ = region(MAC, '\ntt_acq_candidates() {', '\nSRC_DIR="$(cd "$(dirname "$0")" && pwd)"', 'setup-macos.sh');

const PAYLOAD = '#!/bin/sh\ncase "$1" in --version) echo "ttyd version 1.7.7"; exit 0 ;; --probe) exit 0 ;; esac\nexit 2\n';
const PAYLOAD_SHA = createHash('sha256').update(PAYLOAD).digest('hex');

const exe = (p, body) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, body); chmodSync(p, 0o755); };
const FAKE_TTYD = '#!/bin/sh\nself="$0"\ncase "$1" in\n  --version) echo "ttyd version $(cat "$self.ver")" ;;\n  --probe) [ "$(cat "$self.probe" 2>/dev/null)" = ok ] ;;\n  *) exit 2 ;;\nesac\n';
function fakeTtyd(path, version, probe = 'ok') {
  exe(path, FAKE_TTYD);
  writeFileSync(`${path}.ver`, version);
  writeFileSync(`${path}.probe`, probe);
}

const STUBS = (T) => ({
  uname: '#!/bin/sh\ncase "$1" in -s) echo "$TT_FAKE_OS" ;; -m) echo "$TT_FAKE_ARCH" ;; *) echo "$TT_FAKE_OS" ;; esac\n',
  'apt-get': `#!/bin/sh\necho "apt-get $*" >> "${T}/calls"\ncase " $* " in *" install"*" ttyd "*)
  if [ -f "${T}/apt-ttyd" ]; then printf '%s' "$(cat "${T}/apt-ttyd")" > "${T}/sys/ttyd.ver"; cp "${T}/fake-ttyd" "${T}/sys/ttyd"; echo ok > "${T}/sys/ttyd.probe"; exit 0; fi
  echo "E: Unable to locate package ttyd"; exit 100 ;; esac\nexit 0\n`,
  curl: `#!/bin/sh\nurl=""; out=""\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; -*) ;; *) url="$1" ;; esac; shift; done\necho "FETCH $url" >> "${T}/calls"\n[ -f "${T}/curl-fail" ] && exit 22\ncp "${T}/payload" "$out"\n`,
});
const BREW = (T) => `#!/bin/sh\necho "brew $*" >> "${T}/calls"\nb="${T}/brew/bin/ttyd"\ncase "$1" in
  list) [ -x "$b" ] ;;
  upgrade|install) if [ -f "${T}/brew-ttyd" ]; then cp "${T}/fake-ttyd" "$b"; cat "${T}/brew-ttyd" > "$b.ver"; echo ok > "$b.probe"; exit 0; fi
    [ "$1" = upgrade ] && [ -x "$b" ] && { echo "Warning: ttyd $(cat "$b.ver") already installed"; exit 0; }
    echo "Error: no ttyd for you"; exit 1 ;;
esac\n`;

const UI = `tt_step(){ echo "STEP $*"; }; tt_say(){ echo "SAY $*"; }; tt_hint(){ echo "HINT $*"; }
tt_ok(){ echo "OK $*"; }; tt_warn(){ echo "WARN $*"; }; tt_err(){ echo "ERR $*"; }`;

function run({ os = 'linux', host = null, pkg = null, tty = null, env = {}, pkgTried = true, fetchFails = false, tamper = false } = {}) {
  const T = mkdtempSync(join(tmpdir(), 'tt-acq-'));
  try {
    const stubs = STUBS(T);
    for (const [n, body] of Object.entries(stubs)) exe(join(T, 'stub', n), body);
    exe(join(T, 'brew', 'bin', 'brew'), BREW(T));
    exe(join(T, 'fake-ttyd'), FAKE_TTYD);
    writeFileSync(join(T, 'payload'), tamper ? PAYLOAD.replace('exit 2', 'exit 3') : PAYLOAD);
    mkdirSync(join(T, 'sys'), { recursive: true });
    mkdirSync(join(T, 'home', '.local', 'bin'), { recursive: true });
    writeFileSync(join(T, 'calls'), '');
    if (fetchFails) writeFileSync(join(T, 'curl-fail'), '');
    const mac = os === 'mac';
    if (host) fakeTtyd(mac ? join(T, 'brew', 'bin', 'ttyd') : join(T, 'sys', 'ttyd'), host.version, host.probe || 'ok');
    if (pkg) writeFileSync(join(T, mac ? 'brew-ttyd' : 'apt-ttyd'), pkg);
    if (tty) writeFileSync(join(T, 'tty'), `${tty}\n`);
    const common = `set -euo pipefail
T=${JSON.stringify(T)}; HOME="$T/home"; BIN_DIR="$HOME/.local/bin"; SRC=${JSON.stringify(HERE)}; TT_INSTALL_LOG="$T/log"
. "$SRC/product.sh"
${UI}
. "$SRC/consent.sh"
. "$SRC/ttyd-acquire.sh"
# The socket probe, for the stand-ins: a binary outside this sandbox (a real ttyd on the CI box) never passes.
tt_ttyd_socket_probe() { case "$1" in "$T"/*) "$1" --probe ;; *) return 1 ;; esac; }
`;
    const script = mac ? `${common}
BREW_PREFIX="$T/brew"
${MAC_ACQ}
echo "RESULT bin=$TTYD_BIN acq=$TTYD_ACQ how=$TTYD_ACQ_HOW"
` : `${common}
say_installing(){ :; }; tt_pkg_sudo_prime(){ :; }; tt_pkg_apt_argv(){ TT_PKG_APT=(apt-get -y); }; tt_pkg_wait_lock(){ :; }
tt_pkg_run(){ shift; "$@"; }
TTYD_PKG_BEFORE=no; tt_ttyd_pkg_settle(){ :; }; tt_ttyd_pkg_unit_install(){ echo "MASK $*" >> "$T/calls"; }
${pkgTried ? 'TTYD_PKG_TRIED=1' : ''}
${LINUX_FETCH}
ttyd_pin_sha() { case "\${1:-$(uname -m)}" in x86_64) echo ${PAYLOAD_SHA} ;; *) return 1 ;; esac; }
${LINUX_ACQ}
echo "RESULT bin=$TTYD_BIN acq=$TTYD_ACQ how=$TTYD_ACQ_HOW"
`;
    const PATH = [mac ? join(T, 'brew', 'bin') : join(T, 'sys'), join(T, 'stub'), '/usr/bin', '/bin'].join(':');
    const r = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: {
        PATH, TT_FAKE_OS: mac ? 'Darwin' : 'Linux', TT_FAKE_ARCH: os === 'linux-riscv' ? 'riscv64' : (mac ? 'arm64' : 'x86_64'),
        TT_TTY: tty ? join(T, 'tty') : join(T, 'no-such-tty'), TT_TTY_OUT: join(T, 'prompts'), ...env,
      },
    });
    const read = (f) => (existsSync(join(T, f)) ? readFileSync(join(T, f), 'utf8') : '');
    const result = (r.stdout.match(/^RESULT bin=(\S*) acq=(\S*) how=(\S*)$/m) || []).slice(1);
    return {
      r, T, out: r.stdout + r.stderr, calls: read('calls'), prompts: read('prompts'),
      bin: result[0] ?? null, acq: result[1] ?? null, how: result[2] ?? null,
      fetched: /^FETCH /m.test(read('calls')),
      landed: existsSync(join(T, 'home', '.local', 'bin', 'ttyd')),
    };
  } finally {
    rmSync(T, { recursive: true, force: true });
  }
}

const binIn = (o, rel) => o.bin === join(o.T, rel);
const PROMPT = /Fetch it now\? \[y\/N\]/;


for (const os of ['linux', 'mac']) {
  test(`claim: nothing is installed or fetched without the owner's yes — ${os}: a supported ttyd already on the box is used — no package step, no prompt, no fetch`, () => {
    const o = run({ os, host: { version: '1.7.7' }, tty: 'y' });
    assert.equal(o.r.status, 0, o.out);
    assert.equal(o.acq, 'supported', o.out);
    assert.equal(o.how, 'found', o.out);
    assert.ok(binIn(o, os === 'mac' ? 'brew/bin/ttyd' : 'sys/ttyd'), o.out);
    assert.equal(o.prompts, '', 'nothing asked');
    assert.equal(o.fetched, false);
    assert.doesNotMatch(o.calls, /apt-get|brew (upgrade|install)/, 'and the package manager is not touched');
  });
}


test('linux: below the floor, the package manager upgrades it, and that is used (no fetch, no fetch prompt)', () => {
  const o = run({ os: 'linux', host: { version: '1.7.4' }, pkg: '1.7.8', pkgTried: false, env: { TERMTETHER_YES: '1' } });
  assert.equal(o.r.status, 0, o.out);
  assert.equal(o.acq, 'supported', o.out);
  assert.equal(o.how, 'package', o.out);
  assert.match(o.calls, /^apt-get -y install ttyd$/m, o.calls);
  assert.equal(o.fetched, false);
  assert.doesNotMatch(o.prompts, PROMPT);
  assert.match(o.out, /HINT TERMTETHER_YES is set — installing without asking/, 'the owner\'s yes for the package step');
});

test('mac: below the floor, Homebrew upgrades it on the owner\'s yes at the terminal, and that is used', () => {
  const o = run({ os: 'mac', host: { version: '1.7.4' }, pkg: '1.7.8', tty: 'y' });
  assert.match(o.prompts, /Run it now\? \[y\/N\]/);
  assert.equal(o.r.status, 0, o.out);
  assert.equal(o.acq, 'supported', o.out);
  assert.equal(o.how, 'package', o.out);
  assert.match(o.calls, /^brew upgrade ttyd$/m);
  assert.ok(binIn(o, 'brew/bin/ttyd'));
});

test('mac: absent, Homebrew installs it with TERMTETHER_YES=1', () => {
  const o = run({ os: 'mac', host: null, pkg: '1.7.7', env: { TERMTETHER_YES: '1' } });
  assert.equal(o.r.status, 0, o.out);
  assert.equal(o.acq, 'supported', o.out);
  assert.match(o.calls, /^brew install ttyd$/m);
});

test('linux: the package step asks like every package install, and a no there does not stop the order', () => {
  const o = run({ os: 'linux', host: { version: '1.7.4' }, pkg: '1.7.8', pkgTried: false, tty: 'n' });
  assert.equal(o.r.status, 0, o.out);
  assert.match(o.prompts, /Install it now\? \[y\/N\]/, 'the package prompt');
  assert.doesNotMatch(o.calls, /apt-get/, 'declined, so not installed');
  assert.match(o.prompts, PROMPT, 'and step 3 still asks about the fetch');
  assert.equal(o.fetched, false);
  assert.equal(o.acq, 'below-floor', o.out);
});


test('linux: below the floor, owner says YES — the pinned build is fetched, verified and used', () => {
  const o = run({ os: 'linux', host: { version: '1.7.4' }, tty: 'y' });
  assert.equal(o.r.status, 0, o.out);
  assert.match(o.prompts, PROMPT);
  assert.match(o.calls, /^FETCH https:\/\/github\.com\/tsl0922\/ttyd\/releases\/download\/1\.7\.7\/ttyd\.x86_64$/m);
  assert.equal(o.acq, 'supported', o.out);
  assert.equal(o.how, 'fetched', o.out);
  assert.ok(binIn(o, 'home/.local/bin/ttyd'), o.out);
  assert.match(o.out, /SAY\s+termtether can fetch ttyd 1\.7\.7 for x86_64/, 'the prompt says what and from where');
  assert.match(o.calls, /^MASK no sudo$/m, 'the packaged unit is still masked');
});

test('linux: below the floor, owner says NO — warned, and the install goes on with the old ttyd', () => {
  const o = run({ os: 'linux', host: { version: '1.7.4' }, tty: 'n' });
  assert.equal(o.r.status, 0, o.out);
  assert.match(o.prompts, PROMPT);
  assert.equal(o.fetched, false);
  assert.equal(o.acq, 'below-floor', o.out);
  assert.equal(o.how, 'kept', o.out);
  assert.ok(binIn(o, 'sys/ttyd'));
  assert.match(o.out, /WARN using ttyd 1\.7\.4 \[.*\]: it serves the terminal's socket, but it is below the 1\.7\.7 floor/);
  assert.match(o.out, /HINT Upgrade: your package manager/, 'how to upgrade');
  assert.match(o.out, /HINT Or let termtether fetch a supported one: re-run bash .*\/setup\.sh and answer y \(or set TERMTETHER_YES=1\)/,
    'and how to re-run so termtether fetches one');
});

test('linux: absent, owner says NO — the install stops with instructions', () => {
  const o = run({ os: 'linux', host: null, tty: 'n' });
  assert.equal(o.r.status, 1, o.out);
  assert.equal(o.fetched, false);
  assert.match(o.out, /ERR no ttyd on this box can serve the terminal/);
  assert.match(o.out, /HINT Or let termtether fetch the pinned, verified 1\.7\.7: re-run and answer y, or run it with TERMTETHER_YES=1/);
  assert.match(o.calls, /^MASK no sudo$/m, 'masked before the stop');
});

test('mac: below the floor, an owner at the terminal — Homebrew asked, NO fetch offered, warned, goes on', () => {
  const o = run({ os: 'mac', host: { version: '1.7.4' }, tty: 'y' });
  assert.equal(o.r.status, 0, o.out);
  assert.match(o.prompts, /Run it now\? \[y\/N\]/, 'Homebrew upgrade is a package step, asked the package way');
  assert.match(o.calls, /^brew upgrade ttyd$/m);
  assert.doesNotMatch(o.prompts, PROMPT, 'a Mac has nothing verified to fetch, so nothing is offered');
  assert.equal(o.fetched, false);
  assert.equal(o.acq, 'below-floor', o.out);
  assert.match(o.out, /HINT Upgrade: brew update && brew upgrade ttyd/);
  assert.doesNotMatch(o.out, /let termtether fetch/, 'and no fetch is promised on a Mac');
});


for (const os of ['linux', 'mac']) {
  test(`${os}: below the floor, NON-INTERACTIVE without the flag — no prompt, nothing installed or fetched, warned, goes on`, () => {
    const o = run({ os, host: { version: '1.7.4' }, pkgTried: false, pkg: '1.7.8' });
    assert.doesNotMatch(o.calls, /apt-get|brew (upgrade|install)/, 'the package manager is not run without a yes');
    assert.equal(o.r.status, 0, o.out);
    assert.equal(o.prompts, '');
    assert.equal(o.fetched, false);
    assert.equal(o.acq, 'below-floor', o.out);
    assert.match(o.out, /WARN using ttyd 1\.7\.4/);
  });
  test(`${os}: absent, NON-INTERACTIVE without the flag — no prompt, nothing installed or fetched, the install stops`, () => {
    const o = run({ os, host: null, pkgTried: false, pkg: '1.7.8' });
    assert.doesNotMatch(o.calls, /apt-get|brew (upgrade|install)/);
    assert.equal(o.r.status, 1, o.out);
    assert.equal(o.prompts, '');
    assert.equal(o.fetched, false);
    assert.match(o.out, /ERR no ttyd on this (box|Mac) can serve the terminal/);
  });
  test(`${os}: a ttyd that fails the socket probe is not a terminal, whatever its version`, () => {
    const o = run({ os, host: { version: '1.7.7', probe: 'no' } });
    assert.equal(o.r.status, 1, o.out);
    assert.match(o.out, /candidate .*: broken/);
    assert.equal(o.fetched, false);
  });
  test(`${os}: below the socket minimum (1.4.0) is not kept with a warning — it stops`, () => {
    const o = run({ os, host: { version: '1.3.3' } });
    assert.equal(o.r.status, 1, o.out);
    assert.doesNotMatch(o.out, /WARN using ttyd/);
  });
}

test('linux: a ttyd that fails the socket probe is replaced by the fetch when the owner says yes', () => {
  const o = run({ os: 'linux', host: { version: '1.7.7', probe: 'no' }, tty: 'y' });
  assert.equal(o.r.status, 0, o.out);
  assert.equal(o.how, 'fetched', o.out);
  assert.ok(binIn(o, 'home/.local/bin/ttyd'));
});

test('linux: an arch with no pinned build — nothing to offer, so no prompt, and the stop says so', () => {
  const o = run({ os: 'linux-riscv', host: null, tty: 'y' });
  assert.equal(o.r.status, 1, o.out);
  assert.equal(o.prompts, '');
  assert.equal(o.fetched, false);
  assert.match(o.out, /HINT There is no pinned build for riscv64/);
});

test('linux: a fetch that fails (no GitHub) after a yes falls back to the old ttyd with the warning', () => {
  const o = run({ os: 'linux', host: { version: '1.7.4' }, tty: 'y', fetchFails: true });
  assert.equal(o.r.status, 0, o.out);
  assert.match(o.out, /WARN the fetch did not produce a working ttyd/);
  assert.equal(o.acq, 'below-floor', o.out);
});

test('linux: a yes never installs a download whose SHA256 is not the pinned one — refused, nothing lands, old ttyd kept with the warning', () => {
  const o = run({ os: 'linux', host: { version: '1.7.4' }, tty: 'y', tamper: true });
  assert.equal(o.r.status, 0, o.out);
  assert.equal(o.fetched, true, 'the owner said yes, so it was downloaded');
  assert.match(o.out, /ttyd SHA256 mismatch \(got [0-9a-f]{64}, want [0-9a-f]{64}\) — refusing a possibly-tampered binary/);
  assert.equal(o.landed, false, 'nothing may land in ~/.local/bin when the hash does not match');
  assert.equal(o.acq, 'below-floor', o.out);
  assert.equal(o.how, 'kept', o.out);
  assert.ok(binIn(o, 'sys/ttyd'), o.out);
});


test('linux: TERMTETHER_YES=1, non-interactive, no ttyd package (Debian 12) — packages installed, ttyd fetched, nothing asked', () => {
  const o = run({ os: 'linux', host: null, pkgTried: false, env: { TERMTETHER_YES: '1' } });
  assert.equal(o.r.status, 0, o.out);
  assert.equal(o.prompts, '', 'no prompt');
  assert.match(o.calls, /^apt-get -y install ttyd$/m, 'the package manager had its turn first');
  assert.ok(o.calls.indexOf('apt-get') < o.calls.indexOf('FETCH'), 'package before fetch');
  assert.equal(o.how, 'fetched', o.out);
  assert.match(o.out, /HINT TERMTETHER_YES is set — fetching without asking/);
});

test('linux: TERMTETHER_YES=1, below floor (Ubuntu 24.04) — fetched with no prompt', () => {
  const o = run({ os: 'linux', host: { version: '1.7.4' }, env: { TERMTETHER_YES: '1' } });
  assert.equal(o.r.status, 0, o.out);
  assert.equal(o.prompts, '');
  assert.equal(o.how, 'fetched', o.out);
});

test('mac: TERMTETHER_YES=1 runs the Homebrew step without asking, and still fetches nothing', () => {
  const o = run({ os: 'mac', host: { version: '1.7.4' }, tty: 'n', env: { TERMTETHER_YES: '1' } });
  assert.equal(o.r.status, 0, o.out);
  assert.equal(o.prompts, '');
  assert.match(o.calls, /^brew upgrade ttyd$/m);
  assert.equal(o.fetched, false);
  assert.equal(o.acq, 'below-floor', o.out);
});


for (const os of ['linux', 'mac']) {
  test(`${os}: the unattended auto-update never prompts and never fetches — even with TERMTETHER_YES and a terminal saying y`, () => {
    for (const host of [{ version: '1.7.4' }, null]) {
      const o = run({ os, host, tty: 'y', pkgTried: false, env: { TT_AUTO_UPDATE: '1', TT_UPDATE: '1', TERMTETHER_YES: '1' } });
      assert.equal(o.prompts, '', `no prompt (host ${host ? host.version : 'absent'}):\n${o.out}`);
      assert.equal(o.fetched, false, `no fetch (host ${host ? host.version : 'absent'})`);
      assert.match(o.out, /HINT the unattended auto-update never installs or fetches anything/);
      assert.doesNotMatch(o.calls, /apt-get|brew (upgrade|install)/, 'and installs nothing');
      if (host) { assert.equal(o.r.status, 0, o.out); assert.equal(o.acq, 'below-floor', o.out); } else assert.equal(o.r.status, 1, o.out);
    }
  });
}

test('linux: a `termtether update` (TT_UPDATE) with a terminal does not ask and does not fetch', () => {
  const o = run({ os: 'linux', host: { version: '1.7.4' }, tty: 'y', pkgTried: false, env: { TT_UPDATE: '1' } });
  assert.equal(o.r.status, 0, o.out);
  assert.equal(o.prompts, '', 'packages proceed without a prompt on update, and the fetch is not asked about');
  assert.equal(o.fetched, false);
  assert.match(o.out, /HINT an update does not ask, so nothing is fetched\. TERMTETHER_YES=1 allows it for one run\./);
});

test('linux: `TERMTETHER_YES=1 termtether update` — the owner\'s own yes for that update fetches', () => {
  const o = run({ os: 'linux', host: { version: '1.7.4' }, tty: 'n', env: { TT_UPDATE: '1', TERMTETHER_YES: '1' } });
  assert.equal(o.r.status, 0, o.out);
  assert.equal(o.prompts, '');
  assert.equal(o.how, 'fetched', o.out);
});


test('setup-macos.sh does NOT exit for a ttyd below the floor that still serves the socket', () => {
  for (const tty of [null, 'n', 'y']) {
    const o = run({ os: 'mac', host: { version: '1.7.4' }, tty });
    assert.equal(o.r.status, 0, `tty=${tty}: setup-macos.sh stopped:\n${o.out}`);
    assert.equal(o.acq, 'below-floor', o.out);
    assert.ok(binIn(o, 'brew/bin/ttyd'), 'and the LaunchDaemon gets that ttyd');
    assert.match(o.out, /WARN using ttyd 1\.7\.4/);
    assert.doesNotMatch(o.out, /^ERR /m);
  }
});


function consent(fn, { tty = null, env = {} } = {}) {
  const T = mkdtempSync(join(tmpdir(), 'tt-consent-'));
  try {
    if (tty) writeFileSync(join(T, 'tty'), `${tty}\n`);
    const r = spawnSync('bash', ['-c', `tt_hint(){ echo "HINT $*"; }; . "${HERE}/consent.sh"; if ${fn} "Q?"; then echo YES; else echo NO; fi`], {
      encoding: 'utf8', env: { PATH: process.env.PATH, TT_TTY: tty ? join(T, 'tty') : join(T, 'none'), TT_TTY_OUT: join(T, 'out'), ...env },
    });
    return { said: r.stdout.trim().split('\n').pop(), out: r.stdout, asked: existsSync(join(T, 'out')) };
  } finally { rmSync(T, { recursive: true, force: true }); }
}

test('consent.sh: the table', () => {
  const rows = [
    ['tt_consent_pkgs', null, {}, 'NO', false],
    ['tt_consent_pkgs', 'y', {}, 'YES', true],
    ['tt_consent_pkgs', 'n', {}, 'NO', true],
    ['tt_consent_pkgs', 'n', { TERMTETHER_YES: '1' }, 'YES', false],
    ['tt_consent_pkgs', 'y', { TT_UPDATE: '1' }, 'NO', false],
    ['tt_consent_pkgs', null, { TT_UPDATE: '1', TERMTETHER_YES: '1' }, 'YES', false],
    ['tt_consent_pkgs', 'y', { TT_AUTO_UPDATE: '1' }, 'NO', false],
    ['tt_consent_pkgs', 'y', { TT_AUTO_UPDATE: '1', TERMTETHER_YES: '1' }, 'NO', false],
    ['tt_consent_pkgs', '', {}, 'NO', true],
    ['tt_consent_pkgs_default_yes', null, {}, 'NO', false],
    ['tt_consent_pkgs_default_yes', '', {}, 'YES', true],
    ['tt_consent_pkgs_default_yes', 'y', {}, 'YES', true],
    ['tt_consent_pkgs_default_yes', 'Yes', {}, 'YES', true],
    ['tt_consent_pkgs_default_yes', 'n', {}, 'NO', true],
    ['tt_consent_pkgs_default_yes', 'no', {}, 'NO', true],
    ['tt_consent_pkgs_default_yes', 'later', {}, 'NO', true],
    ['tt_consent_pkgs_default_yes', 'n', { TERMTETHER_YES: '1' }, 'YES', false],
    ['tt_consent_pkgs_default_yes', '', { TT_UPDATE: '1' }, 'NO', false],
    ['tt_consent_pkgs_default_yes', null, { TT_UPDATE: '1', TERMTETHER_YES: '1' }, 'YES', false],
    ['tt_consent_pkgs_default_yes', '', { TT_AUTO_UPDATE: '1' }, 'NO', false],
    ['tt_consent_pkgs_default_yes', '', { TT_AUTO_UPDATE: '1', TERMTETHER_YES: '1' }, 'NO', false],
    ['tt_consent_fetch', null, {}, 'NO', false],
    ['tt_consent_fetch', 'y', {}, 'YES', true],
    ['tt_consent_fetch', 'n', {}, 'NO', true],
    ['tt_consent_fetch', 'yes', {}, 'YES', true],
    ['tt_consent_fetch', '', {}, 'NO', true],
    ['tt_consent_fetch', null, { TERMTETHER_YES: '1' }, 'YES', false],
    ['tt_consent_fetch', 'y', { TT_UPDATE: '1' }, 'NO', false],
    ['tt_consent_fetch', null, { TT_UPDATE: '1', TERMTETHER_YES: '1' }, 'YES', false],
    ['tt_consent_fetch', 'y', { TT_AUTO_UPDATE: '1' }, 'NO', false],
    ['tt_consent_fetch', 'y', { TT_AUTO_UPDATE: '1', TERMTETHER_YES: '1' }, 'NO', false],
  ];
  for (const [fn, tty, env, said, asked] of rows) {
    const o = consent(fn, { tty: tty === '' ? ' ' : tty, env });
    const what = `${fn} tty=${JSON.stringify(tty)} env=${JSON.stringify(env)}`;
    assert.equal(o.said, said, `${what}\n${o.out}`);
    assert.equal(o.asked, asked, `${what}: asked?`);
  }
});

test('consent.sh: the default-yes prompt shows [Y/n]; every other prompt keeps [y/N]; a terminal at EOF is no', () => {
  const shown = (fn, input) => {
    const T = mkdtempSync(join(tmpdir(), 'tt-consent-'));
    try {
      writeFileSync(join(T, 'tty'), input);
      const r = spawnSync('bash', ['-c', `tt_hint(){ :; }; . "${HERE}/consent.sh"; if ${fn} "Install them now?"; then echo YES; else echo NO; fi`], {
        encoding: 'utf8', env: { PATH: process.env.PATH, TT_TTY: join(T, 'tty'), TT_TTY_OUT: join(T, 'out') },
      });
      return { said: r.stdout.trim(), prompt: readFileSync(join(T, 'out'), 'utf8') };
    } finally { rmSync(T, { recursive: true, force: true }); }
  };
  assert.deepEqual(shown('tt_consent_pkgs_default_yes', '\n'), { said: 'YES', prompt: '\n    Install them now? [Y/n] ' });
  assert.deepEqual(shown('tt_consent_pkgs', '\n'), { said: 'NO', prompt: '\n    Install them now? [y/N] ' });
  assert.deepEqual(shown('tt_consent_fetch', '\n'), { said: 'NO', prompt: '\n    Install them now? [y/N] ' });
  assert.equal(shown('tt_consent_pkgs_default_yes', '').said, 'NO');
});

test('the package prompt in setup.sh and node-runtime.sh is consent.sh\'s, not a copy', () => {
  assert.match(SETUP, /^\. "\$SRC\/consent\.sh"$/m);
  assert.match(SETUP, /^\s+tt_consent_pkgs "Install these now\?" && return 0$/m);
  assert.doesNotMatch(SETUP, /read -r reply < \/dev\/tty/, 'no second prompt implementation');
  const NODE = readFileSync(join(HERE, 'node-runtime.sh'), 'utf8');
  assert.match(NODE, /consent\.sh"$/m);
  assert.match(NODE, /^\s+if tt_consent_pkgs "Install it now\?"; then pick=(system|user); fi$/m);
  assert.match(NODE, /tt_consent_pick "Install it system-wide \(s\), just for you \(u\), or not now\? \[s\/u\/N\]" system user/);
  assert.doesNotMatch(NODE, /read -r [a-z_]+ < \/dev\/tty|\/dev\/tty/, 'no second prompt implementation');
  assert.match(MAC, /consent\.sh"$/m);
});

const CLI = join(HERE, 'termtether.mjs');
function updateEnv({ env = {}, prefix = '' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tt-upd-env-'));
  try {
    const src = join(root, 'src'); mkdirSync(src);
    const rt = join(root, 'rt'); mkdirSync(rt, { mode: 0o700 }); chmodSync(rt, 0o700);
    const rec = join(root, 'env');
    const installers = { SRC: src, INSTALL_ROOT: join(root, 'share', 'src'), DEFAULT: join(root, '.local', 'share', 'termtether', 'src') };
    for (const [from, dir] of Object.entries(installers)) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'install.sh'), `#!/bin/bash\n{ env; echo "TT_TEST_INSTALLER=${from}"; } > "${rec}"\nexit 7\n`);
    }
    const stub = join(root, 'stub'); mkdirSync(stub);
    writeFileSync(join(stub, 'curl'), '#!/bin/sh\necho "stub curl: this test must not fetch" >&2\nexit 97\n', { mode: 0o755 });
    const r = spawnSync('/bin/bash', ['-c', `${prefix}exec "$1" "$2" update`, 'upd', process.execPath, CLI], {
      encoding: 'utf8',
      env: {
        PATH: `${stub}:${process.env.PATH}`, HOME: root, TMPDIR: root, XDG_RUNTIME_DIR: rt, RELAY_BASE_DOMAIN: 'termtether.io',
        TERMTETHER_SRC: src, TT_INSTALL_ROOT: join(root, 'share'), TT_CONFIG_DIR: join(root, 'cfg'), ...env,
      },
    });
    assert.ok(existsSync(rec), `the installer never ran:\n${r.stdout}${r.stderr}`);
    const e = Object.fromEntries(readFileSync(rec, 'utf8').split('\n').filter((l) => l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    Object.defineProperty(e, 'output', { value: r.stdout + r.stderr });
    return e;
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const linuxUpdate = { skip: process.platform === 'darwin' && 'macOS takes macUpdate, which never runs an installer' };

test('update: the installer runs with TT_UPDATE=1 and WITHOUT TERMTETHER_YES', linuxUpdate, () => {
  const e = updateEnv();
  assert.equal(e.TT_UPDATE, '1');
  assert.equal('TERMTETHER_YES' in e, false, 'update used to set TERMTETHER_YES=1, which would now be a yes to the fetch');
});

test('update: `TERMTETHER_YES=1 termtether update` passes the owner\'s yes through, for that run', linuxUpdate, () => {
  const e = updateEnv({ env: { TERMTETHER_YES: '1' } });
  assert.equal(e.TERMTETHER_YES, '1');
  assert.equal(e.TT_UPDATE, '1');
});

test('update: under TT_AUTO_UPDATE, TERMTETHER_YES is dropped even if something set it', linuxUpdate, () => {
  const e = updateEnv({ env: { TERMTETHER_YES: '1', TT_AUTO_UPDATE: '1' } });
  assert.equal('TERMTETHER_YES' in e, false);
  assert.equal(e.TT_AUTO_UPDATE, '1');
});

test('auto-update end to end: the proxy\'s prefix + the CLI — a TERMTETHER_YES in the tmux server env never reaches the installer', linuxUpdate, () => {
  const prefix = updateEnvPrefix({ RELAY_BASE_DOMAIN: 'termtether.io' });
  assert.match(prefix, /export TT_AUTO_UPDATE=1; $/);
  assert.match(prefix, /unset [^;]*\bTERMTETHER_YES\b/);
  const e = updateEnv({ env: { TERMTETHER_YES: '1' }, prefix });
  assert.equal('TERMTETHER_YES' in e, false);
  assert.equal(e.TT_AUTO_UPDATE, '1');
  assert.equal(e.TT_UPDATE, '1');
});

const OWNER_SWITCHES = {
  TERMTETHER_YES: '1', TT_ALLOW_UNSIGNED: '1', TT_ALLOW_DOWNGRADE: '1', TERMTETHER_REPO: 'https://example.invalid/x.git',
  TT_INSTALL_LOG: '/tmp/tt-elsewhere.log', TT_RELEASE_MANIFEST: '0',
};

test('update under TT_AUTO_UPDATE: the owner\'s switches never reach the installer, and the INSTALLED installer runs, not TERMTETHER_SRC\'s', linuxUpdate, () => {
  const e = updateEnv({ env: { ...OWNER_SWITCHES, TT_AUTO_UPDATE: '1' } });
  assert.equal(e.TT_TEST_INSTALLER, 'INSTALL_ROOT', 'TERMTETHER_SRC chose the installer under the unattended update');
  for (const k of [...Object.keys(OWNER_SWITCHES), 'TERMTETHER_SRC']) assert.equal(k in e, false, `${k} reached the unattended installer`);
  assert.equal(e.TT_UPDATE, '1');
  assert.equal(e.TT_AUTO_UPDATE, '1');
  assert.match(e.output, /unattended update: ignoring TERMTETHER_YES, TT_ALLOW_UNSIGNED, TT_ALLOW_DOWNGRADE, TERMTETHER_SRC, TERMTETHER_REPO, TT_INSTALL_LOG, TT_RELEASE_MANIFEST from the environment/);
  assert.doesNotMatch(e.output, /example\.invalid|tt-elsewhere/, 'names only, never values');
});

test('update typed by hand: the owner\'s switches are still theirs for that run', linuxUpdate, () => {
  const e = updateEnv({ env: { TT_ALLOW_UNSIGNED: '1', TT_ALLOW_DOWNGRADE: '1', TT_INSTALL_LOG: '/tmp/tt-elsewhere.log' } });
  assert.equal(e.TT_TEST_INSTALLER, 'SRC');
  assert.equal(e.TT_ALLOW_UNSIGNED, '1');
  assert.equal(e.TT_ALLOW_DOWNGRADE, '1');
  assert.equal(e.TT_INSTALL_LOG, '/tmp/tt-elsewhere.log');
  assert.doesNotMatch(e.output, /unattended update: ignoring/);
});

test('auto-update end to end: TT_ALLOW_UNSIGNED / TERMTETHER_SRC in the tmux server env never reach the installer', linuxUpdate, () => {
  const prefix = 'export TT_MIN_VERSION=2026.10.0100; ' + updateEnvPrefix({ RELAY_BASE_DOMAIN: 'termtether.io' });
  const e = updateEnv({ env: OWNER_SWITCHES, prefix });
  assert.equal(e.TT_TEST_INSTALLER, 'DEFAULT');
  for (const k of [...Object.keys(OWNER_SWITCHES), 'TERMTETHER_SRC']) assert.equal(k in e, false, `${k} reached the unattended installer`);
  assert.equal(e.TT_MIN_VERSION, '2026.10.0100', 'the floor the proxy passed survives the prefix');
  assert.equal(e.TT_AUTO_UPDATE, '1');
});

const STALE_INSTALL_ENV = { TT_ALLOWED: 'stale-friend', TT_PIN_KEYS: '0', TT_MIN_VERSION: '2020.01.0100' };

test('update under TT_AUTO_UPDATE drops TT_ALLOWED and TT_PIN_KEYS itself, an older proxy\'s wrapper notwithstanding', linuxUpdate, () => {
  const e = updateEnv({ env: { TT_ALLOWED: 'stale-friend', TT_PIN_KEYS: '0', TT_AUTO_UPDATE: '1' } });
  assert.equal('TT_ALLOWED' in e, false, 'TT_ALLOWED reached the unattended installer');
  assert.equal('TT_PIN_KEYS' in e, false, 'TT_PIN_KEYS reached the unattended installer');
  assert.match(e.output, /unattended update: ignoring [^\n]*TT_ALLOWED, TT_PIN_KEYS from the environment/);
  assert.doesNotMatch(e.output, /stale-friend/, 'names only, never values');
});

test('auto-update end to end: a stale TT_ALLOWED / TT_PIN_KEYS never reaches the installer', linuxUpdate, () => {
  const prefix = updateEnvPrefix({ RELAY_BASE_DOMAIN: 'termtether.io' });
  const e = updateEnv({ env: { TT_ALLOWED: 'stale-friend', TT_PIN_KEYS: '0' }, prefix });
  for (const k of ['TT_ALLOWED', 'TT_PIN_KEYS']) assert.equal(k in e, false, `${k} reached the unattended installer`);
  assert.equal(e.TT_AUTO_UPDATE, '1');
});

test('Settings "Update now" end to end: the button\'s update gets the identity + unsets, and stays attended', linuxUpdate, () => {
  const prefix = attendedUpdateEnvPrefix({ RELAY_BASE_DOMAIN: 'termtether.io' });
  const e = updateEnv({ env: { ...OWNER_SWITCHES, ...STALE_INSTALL_ENV, TT_AUTO_UPDATE: '1' }, prefix });
  assert.equal(e.TT_TEST_INSTALLER, 'DEFAULT');
  for (const k of [...Object.keys(OWNER_SWITCHES), ...Object.keys(STALE_INSTALL_ENV), 'TERMTETHER_SRC']) {
    assert.equal(k in e, false, `${k} reached the button's installer`);
  }
  assert.equal('TT_AUTO_UPDATE' in e, false, 'the button is attended: an inherited TT_AUTO_UPDATE must not make it the timer');
  assert.equal(e.TT_UPDATE, '1');
  assert.doesNotMatch(e.output, /unattended update: ignoring/);
});

test('doctor reports the terminal\'s ttyd version on both platforms, and only a socket-incapable one fails it', () => {
  const cli = readFileSync(CLI, 'utf8');
  const doctor = cli.slice(cli.indexOf("console.log('checking the terminal\\'s ttyd version…');"));
  assert.ok(doctor.length < cli.length, 'could not find the doctor step — update this extractor');
  const step = doctor.slice(0, doctor.indexOf('if (!IS_MAC) {'));
  assert.match(step, /const r = ttydVersionCheck\(\);/, 'it runs before the Linux-only checks, so on a Mac too');
  assert.match(step, /if \(r\.degraded\) bad = true;/);
});

const PKG_STEP = region(SETUP, 'confirm_pkgs() {', '\nsay_installing() {', 'setup.sh')
  + region(SETUP, '\nOPTIONAL_PKGS="ttyd"', '\nif have_all $NEED_CMDS', 'setup.sh');
function pkgStep({ need = 'sh', nodeMajor = 22, ttyd = '1.7.4', tty = null, env = {} } = {}) {
  const T = mkdtempSync(join(tmpdir(), 'tt-pkgstep-'));
  try {
    exe(join(T, 'stub', 'apt-get'), `#!/bin/sh\necho "apt-get $*" >> "${T}/calls"\nexit 0\n`);
    exe(join(T, 'stub', 'locale-gen'), '#!/bin/sh\nexit 0\n');
    writeFileSync(join(T, 'calls'), '');
    if (ttyd) fakeTtyd(join(T, 'bin', 'ttyd'), ttyd);
    else exe(join(T, 'stub', 'ttyd'), '#!/bin/sh\nexit 1\n');
    if (tty) writeFileSync(join(T, 'tty'), `${tty}\n`);
    const script = `set -euo pipefail
T=${JSON.stringify(T)}; BIN_DIR="$T/bin"; SRC=/opt/tt/container
. ${JSON.stringify(join(HERE, 'product.sh'))}
${UI}
. ${JSON.stringify(join(HERE, 'consent.sh'))}
NEED_CMDS=${JSON.stringify(need)}; node_major(){ echo ${nodeMajor}; }
say_installing(){ :; }; tt_pkg_sudo_prime(){ :; }; tt_pkg_apt_argv(){ TT_PKG_APT=(apt-get -y); }; tt_pkg_wait_lock(){ :; }
tt_pkg_run(){ [ "$1" = -q ] && shift; shift; "$@"; }; tt_pkg_report(){ :; }; sudo(){ "$@"; }
${PKG_STEP}
pkgs_install
echo PKGS-DONE
`;
    const r = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: [join(T, 'stub'), '/usr/bin', '/bin'].join(':'), TT_TTY: tty ? join(T, 'tty') : join(T, 'none'), TT_TTY_OUT: join(T, 'prompts'), ...env },
    });
    const read = (f) => (existsSync(join(T, f)) ? readFileSync(join(T, f), 'utf8') : '');
    return { r, out: r.stdout + r.stderr, calls: read('calls'), prompts: read('prompts') };
  } finally { rmSync(T, { recursive: true, force: true }); }
}

test('setup.sh packages, NON-INTERACTIVE without the flag: nothing installed; it stops, naming exactly what is missing', () => {
  const o = pkgStep({ need: 'sh tt-no-such-cmd', nodeMajor: 0, ttyd: null });
  assert.equal(o.r.status, 1, o.out);
  assert.equal(o.calls, '', 'no package manager call');
  assert.equal(o.prompts, '');
  assert.match(o.out, /ERR nothing was installed, and the terminal cannot be set up without: Node\.js>=18 tt-no-such-cmd/);
  assert.match(o.out, /HINT Re-run the setup command from your dashboard, or:/);
  assert.match(o.out, /HINT +curl --proto '=https' --tlsv1.2 -fsSL https:\/\/termtether\.io\/install \| TERMTETHER_YES=1 bash/);
  assert.doesNotMatch(o.out, /bash \/opt\/tt\/container\/setup\.sh/);
});

test('setup.sh packages, NON-INTERACTIVE without the flag, nothing it needs is missing: nothing installed, it goes on', () => {
  const o = pkgStep();
  assert.equal(o.r.status, 0, o.out);
  assert.equal(o.calls, '');
  assert.match(o.out, /HINT no packages installed — what the terminal needs is already here/);
  assert.match(o.out, /PKGS-DONE/);
});

test('setup.sh packages, TERMTETHER_YES=1: installed without a prompt', () => {
  const o = pkgStep({ need: 'sh tt-no-such-cmd', nodeMajor: 0, ttyd: null, env: { TERMTETHER_YES: '1' } });
  assert.equal(o.r.status, 0, o.out);
  assert.equal(o.prompts, '');
  assert.match(o.calls, /^apt-get -y install curl .* ttyd$/m);
});

test('setup.sh packages, interactive n, only ttyd missing: skips the packages and continues', () => {
  const n = pkgStep({ need: 'sh', nodeMajor: 22, ttyd: null, tty: 'n' });
  assert.equal(n.r.status, 0, n.out);
  assert.equal(n.calls, '');
  assert.match(n.prompts, /Install these now\? \[y\/N\]/);
  assert.match(n.out, /PKGS-DONE/);
  assert.match(n.out, /ttyd was not installed from the package manager\. The pinned fetch is next/);
  assert.doesNotMatch(n.out, /cannot be set up without/);
});

test('setup.sh packages, interactive: y installs, n installs nothing and stops when something is missing', () => {
  const y = pkgStep({ need: 'sh tt-no-such-cmd', tty: 'y' });
  assert.equal(y.r.status, 0, y.out);
  assert.match(y.prompts, /Install these now\? \[y\/N\]/);
  assert.match(y.calls, /^apt-get -y install /m);
  const n = pkgStep({ need: 'sh tt-no-such-cmd', tty: 'n' });
  assert.equal(n.r.status, 1, n.out);
  assert.match(n.prompts, /Install these now\? \[y\/N\]/);
  assert.equal(n.calls, '');
  assert.match(n.out, /cannot be set up without: tt-no-such-cmd/);
});

test('setup.sh packages on the update paths: never asks, never installs (unless the owner\'s own flag on a manual update)', () => {
  for (const env of [{ TT_UPDATE: '1' }, { TT_AUTO_UPDATE: '1', TT_UPDATE: '1', TERMTETHER_YES: '1' }]) {
    const o = pkgStep({ need: 'sh', tty: 'y', env });
    assert.equal(o.r.status, 0, o.out);
    assert.equal(o.prompts, '', JSON.stringify(env));
    assert.equal(o.calls, '', JSON.stringify(env));
  }
  const manual = pkgStep({ need: 'sh', env: { TT_UPDATE: '1', TERMTETHER_YES: '1' } });
  assert.match(manual.calls, /apt-get -y install/);
});

const INSTALL_SH = readFileSync(join(HERE, '..', 'install.sh'), 'utf8');
const UPFRONT = region(INSTALL_SH, 'TT_SKIP_TERM=""\nTT_MISSING=""', 'tt_node_ensure "$TT_NODE_FLOOR" || exit 1', 'install.sh');
function upfront({ node = true, termEnabled = false, need = 'sh', ttyd = '1.7.4', tty = null, env = {} } = {}) {
  const T = mkdtempSync(join(tmpdir(), 'tt-upfront-'));
  try {
    exe(join(T, 'stub', 'systemctl'), `#!/bin/sh\nexit ${termEnabled ? 0 : 1}\n`);
    if (ttyd) fakeTtyd(join(T, 'home', '.local', 'bin', 'ttyd'), ttyd);
    else exe(join(T, 'stub', 'ttyd'), '#!/bin/sh\nexit 1\n');
    if (tty) writeFileSync(join(T, 'tty'), `${tty}\n`);
    const block = UPFRONT.replace('tt_prereq_missing "$HOME/.local/bin" curl git tmux jq', 'tt_prereq_missing "$HOME/.local/bin" $NEED');
    assert.notEqual(block, UPFRONT, 'could not narrow the command list — update this test');
    const script = `set -euo pipefail
HOME=${JSON.stringify(join(T, 'home'))}; BASE=termtether.io; CLI_NAME=termtether; SRC=/src; TT_NODE_FLOOR=18; NEED=${JSON.stringify(need)}
. ${JSON.stringify(join(HERE, 'product.sh'))}
${UI}
. ${JSON.stringify(join(HERE, 'consent.sh'))}
tt_node_find(){ ${node ? 'echo /usr/bin/node' : 'return 1'}; }
${block}
echo "GO skip=$TT_SKIP_TERM missing=$TT_MISSING"
`;
    const r = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: [join(T, 'stub'), '/usr/bin', '/bin'].join(':'), TT_TTY: tty ? join(T, 'tty') : join(T, 'none'), TT_TTY_OUT: join(T, 'prompts'), ...env },
    });
    return { r, out: r.stdout + r.stderr };
  } finally { rmSync(T, { recursive: true, force: true }); }
}

test('install.sh, fresh and NON-INTERACTIVE without the flag: stops before installing anything, naming what is missing and the re-run command', () => {
  const o = upfront({ node: false, need: 'sh tt-no-such-cmd', ttyd: null });
  assert.equal(o.r.status, 1, o.out);
  assert.match(o.out, /ERR nothing was installed: this run has nobody to ask, and termtether needs: Node\.js>=18 tt-no-such-cmd ttyd/);
  assert.match(o.out, /HINT +curl --proto '=https' --tlsv1.2 -fsSL https:\/\/termtether\.io\/install \| TERMTETHER_YES=1 bash/);
});

test('install.sh: with the flag, or a terminal to ask, it goes on (the prompts come later)', () => {
  for (const extra of [{ env: { TERMTETHER_YES: '1' } }, { tty: 'y' }]) {
    const o = upfront({ node: false, need: 'sh tt-no-such-cmd', ttyd: null, ...extra });
    assert.equal(o.r.status, 0, o.out);
    assert.match(o.out, /GO skip= missing=Node\.js>=18 tt-no-such-cmd ttyd/);
  }
});

test('install.sh on an update that would need installs: installs nothing, keeps the box, warns, skips the terminal setup', () => {
  for (const env of [{ TT_UPDATE: '1' }, { TT_UPDATE: '1', TT_AUTO_UPDATE: '1', TERMTETHER_YES: '1' }]) {
    const o = upfront({ need: 'sh tt-no-such-cmd', tty: 'y', env });
    assert.equal(o.r.status, 0, o.out);
    assert.match(o.out, /WARN this update installs nothing, and the terminal still needs: tt-no-such-cmd/);
    assert.match(o.out, /HINT To install it: TERMTETHER_YES=1 termtether update/);
    assert.match(o.out, /GO skip=1 /);
  }
  assert.match(INSTALL_SH, /^if ! tt_any_term_enabled && \[ -n "\$TT_SKIP_TERM" \]; then$/m,
    'and the setup.sh gate honours it');
});

test('install.sh: a routine update on a box that has everything is untouched — nothing missing, nothing said', () => {
  const o = upfront({ termEnabled: true, need: 'tt-no-such-cmd', ttyd: null, env: { TT_UPDATE: '1' } });
  assert.equal(o.r.status, 0, o.out);
  assert.match(o.out, /^GO skip= missing=$/m);
  assert.doesNotMatch(o.out, /WARN|ERR/);
});

const HAVE_SCRIPT = process.platform === 'linux' && ['script', 'setpriv'].every((b) => spawnSync(b, ['--version'], { stdio: 'ignore' }).status === 0);
test('piped `… | bash` from a real terminal still prompts; the same pipe with no controlling terminal does not', { skip: !HAVE_SCRIPT && 'needs util-linux script' }, () => {
  const T = mkdtempSync(join(tmpdir(), 'tt-pipe-'));
  try {
    const prog = `tt_hint(){ echo "HINT $*"; }; . ${JSON.stringify(join(HERE, 'consent.sh'))}
if tt_consent_pkgs "Install these now?"; then echo ANSWER=yes; else echo ANSWER=no; fi
`;
    writeFileSync(join(T, 'prog.sh'), prog);
    const env = { PATH: process.env.PATH, HOME: T };
    const pty = spawnSync('setpriv', ['--pdeathsig', 'KILL', '--', 'script', '-qec', `cat ${JSON.stringify(join(T, 'prog.sh'))} | bash`, '--output-limit', '16777216', '/dev/null'], { input: 'y\n', encoding: 'utf8', env, timeout: 20000, killSignal: 'SIGKILL' });
    assert.match(pty.stdout, /Install these now\? \[y\/N\]/, `the prompt reached the terminal:\n${pty.stdout}`);
    assert.match(pty.stdout, /ANSWER=yes/);
    const none = spawnSync('setsid', ['-w', 'bash', '-c', `cat ${JSON.stringify(join(T, 'prog.sh'))} | bash`], { input: 'y\n', encoding: 'utf8', env, timeout: 20000 });
    assert.doesNotMatch(none.stdout, /\[y\/N\]/);
    assert.match(none.stdout, /no interactive terminal to ask on, so nothing is installed\. TERMTETHER_YES=1 allows it for one run\./);
    assert.match(none.stdout, /ANSWER=no/);
  } finally { rmSync(T, { recursive: true, force: true }); }
});

test('doctor checks the terminal\'s prerequisites on both platforms, and fails on a red result', () => {
  const cli = readFileSync(CLI, 'utf8');
  const at = cli.indexOf("console.log('checking the terminal\\'s prerequisites (tmux, ttyd)…');");
  assert.ok(at > 0, 'could not find the doctor step — update this extractor');
  const step = cli.slice(at, cli.indexOf('if (!IS_MAC) {', at));
  assert.match(step, /prereqReport\(/);
  assert.match(step, /if \(r\.degraded\) bad = true;/);
});

const REAL_TTYD = process.env.TT_TEST_TTYD || '';
test('a real, supported ttyd is step 1: graded by the real socket probe and used as-is — nothing installed, asked or fetched',
  { skip: !REAL_TTYD && process.env.TT_TEST_REQUIRE_TTYD !== '1' && 'set TT_TEST_TTYD to a real ttyd' }, () => {
    assert.ok(REAL_TTYD && existsSync(REAL_TTYD), 'TT_TEST_REQUIRE_TTYD=1 but TT_TEST_TTYD is not a ttyd binary');
    const T = mkdtempSync(join(tmpdir(), 'tt-acq-real-'));
    try {
      const script = `set -euo pipefail
SRC=${JSON.stringify(HERE)}; T=${JSON.stringify(T)}
. "$SRC/product.sh"
${UI}
. "$SRC/ttyd-socket.sh"
. "$SRC/consent.sh"
. "$SRC/ttyd-acquire.sh"
tt_acq_candidates() { printf '%s\\n' "$TT_TEST_TTYD"; }
tt_acq_pkg() { echo PKG >> "$T/calls"; return 1; }
tt_acq_offer() { echo OFFER >> "$T/calls"; return 1; }
tt_acq_fetch() { echo FETCH >> "$T/calls"; return 1; }
tt_acq_manual() { :; }
echo "GRADE $(tt_ttyd_grade "$TT_TEST_TTYD")"
tt_ttyd_acquire
echo "RESULT bin=$TTYD_BIN acq=$TTYD_ACQ how=$TTYD_ACQ_HOW"
`;
      const r = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, TT_TEST_TTYD: REAL_TTYD, TT_TTY: join(T, 'no-such-tty'), TT_TTY_OUT: join(T, 'prompts') },
      });
      const out = r.stdout + r.stderr;
      assert.equal(r.status, 0, out);
      assert.match(out, /^GRADE supported$/m, `the real ${REAL_TTYD} must grade supported (>= floor, serves a socket)\n${out}`);
      assert.match(out, new RegExp(`^RESULT bin=${REAL_TTYD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} acq=supported how=found$`, 'm'), out);
      assert.equal(existsSync(join(T, 'calls')), false, 'no package step, no offer, no fetch');
      assert.equal(existsSync(join(T, 'prompts')), false, 'no prompt');
    } finally {
      rmSync(T, { recursive: true, force: true });
    }
  });

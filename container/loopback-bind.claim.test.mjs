import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import './scratch-home.mjs';
import { startProxy, listeningSockets, proxySkipReason } from './proxy-box-kit.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SETUP = readFileSync(join(HERE, 'setup.sh'), 'utf8');
const MAC = readFileSync(join(HERE, 'setup-macos.sh'), 'utf8');
const MOBILEBAR = readFileSync(join(HERE, 'install-mobilebar.sh'), 'utf8');
const LIB = `. ${JSON.stringify(join(HERE, 'product.sh'))}\n. ${JSON.stringify(join(HERE, 'ttyd-socket.sh'))}\n`;

function grab(src, re, what, where) {
  const m = src.match(re);
  assert.ok(m, `could not find ${what} in ${where} — update this extractor`);
  return m[0];
}

function sh(script) {
  return execFileSync('bash', ['-c', `set -euo pipefail\n${LIB}${script}`], { encoding: 'utf8' });
}

function render(prelude, snippet, outName) {
  const dir = mkdtempSync(join(tmpdir(), 'tt-bind-'));
  try {
    sh(`TMPDIR_OUT=${JSON.stringify(dir)}\n${prelude}\n${snippet}\n`);
    return readFileSync(join(dir, outName), 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function addressLiterals(text) {
  return [
    ...(text.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || []),
    ...(text.match(/(?<![\w:])(?:0\.0\.0\.0|::|\[::\]|::0|localhost)(?![\w.])/g) || []),
  ];
}

function interfaceArgs(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (['--interface', '-i', '--listen', '--bind'].includes(argv[i])) out.push(argv[i + 1]);
    const inline = /^(?:--interface|--listen|--bind)=(.*)$/.exec(argv[i]);
    if (inline) out.push(inline[1]);
  }
  return out;
}
function portArgs(argv) {
  return argv.filter((a, i) => a === '--port' || a === '-p' || /^--port=/.test(a) || (i > 0 && argv[i - 1] === '-p'));
}


const SOCK_L = '/run/user/1000/termtether/ttyd.sock';
const linuxUnit = () => sh(`tt_linux_term_unit /usr/bin/ttyd "$(TT_TTYD_RUNTIME_BASE= tt_ttyd_socket_linux 1000)"`);

function systemdArgv(value) {
  const out = [];
  const re = /'([^']*)'|"([^"]*)"|(\S+)/g;
  for (const m of value.replace(/\\\n\s*/g, ' ').matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
function unitValues(unit, key) {
  const out = [];
  const re = new RegExp(`^${key}=([\\s\\S]*?)(?<!\\\\)\\n`, 'gm');
  for (const m of unit.matchAll(re)) out.push(m[1]);
  return out;
}
const execStartArgv = (unit) => {
  const v = unitValues(unit, 'ExecStart');
  assert.equal(v.length, 1, 'exactly one ExecStart= in the generated termtether-term.service');
  return systemdArgv(v[0]);
};

const proxyBase = 'RELAY_BASE_DOMAIN=proxy-box.invalid\n';
async function runningProxy(t, opts = {}) {
  if (process.platform !== 'linux') { t.skip('reads the proxy\'s listening sockets from /proc'); return null; }
  const why = proxySkipReason();
  if (why) { t.skip(why); return null; }
  const p = startProxy({ relayEnv: proxyBase, ...opts });
  t.after(() => p.stop());
  await p.waitFor(/\[termtether\/control-socket\] listening on /);
  const sockets = listeningSockets(p.pid);
  assert.ok(sockets, 'could not read the proxy\'s sockets from /proc');
  return { p, sockets };
}

for (const [mode, tlsDir] of [['plaintext', false], ['passthrough', true]]) {
  test(`claim: no inbound ports — every listener the proxy opens is bound to 127.0.0.1 (${mode} listener)`, async (t) => {
    const run = await runningProxy(t, { tlsDir });
    if (!run) return;
    assert.match(run.p.output(), new RegExp(`termtether mobilebar proxy :0 -> ttyd .* \\(${mode}`), `the ${mode} listener is the one that started`);
    assert.equal(run.sockets.tcp.length, 1, `exactly one TCP listener: ${JSON.stringify(run.sockets.tcp)}`);
    for (const l of run.sockets.tcp) assert.equal(l.address, '127.0.0.1', `TCP listener ${l.address}:${l.port} is not loopback`);
    assert.ok(run.sockets.tcp[0].port > 0);
  });
}

test('claim: no inbound ports — the proxy\'s control socket listens on a filesystem path, not a port', async (t) => {
  const run = await runningProxy(t);
  if (!run) return;
  const sock = join(run.p.cfg, 'proxy-run', 'proxy.sock');
  assert.deepEqual(run.sockets.unix, [sock], 'one Unix listener: the control socket');
  assert.equal(statSync(dirname(sock)).mode & 0o777, 0o700, 'in a 0700 directory');
  assert.ok(statSync(sock).isSocket());
  assert.equal(run.sockets.tcp.length, 1, 'and it adds no TCP listener of its own');
});

test('Linux ttyd unit refuses cross-origin/unauthenticated WebSocket clients', () => {
  const unit = linuxUnit();
  const argv = execStartArgv(unit);
  const iface = interfaceArgs(argv);
  assert.deepEqual(iface, [SOCK_L], 'ttyd must be given exactly one interface: the per-user socket');
  assert.ok(iface[0].startsWith('/') && iface[0].endsWith('.sock'), 'absolute, and .sock — ttyd only then binds AF_UNIX');
  assert.deepEqual(portArgs(argv), [], 'no --port: there is no TCP listener to reach from a browser');
  assert.equal(SOCK_L.slice(0, SOCK_L.lastIndexOf('/')), '/run/user/1000/termtether');
  assert.deepEqual(unitValues(unit, 'RuntimeDirectory'), ['termtether']);
  assert.deepEqual(unitValues(unit, 'RuntimeDirectoryMode'), ['0700']);
  assert.deepEqual(unitValues(unit, 'RuntimeDirectoryPreserve'), [], 'removed on stop: no stale socket outlives ttyd');
  assert.deepEqual(unitValues(unit, 'ExecStartPre'), [], 'no hand-made directory any more — systemd owns it');
  assert.deepEqual(unitValues(unit, 'UMask'), ['0077']);
  const post = unitValues(unit, 'ExecStartPost');
  assert.equal(post.length, 1);
  assert.match(post[0], new RegExp(`^-/bin/sh -c '.*chmod 0600 ${SOCK_L.replace(/\./g, '\\.')}'$`),
    'libwebsockets leaves the socket 0660 — put it back to 0600, non-fatally');
  assert.ok(!/\$/.test(unit), 'no `$` anywhere: nothing for systemd (or bash) to expand');
});

test('linux: the generated ttyd unit contains NO address at all — not even loopback', () => {
  const unit = linuxUnit();
  assert.deepEqual(addressLiterals(unit), [], `address in the generated unit:\n${unit}`);
  assert.ok(!/--port/.test(unit), 'no --port anywhere in the unit');
});

test('linux: ttyd is still unauthenticated, which is why the socket\'s directory is load-bearing', () => {
  const argv = execStartArgv(linuxUnit());
  assert.ok(argv.includes('--writable'), 'expected the terminal daemon to still run --writable');
  assert.ok(!argv.some((a) => a === '--credential' || a.startsWith('--credential=')),
    'ttyd now takes --credential — revisit: the socket directory is no longer the only gate');
});

test('linux: setup.sh writes THAT unit, for the user\'s socket, and has no port or bind knob left', () => {
  assert.match(SETUP, /^TTYD_SOCK="\$\(tt_ttyd_socket_linux "" "\$PRODUCT"\)"$/m);
  assert.match(SETUP, /^TERM_UNIT_NAME="\$\(tt_term_unit "\$PRODUCT"\)"$/m, 'the INSTALLING product\'s own terminal unit');
  assert.match(SETUP, /^TERM_UNIT="\$UNIT_DIR\/\$TERM_UNIT_NAME"$/m);
  assert.match(SETUP, /^tt_linux_term_unit "\$TTYD_BIN" "\$TTYD_SOCK" "\$PRODUCT" > "\$TERM_UNIT\.new"$/m);
  assert.match(SETUP, /^mv -f "\$TERM_UNIT\.new" "\$TERM_UNIT"$/m);
  assert.ok(!/^\s*(PORT|BIND)=/m.test(SETUP), 'no PORT= / BIND= default left in setup.sh');
  assert.ok(!/--port|--interface \$\{BIND\}/.test(SETUP));
  assert.ok(SETUP.indexOf('tt_ttyd_socket_reason "$TTYD_SOCK"') < SETUP.indexOf('confirm_pkgs "apt-get"'));
  assert.match(SETUP, /^\. "\$SRC\/ttyd-acquire\.sh"$/m);
  assert.match(readFileSync(join(HERE, 'ttyd-acquire.sh'), 'utf8'), /tt_ttyd_socket_probe "\$b"/);
  assert.ok(SETUP.indexOf('tt_ttyd_grade "$BIN_DIR/ttyd"') < SETUP.indexOf('tt_linux_term_unit "$TTYD_BIN"'));
});

test('linux: setup.sh FAILS without linger — a socket in /run/user/<uid> would vanish at every logout', () => {
  const block = grab(SETUP, /^tt_linger_ensure sudo \|\| exit 1$/m, 'the linger refusal', 'setup.sh');
  assert.ok(SETUP.indexOf(block) < SETUP.indexOf('systemctl --user enable --now "$TERM_UNIT_NAME"'),
    'refused before the terminal is enabled');
  assert.match(SETUP, /^tt_user_manager_ready \|\| exit 1$/m, 'and waits for the user manager');
});

test('linux: the proxy unit points at the same socket, and NEVER at a port', () => {
  const block = grab(MOBILEBAR, /^case "\$TT_TTYD_UPSTREAM" in\n[\s\S]*?\nesac$/m, 'the upstream case', 'install-mobilebar.sh');
  const writer = grab(MOBILEBAR, /^write_proxy_unit\(\) \{\n[\s\S]*?\n\}$/m, 'the proxy unit writer', 'install-mobilebar.sh');
  const heredoc = `${writer}\nwrite_proxy_unit "$TT_TTYD_UPSTREAM"`;
  const prelude = 'UNIT_DIR="$TMPDIR_OUT"; PROXY_UNIT=p.service; PRODUCT=termtether; LISTEN_PORT=4020; REQUIRES=termtether-term.service;'
    + ' CONFIG_DIR=/c; CLI_PATH=/b/termtether; INSTALL_ROOT=/r; NODE_BIN=/n; NODE_SHIM=/r/bin/node; DEST=/d; tt_err() { :; }';
  const onSock = render(`${prelude}\nTT_TTYD_UPSTREAM=socket:${SOCK_L}`, `${block}\n${heredoc}`, 'p.service');
  assert.match(onSock, new RegExp(`^Environment=TTYD_SOCKET=${SOCK_L.replace(/\./g, '\\.')}$`, 'm'));
  assert.ok(!/^Environment=TTYD_PORT/m.test(onSock), 'a socket unit carries no port for the proxy to fall back to');
  const r = spawnSync('bash', ['-c', `set -uo pipefail\nTMPDIR_OUT=$(mktemp -d)\n${prelude}\nTT_TTYD_UPSTREAM=port:4021\n${block}\n${heredoc}\nls "$TMPDIR_OUT"`], { encoding: 'utf8' });
  assert.notEqual(r.status, 0, 'a TCP upstream must abort the proxy install');
  assert.ok(!/p\.service/.test(r.stdout), 'no proxy unit pointed at a port');
  assert.ok(!/TTYD_PORT=/.test(block) && !/TTYD_PORT=/.test(writer));
  assert.ok(MOBILEBAR.indexOf('TT_TERM_PROXY_WRITE=write_proxy_unit') < MOBILEBAR.indexOf('tt_linux_term_migrate "$UNIT_DIR" "$HOME" "$INSTALL_ROOT" "$PRODUCT"'));
  assert.ok(MOBILEBAR.indexOf('tt_linux_term_migrate "$UNIT_DIR"') < MOBILEBAR.indexOf('write_proxy_unit "$TT_TTYD_UPSTREAM"'));
});


const MAC_TERM_PLIST = grab(
  MAC,
  /^TTYD_LAUNCH_XML="\$\(tt_ttyd_launcher \| tt_xml_escape\)"\ncat > "\$TMP\/term\.plist" <<PLIST\n[\s\S]*?\nPLIST$/m,
  'the io.termtether.term plist heredoc',
  'setup-macos.sh',
);
const MAC_TERM_REWRITE = grab(
  MAC,
  /^sed -i\.bak -e "s#<string>io\.termtether\.term<\/string>#<string>\$TERM_LABEL<\/string>#" "\$TMP\/term\.plist" \\\n\s+&& rm -f "\$TMP\/term\.plist\.bak"$/m,
  'the term.plist label rewrite',
  'setup-macos.sh',
);
const MAC_MB_PLIST = grab(MAC, /^cat > "\$TMP\/mobilebar\.plist" <<PLIST\n[\s\S]*?\nPLIST$/m, 'the mobilebar plist heredoc', 'setup-macos.sh');

function macPrelude(user) {
  return [
    'TMP="$TMPDIR_OUT"',
    'TTYD_BIN=/opt/homebrew/bin/ttyd',
    `TT_USER=${user}`,
    `TT_HOME=/Users/${user}`,
    `BIN_DIR=/Users/${user}/.local/bin`,
    `LOG_DIR=/Users/${user}/Library/Logs/termtether`,
    'PLIST_PATH=/opt/homebrew/bin:/usr/bin:/bin',
    'TTYD_SOCK="$(tt_ttyd_socket_mac "$TT_HOME")"',
  ].join('\n');
}

function macTermPlist(user = 'alice', label = 'io.termtether.term') {
  return render(macPrelude(user), `${MAC_TERM_PLIST}\nTERM_LABEL=${label}\n${MAC_TERM_REWRITE}`, 'term.plist');
}

const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function programArguments(plist) {
  const m = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist);
  assert.ok(m, 'no ProgramArguments array in the generated io.termtether.term plist');
  return [...m[1].matchAll(/<string>([^<]*)<\/string>/g)].map((s) => unxml(s[1]));
}

test('macOS term daemon plist refuses cross-origin/unauthenticated WebSocket clients', () => {
  for (const [user, label] of [
    ['alice', 'io.termtether.term'],
    ['alice', 'io.termtether.term-alice'],
    ['claude', 'io.termtether.term-claude'],
  ]) {
    const plist = macTermPlist(user, label);
    const argv = programArguments(plist);
    const sock = `/Users/${user}/.config/termtether/run/ttyd.sock`;
    assert.match(plist, new RegExp(`<key>Label</key><string>${label.replace(/\./g, '\\.')}</string>`));
    assert.match(plist, new RegExp(`<key>UserName</key><string>${user}</string>`));
    assert.deepEqual(interfaceArgs(argv), [sock], `${label}: exactly one interface, ${user}'s own socket`);
    assert.deepEqual(portArgs(argv), [], `${label}: no --port`);
    assert.deepEqual(addressLiterals(argv.join(' ')), [], `${label}: no address in ttyd's argv`);
    assert.deepEqual(argv.slice(0, 2), ['/bin/sh', '-c']);
    assert.equal(argv[2], sh('tt_ttyd_launcher').replace(/\n$/, ''), 'the launcher survives XML escaping byte for byte');
    assert.equal(argv[3], '/opt/homebrew/bin/ttyd');
    assert.match(plist, /<key>Umask<\/key><integer>63<\/integer>/, 'umask 077 for anything the job creates');
    assert.ok(argv.includes('--writable') && !argv.some((a) => /^--credential/.test(a)),
      'still unauthenticated — which is why the socket\'s directory is the gate');
  }
});

test('macOS: the proxy plist points at the same socket, and nothing rewrites it to a port', () => {
  const plist = render(`${macPrelude('alice')}\nMB_LABEL=io.termtether.mobilebar; LISTEN_PORT=4020; BAR_DIR=/b; RELAY_ENV=/r; CONFIG_DIR=/c; CLI_NAME=termtether; INSTALL_ROOT=/i; NODE_BIN=/n; NODE_SHIM=/i/bin/node; PRODUCT=termtether`,
    MAC_MB_PLIST, 'mobilebar.plist');
  assert.match(plist, /<key>TTYD_SOCKET<\/key><string>\/Users\/alice\/\.config\/termtether\/run\/ttyd\.sock<\/string>/);
  assert.ok(!/TTYD_PORT/.test(plist), 'the plist the installer writes has no port');
  assert.ok(!/<key>TTYD_PORT<\/key>/.test(MAC), 'no rewrite of the proxy plist onto a port');
  assert.ok(!/tt_relay_set "\$RELAY_ENV" TT_TTYD_PORT/.test(MAC), 'no TCP pointer written to relay.env');
  assert.ok(!/term_keep_tcp/.test(MAC), 'no "keep the TCP daemon" path');
});

test('macOS: the rendered plists are well-formed property lists', (t) => {
  const py = spawnSync('python3', ['-c', 'import plistlib,sys; plistlib.loads(sys.stdin.buffer.read())'], { input: '<plist/>' });
  if (py.error || py.status !== 0) { t.skip('python3 plistlib not available'); return; }
  for (const plist of [macTermPlist(), macTermPlist('claude', 'io.termtether.term-claude')]) {
    const r = spawnSync('python3', ['-c', 'import plistlib,sys; d=plistlib.loads(sys.stdin.buffer.read()); print(d["ProgramArguments"][2])'],
      { input: plist, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.replace(/\n$/, ''), sh('tt_ttyd_launcher').replace(/\n$/, ''), 'launchd will hand sh the launcher verbatim');
  }
});

test('each platform puts the socket at its per-user path: /run/user/<uid> on Linux, ~/.config on macOS', () => {
  assert.equal(interfaceArgs(execStartArgv(linuxUnit()))[0], '/run/user/1000/termtether/ttyd.sock');
  assert.equal(interfaceArgs(programArguments(macTermPlist()))[0], '/Users/alice/.config/termtether/run/ttyd.sock');
});

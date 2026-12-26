import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, lstatSync, existsSync, symlinkSync, statSync,
} from 'node:fs';
import { join, dirname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import {
  defaultTtydSocket, resolveTtydUpstream, httpRequestOptions, netConnectOptions, wsDial,
} from './mobilebar/ttyd-upstream.mjs';
import { ttydSocketFor } from './term-daemon.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = [
  `. ${JSON.stringify(join(HERE, 'product.sh'))}`,
  `. ${JSON.stringify(join(HERE, 'ttyd-socket.sh'))}`,
  'tt_ok() { echo "OK: $*" >&2; }; tt_warn() { echo "WARN: $*" >&2; }; tt_err() { echo "ERR: $*" >&2; }; tt_hint() { echo "HINT: $*" >&2; }',
].join('\n');
const IS_LINUX = process.platform === 'linux';

const SAFE = { TT_TTYD_RUNTIME_BASE: '/nonexistent/tt-runtime', TT_LOGINCTL: 'false' };
function bash(script, env = {}) {
  return spawnSync('bash', ['-c', `set -uo pipefail\n${LIB}\n${script}`], {
    encoding: 'utf8', env: { ...process.env, ...SAFE, ...env }, timeout: 60_000,
  });
}
function bashOk(script, env) {
  const r = bash(script, env);
  assert.equal(r.status, 0, `bash failed (${r.status}):\n${r.stderr}\n${r.stdout}`);
  return r.stdout;
}

function findTtyd() {
  if (process.env.TT_TEST_TTYD) return process.env.TT_TEST_TTYD;
  const r = spawnSync('sh', ['-c', 'command -v ttyd'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
}
const TTYD = findTtyd();
function needTtyd(t) {
  if (TTYD) return true;
  if (process.env.TT_TEST_REQUIRE_TTYD === '1') assert.fail('TT_TEST_REQUIRE_TTYD=1 but no ttyd was found (set TT_TEST_TTYD)');
  t.skip('no ttyd on this machine (set TT_TEST_TTYD to run the runtime half)');
  return false;
}

function fixtureHome(tag) {
  const base = existsSync('/tmp') ? '/tmp' : tmpdir();
  const root = mkdtempSync(join(base, `tt-${tag}-`));
  chmodSync(root, 0o755);
  const home = join(root, 'h');
  mkdirSync(join(home, '.config', 'termtether'), { recursive: true, mode: 0o755 });
  mkdirSync(join(home, '.local', 'bin'), { recursive: true, mode: 0o755 });
  for (const d of [home, join(home, '.config'), join(home, '.config', 'termtether'), join(home, '.local'), join(home, '.local', 'bin')]) chmodSync(d, 0o755);
  const attach = join(home, '.local', 'bin', 'termtether-attach');
  writeFileSync(attach, '#!/bin/sh\necho "ARGS:$*"\nexec /bin/sh\n', { mode: 0o755 });
  const rt = join(root, 'rt');
  mkdirSync(rt, { mode: 0o755 }); chmodSync(rt, 0o755);
  const sock = defaultTtydSocket(home, { platform: 'linux', runtimeBase: rt });
  const macSock = defaultTtydSocket(home, { platform: 'darwin' });
  for (const p of [sock, macSock]) assert.ok(p.startsWith(root), `fixture path escaped the fixture: ${p}`);
  return { root, home, rt, sock, macSock, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const uid = process.getuid();
const mode = (p) => lstatSync(p).mode & 0o777;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(100); }
  return false;
}
const isSocket = (p) => { try { return lstatSync(p).isSocket(); } catch { return false; } };

function tcpListenersOf(pid) {
  const ss = spawnSync('ss', ['-ltnpH'], { encoding: 'utf8' });
  if (ss.status === 0) return ss.stdout.split('\n').filter((l) => l.includes(`pid=${pid},`));
  const lsof = spawnSync('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8' });
  if (!lsof.error) return lsof.stdout.split('\n').slice(1).filter(Boolean);
  return null;
}

function wsFrame(payload) {
  const mask = crypto.randomBytes(4);
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x82, 0x80 | len]) : Buffer.from([0x82, 0x80 | 126, len >> 8, len & 255]);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
  return Buffer.concat([head, mask, body]);
}
function ttydOverStream(sock, { path = '/ws', cmd, until, ms = 8000 }) {
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0); let upgraded = false; let status = ''; let out = '';
    const done = () => { clearTimeout(timer); try { sock.destroy(); } catch {} resolve({ status, output: out }); };
    const timer = setTimeout(done, ms);
    sock.on('error', done);
    sock.on('close', done);
    sock.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
      + `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n`
      + 'Sec-WebSocket-Protocol: tty\r\n\r\n');
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!upgraded) {
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        status = buf.subarray(0, buf.indexOf('\r\n')).toString();
        buf = buf.subarray(end + 4);
        upgraded = true;
        if (!/ 101 /.test(status)) return done();
        sock.write(wsFrame(JSON.stringify({ AuthToken: '', columns: 80, rows: 24 })));
        setTimeout(() => sock.write(wsFrame(`0${cmd}\n`)), 300);
      }
      for (;;) {
        if (buf.length < 2) return;
        let len = buf[1] & 0x7f; let off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + len) return;
        const payload = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        if (payload[0] === 0x30) out += payload.subarray(1).toString();
        if (until && out.includes(until)) return done();
      }
    });
  });
}


test('claim: the terminal is a Unix socket in a 0700 per-user directory, with no TCP listener — shell, proxy and doctor derive the same per-user socket path, on each platform', () => {
  const linux = bash('tt_ttyd_socket_linux 1234', { TT_TTYD_RUNTIME_BASE: '', XDG_RUNTIME_DIR: '/somewhere/else' });
  assert.equal(linux.stdout, '/run/user/1234/termtether/ttyd.sock');
  assert.equal(defaultTtydSocket('/home/a', { platform: 'linux', uid: 1234 }), linux.stdout, 'container/mobilebar/ttyd-upstream.mjs');
  assert.equal(ttydSocketFor('/home/a', { platform: 'linux', uid: 1234 }), linux.stdout, 'container/term-daemon.mjs');
  const mine = bash('tt_ttyd_socket_linux', { TT_TTYD_RUNTIME_BASE: '', XDG_RUNTIME_DIR: '' });
  assert.equal(mine.stdout, `/run/user/${uid}/termtether/ttyd.sock`, 'with no argument: `id -u`, even with no XDG_RUNTIME_DIR');
  assert.equal(defaultTtydSocket('/home/a', { platform: 'linux' }), mine.stdout);
  const mac = bashOk('tt_ttyd_socket_mac /Users/alice');
  assert.equal(mac, '/Users/alice/.config/termtether/run/ttyd.sock');
  assert.equal(defaultTtydSocket('/Users/alice', { platform: 'darwin' }), mac);
  assert.equal(ttydSocketFor('/Users/alice', { platform: 'darwin' }), mac);
  assert.equal(bashOk('tt_ttyd_run_dir_mac /Users/alice'), '/Users/alice/.config/termtether/run');
  for (const f of ['ttyd-socket.sh', 'setup.sh', 'install-mobilebar.sh', 'term-daemon.mjs', 'mobilebar/ttyd-upstream.mjs', '../scripts/box-health.sh'].filter((g) => g !== '../scripts/box-health.sh' || existsSync(join(HERE, g)))) {
    const src = readFileSync(join(HERE, f), 'utf8').split('\n').filter((l) => !/^\s*(#|\/\/|\*)/.test(l)).join('\n');
    assert.ok(!/\$\{?XDG_RUNTIME_DIR/.test(src), `${f} reads XDG_RUNTIME_DIR`);
  }
  assert.match(readFileSync(join(HERE, 'setup.sh'), 'utf8'), /^TTYD_SOCK="\$\(tt_ttyd_socket_linux "" "\$PRODUCT"\)"$/m);
  const dev = bashOk('tt_ttyd_socket_linux 1234 termtether-dev', { TT_TTYD_RUNTIME_BASE: '' });
  assert.equal(dev, '/run/user/1234/termtether-dev/ttyd.sock');
  assert.equal(defaultTtydSocket('/home/a', { platform: 'linux', uid: 1234, product: 'termtether-dev' }), dev);
  assert.equal(ttydSocketFor('/home/a', { platform: 'linux', uid: 1234, product: 'termtether-dev' }), dev);
});

test('a path the OS cannot bind, or the service definition cannot carry, is refused up front', () => {
  const max = Number(bashOk('tt_ttyd_socket_max'));
  assert.equal(max, IS_LINUX ? 107 : 103, 'sun_path is 108 bytes on Linux, 104 on macOS/BSD, NUL included');
  const ok = (p) => bash(`tt_ttyd_socket_reason ${JSON.stringify(p)}`);
  assert.equal(ok('/Users/alice/.config/termtether/run/ttyd.sock').status, 0);
  const long = `/${'h'.repeat(max - '/.config/termtether/run/ttyd.sock'.length)}/.config/termtether/run/ttyd.sock`;
  assert.equal(long.length, max + 1);
  const r = ok(long);
  assert.equal(r.status, 1);
  assert.match(r.stdout, new RegExp(`is ${max + 1} bytes; this OS binds at most ${max}`));
  assert.equal(ok(long.slice(1)).status, 1, 'relative');
  assert.match(ok('/Users/First Last/.config/termtether/run/ttyd.sock').stdout, /cannot carry/);
  assert.match(ok('/home/a%b/.config/termtether/run/ttyd.sock').stdout, /cannot carry/, '% is a systemd specifier');
  assert.match(ok('/home/a/.config/termtether/run/ttyd').stdout, /ending in \.sock/, 'ttyd binds AF_UNIX only for .sock');
});

test('the ttyd floor can be lowered for a distro package, never below the release with socket support', () => {
  assert.equal(bashOk('echo "$TT_TTYD_SOCKET_MIN $TT_TTYD_FLOOR"').trim(), '1.4.0 1.7.7');
  assert.equal(bashOk('echo "$TT_TTYD_FLOOR"', { TT_TTYD_FLOOR: '1.6.0' }).trim(), '1.6.0', 'an override is honoured');
  assert.equal(bashOk('echo "$TT_TTYD_FLOOR"', { TT_TTYD_FLOOR: '1.2.0' }).trim(), '1.4.0',
    'but never below the socket minimum — a floor that admits a ttyd with no -i <path>.sock admits no terminal');
});


test('the run dir is made 0700 and the caller\'s, a loose one is repaired, a symlink is refused', () => {
  const f = fixtureHome('dir');
  try {
    const dir = join(f.home, '.config', 'termtether', 'run');
    bashOk(`tt_ttyd_run_dir_ensure ${JSON.stringify(dir)}`);
    assert.equal(mode(dir), 0o700);
    assert.equal(lstatSync(dir).uid, uid);
    chmodSync(dir, 0o755);
    bashOk(`tt_ttyd_run_dir_ensure ${JSON.stringify(dir)}`);
    assert.equal(mode(dir), 0o700, 'a hand chmod heals on the next install/update/start');
    rmSync(dir, { recursive: true });
    mkdirSync(join(f.root, 'elsewhere'));
    symlinkSync(join(f.root, 'elsewhere'), dir);
    const r = bash(`tt_ttyd_run_dir_ensure ${JSON.stringify(dir)}`);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /is a symlink — refusing/);
  } finally { f.cleanup(); }
});


async function startFromUnit(f) {
  const unit = bashOk(`tt_linux_term_unit ${JSON.stringify(TTYD)} ${JSON.stringify(f.sock)}`);
  const values = (key) => [...unit.matchAll(new RegExp(`^${key}=([\\s\\S]*?)(?<!\\\\)\\n`, 'gm'))].map((m) => m[1]);
  assert.deepEqual([values('RuntimeDirectory'), values('RuntimeDirectoryMode')], [['termtether'], ['0700']]);
  assert.equal(dirname(f.sock), join(f.rt, values('RuntimeDirectory')[0]), 'the socket is in the unit\'s RuntimeDirectory');
  mkdirSync(dirname(f.sock), { mode: 0o700 }); chmodSync(dirname(f.sock), 0o700);
  const argv = [...values('ExecStart')[0].replace(/\\\n\s*/g, ' ').replace(/%h/g, f.home)
    .matchAll(/'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2]);
  const old = process.umask(0o077);
  let child;
  try {
    child = spawn(argv[0], argv.slice(1), { cwd: f.home, env: { ...process.env, HOME: f.home, TERM: 'xterm-256color' }, stdio: 'ignore' });
  } finally { process.umask(old); }
  const post = values('ExecStartPost')[0].replace(/^-/, '');
  const shArgs = post.match(/^\/bin\/sh -c '(.*)'$/);
  assert.ok(shArgs, `unexpected ExecStartPost shape: ${post}`);
  execFileSync('/bin/sh', ['-c', shArgs[1]]);
  return { child, unit, argv };
}
const stop = async (child) => {
  if (!child || child.exitCode != null) return;
  child.kill('SIGTERM');
  await waitFor(() => child.exitCode != null || child.signalCode != null, 5000);
};

test('the real ttyd on the rendered unit: 0700 dir, 0600 socket, both mine, NO TCP listener, and it serves', async (t) => {
  if (!needTtyd(t)) return;
  const f = fixtureHome('unit');
  const { child } = await startFromUnit(f);
  try {
    assert.ok(await waitFor(() => isSocket(f.sock)), 'ttyd bound its socket');

    await t.test('the directory is 0700 and the socket 0600, both owned by the box user', () => {
      const dir = dirname(f.sock);
      assert.equal(mode(dir), 0o700);
      assert.equal(lstatSync(dir).uid, uid);
      assert.ok(lstatSync(f.sock).isSocket());
      assert.equal(mode(f.sock), 0o600, 'libwebsockets leaves 0660; ExecStartPost must have put it back');
      assert.equal(lstatSync(f.sock).uid, uid);
    });

    await t.test('the process holds no TCP listener at all — not 4021, not any port', (tt) => {
      const l = tcpListenersOf(child.pid);
      if (l == null) { tt.skip('neither ss nor lsof is available to list listeners'); return; }
      assert.deepEqual(l, [], `ttyd pid ${child.pid} is listening on TCP:\n${l.join('\n')}`);
    });

    const up = resolveTtydUpstream({ env: { TTYD_SOCKET: f.sock }, home: f.home });
    await t.test('HTTP (the proxy passthrough and the bundle fetch) works over the socket', async () => {
      const r = await new Promise((resolve, reject) => {
        const req = http.request(httpRequestOptions(up, { path: '/', headers: { 'accept-encoding': 'identity' } }), (res) => {
          let body = ''; res.on('data', (c) => { body += c; }); res.on('end', () => resolve({ status: res.statusCode, body }));
        });
        req.on('error', reject); req.end();
      });
      assert.equal(r.status, 200);
      assert.match(r.body, /<html/i, 'ttyd\'s index — the page the proxy injects the toolbar into');
    });

    await t.test('the /ws relay (raw upgrade, as proxy.mjs forwards it) reaches a shell over the socket', async () => {
      const s = net.connect(netConnectOptions(up));
      await new Promise((r, j) => { s.once('connect', r); s.once('error', j); });
      const res = await ttydOverStream(s, { path: '/ws?arg=work&arg=cid:cRAW', cmd: 'echo MARKER_$((6*7))', until: 'MARKER_42' });
      assert.match(res.status, / 101 /);
      assert.match(res.output, /ARGS:work cid:cRAW/, 'the url args reach termtether-attach intact');
      assert.match(res.output, /MARKER_42/);
    });

    await t.test('the WebRTC bridge (ws + wsDial, as rtc.mjs dials it) keeps cid:/sub:/sock: args intact', async (tt) => {
      const fromMobilebar = createRequire(join(HERE, 'mobilebar', 'package.json'));
      let WebSocket;
      try { WebSocket = fromMobilebar('ws'); } catch {
        if (process.env.TT_TEST_REQUIRE_WS === '1') assert.fail('TT_TEST_REQUIRE_WS=1 but ws is not installed in container/mobilebar');
        tt.skip('ws is not installed in container/mobilebar (npm ci there to run this)');
        return;
      }
      const run = (url, options) => new Promise((resolve) => {
        let out = '';
        const ws = new WebSocket(url, ['tty'], { perMessageDeflate: false, ...options });
        const timer = setTimeout(() => { try { ws.terminate(); } catch {} resolve(out); }, 8000);
        ws.on('open', () => {
          ws.send(Buffer.from(JSON.stringify({ AuthToken: '', columns: 80, rows: 24 })));
          setTimeout(() => ws.send(Buffer.from('0echo BRIDGE_$((6*7))\n')), 300);
        });
        ws.on('message', (d) => {
          const b = Buffer.from(d);
          if (b[0] === 0x30) out += b.subarray(1).toString();
          if (out.includes('BRIDGE_42')) { clearTimeout(timer); ws.close(); resolve(out); }
        });
        ws.on('error', () => { clearTimeout(timer); resolve(out); });
      });
      const dial = wsDial(up);
      const q = '?arg=work&arg=cid:cABC&arg=sub:t0ken&arg=sock:teamalex';
      const out = await run(dial.base + q, dial.options);
      assert.match(out, /ARGS:work cid:cABC sub:t0ken sock:teamalex/, 'every arg, colons included');
      assert.match(out, /BRIDGE_42/);
      if (!fromMobilebar.resolve('ws').startsWith(join(HERE, 'mobilebar', 'node_modules') + sep)) {
        if (process.env.TT_TEST_REQUIRE_WS === '1') assert.fail('TT_TEST_REQUIRE_WS=1 but ws did not resolve from container/mobilebar');
        tt.diagnostic('ws+unix canary not run: container/mobilebar has no ws of its own');
        return;
      }
      const ipc = await run(`ws+unix://${f.sock}:/ws${q}`, {});
      assert.match(ipc, /BRIDGE_42/);
      assert.match(ipc, /ARGS:work cid:cABC sub:t0ken sock:teamalex/, 'ws cut the IPC query at a ":" again');
    });

    await t.test('another uid gets EACCES — and CAN connect once the 0700 is taken away (control)', async (tt) => {
      const probe = (who) => spawnSync('sudo', ['-n', '-u', who, 'python3', '-c',
        'import socket,sys\ns=socket.socket(socket.AF_UNIX)\ntry:\n  s.connect(sys.argv[1]); print("CONNECTED")\nexcept OSError as e:\n  print("ERRNO", e.errno)',
        f.sock], { encoding: 'utf8', timeout: 20_000 });
      const skip = (why) => {
        if (process.env.TT_TEST_REQUIRE_EACCES === '1') assert.fail(`TT_TEST_REQUIRE_EACCES=1 but ${why}`);
        tt.skip(why);
      };
      if (uid === 0) { skip('running as root, which no directory mode keeps out'); return; }
      const first = probe('nobody');
      if (first.status !== 0 || !/^(CONNECTED|ERRNO \d+)$/m.test(first.stdout)) {
        skip(`cannot run a probe as 'nobody' (sudo -n / python3): ${(first.stderr || first.stdout).trim().slice(0, 200)}`);
        return;
      }
      const dir = dirname(f.sock);
      chmodSync(dir, 0o755); chmodSync(f.sock, 0o666);
      const opened = probe('nobody').stdout.trim();
      chmodSync(dir, 0o700);
      if (opened !== 'CONNECTED') { skip(`control failed — nobody cannot reach the fixture even when open (${opened})`); chmodSync(f.sock, 0o600); return; }
      assert.equal(probe('nobody').stdout.trim(), 'ERRNO 13', 'EACCES through the 0700 dir, whatever the socket mode');
      chmodSync(f.sock, 0o600);
      assert.equal(probe('nobody').stdout.trim(), 'ERRNO 13', 'and with the shipped modes');
    });
  } finally {
    await stop(child);
    f.cleanup();
  }
  assert.ok(!existsSync(f.sock), 'ttyd unlinks its socket on SIGTERM — a restart binds a fresh one');
});

test('the macOS LaunchDaemon launcher: 0700 dir, 0600 socket, and launchd\'s SIGTERM stops ttyd', async (t) => {
  if (!needTtyd(t)) return;
  const f = fixtureHome('mac');
  const launcher = bashOk('tt_ttyd_launcher').replace(/\n$/, '');
  f.sock = f.macSock;
  const child = spawn('/bin/sh', ['-c', launcher, TTYD, '--interface', f.sock, '--writable',
    '--url-arg', join(f.home, '.local', 'bin', 'termtether-attach')], { stdio: 'ignore', env: { ...process.env, HOME: f.home } });
  try {
    assert.ok(await waitFor(() => isSocket(f.sock) && mode(f.sock) === 0o600), 'socket up and chmodded');
    assert.equal(mode(dirname(f.sock)), 0o700, 'the launcher made the run dir 0700 before ttyd bound');
    assert.equal(lstatSync(f.sock).uid, uid);
    const l = tcpListenersOf(child.pid);
    if (l != null) assert.deepEqual(l, []);
  } finally {
    child.kill('SIGTERM');
    const stopped = await waitFor(() => child.exitCode != null || child.signalCode != null, 5000);
    assert.ok(stopped, 'the launcher forwarded SIGTERM and exited');
    assert.ok(await waitFor(() => !existsSync(f.sock), 3000), 'and ttyd went with it, unlinking its socket');
    f.cleanup();
  }
});


const legacyUnit = (bin, port) => `[Unit]
Description=termtether terminal (ttyd serving tmux) - reconnect from any device

[Service]
Type=simple
KillMode=process
Environment=TERM=xterm-256color
WorkingDirectory=%h
ExecStart=${bin} --port ${port} --interface 127.0.0.1 --writable \\
  --client-option fontSize=14 --client-option titleFixed=termtether \\
  --url-arg %h/.local/bin/termtether-attach
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
`;

const STUB = `#!/usr/bin/env bash
echo "$*" >> "$STUB_DIR/calls"
[ "\${1:-}" = --user ] && shift
case "\${1:-}" in
  daemon-reload) exit 0 ;;
  disable)
    if [ -f "$STUB_DIR/pid" ]; then kill "$(cat "$STUB_DIR/pid")" 2>/dev/null; sleep 0.3; rm -f "$STUB_DIR/pid"; fi ;;
  restart)
    unit="$STUB_UNIT_DIR/termtether-term.service"
    if [ -f "$STUB_DIR/pid" ]; then kill "$(cat "$STUB_DIR/pid")" 2>/dev/null; sleep 0.3; rm -f "$STUB_DIR/pid"; fi
    sock="$(tr '\\n' ' ' < "$unit" | grep -oE -- '--interface [^ ]+\\.sock' | cut -d' ' -f2)"
    if [ -n "$sock" ]; then
      case "\${FAIL_SOCKET:-}" in '') ;; 1|"$sock") exit 0 ;; esac
      mkdir -p "\${sock%/*}"; chmod 0700 "\${sock%/*}"
      "$STUB_TTYD" --interface "$sock" --writable /bin/sh >/dev/null 2>&1 </dev/null &
    else
      [ -n "\${FAIL_TCP:-}" ] && exit 0
      port="$(tr '\\n' ' ' < "$unit" | grep -oE -- '--port [0-9]+' | cut -d' ' -f2)"
      "$STUB_NODE" -e "require('http').createServer((q,s)=>s.end(process.env.STUB_LEGACY_ID)).listen($port,'127.0.0.1')" >/dev/null 2>&1 </dev/null &
    fi
    echo $! > "$STUB_DIR/pid" ;;
esac
`;

async function heldPort() {
  const s = net.createServer();
  await new Promise((resolve, reject) => { s.once('error', reject); s.listen(0, '127.0.0.1', resolve); });
  return s;
}
const tcpBody = (port) => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 2000 }, (res) => {
    let b = ''; res.setEncoding('utf8');
    res.on('data', (c) => { b += c; }); res.on('end', () => resolve(b)); res.on('error', () => resolve(null));
  });
  req.on('timeout', () => { req.destroy(); resolve(null); });
  req.on('error', () => resolve(null));
});
const alive = (pid) => {
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  try { return !/^\d+ \(.*\) Z/s.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return true; }
};

const LOGINCTL = `#!/usr/bin/env bash
case "$1" in
  show-user) cat "$STUB_DIR/linger" 2>/dev/null || echo no ;;
  enable-linger) [ "\${STUB_CAN_LINGER:-}" = 1 ] && echo yes > "$STUB_DIR/linger"; exit 0 ;;
esac
`;

async function migrationFixture({ bin = TTYD, siblingConfig = null, siblingName = 'termtether-dev', linger = 'yes', unitText = null } = {}) {
  const f = fixtureHome('mig');
  f.sock = join(f.rt, 'termtether', 'ttyd.sock');
  const unitDir = join(f.home, '.config', 'systemd', 'user');
  const stubDir = join(f.root, 'stub');
  mkdirSync(unitDir, { recursive: true });
  mkdirSync(stubDir);
  writeFileSync(join(stubDir, 'systemctl'), STUB, { mode: 0o755 });
  writeFileSync(join(stubDir, 'loginctl'), LOGINCTL, { mode: 0o755 });
  writeFileSync(join(stubDir, 'linger'), `${linger}\n`);
  const held = await heldPort();
  const port = held.address().port;
  const legacy = unitText ? unitText({ bin, port, home: f.home }) : legacyUnit(bin, port);
  writeFileSync(join(unitDir, 'termtether-term.service'), legacy);
  const self = join(f.home, '.local', 'share', siblingName === 'termtether' ? 'termtether-dev' : 'termtether');
  if (siblingConfig != null) {
    const sib = join(f.home, '.local', 'share', siblingName);
    mkdirSync(join(sib, 'mobilebar'), { recursive: true });
    writeFileSync(join(sib, 'mobilebar', 'config.mjs'), siblingConfig);
    writeFileSync(join(unitDir, `${siblingName}-mobilebar.service`), `[Service]\nEnvironment=TTYD_PORT=${port}\nEnvironment=TT_INSTALL_ROOT=${sib}\n`);
  }
  const env = {
    TT_SYSTEMCTL: join(stubDir, 'systemctl'), STUB_DIR: stubDir, STUB_UNIT_DIR: unitDir, STUB_TTYD: TTYD || '/bin/false',
    STUB_NODE: process.execPath, STUB_LEGACY_ID: `legacy-${crypto.randomBytes(8).toString('hex')}`, TT_LOGINCTL: join(stubDir, 'loginctl'), TT_TTYD_RUNTIME_BASE: f.rt,
  };
  const migrate = (extra = {}) => {
    const r = bash(`tt_linux_term_migrate ${JSON.stringify(unitDir)} ${JSON.stringify(f.home)} ${JSON.stringify(self)}; rc=$?\necho "RESULT $rc $TT_TTYD_UPSTREAM"`, { ...env, ...extra });
    const m = /^RESULT (\d+) (\S*)$/m.exec(r.stdout);
    assert.ok(m, `no RESULT line:\n${r.stdout}\n${r.stderr}`);
    return { rc: Number(m[1]), upstream: m[2], log: r.stdout + r.stderr };
  };
  const unitNow = () => readFileSync(join(unitDir, 'termtether-term.service'), 'utf8');
  const calls = () => (existsSync(join(stubDir, 'calls')) ? readFileSync(join(stubDir, 'calls'), 'utf8') : '');
  let legacyPid = 0;
  const LEGACY = "process.once('message', (m, server) => { require('http').createServer((q, s) => s.end(process.env.STUB_LEGACY_ID)).listen(server, () => process.disconnect()); });";
  const startLegacy = async () => {
    const c = spawn(process.execPath, ['-e', LEGACY], { env: { ...process.env, STUB_LEGACY_ID: env.STUB_LEGACY_ID }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], detached: true });
    await new Promise((resolve, reject) => c.send('listen', held, (e) => (e ? reject(e) : resolve())));
    held.close();
    c.unref();
    writeFileSync(join(stubDir, 'pid'), `${c.pid}\n`);
    legacyPid = c.pid;
    return waitFor(async () => (await tcpBody(port)) === env.STUB_LEGACY_ID);
  };
  const legacyGone = () => waitFor(async () => !alive(legacyPid) && (await tcpBody(port)) !== env.STUB_LEGACY_ID, 3000);
  const cleanup = () => {
    try { process.kill(Number(readFileSync(join(stubDir, 'pid'), 'utf8')), 'SIGTERM'); } catch {}
    try { held.close(); } catch {}
    f.cleanup();
  };
  return { ...f, unitDir, port, legacy, self, env, migrate, unitNow, calls, cleanup, startLegacy, legacyGone };
}

test('migration: an existing TCP terminal is switched to the socket and nothing is left on its port', async (t) => {
  if (!needTtyd(t)) return;
  const m = await migrationFixture();
  try {
    assert.ok(await m.startLegacy(), 'fixture: the legacy listener is up, answering as itself');
    const r = m.migrate();
    assert.equal(r.rc, 0, r.log);
    assert.equal(r.upstream, `socket:${m.sock}`);
    assert.equal(m.unitNow(), bashOk(`tt_linux_term_unit ${JSON.stringify(TTYD)} ${JSON.stringify(m.sock)}`), 'exactly the shipped unit');
    assert.ok(!/--port/.test(m.unitNow()));
    assert.ok(!existsSync(`${join(m.unitDir, 'termtether-term.service')}.pre-socket`), 'backup dropped once the socket answers');
    assert.ok(isSocket(m.sock));
    assert.ok(await m.legacyGone(), 'the old TCP terminal is gone from its port');
    assert.match(r.log, /now listens on a private socket/);
    const before = m.calls();
    const again = m.migrate();
    assert.equal(again.rc, 0);
    assert.equal(again.upstream, `socket:${m.sock}`);
    assert.equal(m.calls(), before, 'already on the socket: systemctl is not touched');
  } finally { m.cleanup(); }
});

test('migration fixture: the legacy terminal\'s port is held from the moment it is picked, so nothing else can take it', async () => {
  const m = await migrationFixture();
  const other = net.createServer();
  try {
    const took = await new Promise((resolve) => { other.once('error', () => resolve(false)); other.listen(m.port, '127.0.0.1', () => resolve(true)); });
    assert.equal(took, false, `port ${m.port} was free for anyone between being picked and being served`);
    assert.ok(await m.startLegacy(), 'the legacy listener is up on it, answering as itself');
  } finally { other.close(); m.cleanup(); }
});

test('migration: a socket that never answers is NOT rolled back onto TCP — the terminal is DOWN, the port closed', async (t) => {
  if (!needTtyd(t)) return;
  const m = await migrationFixture();
  try {
    assert.ok(await m.startLegacy(), 'fixture: the legacy listener is up, answering as itself');
    const r = m.migrate({ FAIL_SOCKET: '1' });
    assert.equal(r.rc, 1, r.log);
    assert.equal(r.upstream, `socket:${m.sock}`, 'the proxy is never pointed at a port');
    assert.equal(m.unitNow(), bashOk(`tt_linux_term_unit ${JSON.stringify(TTYD)} ${JSON.stringify(m.sock)}`), 'the unit stays on the socket');
    assert.ok(!/--port/.test(m.unitNow()));
    assert.ok(!existsSync(`${join(m.unitDir, 'termtether-term.service')}.pre-socket`), 'no TCP unit kept to restore');
    assert.ok(await m.legacyGone(), 'and the old TCP terminal is gone from its port');
    assert.match(r.log, /the terminal is DOWN\. It is NOT put back on TCP 127\.0\.0\.1:\d+/);
    assert.match(r.log, /reachable from every web page/);
  } finally { m.cleanup(); }
});

test('migration: a ttyd that cannot bind a socket takes the TCP terminal DOWN rather than keep it', async () => {
  const f = mkdtempSync(join(tmpdir(), 'tt-fake-ttyd-'));
  const fake = join(f, 'ttyd');
  writeFileSync(fake, '#!/bin/sh\necho "libwebsockets is not compiled with UNIX domain socket support" >&2\nexit 1\n', { mode: 0o755 });
  const m = await migrationFixture({ bin: fake });
  try {
    assert.ok(await m.startLegacy(), 'fixture: the legacy listener is up, answering as itself');
    const r = m.migrate({ TT_TTYD_CANDIDATES: '' });
    assert.equal(r.rc, 1, r.log);
    assert.equal(r.upstream, `socket:${m.sock}`);
    assert.equal(m.unitNow(), bashOk(`tt_linux_term_unit ${JSON.stringify(fake)} ${JSON.stringify(m.sock)}`),
      'the socket unit is written anyway: a fixed ttyd then just works');
    assert.ok(await m.legacyGone(), 'the TCP terminal is gone');
    assert.match(r.log, /could not serve a Unix socket/);
    assert.match(r.log, /no other ttyd on this box/);
    assert.match(r.log, /the terminal is DOWN/);
    assert.match(r.log, /re-run the installer/);
    const notice = JSON.parse(readFileSync(join(m.home, '.config', 'termtether', 'term-notice.json'), 'utf8'));
    assert.equal(notice.kind, 'term-down');
    assert.match(notice.summary, /cannot serve a Unix socket/);
    assert.match(notice.fix, /setup\.sh/);
    assert.match(notice.key, /^[0-9a-f]{16}$/);
  } finally { m.cleanup(); rmSync(f, { recursive: true, force: true }); }
});

test('migration: a ttyd without socket support is replaced by another on the box that has it — the terminal self-heals', async (t) => {
  if (!needTtyd(t)) return;
  const f = mkdtempSync(join(tmpdir(), 'tt-fake-ttyd-'));
  const fake = join(f, 'ttyd');
  writeFileSync(fake, '#!/bin/sh\necho "libwebsockets is not compiled with UNIX domain socket support" >&2\nexit 1\n', { mode: 0o755 });
  const m = await migrationFixture({ bin: fake });
  try {
    assert.ok(await m.startLegacy(), 'fixture: the legacy listener is up, answering as itself');
    const noticePath = join(m.home, '.config', 'termtether', 'term-notice.json');
    writeFileSync(noticePath, '{"kind":"term-down","summary":"old","fix":"","at":"","key":"0"}');
    const r = m.migrate({ TT_TTYD_CANDIDATES: `${fake}\n${TTYD}` });
    assert.equal(r.rc, 0, r.log);
    assert.equal(r.upstream, `socket:${m.sock}`);
    assert.equal(m.unitNow(), bashOk(`tt_linux_term_unit ${JSON.stringify(TTYD)} ${JSON.stringify(m.sock)}`), 'the unit names the ttyd that can serve the socket');
    assert.ok(isSocket(m.sock));
    assert.ok(await m.legacyGone(), 'the old TCP terminal is gone from its port');
    assert.match(r.log, /another ttyd on this box serves a Unix socket/);
    assert.equal(existsSync(noticePath), false, 'a good move clears the notice');
  } finally { m.cleanup(); rmSync(f, { recursive: true, force: true }); }
});

test('tt_ttyd_heal_bin: only a candidate that exists, is new enough, and serves a socket is picked', async (t) => {
  if (!needTtyd(t)) return;
  const f = mkdtempSync(join(tmpdir(), 'tt-heal-'));
  const old = join(f, 'old-ttyd');
  writeFileSync(old, '#!/bin/sh\n[ "$1" = --version ] && { echo "ttyd version 1.3.0"; exit 0; }\nexit 1\n', { mode: 0o755 });
  try {
    assert.equal(bashOk('tt_ttyd_heal_bin', { TT_TTYD_CANDIDATES: `/nonexistent/ttyd\n${old}\n${TTYD}` }).trim(), TTYD);
    const r = bash('tt_ttyd_heal_bin; echo "RC $?"', { TT_TTYD_CANDIDATES: `/nonexistent/ttyd\n${old}` });
    assert.match(r.stdout, /RC 1/);
    assert.equal(r.stdout.replace(/RC 1\n?/, '').trim(), '');
  } finally { rmSync(f, { recursive: true, force: true }); }
});

test('migration: a socket path this OS cannot bind stops and disables the TCP unit', async (t) => {
  const m = await migrationFixture({ bin: '/bin/sh' });
  try {
    assert.ok(await m.startLegacy(), 'fixture: the legacy listener is up, answering as itself');
    const r = m.migrate({ TT_TTYD_RUNTIME_BASE: `/tmp/${'x'.repeat(120)}` });
    assert.equal(r.rc, 1, r.log);
    assert.match(r.upstream, /^socket:/);
    assert.ok(!existsSync(join(m.unitDir, 'termtether-term.service')), 'no enabled TCP unit is left behind');
    assert.equal(readFileSync(join(m.unitDir, 'termtether-term.service.tcp-disabled'), 'utf8'), m.legacy);
    assert.match(m.calls(), /disable --now termtether-term\.service/);
    assert.ok(await m.legacyGone(), 'the old TCP terminal is gone from its port');
    assert.match(r.log, /STOPPED and disabled/);
  } finally { m.cleanup(); }
});

test('migration: no terminal unit at all is not an error — setup.sh writes one', () => {
  const r = bash('tt_linux_term_migrate /nonexistent/unit/dir /home/x /r; echo "RESULT $? $TT_TTYD_UPSTREAM"', { TT_TTYD_RUNTIME_BASE: '/tmp/rt-x' });
  assert.match(r.stdout, /^RESULT 0 socket:\/tmp\/rt-x\/termtether\/ttyd\.sock$/m);
});

test('migration: linger off and not enable-able without sudo — moved anyway, with the fix spelled out', async (t) => {
  if (!needTtyd(t)) return;
  const m = await migrationFixture({ linger: 'no' });
  try {
    const r = m.migrate();
    assert.equal(r.rc, 0, r.log);
    assert.equal(r.upstream, `socket:${m.sock}`);
    assert.ok(!/--port/.test(m.unitNow()));
    assert.match(r.log, /linger is off/);
    assert.match(r.log, /sudo loginctl enable-linger/);
  } finally { m.cleanup(); }
});

test('migration: linger off but enable-able for oneself (no sudo) — it enables it and moves', async (t) => {
  if (!needTtyd(t)) return;
  const m = await migrationFixture({ linger: 'no' });
  try {
    const r = m.migrate({ STUB_CAN_LINGER: '1' });
    assert.equal(r.rc, 0, r.log);
    assert.equal(readFileSync(join(m.root, 'stub', 'linger'), 'utf8').trim(), 'yes');
  } finally { m.cleanup(); }
});

test('migration: a missing /run/user/<uid> (no user manager) still gets the socket unit, never the port', async () => {
  const m = await migrationFixture({ bin: '/bin/sh' });
  try {
    rmSync(m.rt, { recursive: true });
    const r = m.migrate({ TT_TTYD_CANDIDATES: "" });
    assert.equal(r.rc, 1, r.log);
    assert.equal(r.upstream, `socket:${m.sock}`);
    assert.ok(!/--port/.test(m.unitNow()), 'the unit the user manager starts next is the socket one');
    assert.match(r.log, /is missing or not yours/);
  } finally { m.cleanup(); }
});

test('migration: already on the socket with linger off — no move, but a loud warning', async () => {
  const m = await migrationFixture({ bin: '/bin/sh', linger: 'no' });
  try {
    writeFileSync(join(m.unitDir, 'termtether-term.service'), bashOk(`tt_linux_term_unit /bin/sh ${JSON.stringify(m.sock)}`));
    const r = m.migrate();
    assert.equal(r.rc, 0, r.log);
    assert.equal(r.upstream, `socket:${m.sock}`);
    assert.match(r.log, /linger is OFF/);
    assert.equal(m.calls(), '');
  } finally { m.cleanup(); }
});

const interimUnit = ({ bin, home }) => bashOk(`tt_linux_term_unit ${JSON.stringify(bin)} ${JSON.stringify(join(home, '.config', 'termtether', 'run', 'ttyd.sock'))}`);

test('migration: from the interim ~/.config/termtether/run socket — moved, a sibling\'s unit left alone, old dir gone', async (t) => {
  if (!needTtyd(t)) return;
  const m = await migrationFixture({ unitText: interimUnit });
  try {
    const old = join(m.home, '.config', 'termtether', 'run', 'ttyd.sock');
    const dev = join(m.unitDir, 'termtether-dev-mobilebar.service');
    writeFileSync(dev, `[Service]\nEnvironment=TTYD_SOCKET=${old}\nEnvironment=TT_INSTALL_ROOT=/elsewhere\n`);
    bash('"$TT_SYSTEMCTL" --user restart termtether-term.service', m.env);
    assert.ok(await waitFor(() => isSocket(old)), 'fixture: the interim socket is serving');
    const r = m.migrate();
    assert.equal(r.rc, 0, r.log);
    assert.equal(r.upstream, `socket:${m.sock}`);
    assert.match(r.log, new RegExp(`from its socket ${old.replace(/[.]/g, '\\.')} to `));
    assert.ok(isSocket(m.sock));
    assert.equal(readFileSync(dev, 'utf8'), `[Service]\nEnvironment=TTYD_SOCKET=${old}\nEnvironment=TT_INSTALL_ROOT=/elsewhere\n`);
    assert.doesNotMatch(m.calls(), /termtether-dev-mobilebar/);
    assert.ok(!existsSync(dirname(old)), 'the interim run dir is removed');
  } finally { m.cleanup(); }
});

test('migration: from the interim socket, a failed switch rolls back to THAT socket', async (t) => {
  if (!needTtyd(t)) return;
  const m = await migrationFixture({ unitText: interimUnit });
  try {
    const old = join(m.home, '.config', 'termtether', 'run', 'ttyd.sock');
    bash('"$TT_SYSTEMCTL" --user restart termtether-term.service', m.env);
    assert.ok(await waitFor(() => isSocket(old)));
    const before = m.unitNow();
    const r = m.migrate({ FAIL_SOCKET: m.sock });
    assert.equal(r.rc, 2, r.log);
    assert.equal(r.upstream, `socket:${old}`);
    assert.equal(m.unitNow(), before);
    assert.ok(await waitFor(() => isSocket(old)), 'the interim terminal is back');
  } finally { m.cleanup(); }
});

test('blockers: only siblings under THIS home with an installed pre-socket proxy count', () => {
  const f = fixtureHome('blk');
  try {
    const mk = (name, text) => { mkdirSync(join(f.home, '.local', 'share', name, 'mobilebar'), { recursive: true }); writeFileSync(join(f.home, '.local', 'share', name, 'mobilebar', 'config.mjs'), text); };
    mk('termtether', 'TTYD_SOCKET');
    mk('termtether-dev', 'UP_PORT');
    const defs = join(f.root, 'defs');
    mkdirSync(defs);
    writeFileSync(join(defs, 'self.service'), `Environment=TT_INSTALL_ROOT=${f.home}/.local/share/termtether\n`);
    writeFileSync(join(defs, 'dev.service'), `Environment="TT_INSTALL_ROOT=${f.home}/.local/share/termtether-dev"\n`);
    writeFileSync(join(defs, 'other-user.plist'), '<key>TT_INSTALL_ROOT</key><string>/Users/claude/.local/share/termtether</string>');
    writeFileSync(join(defs, 'gone.plist'), `<key>TT_INSTALL_ROOT</key>\n  <string>${f.home}/.local/share/termtether-qa</string>`);
    const out = bashOk(`tt_ttyd_socket_blockers ${JSON.stringify(f.home)} /some/self ${defs}/*`);
    assert.equal(out, `${f.home}/.local/share/termtether-dev\n`,
      'the old dev proxy blocks; the new prod one, another account\'s, and an uninstalled tree do not');
    assert.equal(bashOk(`tt_ttyd_socket_blockers ${JSON.stringify(f.home)} ${JSON.stringify(`${f.home}/.local/share/termtether-dev`)} ${defs}/*`), '',
      'the installing product itself is about to be replaced, so it never blocks its own move');
  } finally { f.cleanup(); }
});

test('the proxy installer runs the migration and writes whichever upstream it settled on', () => {
  const mb = readFileSync(join(HERE, 'install-mobilebar.sh'), 'utf8');
  assert.match(mb, /^\. "\$SRC\/ttyd-socket\.sh"$/m);
  assert.match(mb, /^tt_linux_term_migrate "\$UNIT_DIR" "\$HOME" "\$INSTALL_ROOT" "\$PRODUCT" \|\| TTYD_MIGRATE_RC=\$\?$/m,
    'never aborts the install on a failed move: the proxy is still written, pointed at the socket');
  assert.ok(!/TT_TTYD_PORT:-4021|TT_SHARE_TTYD:-/.test(mb), 'no TCP default left to fall into');
  assert.ok(!/UPSTREAM_ENV="TTYD_PORT=|port:\*\)/.test(mb), 'no branch writes TTYD_PORT into the proxy unit');
  assert.ok(statSync(join(HERE, 'ttyd-socket.sh')).isFile());
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, chmodSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import crypto from 'node:crypto';
import { issueGrant, withGrantArg, grantDir } from './mobilebar/ttyd-grant.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ATTACH = join(HERE, 'termtether-attach.sh');
const TTYD = process.env.TT_TEST_TTYD || (spawnSync('sh', ['-c', 'command -v ttyd'], { encoding: 'utf8' }).stdout || '').trim();
function needTtyd(t) {
  if (TTYD) return true;
  if (process.env.TT_TEST_REQUIRE_TTYD === '1') assert.fail('TT_TEST_REQUIRE_TTYD=1 but no ttyd was found (set TT_TEST_TTYD)');
  t.skip('no ttyd on this machine (set TT_TEST_TTYD)');
  return false;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NEVER_REACHED_MS = 500;
async function waitFor(fn, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(100); }
  return false;
}
async function freePort() {
  return new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}

function fixture() {
  const root = mkdtempSync('/tmp/tt-grant-');
  const home = join(root, 'h');
  const shared = join(home, '.config', 'termtether');
  mkdirSync(shared, { recursive: true });
  const stub = join(root, 'stub');
  mkdirSync(stub);
  const tmux = join(stub, 'tmux');
  writeFileSync(tmux, `#!/bin/sh\necho "$*" >> ${JSON.stringify(join(stub, 'tmux.log'))}\n[ "$1" = -V ] && echo "tmux 3.5"\nexit 0\n`, { mode: 0o755 });
  const reached = () => existsSync(join(stub, 'tmux.log'));
  const reset = () => rmSync(join(stub, 'tmux.log'), { force: true });
  const procs = [];
  const start = async ({ tcpPort = null, sock = null, cmd = ATTACH }) => {
    const where = tcpPort ? ['--port', String(tcpPort), '--interface', '127.0.0.1'] : ['--interface', sock];
    const p = spawn(TTYD, [...where, '--writable', '--url-arg', cmd], {
      env: { PATH: process.env.PATH, HOME: home, TT_TMUX: tmux, TERM: 'xterm-256color' },
      stdio: 'ignore',
    });
    procs.push(p);
    const up = tcpPort
      ? () => new Promise((r) => { const s = net.connect(tcpPort, '127.0.0.1'); s.once('connect', () => { s.destroy(); r(true); }); s.once('error', () => r(false)); })
      : () => existsSync(sock);
    assert.ok(await waitFor(up), 'ttyd came up');
    return p;
  };
  const cleanup = () => { for (const p of procs) { try { p.kill('SIGKILL'); } catch {} } rmSync(root, { recursive: true, force: true }); };
  return { root, home, shared, stub, reached, reset, start, cleanup };
}

function wsFrame(payload) {
  const mask = crypto.randomBytes(4);
  const body = Buffer.from(payload);
  const head = body.length < 126 ? Buffer.from([0x82, 0x80 | body.length]) : Buffer.from([0x82, 0x80 | 126, body.length >> 8, body.length & 255]);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
  return Buffer.concat([head, mask, body]);
}
function dial(sock, { path, origin = null, ms = 10_000, until = null }) {
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0); let upgraded = false; let status = ''; let out = '';
    const done = () => { clearTimeout(timer); try { sock.destroy(); } catch {} resolve({ status, output: out }); };
    const timer = setTimeout(done, ms);
    sock.on('error', done);
    sock.on('close', done);
    sock.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
      + (origin ? `Origin: ${origin}\r\n` : '')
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
const tcp = async (port) => { const s = net.connect(port, '127.0.0.1'); await new Promise((r, j) => { s.once('connect', r); s.once('error', j); }); return s; };
const unix = async (path) => { const s = net.connect({ path }); await new Promise((r, j) => { s.once('connect', r); s.once('error', j); }); return s; };

test('claim: a legacy TCP terminal opens a shell only with a one-time grant — legacy TCP ttyd (pre-repair Mac): a web page\'s WebSocket gets no shell; the proxy\'s granted dial does', async (t) => {
  if (!needTtyd(t)) return;
  const f = fixture();
  try {
    const port = await freePort();
    await f.start({ tcpPort: port });

    await t.test('the attack from the issue: foreign Origin, no grant -> refused before tmux', async () => {
      f.reset();
      const r = await dial(await tcp(port), { path: '/ws?arg=main', origin: 'https://evil.example', until: 'refused' });
      assert.match(r.status, / 101 /, 'ttyd itself still accepts the socket (it cannot be changed without root)...');
      assert.match(r.output, /refused - this terminal was not opened through TermTether/, '...but the helper refuses');
      await sleep(NEVER_REACHED_MS);
      assert.equal(f.reached(), false, 'tmux — the shell — was never reached');
    });

    await t.test('a made-up grant opens nothing', async () => {
      f.reset();
      const r = await dial(await tcp(port), { path: `/ws?arg=grant:${'a'.repeat(32)}`, origin: 'https://evil.example', until: 'refused' });
      assert.match(r.status, / 101 /);
      await sleep(NEVER_REACHED_MS);
      assert.equal(f.reached(), false);
    });

    let spent = '';
    await t.test('the proxy\'s dial: its own grant, stamped by withGrantArg over a client-supplied one -> a shell', async () => {
      f.reset();
      const g = issueGrant(f.shared);
      assert.match(g, /^[a-f0-9]{32}$/);
      assert.ok(existsSync(join(grantDir(f.shared), g)));
      const path = withGrantArg(`/ws?arg=main&arg=grant:${'b'.repeat(32)}`, g);
      assert.ok(!path.includes('b'.repeat(32)), 'the browser\'s grant is dropped');
      await dial(await tcp(port), { path });
      assert.ok(await waitFor(() => f.reached(), 15_000), 'tmux was reached: the granted terminal opened');
      assert.ok(!existsSync(join(grantDir(f.shared), g)), 'and the grant is spent');
      spent = g;
    });

    await t.test('a spent grant, replayed (as a local user who saw it in `ps` would), opens nothing', async () => {
      f.reset();
      const r = await dial(await tcp(port), { path: `/ws?arg=grant:${spent}`, until: 'refused' });
      assert.match(r.status, / 101 /);
      await sleep(NEVER_REACHED_MS);
      assert.equal(f.reached(), false);
    });

    assert.deepEqual(readdirSync(grantDir(f.shared)), [], 'no grant left behind');
  } finally { f.cleanup(); }
});

test('macOS shape: the 2026.09.2905 plist runs tt-attach, which execs the helper — still gated', async (t) => {
  if (!needTtyd(t)) return;
  const f = fixture();
  try {
    const wrapper = join(f.root, 'tt-attach');
    writeFileSync(wrapper, `#!/bin/sh\nexec ${JSON.stringify(ATTACH)} "$@"\n`, { mode: 0o755 });
    const port = await freePort();
    await f.start({ tcpPort: port, cmd: wrapper });
    const r = await dial(await tcp(port), { path: '/ws?arg=main', origin: 'https://evil.example', until: 'refused' });
    assert.match(r.output, /refused/);
    await sleep(NEVER_REACHED_MS);
    assert.equal(f.reached(), false);
    const g = issueGrant(f.shared);
    await dial(await tcp(port), { path: withGrantArg('/ws?arg=main', g) });
    assert.ok(await waitFor(() => f.reached(), 15_000), 'the granted dial opens');
  } finally { f.cleanup(); }
});

test('a ttyd on its Unix socket (the shipped unit) is not gated: no grant needed', async (t) => {
  if (!needTtyd(t)) return;
  const f = fixture();
  try {
    const dir = join(f.root, 'run');
    mkdirSync(dir, { mode: 0o700 });
    chmodSync(dir, 0o700);
    const sock = join(dir, 'ttyd.sock');
    await f.start({ sock });
    await dial(await unix(sock), { path: '/ws?arg=main' });
    assert.ok(await waitFor(() => f.reached(), 15_000), 'the helper went straight on to tmux');
  } finally { f.cleanup(); }
});

test('run by hand (parent: a shell, not ttyd) the helper is not gated', (t) => {
  const f = fixture();
  try {
    spawnSync('bash', [ATTACH, 'main'], { env: { PATH: process.env.PATH, HOME: f.home, TT_TMUX: join(f.stub, 'tmux') }, timeout: 15_000, stdio: 'ignore' });
    assert.ok(f.reached());
  } finally { f.cleanup(); }
});

function underParent(f, parentArgs, { ps = null } = {}) {
  const parent = join(f.stub, 'not-ttyd.sh');
  writeFileSync(parent, `#!/bin/bash\nbash ${JSON.stringify(ATTACH)} main\n`, { mode: 0o755 });
  mkdirSync(join(f.stub, 'nosleep'), { recursive: true });
  writeFileSync(join(f.stub, 'nosleep', 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const path = `${f.stub}/nosleep:` + (ps ? `${f.stub}/psdir:${process.env.PATH}` : process.env.PATH);
  if (ps) { mkdirSync(join(f.stub, 'psdir'), { recursive: true }); writeFileSync(join(f.stub, 'psdir', 'ps'), ps, { mode: 0o755 }); }
  return spawnSync('bash', [parent, ...parentArgs], { env: { PATH: path, HOME: f.home, TT_TMUX: join(f.stub, 'tmux') }, timeout: 15_000, encoding: 'utf8' });
}
test('a parent NOT named ttyd whose argv says --port/--interface 127.0.0.1 gets no shell', () => {
  const f = fixture();
  try {
    for (const argv of [['--port', '4021', '--interface', '127.0.0.1'], ['-p', '4021'], ['--port=4021'], ['--interface=0.0.0.0'], ['-i', '127.0.0.1'],
      ['-p4021'], ['-i127.0.0.1'], ['--po', '4021'], ['--po=4021'], ['--int', '127.0.0.1'], ['--int=0.0.0.0'], ['-Wp4021'], ['-W', '-i', '::1', '-p', '4021'],
      ['--writable', '-p', '4021', '-i', '/x/ttyd.sock'],
      ['-a', '-p', '4021'], ['-Wap4021'], ['-B', '-i', '127.0.0.1'], ['-a', 'main'], ['--url-arg', '-W'], ['-Wa'], ['ttyd-1.7.4', 'x'], ['-W', '-a', '-O']]) {
      f.reset();
      const r = underParent(f, argv);
      assert.equal(f.reached(), false, `tmux was reached under ${argv.join(' ')}`);
      assert.match(r.stderr, /refused/, argv.join(' '));
    }
  } finally { f.cleanup(); }
});
test('the same unnamed parent on --interface /x/ttyd.sock, or with no listener flags, is not gated', () => {
  const f = fixture();
  try {
    for (const argv of [['--interface', '/x/ttyd.sock'], ['--interface=/x/ttyd.socket'], ['--writable', 'main'], ['-i/x/ttyd.sock'], ['--int=/x/ttyd.sock'], ['-Wi', '/x/ttyd.sock'], ['-t', 'p', '--index', 'p', '-T', 'i'],
      ['-Wa', '-i', '/x/ttyd.sock'], ['--url-arg', '--interface=/x/ttyd.sock', '-t', 'p'], ['ttyd-1.7.4', '-i', '/x/ttyd.sock']]) {
      f.reset();
      underParent(f, argv);
      assert.equal(f.reached(), true, `tmux not reached under ${argv.join(' ')}`);
    }
  } finally { f.cleanup(); }
});
test('an argv that cannot be read fails closed: no shell', () => {
  const f = fixture();
  try {
    const r = underParent(f, ['--writable'], { ps: '#!/bin/sh\nexit 1\n' });
    assert.equal(f.reached(), false);
    assert.match(r.stderr, /refused/);
  } finally { f.cleanup(); }
});

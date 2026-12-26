import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import http from 'node:http';
import '../scratch-home.mjs';
import { createLocalHandler, startLocalServer, startLocalListeners, startLocalModeFromConfig, bindFailureText, cookieNameFor, LOOPBACK_HOSTS, TOKEN_HEADER, MAX_OFFER_BODY, OFFER_PATH, HEADERS_TIMEOUT_MS, REQUEST_TIMEOUT_MS } from './local-server.mjs';
import { ensureToken, mintCode, proofFor, writeLocalState, readLocalState, readToken, rotateToken, deleteSecrets, mintSession, checkSession, newLocalName, SESSION_TTL_MS } from './local-mode.mjs';
import { probeListener } from './local-cli.mjs';

const COOKIE = cookieNameFor(4040);
const EXPIRED = 'Session expired or ended — run `termtether-dev local open` (or your shortcut) to start a new one';

const HERE = dirname(fileURLToPath(import.meta.url));
const NAME = 'tt-abcdefgh234567ab.localhost';
let AUTH = '';

function hf(url, { method = 'GET', headers = {}, body } = {}) {
  const u = new URL(url);
  const h = { host: AUTH, ...headers };
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: h, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const entries = Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v]);
        resolve({
          url, status: res.statusCode,
          headers: { get: (k) => { const v = res.headers[k.toLowerCase()]; return v == null ? null : (Array.isArray(v) ? v.join(', ') : v); }, [Symbol.iterator]: () => entries[Symbol.iterator]() },
          text: async () => text, json: async () => JSON.parse(text),
        });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function withServer(fn) {
  const d = mkdtempSync(join(tmpdir(), 'tt-local-srv-'));
  const dir = join(d, 'cfg');
  const token = ensureToken(dir);
  const { readToken, redeemCode } = await import('./local-mode.mjs');
  let port = 0;
  const handler = (req, res) => inner(req, res);
  let inner = null;
  const server0 = await startLocalServer({ port: 0, handler });
  port = server0.address().port;
  AUTH = `${NAME}:${port}`;
  inner = createLocalHandler({
    authority: AUTH,
    token: () => readToken(dir), redeem: (c) => redeemCode(dir, c),
    session: { mint: (t) => mintSession(dir, t), check: (t, id) => checkSession(dir, t, id) },
    cookieName: COOKIE, cliName: 'termtether-dev',
  });
  const server = server0;
  const base = `http://127.0.0.1:${port}`;
  try { return await fn({ base, dir, token, server }); } finally { server.close(); rmSync(d, { recursive: true, force: true }); }
}

test('claim 1: binds 127.0.0.1 and refuses any non-loopback host', async () => {
  await withServer(async ({ server }) => {
    assert.equal(server.address().address, '127.0.0.1');
  });
  assert.deepEqual([...LOOPBACK_HOSTS].sort(), ['127.0.0.1', '::1']);
  for (const host of ['0.0.0.0', '::', '203.0.113.10', 'localhost', '']) {
    let created = false;
    await assert.rejects(startLocalServer({ host, port: 0, handler: () => {}, createServer: () => { created = true; } }), /loopback only/);
    assert.equal(created, false, `no server is even created for ${JSON.stringify(host)}`);
  }
});

test('claim 2: gated routes answer 403 without the right token, 200 with it', async () => {
  await withServer(async ({ base, token }) => {
    for (const h of [{}, { [TOKEN_HEADER]: 'f'.repeat(64) }, { [TOKEN_HEADER]: token.slice(1) }]) {
      const r = await hf(`${base}/__local/check`, { headers: h });
      assert.equal(r.status, 403);
      const u = await hf(`${base}/__local/anything`, { headers: h });
      assert.equal(u.status, 403, 'an unknown path is refused before it is looked up');
    }
    const ok = await hf(`${base}/__local/check`, { headers: { [TOKEN_HEADER]: token } });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, mode: 'local' });
    const nf = await hf(`${base}/__local/nope`, { headers: { [TOKEN_HEADER]: token } });
    assert.equal(nf.status, 404);
  });
});

test('claim 2: a rotated token takes effect at once', async () => {
  await withServer(async ({ base, dir, token }) => {
    const t2 = rotateToken(dir);
    assert.equal((await hf(`${base}/__local/check`, { headers: { [TOKEN_HEADER]: token } })).status, 403);
    assert.equal((await hf(`${base}/__local/check`, { headers: { [TOKEN_HEADER]: t2 } })).status, 200);
  });
});

test('public routes carry no secret: health, proof, page, script', async () => {
  await withServer(async ({ base, token }) => {
    assert.equal(await (await hf(`${base}/__local/health`)).text(), 'ok');
    const n = 'ab'.repeat(16);
    const pr = await hf(`${base}/__local/proof?n=${n}`);
    const proof = await pr.text();
    assert.equal(proof, proofFor(token, n));
    assert.equal(proof.includes(token), false);
    assert.equal((await hf(`${base}/__local/proof?n=zz`)).status, 400);
    const page = await hf(`${base}/`);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.equal(html.includes(token), false);
    assert.ok(html.includes(`data-expired="${EXPIRED}"`), 'the page carries the expired message');
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.equal(page.headers.get('cache-control'), 'no-store');
    const js = await (await hf(`${base}/__local/boot.js`)).text();
    assert.equal(js.includes(token), false);
    assert.match(js, /history\.replaceState/, 'the boot script strips the code from the address bar');
    assert.doesNotMatch(js, /sessionStorage|localStorage|document\.cookie|x-tt-local-token/, 'the page never holds a credential');
    assert.match(js, /st\.dataset\.expired/, 'with no valid session it shows the expired message');
    assert.doesNotThrow(() => new Function(js), 'the boot script parses');
  });
});

test('claim 3: a code redeems once for a session cookie, never the token; expired, unknown and malformed codes get nothing', async () => {
  await withServer(async ({ base, dir, token }) => {
    const redeem = (code, body) => hf(`${base}/__local/redeem`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body ?? JSON.stringify({ code }) });
    const c = mintCode(dir);
    const r1 = await redeem(c);
    assert.equal(r1.status, 200);
    const body = await r1.text();
    assert.deepEqual(JSON.parse(body), { ok: true });
    assert.equal(body.includes(token), false, 'the token never goes to the browser');
    assert.match(r1.headers.get('set-cookie') || '', new RegExp(`^${COOKIE}=[0-9a-f]{64};`));
    const r2 = await redeem(c);
    assert.equal(r2.status, 403);
    assert.equal(r2.headers.get('set-cookie'), null, 'a refused redeem sets no cookie');
    assert.equal((await r2.text()).includes(token), false);
    const old = mintCode(dir, Date.now() - 10 * 60 * 1000);
    assert.equal((await redeem(old)).status, 403);
    assert.equal((await redeem('0'.repeat(64))).status, 403);
    assert.equal((await redeem(null, 'not json')).status, 403);
    assert.equal((await hf(`${base}/__local/redeem`)).status, 405, 'GET never redeems');
  });
});

test('claim 3: an oversized redeem body is refused 413 and mints no session, even with a valid code', async () => {
  await withServer(async ({ base, dir }) => {
    const c = mintCode(dir);
    const r = await hf(`${base}/__local/redeem`, { method: 'POST', body: JSON.stringify({ code: c, pad: 'x'.repeat(4096) }) });
    assert.equal(r.status, 413);
    assert.deepEqual(await r.json(), { ok: false, error: 'body-too-large' });
    assert.equal(r.headers.get('set-cookie'), null);
  });
});

test('claim 4: no CORS header on any answer, even to a cross-origin request', async () => {
  await withServer(async ({ base, dir, token }) => {
    const origin = { origin: 'https://evil.example' };
    const answers = [
      await hf(`${base}/`, { headers: origin }),
      await hf(`${base}/__local/proof?n=${'00'.repeat(16)}`, { headers: origin }),
      await hf(`${base}/__local/check`, { headers: { ...origin, [TOKEN_HEADER]: token } }),
      await hf(`${base}/__local/redeem`, { method: 'POST', headers: origin, body: JSON.stringify({ code: mintCode(dir) }) }),
      await hf(`${base}/__local/check`, { method: 'OPTIONS', headers: { ...origin, 'access-control-request-method': 'GET' } }),
    ];
    for (const r of answers) {
      for (const [k] of r.headers) assert.doesNotMatch(k, /^access-control-/, `${r.url} sent ${k}`);
    }
  });
});

test('startLocalModeFromConfig: off starts nothing; on binds the stored port on loopback; a taken port is logged, not thrown', async () => {
  const d = mkdtempSync(join(tmpdir(), 'tt-local-cfg-'));
  const dir = join(d, 'cfg');
  const logs = [];
  try {
    let called = false;
    assert.equal(await startLocalModeFromConfig({ configDir: dir, log: (m) => logs.push(m), start: () => { called = true; } }), null);
    assert.equal(called, false);

    const squat = net.createServer();
    await new Promise((r) => squat.listen(0, '127.0.0.1', r));
    squat.unref();
    const port = squat.address().port;
    ensureToken(dir);
    writeLocalState(dir, { enabled: true, port, name: NAME });
    assert.equal(await startLocalModeFromConfig({ configDir: dir, log: (m) => logs.push(m) }), null);
    assert.ok(logs.some((m) => /ERROR: local mode is NOT serving: another process holds 127\.0\.0\.1:\d+/.test(m)), logs.join('\n'));
    await new Promise((r) => squat.close(r));

    const seen = [];
    const server = await startLocalModeFromConfig({ configDir: dir, log: (m) => logs.push(m), start: (o) => { seen.push(o); return startLocalServer(o); } });
    try {
      assert.equal(seen[0].host, '127.0.0.1');
      assert.equal(seen[0].port, port);
      assert.equal(server.address().address, '127.0.0.1');
    } finally { server.close(); }
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('claim 5: proxy.mjs starts local mode from its config dir only, and every listen() in it stays on 127.0.0.1', () => {
  const src = readFileSync(join(HERE, 'proxy.mjs'), 'utf8');
  assert.match(src, /import \{ startLocalModeFromConfig \} from '\.\/local-server\.mjs';/);
  assert.match(src, /startLocalModeFromConfig\(\{ configDir: CONFIG_DIR,/);
  const listens = src.match(/\.listen\([^)]*\)/g) || [];
  assert.ok(listens.length >= 2, 'found the proxy listen() calls');
  for (const l of listens) assert.match(l, /'127\.0\.0\.1'/, l);
  const local = readFileSync(join(HERE, 'local-server.mjs'), 'utf8');
  assert.doesNotMatch(local, /listen\([^)]*(0\.0\.0\.0|'::')/);
});

const cookieOf = (r) => (r.headers.get('set-cookie') || '').split(';')[0];
async function redeemFor(base, dir) {
  const r = await hf(`${base}/__local/redeem`, { method: 'POST', body: JSON.stringify({ code: mintCode(dir) }) });
  assert.equal(r.status, 200);
  return r;
}

test('claim 6: redeem sets an HttpOnly, SameSite=Strict, host-only, Path=/ cookie for 30 days', async () => {
  await withServer(async ({ base, dir }) => {
    const r = await redeemFor(base, dir);
    const attrs = (r.headers.get('set-cookie') || '').split(';').slice(1).map((a) => a.trim().toLowerCase());
    assert.ok(attrs.includes('httponly'));
    assert.ok(attrs.includes('samesite=strict'));
    assert.ok(attrs.includes('path=/'));
    assert.ok(attrs.includes(`max-age=${30 * 24 * 60 * 60}`));
    assert.equal(SESSION_TTL_MS, 30 * 24 * 60 * 60 * 1000);
    assert.equal(attrs.some((a) => a.startsWith('domain')), false, 'host-only: no Domain attribute');
    const stored = readFileSync(join(dir, 'local-sessions.json'), 'utf8');
    assert.equal(stored.includes(cookieOf(r).split('=')[1]), false, 'only the hash of the session id is stored');
  });
});

test('claim 6: the cookie admits a later request without the token header; another port\'s cookie does not', async () => {
  await withServer(async ({ base, dir }) => {
    const c = cookieOf(await redeemFor(base, dir));
    const ok = await hf(`${base}/__local/check`, { headers: { cookie: c } });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, mode: 'local' });
    const other = c.replace(`${COOKIE}=`, `${cookieNameFor(4041)}=`);
    assert.equal((await hf(`${base}/__local/check`, { headers: { cookie: other } })).status, 403);
    assert.equal((await hf(`${base}/__local/check`, { headers: { cookie: `${COOKIE}=${'0'.repeat(64)}` } })).status, 403);
  });
});

test('claim 6: an expired session gets the expired message', async () => {
  await withServer(async ({ base, dir }) => {
    const id = mintSession(dir, readToken(dir), Date.now() - SESSION_TTL_MS - 1000);
    const r = await hf(`${base}/__local/check`, { headers: { cookie: `${COOKIE}=${id}` } });
    assert.equal(r.status, 403);
    assert.deepEqual(await r.json(), { ok: false, error: 'session', message: EXPIRED });
    const none = await hf(`${base}/__local/check`);
    assert.equal((await none.json()).message, EXPIRED, 'no session at all reads the same');
  });
});

test('claim 6: rotate and off revoke every session at once', async () => {
  await withServer(async ({ base, dir }) => {
    const c1 = cookieOf(await redeemFor(base, dir));
    const c2 = cookieOf(await redeemFor(base, dir));
    assert.equal((await hf(`${base}/__local/check`, { headers: { cookie: c1 } })).status, 200);
    rotateToken(dir);
    for (const c of [c1, c2]) assert.equal((await hf(`${base}/__local/check`, { headers: { cookie: c } })).status, 403, 'rotate');
    const c3 = cookieOf(await redeemFor(base, dir));
    assert.equal((await hf(`${base}/__local/check`, { headers: { cookie: c3 } })).status, 200, 'a new link works after rotate');
    deleteSecrets(dir);
    assert.equal((await hf(`${base}/__local/check`, { headers: { cookie: c3 } })).status, 403, 'off');
  });
});

const ELSEWHERE = 'Run <code>termtether-dev local open</code> (or your shortcut)';

test('claim 7: only Host <name>:<port> is served; 127.0.0.1, localhost and any other name get only the run-local-open page', async () => {
  await withServer(async ({ base, dir, token, server }) => {
    const port = server.address().port;
    assert.equal((await hf(`${base}/__local/check`, { headers: { [TOKEN_HEADER]: token } })).status, 200, 'the right name is served');
    const wrong = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, NAME, `${NAME}:${port + 1}`,
      `tt-zzzzzzzzzzzzzzzz.localhost:${port}`, `evil.example:${port}`, `${NAME.toUpperCase()}:${port}`, ''];
    for (const host of wrong) {
      for (const [path, opts] of [
        ['/', {}], ['/__local/boot.js', {}], ['/__local/health', {}], [`/__local/proof?n=${'ab'.repeat(16)}`, {}],
        ['/__local/check', { headers: { [TOKEN_HEADER]: token } }],
        ['/__local/redeem', { method: 'POST', body: JSON.stringify({ code: mintCode(dir) }) }],
        ['/__local/app', { headers: { [TOKEN_HEADER]: token } }],
        ['/__local/app.js', { headers: { [TOKEN_HEADER]: token } }],
        ['/__termtether/toolbar.js', { headers: { [TOKEN_HEADER]: token } }],
        ['/__termtether/fonts/JetBrainsMonoNerdFont-Regular.woff2', { headers: { [TOKEN_HEADER]: token } }],
      ]) {
        const r = await hf(`${base}${path}`, { ...opts, headers: { ...(opts.headers || {}), host } });
        const body = await r.text();
        assert.equal(r.status, 421, `${JSON.stringify(host)} ${path}`);
        assert.ok(body.includes(ELSEWHERE), `${JSON.stringify(host)} ${path} gets the run-local-open page`);
        assert.equal(body.includes(token), false);
        assert.doesNotMatch(body, /<script/);
        assert.equal(r.headers.get('set-cookie'), null, 'no session is ever started for another Host');
        assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
      }
    }
  });
});

test('claim 7: the cookie set on the name names no Domain, so the browser keeps it to that one host', async () => {
  await withServer(async ({ base, dir }) => {
    const r = await hf(`${base}/__local/redeem`, { method: 'POST', body: JSON.stringify({ code: mintCode(dir) }) });
    assert.doesNotMatch(r.headers.get('set-cookie'), /domain=/i);
  });
});

test('claim 7: the name is picked once, survives a proxy restart, and the restarted listener serves it', async () => {
  const d = mkdtempSync(join(tmpdir(), 'tt-local-name-'));
  const dir = join(d, 'cfg');
  try {
    const name = newLocalName();
    const s0 = net.createServer();
    await new Promise((r) => s0.listen(0, '127.0.0.1', r));
    const port = s0.address().port;
    await new Promise((r) => s0.close(r));
    ensureToken(dir);
    writeLocalState(dir, { enabled: true, port, name });
    for (let restart = 0; restart < 2; restart++) {
      const server = await startLocalModeFromConfig({ configDir: dir, log: () => {} });
      try {
        assert.equal(readLocalState(dir).name, name);
        AUTH = `${name}:${port}`;
        assert.equal(await (await hf(`http://127.0.0.1:${port}/__local/health`)).text(), 'ok', `restart ${restart}`);
        AUTH = `127.0.0.1:${port}`;
        assert.equal((await hf(`http://127.0.0.1:${port}/__local/health`)).status, 421);
      } finally { await new Promise((r) => server.close(r)); }
    }
  } finally { rmSync(d, { recursive: true, force: true }); }
});

async function freeDualPort() {
  for (let i = 0; i < 20; i++) {
    const a = net.createServer();
    await new Promise((r) => a.listen(0, '127.0.0.1', r));
    const port = a.address().port;
    const b = net.createServer();
    const res = await new Promise((r) => { b.once('error', (e) => r(e.code)); b.listen(port, '::1', () => r('ok')); });
    await new Promise((r) => a.close(r));
    if (res === 'ok') { await new Promise((r) => b.close(r)); return port; }
    if (res === 'EADDRNOTAVAIL' || res === 'EAFNOSUPPORT') return null;
  }
  return null;
}
async function squat(port, host) {
  const s = net.createServer((c) => {
    c.on('error', () => {});
    c.end('HTTP/1.1 200 OK\r\ncontent-length: 64\r\nconnection: close\r\n\r\n' + '0'.repeat(64));
  });
  s.unref();
  await new Promise((r, j) => { s.once('error', j); s.listen(port, host, r); });
  return s;
}

test('claim 8: the listener holds the port on 127.0.0.1 AND ::1', async (t) => {
  const port = await freeDualPort();
  if (!port) return t.skip('no IPv6 loopback on this host');
  const l = await startLocalListeners({ port, handler: (q, r) => r.end('x') });
  try {
    assert.deepEqual([...l.hosts].sort(), ['127.0.0.1', '::1']);
    const res = await new Promise((r) => { const b = net.createServer(); b.once('error', (e) => r(e.code)); b.listen(port, '::1', () => b.close(() => r('bound'))); });
    assert.equal(res, 'EADDRINUSE', 'nobody else can take [::1]:port while local mode serves');
  } finally { await new Promise((r) => l.close(r)); }
});

test('claim 8: a squatter on [::1]:port stops startup loudly, and leaves 127.0.0.1 unbound too', async (t) => {
  const port = await freeDualPort();
  if (!port) return t.skip('no IPv6 loopback on this host');
  const d = mkdtempSync(join(tmpdir(), 'tt-local-v6-'));
  const dir = join(d, 'cfg');
  const sq = await squat(port, '::1');
  try {
    ensureToken(dir);
    writeLocalState(dir, { enabled: true, port, name: NAME });
    const logs = [];
    assert.equal(await startLocalModeFromConfig({ configDir: dir, log: (m) => logs.push(m) }), null);
    assert.ok(logs.some((m) => /ERROR: local mode is NOT serving: another process holds \[::1\]:\d+/.test(m)), logs.join('\n'));
    const v4 = await new Promise((r) => { const b = net.createServer(); b.once('error', (e) => r(e.code)); b.listen(port, '127.0.0.1', () => b.close(() => r('free'))); });
    assert.equal(v4, 'free', 'the 127.0.0.1 half was released, so nothing serves half a listener');
  } finally { sq.close(); rmSync(d, { recursive: true, force: true }); }
});

test('claim 8: `local open`\'s proof fails when [::1]:port is a squatter, even though 127.0.0.1 is really ours', async (t) => {
  const port = await freeDualPort();
  if (!port) return t.skip('no IPv6 loopback on this host');
  const d = mkdtempSync(join(tmpdir(), 'tt-local-v6p-'));
  const dir = join(d, 'cfg');
  const token = ensureToken(dir);
  const name = newLocalName();
  const real = await startLocalServer({ port, handler: createLocalHandler({ authority: `${name}:${port}`, token: () => token, redeem: () => false, session: { mint: () => '', check: () => false } }) });
  const sq = await squat(port, '::1');
  try {
    assert.equal(await probeListener(port, name, token, { addresses: ['127.0.0.1'] }), 'ok', 'the 127.0.0.1 half alone proves the token');
    assert.equal(await probeListener(port, name, token), 'foreign', 'but [::1] answers and cannot prove it, so no link');
  } finally { sq.close(); await new Promise((r) => real.close(r)); rmSync(d, { recursive: true, force: true }); }
  const l = await startLocalListeners({ port, handler: createLocalHandler({ authority: `${name}:${port}`, token: () => token, redeem: () => false, session: { mint: () => '', check: () => false } }) });
  try {
    assert.equal(await probeListener(port, name, token), 'ok', 'both addresses ours: the proof passes on each');
  } finally { await new Promise((r) => l.close(r)); }
});

test('claim 8: a host without IPv6 (EADDRNOTAVAIL on ::1) still serves 127.0.0.1; EADDRINUSE on either fails', async () => {
  const seen = [];
  const fake = (code) => async ({ host }) => {
    seen.push(host);
    if (host === '::1' && code) { const e = new Error(code); e.code = code; throw e; }
    return { address: () => ({ address: host, port: 1 }), close: (cb) => cb() };
  };
  const l = await startLocalListeners({ port: 4040, handler: () => {}, start: fake('EADDRNOTAVAIL') });
  assert.deepEqual(l.hosts, ['127.0.0.1']);
  let closed = 0;
  const inuse = async ({ host }) => {
    if (host === '::1') { const e = new Error('in use'); e.code = 'EADDRINUSE'; throw e; }
    return { address: () => ({ address: host }), close: (cb) => { closed++; cb(); } };
  };
  await assert.rejects(startLocalListeners({ port: 4040, handler: () => {}, start: inuse }), /EADDRINUSE/);
  assert.equal(closed, 1, 'the half already bound is closed');
  const v4inuse = async ({ host }) => { if (host === '127.0.0.1') { const e = new Error('in use'); e.code = 'EADDRNOTAVAIL'; throw e; } return null; };
  await assert.rejects(startLocalListeners({ port: 4040, handler: () => {}, start: v4inuse }), /EADDRNOTAVAIL/, '127.0.0.1 is never optional');
});

function raw(port, text) {
  return new Promise((resolve, reject) => {
    const c = net.connect(port, '127.0.0.1');
    let out = '';
    c.on('data', (b) => { out += b; });
    c.on('end', () => resolve(out));
    c.on('error', reject);
    c.end(text);
  });
}

test('claim 9: two Host headers and absolute-form targets are refused, even with our Host', async () => {
  await withServer(async ({ server, token }) => {
    const port = server.address().port;
    const tok = `x-tt-local-token: ${token}\r\n`;
    const ok = await raw(port, `GET /__local/check HTTP/1.1\r\nHost: ${AUTH}\r\n${tok}Connection: close\r\n\r\n`);
    assert.match(ok, /^HTTP\/1\.1 200/, 'the plain request works');
    for (const req of [
      `GET /__local/check HTTP/1.1\r\nHost: ${AUTH}\r\nHost: evil.example\r\n${tok}Connection: close\r\n\r\n`,
      `GET /__local/check HTTP/1.1\r\nHost: ${AUTH}\r\nHost: ${AUTH}\r\n${tok}Connection: close\r\n\r\n`,
      `GET http://evil.example/__local/check HTTP/1.1\r\nHost: ${AUTH}\r\n${tok}Connection: close\r\n\r\n`,
      `GET http://${AUTH}/__local/check HTTP/1.1\r\nHost: ${AUTH}\r\n${tok}Connection: close\r\n\r\n`,
      `OPTIONS * HTTP/1.1\r\nHost: ${AUTH}\r\nConnection: close\r\n\r\n`,
    ]) {
      const r = await raw(port, req);
      assert.match(r, /^HTTP\/1\.1 400/, req.split('\r\n').slice(0, 3).join(' | '));
      assert.doesNotMatch(r, /"mode":"local"/);
    }
  });
});


test('claim 10: EADDRINUSE on 127.0.0.1 ends every session, and a later successful start does not bring them back', async () => {
  const d = mkdtempSync(join(tmpdir(), 'tt-local-revoke-'));
  const dir = join(d, 'cfg');
  const sq = await squat(0, '127.0.0.1');
  const port = sq.address().port;
  try {
    const token = ensureToken(dir);
    writeLocalState(dir, { enabled: true, port, name: NAME });
    const id = mintSession(dir, token);
    assert.equal(checkSession(dir, token, id), true);
    const logs = [];
    assert.equal(await startLocalModeFromConfig({ configDir: dir, cliName: 'termtether-dev', log: (m) => logs.push(m) }), null);
    assert.equal(checkSession(dir, token, id), false, 'the session the squatter may now be sent is dead');
    assert.equal(readToken(dir), token, 'the token is untouched: `local open` still works once the port is free');
    assert.ok(logs.some((m) => /every local browser session was ended/.test(m) && /termtether-dev local open/.test(m)), logs.join('\n'));
    await new Promise((r) => sq.close(r));
    const l = await startLocalModeFromConfig({ configDir: dir, log: () => {} });
    try {
      assert.ok(l, 'the port is free now, so it binds');
      assert.equal(checkSession(dir, token, id), false, 'still dead after the listener comes back');
    } finally { await new Promise((r) => l.close(r)); }
  } finally { try { sq.close(); } catch {} rmSync(d, { recursive: true, force: true }); }
});

test('claim 10: a squatter on [::1]:port alone ends every session too', async (t) => {
  const port = await freeDualPort();
  if (!port) return t.skip('no IPv6 loopback on this host');
  const d = mkdtempSync(join(tmpdir(), 'tt-local-revoke6-'));
  const dir = join(d, 'cfg');
  const sq = await squat(port, '::1');
  try {
    const token = ensureToken(dir);
    writeLocalState(dir, { enabled: true, port, name: NAME });
    const id = mintSession(dir, token);
    assert.equal(await startLocalModeFromConfig({ configDir: dir, log: () => {} }), null);
    assert.equal(checkSession(dir, token, id), false);
  } finally { sq.close(); rmSync(d, { recursive: true, force: true }); }
});

test('claim 10: any bind failure ends the sessions, a successful bind ends them too (a restart signs out), and off touches nothing', async () => {
  const d = mkdtempSync(join(tmpdir(), 'tt-local-revoke-any-'));
  const dir = join(d, 'cfg');
  try {
    const token = ensureToken(dir);
    const failing = (code) => async () => { const e = new Error(code); e.code = code; throw e; };
    for (const code of ['EADDRINUSE', 'EACCES', 'EADDRNOTAVAIL', 'EMFILE', 'EWHATEVER']) {
      writeLocalState(dir, { enabled: true, port: 4040, name: NAME });
      const id = mintSession(dir, token);
      assert.equal(await startLocalModeFromConfig({ configDir: dir, log: () => {}, start: failing(code) }), null);
      assert.equal(checkSession(dir, token, id), false, code);
    }
    const id = mintSession(dir, token);
    const ok = async ({ host }) => ({ address: () => ({ address: host, port: 4040 }), close: (cb) => cb() });
    assert.ok(await startLocalModeFromConfig({ configDir: dir, log: () => {}, start: ok }));
    assert.equal(checkSession(dir, token, id), false, 'a listener that bound starts with no sessions');
    const kept = mintSession(dir, token);
    writeLocalState(dir, { enabled: false, port: 4040, name: NAME });
    assert.equal(await startLocalModeFromConfig({ configDir: dir, log: () => {}, start: failing('EADDRINUSE') }), null);
    assert.equal(checkSession(dir, token, kept), true, 'off never reaches the bind, so nothing is revoked by it');
  } finally { rmSync(d, { recursive: true, force: true }); }
});


test('claim 13: a cookie collected while the port was free between two starts opens nothing once the listener is back', async () => {
  const d = mkdtempSync(join(tmpdir(), 'tt-local-gap-'));
  const dir = join(d, 'cfg');
  let port = await freeDualPort();
  if (!port) { const s0 = net.createServer(); await new Promise((r) => s0.listen(0, '127.0.0.1', r)); port = s0.address().port; await new Promise((r) => s0.close(r)); }
  const base = `http://127.0.0.1:${port}`;
  const name = cookieNameFor(port);
  const offers = [];
  const offer = async (o) => { offers.push(o); return { sdp: 'v=0 answer', auth: 'ticket' }; };
  const start = () => startLocalModeFromConfig({ configDir: dir, cliName: 'termtether-dev', offer, log: () => {} });
  const offerBody = JSON.stringify({ sdp: 'v=0 offer', candidates: [], nonce: 'n' });
  let l = null;
  try {
    const token = ensureToken(dir);
    writeLocalState(dir, { enabled: true, port, name: NAME });
    AUTH = `${NAME}:${port}`;
    l = await start();
    assert.ok(l, 'the listener bound');
    const cookie = cookieOf(await redeemFor(base, dir));
    assert.ok(cookie.startsWith(`${name}=`), cookie);
    assert.equal((await hf(`${base}/__local/check`, { headers: { cookie } })).status, 200, 'control: the cookie works before the restart');
    assert.equal((await hf(`${base}${OFFER_PATH}`, { method: 'POST', headers: { cookie }, body: offerBody })).status, 200);
    assert.equal(offers.length, 1);
    await new Promise((r) => l.close(r));
    l = null;

    const seen = [];
    const sq = http.createServer((req, res) => { seen.push(String(req.headers.cookie || '')); res.end('not termtether'); });
    await new Promise((r, j) => { sq.once('error', j); sq.listen(port, '127.0.0.1', r); });
    try { await hf(`${base}/`, { headers: { cookie } }); } finally { await new Promise((r) => sq.close(r)); }
    assert.equal(seen[0], cookie, 'the squatter collected the cookie');

    l = await start();
    assert.ok(l, 'the real listener is back, with no bind failure');
    assert.equal(existsSync(join(dir, 'local-sessions.json')), false, 'the previous start\'s session store is gone from disk');
    const chk = await hf(`${base}/__local/check`, { headers: { cookie } });
    assert.equal(chk.status, 403, 'the collected cookie opens nothing');
    assert.equal((await chk.json()).message, EXPIRED, 'and the page is told to run `local open`');
    const off = await hf(`${base}${OFFER_PATH}`, { method: 'POST', headers: { cookie }, body: offerBody });
    assert.equal(off.status, 403);
    assert.equal((await off.json()).auth, undefined, 'no ticket');
    assert.equal(offers.length, 1, 'the offer handler was never reached with it');
    assert.equal(readToken(dir), token, 'the token is untouched: `local open` is all it takes to come back');

    const fresh = cookieOf(await redeemFor(base, dir));
    assert.notEqual(fresh, cookie);
    assert.equal((await hf(`${base}/__local/check`, { headers: { cookie: fresh } })).status, 200);
    assert.equal((await hf(`${base}/__local/check`, { headers: { cookie } })).status, 403);

    await new Promise((r) => l.close(r));
    l = await start();
    assert.equal((await hf(`${base}/__local/check`, { headers: { cookie: fresh } })).status, 403, 'a restart signs the browser out');
  } finally {
    if (l) await new Promise((r) => l.close(r));
    rmSync(d, { recursive: true, force: true });
  }
});

test('claim 13: the start key lives in memory only and the session file is cleared at every start, before the bind', () => {
  const src = readFileSync(join(HERE, 'local-server.mjs'), 'utf8');
  const uses = src.split('\n').filter((line) => /sessionKey/.test(line));
  assert.equal(uses.length, 2, uses.join('\n'));
  for (const line of uses) {
    assert.match(line, /const sessionKey = newSessionKey\(\);|mintSession\(configDir, t, Date\.now\(\), sessionKey\).*checkSession\(configDir, t, id, Date\.now\(\), sessionKey\)/, `the key is only drawn, and handed to mint and check: ${line}`);
  }
  const body = src.slice(src.indexOf('export async function startLocalModeFromConfig'));
  const clear = body.indexOf('revokeSessions(configDir)');
  assert.ok(clear > 0 && clear < body.indexOf('startLocalListeners('), 'the session file goes before the bind');
  const mode = readFileSync(join(HERE, 'local-mode.mjs'), 'utf8');
  assert.match(mode, /const PROCESS_SESSION_KEY = newSessionKey\(\);/);
  assert.doesNotMatch(mode, /write0600\([^)]*[Kk]ey/, 'no key is written to a file');
});

test('claim 10: the startup error says what actually went wrong', async () => {
  assert.match(bindFailureText('EADDRINUSE', '[::1]:4040', 4040), /another process holds \[::1\]:4040.*local on --port N/);
  assert.match(bindFailureText('EACCES', '127.0.0.1:4040', 4040), /this user may not listen on 127\.0\.0\.1:4040/);
  assert.match(bindFailureText('EADDRNOTAVAIL', '127.0.0.1:4040', 4040), /no 127\.0\.0\.1 address/);
  assert.match(bindFailureText('EMFILE', '127.0.0.1:4040', 4040), /out of file descriptors/);
  assert.match(bindFailureText('EWHATEVER', '127.0.0.1:4040', 4040), /could not listen on 127\.0\.0\.1:4040 \(EWHATEVER\)/);
  for (const code of ['EACCES', 'EADDRNOTAVAIL', 'EMFILE', 'EWHATEVER']) {
    assert.doesNotMatch(bindFailureText(code, '127.0.0.1:4040', 4040), /another process/, `${code} is not blamed on another process`);
  }
  const d = mkdtempSync(join(tmpdir(), 'tt-local-errtext-'));
  const dir = join(d, 'cfg');
  try {
    ensureToken(dir);
    writeLocalState(dir, { enabled: true, port: 4040, name: NAME });
    const logs = [];
    const denied = async () => { const e = new Error('nope'); e.code = 'EACCES'; throw e; };
    await startLocalModeFromConfig({ configDir: dir, log: (m) => logs.push(m), start: denied });
    assert.ok(logs.some((m) => /NOT serving: this user may not listen on 127\.0\.0\.1:4040/.test(m)), logs.join('\n'));
  } finally { rmSync(d, { recursive: true, force: true }); }
});


async function withOffer(offer, fn) {
  const d = mkdtempSync(join(tmpdir(), 'tt-local-offer-'));
  const dir = join(d, 'cfg');
  const token = ensureToken(dir);
  let inner = null;
  const server = await startLocalServer({ port: 0, handler: (req, res) => inner(req, res) });
  const port = server.address().port;
  AUTH = `${NAME}:${port}`;
  const logs = [];
  inner = createLocalHandler({
    authority: AUTH,
    token: () => readToken(dir), redeem: () => false,
    session: { mint: (t) => mintSession(dir, t), check: (t, id) => checkSession(dir, t, id) },
    cookieName: COOKIE, cliName: 'termtether-dev', log: (m) => logs.push(m),
    ...(offer === undefined ? {} : { offer }),
  });
  try { return await fn({ base: `http://127.0.0.1:${port}`, dir, token, logs }); } finally { server.close(); rmSync(d, { recursive: true, force: true }); }
}
const OFFER = JSON.stringify({ sdp: 'v=0 offer', candidates: [{ candidate: 'c', mid: '0' }], nonce: 'n1' });

test('claim 11: an offer with the token header or a live session cookie reaches the handler and its answer comes back', async () => {
  const seen = [];
  await withOffer(async (m) => { seen.push(m); return { sdp: 'v=0 answer', candidates: [], identity: null, auth: 'a'.repeat(64) }; }, async ({ base, dir, token }) => {
    const r = await hf(base + OFFER_PATH, { method: 'POST', headers: { [TOKEN_HEADER]: token }, body: OFFER });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { sdp: 'v=0 answer', candidates: [], identity: null, auth: 'a'.repeat(64) });
    const { valid, ...rest } = seen[0];
    assert.deepEqual(rest, { sdp: 'v=0 offer', candidates: [{ candidate: 'c', mid: '0' }], nonce: 'n1', admitted: token }, 'the handler is told which token the gate admitted this request under');
    assert.equal(valid(), true, 'and can re-run the gate');
    const id = mintSession(dir, token);
    const viaCookie = await hf(base + OFFER_PATH, { method: 'POST', headers: { cookie: `${COOKIE}=${id}` }, body: OFFER });
    assert.equal(viaCookie.status, 200, 'the browser path: the cookie, never the token');
    assert.equal(seen.length, 2);
    for (const [k] of r.headers) assert.doesNotMatch(k, /^access-control-/i);
  });
});

test('claim 11: no credential, a wrong one, an expired or revoked session: 403 and the handler is never called', async () => {
  let calls = 0;
  await withOffer(async () => { calls++; return {}; }, async ({ base, dir, token }) => {
    const id = mintSession(dir, token);
    const cases = [
      {},
      { [TOKEN_HEADER]: 'f'.repeat(64) },
      { [TOKEN_HEADER]: token.toUpperCase() },
      { cookie: `${COOKIE}=${'0'.repeat(64)}` },
      { cookie: `${cookieNameFor(4041)}=${id}` },
      { authorization: `Bearer ${token}` },
    ];
    for (const headers of cases) {
      const r = await hf(base + OFFER_PATH, { method: 'POST', headers, body: OFFER });
      assert.equal(r.status, 403, JSON.stringify(headers));
      assert.equal((await r.json()).message, EXPIRED);
    }
    rotateToken(dir);
    const stale = await hf(base + OFFER_PATH, { method: 'POST', headers: { cookie: `${COOKIE}=${id}` }, body: OFFER });
    assert.equal(stale.status, 403, 'a session from before `local rotate`');
    const oldTok = await hf(base + OFFER_PATH, { method: 'POST', headers: { [TOKEN_HEADER]: token }, body: OFFER });
    assert.equal(oldTok.status, 403, 'the token from before `local rotate`');
    deleteSecrets(dir);
    const off = await hf(base + OFFER_PATH, { method: 'POST', headers: { [TOKEN_HEADER]: token, cookie: `${COOKIE}=${id}` }, body: OFFER });
    assert.equal(off.status, 403, 'after `local off` deleted the token');
    assert.equal(calls, 0);
  });
});

test('claim 11: another Host gets the 421 page and never the handler, even with the right token', async () => {
  let calls = 0;
  await withOffer(async () => { calls++; return {}; }, async ({ base, token }) => {
    const port = new URL(base).port;
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, `evil.example:${port}`, NAME]) {
      const r = await hf(base + OFFER_PATH, { method: 'POST', headers: { host, [TOKEN_HEADER]: token }, body: OFFER });
      assert.equal(r.status, 421, host);
    }
    assert.equal(calls, 0);
  });
});

test('claim 11: only POST; the method refusal comes after the gate, so it tells an unauthenticated caller nothing', async () => {
  let calls = 0;
  await withOffer(async () => { calls++; return {}; }, async ({ base, token }) => {
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const r = await hf(base + OFFER_PATH, { method, headers: { [TOKEN_HEADER]: token } });
      assert.equal(r.status, 405, method);
      assert.equal(r.headers.get('allow'), 'POST');
      assert.equal((await hf(base + OFFER_PATH, { method })).status, 403, `${method} without the token`);
    }
    assert.equal(calls, 0);
  });
});

test('claim 11: an oversized, malformed or sdp-less body is refused before the handler', async () => {
  let calls = 0;
  await withOffer(async () => { calls++; return {}; }, async ({ base, token }) => {
    const h = { [TOKEN_HEADER]: token };
    const big = await hf(base + OFFER_PATH, { method: 'POST', headers: h, body: JSON.stringify({ sdp: 'x'.repeat(MAX_OFFER_BODY) }) });
    assert.equal(big.status, 413);
    for (const body of ['', 'not json', '[]', 'null', '"sdp"', '{}', '{"sdp":""}', '{"sdp":5}', '{"sdp":["v=0"]}']) {
      const r = await hf(base + OFFER_PATH, { method: 'POST', headers: h, body });
      assert.equal(r.status, 400, body);
      assert.deepEqual(await r.json(), { ok: false, error: 'bad-offer' });
    }
    assert.equal(calls, 0);
  });
});

test('claim 11: a box with no RTC answers 503, still only behind the gate', async () => {
  await withOffer(undefined, async ({ base, token }) => {
    assert.equal((await hf(base + OFFER_PATH, { method: 'POST', body: OFFER })).status, 403);
    const r = await hf(base + OFFER_PATH, { method: 'POST', headers: { [TOKEN_HEADER]: token }, body: OFFER });
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { ok: false, error: 'rtc-off' });
  });
});

test('claim 11: a named refusal keeps its status and code; any other failure is a 500 whose message stays in the journal', async () => {
  let mode = 'refuse';
  const offer = async () => {
    if (mode === 'refuse') throw Object.assign(new Error('local offer refused: bad-offer'), { status: 400, code: 'bad-offer' });
    if (mode === 'session') throw Object.assign(new Error('local offer refused: session'), { status: 403, code: 'session' });
    throw new Error('too many active peers at /home/someone/secret-path');
  };
  await withOffer(offer, async ({ base, token, logs }) => {
    const h = { [TOKEN_HEADER]: token };
    const a = await hf(base + OFFER_PATH, { method: 'POST', headers: h, body: OFFER });
    assert.equal(a.status, 400);
    assert.deepEqual(await a.json(), { ok: false, error: 'bad-offer' });
    mode = 'session';
    const b = await hf(base + OFFER_PATH, { method: 'POST', headers: h, body: OFFER });
    assert.equal(b.status, 403);
    assert.deepEqual(await b.json(), { ok: false, error: 'session', message: EXPIRED });
    mode = 'throw';
    const c = await hf(base + OFFER_PATH, { method: 'POST', headers: h, body: OFFER });
    assert.equal(c.status, 500);
    const text = await c.text();
    assert.deepEqual(JSON.parse(text), { ok: false, error: 'offer-failed' });
    assert.doesNotMatch(text, /secret-path|too many/);
    assert.ok(logs.some((m) => /offer FAILED: too many active peers/.test(m)), 'the journal has the reason');
  });
});

test('claim 11: proxy.mjs gives the local listener an offer handler only when rtc.mjs loaded, and the owner role only while it serves', () => {
  const src = readFileSync(join(HERE, 'proxy.mjs'), 'utf8');
  assert.match(src, /offer: rtc \? createLocalOffer\(\{ rtc, token: \(\) => readLocalToken\(CONFIG_DIR\), peers: localPeers \}\) : null,/);
  assert.match(src, /\}\)\.then\(\(l\) => \{\n {2}localServing = !!l;\n/);
  assert.match(src, /if \(l\) for \(const s of l\.servers\) s\.once\('close', \(\) => \{ localServing = false; \}\);/, 'a listener that stops serving takes the owner role with it');
  assert.match(src, /let localServing = false;/);
  assert.match(src, /if \(localServing\) subs\.add\(LOCAL_OWNER_SUB\);/);
  const auth = readFileSync(join(HERE, 'session-auth.mjs'), 'utf8');
  assert.doesNotMatch(auth, /LOCAL_OWNER_SUB|local:owner|local-mode/);
  assert.match(auth, /if \(\/\^local:\/i\.test\(String\(s\)\.trim\(\)\)\) subs\.delete\(s\);/, 'and it drops any `local:` subject (local-paid-boundary.claim.test.mjs runs it)');
  const ownerIdentity = /function ownerIdentitySubs\(\) \{[\s\S]*?\n\}/.exec(src)[0];
  assert.doesNotMatch(ownerIdentity, /LOCAL_OWNER_SUB/, 'not in the set that is exempt from infra revokes either');
});


function stalledOffer(base, headers, between) {
  const u = new URL(base + OFFER_PATH);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', agent: false, headers: { host: AUTH, 'content-length': Buffer.byteLength(OFFER), ...headers } }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject);
    req.write(OFFER.slice(0, 1));
    setTimeout(() => { between(); setTimeout(() => req.end(OFFER.slice(1)), 50); }, 150);
  });
}

test('claim 12: an offer admitted before `local rotate` and finished after it is refused, by cookie and by token header', async () => {
  let calls = 0;
  await withOffer(async () => { calls++; return { sdp: 'v=0 answer' }; }, async ({ base, dir, token }) => {
    const id = mintSession(dir, token);
    const viaCookie = await stalledOffer(base, { cookie: `${COOKIE}=${id}` }, () => rotateToken(dir));
    assert.equal(viaCookie.status, 403, viaCookie.body);
    assert.deepEqual(JSON.parse(viaCookie.body), { ok: false, error: 'session', message: EXPIRED });
    const t2 = readToken(dir);
    const viaHeader = await stalledOffer(base, { [TOKEN_HEADER]: t2 }, () => rotateToken(dir));
    assert.equal(viaHeader.status, 403, 'the old token in the header, after a rotate');
    const t3 = readToken(dir);
    const off = await stalledOffer(base, { [TOKEN_HEADER]: t3 }, () => deleteSecrets(dir));
    assert.equal(off.status, 403, '`local off` deleted the token mid-request');
    assert.equal(calls, 0, 'the offer handler never saw any of them');
  });
});

test('claim 12: a session ended mid-request (the bind-failure revoke, sign-out-all) is refused even though the token is unchanged', async () => {
  let calls = 0;
  const { revokeSessions } = await import('./local-mode.mjs');
  await withOffer(async () => { calls++; return { sdp: 'v=0 answer' }; }, async ({ base, dir, token }) => {
    const id = mintSession(dir, token);
    const r = await stalledOffer(base, { cookie: `${COOKIE}=${id}` }, () => revokeSessions(dir));
    assert.equal(r.status, 403);
    assert.equal(calls, 0);
    const id2 = mintSession(dir, token);
    const ok = await stalledOffer(base, { cookie: `${COOKIE}=${id2}` }, () => {});
    assert.equal(ok.status, 200);
    assert.equal(calls, 1);
  });
});

test('claim 12: the handler\'s `valid()` turns false the moment the token or the session goes', async () => {
  const seen = [];
  await withOffer(async (m) => { seen.push(m); return {}; }, async ({ base, dir, token }) => {
    const id = mintSession(dir, token);
    await hf(base + OFFER_PATH, { method: 'POST', headers: { cookie: `${COOKIE}=${id}` }, body: OFFER });
    await hf(base + OFFER_PATH, { method: 'POST', headers: { [TOKEN_HEADER]: token }, body: OFFER });
    assert.equal(seen[0].valid(), true);
    assert.equal(seen[1].valid(), true);
    const { revokeSessions } = await import('./local-mode.mjs');
    revokeSessions(dir);
    assert.equal(seen[0].valid(), false, 'the cookie request: its session is gone');
    assert.equal(seen[1].valid(), true, 'the header request: the token is still the token');
    rotateToken(dir);
    assert.equal(seen[1].valid(), false);
    assert.equal(seen[0].admitted, token);
  });
});

test('claim 12: the listener cuts off a request that dribbles its headers or body', async () => {
  assert.ok(HEADERS_TIMEOUT_MS <= 5000 && REQUEST_TIMEOUT_MS <= 10000);
  let opts = null;
  const server = await startLocalServer({ port: 0, handler: () => {}, createServer: (o, h) => { opts = o; return http.createServer(o, h); } });
  try {
    assert.equal(server.headersTimeout, HEADERS_TIMEOUT_MS);
    assert.equal(server.requestTimeout, REQUEST_TIMEOUT_MS);
    assert.ok(opts.connectionsCheckingInterval <= 2000, 'checked often enough for those timeouts to mean what they say');
  } finally { server.close(); }
});

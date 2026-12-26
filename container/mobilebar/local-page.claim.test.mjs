import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import http from 'node:http';
import '../scratch-home.mjs';
import { createLocalHandler, startLocalServer, cookieNameFor, TOKEN_HEADER } from './local-server.mjs';
import { ensureToken, mintCode, mintSession, checkSession, redeemCode, readToken, rotateToken } from './local-mode.mjs';
import { APP_JS, APP_CSP, FALLBACK_TTYD, assembleLocalApp, loadLocalAssets, publicFields, readTtydHtml, scriptJson } from './local-page.mjs';
import { TOOLBAR_PARTS, LAZY_ASSETS, LAZY_PARTS } from './toolbar-parts.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const NAME = 'tt-abcdefgh234567ab.localhost';
const KEY = { kty: 'EC', crv: 'P-256', x: 'abc', y: 'def' };
const TTYD = '<!doctype html><html><head><title>ttyd</title></head><body><script>ttyd()</script></body></html>';
const INJECT = '<script>window.__TT_RTC=1</script><script src="/__termtether/toolbar.js?v=t"></script>';
const TB = Buffer.from('toolbar-bytes-marker');

function assets(over = {}) {
  return {
    ttydHtml: TTYD,
    inject: INJECT,
    publicKey: KEY,
    files: { '/__termtether/toolbar.js': { body: TB, type: 'application/javascript; charset=utf-8' }, '/__termtether/sw.js': { body: Buffer.from('sw-bytes'), type: 'application/javascript' } },
    serveFont: () => false,
    ...over,
  };
}

function hf(url, { method = 'GET', headers = {}, body } = {}) {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const raw = Buffer.concat(chunks);
        resolve({
          status: res.statusCode, raw,
          headers: { get: (k) => { const v = res.headers[k.toLowerCase()]; return v == null ? null : (Array.isArray(v) ? v.join(', ') : v); }, entries: () => Object.entries(res.headers) },
          text: async () => text, json: async () => JSON.parse(text),
        });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function until(fn, ms = 2000) {
  const t0 = Date.now();
  while (!fn() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 20));
  return fn();
}

async function withPage(fn, pageAssets = assets()) {
  const d = mkdtempSync(join(tmpdir(), 'tt-local-page-'));
  const dir = join(d, 'cfg');
  const token = ensureToken(dir);
  let port = 0;
  const handler = (req, res) => inner(req, res);
  let inner = null;
  const server = await startLocalServer({ port: 0, handler });
  port = server.address().port;
  const auth = `${NAME}:${port}`;
  inner = createLocalHandler({
    authority: auth,
    token: () => readToken(dir),
    redeem: (c) => redeemCode(dir, c),
    session: { mint: (t) => mintSession(dir, t), check: (t, id) => checkSession(dir, t, id) },
    cookieName: cookieNameFor(port),
    cliName: 'termtether-dev',
    assets: pageAssets,
    offer: async (m) => ({ sdp: 'answer', echo: m.sdp, auth: 'cd'.repeat(32) }),
  });
  const base = `http://127.0.0.1:${port}`;
  const host = { host: auth };
  try { return await fn({ base, dir, token, host, auth, port }); }
  finally { server.close(); rmSync(d, { recursive: true, force: true }); }
}

function cookieOf(res) {
  const m = /tt_local_\d+=([0-9a-f]{64})/.exec(res.headers.get('set-cookie') || '');
  return m ? `${m[0].split('=')[0]}=${m[1]}` : '';
}

function bootShim(setup) {
  const store = new Map();
  const fetches = [];
  const pcs = [];
  const registers = [];
  const window = {
    __TT_LOCAL_KEY: KEY,
    localStorage: {
      setItem(k, v) { store.set(k, v); },
      getItem(k) { return store.has(k) ? store.get(k) : null; },
    },
    navigator: {
      serviceWorker: {
        register() { registers.push('own'); return Promise.reject(new Error('real')); },
      },
    },
    fetch: async (input, init) => {
      fetches.push({ input, init });
      if (String(input).includes('/__local/rtc/offer')) {
        return new Response(JSON.stringify({ sdp: 'v=0', auth: 'ab'.repeat(32), identity: { alg: 'ES256' } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('no', { status: 500 });
    },
    RTCPeerConnection: function Orig(cfg) {
      if (!new.target) throw new Error('must construct');
      this.cfg = cfg;
      const self = this;
      this.createDataChannel = (label) => {
        const listeners = {};
        const dc = {
          label,
          sent: [],
          addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
          send(data) { dc.sent.push(data); },
          fire(type) { for (const fn of listeners[type] || []) fn(); },
        };
        self.last = dc;
        return dc;
      };
      pcs.push(this);
    },
  };
  if (setup) setup(window);
  window.window = window;
  const sandbox = { window, Response, Promise, JSON, Object };
  vm.createContext(sandbox);
  vm.runInContext(APP_JS, sandbox, { filename: 'app.js' });
  return { window, store, fetches, pcs, registers };
}

test('public fields are the four JWK members, and a private key is not a public key', () => {
  assert.deepEqual(publicFields(KEY), KEY);
  assert.equal(publicFields({ ...KEY, ext: true }).d, undefined);
  assert.deepEqual(publicFields({ ...KEY, ext: true }), KEY);
  assert.equal(publicFields({ ...KEY, d: 'secret' }), null);
  assert.equal(publicFields({ kty: 'EC', crv: 'P-256', x: 'abc' }), null);
  assert.equal(publicFields(null), null);
  assert.equal(scriptJson({ x: '</script>' }).includes('</'), false);
});

test('assemble puts the shim and the key ahead of the toolbar, and does not set an id or signal host', () => {
  const html = assembleLocalApp({ ttydHtml: TTYD, inject: INJECT, publicKey: { ...KEY, d: 'nope' } });
  const shim = html.indexOf('src="/__local/app.js"');
  const tb = html.indexOf('/__termtether/toolbar.js');
  const ttyd = html.indexOf('ttyd()');
  assert.ok(shim > 0 && tb > shim && ttyd > tb);
  assert.match(html, /window\.__TT_LOCAL_KEY=null/);
  assert.doesNotMatch(html, /window\.__TT_ID_HOST\s*=/);
  assert.doesNotMatch(html, /window\.__TT_SIGNAL_HOST\s*=/);
  assert.doesNotMatch(APP_JS, /__TT_ID_HOST|__TT_SIGNAL_HOST|sec-/);
  const pinned = assembleLocalApp({ ttydHtml: TTYD, inject: INJECT, publicKey: KEY });
  assert.match(pinned, /window\.__TT_LOCAL_KEY=\{"kty":"EC","crv":"P-256","x":"abc","y":"def"\}/);
});

test('ttyd html is the live socket, then the vendor file, then a short fallback', async () => {
  const live = await readTtydHtml({ fetchTtydRaw: async () => Buffer.from('<html><head><title>live</title></head></html>') });
  assert.match(live, /live/);
  let vendorReads = 0;
  const hung = await readTtydHtml({
    fetchTtydRaw: () => new Promise(() => {}),
    timeoutMs: 30,
    readFileSync: () => { vendorReads++; return '<html><HEAD><title>vendor</title></head></html>'; },
  });
  assert.equal(vendorReads, 1);
  assert.match(hung, /vendor/);
  const none = await readTtydHtml({ fetchTtydRaw: async () => 'not html', readFileSync: () => { throw new Error('enoent'); } });
  assert.equal(none, FALLBACK_TTYD);
});

test('asset load keeps the toolbar and the font route, and drops the service worker', async () => {
  let fontOpts = null;
  const loaded = await loadLocalAssets({
    fetchTtydRaw: async () => TTYD,
    loadBundle: async () => ({
      INJECT,
      fetchTtydRaw: async () => TTYD,
      ASSETS: {
        '/__termtether/toolbar.js': { body: TB, type: 'application/javascript' },
        '/__termtether/sw.js': { body: Buffer.from('sw'), type: 'application/javascript' },
        '/install': { body: Buffer.from('install'), type: 'text/html' },
      },
    }),
    loadFont: async () => ({
      withHashedFontPreload: (inject) => inject + '<!--hashed-font-->',
      createFontRoute: (opts) => { fontOpts = opts; return () => false; },
    }),
    boxKey: () => KEY,
  });
  assert.equal(loaded.files['/__termtether/toolbar.js'].body, TB);
  assert.equal(loaded.files['/__termtether/sw.js'], undefined);
  assert.equal(loaded.files['/install'], undefined);
  assert.match(loaded.inject, /hashed-font/);
  assert.equal(loaded.ttydHtml, TTYD);
  assert.equal(typeof loaded.serveFont, 'function');
  assert.equal(fontOpts, undefined);
  assert.equal(await loaded.publicKey(), KEY);
});

test('the shim is not a toolbar part, and the served toolbar sources are untouched', () => {
  assert.equal(TOOLBAR_PARTS.includes('local-page.mjs'), false);
  assert.equal(LAZY_PARTS.includes('local-page.mjs'), false);
  assert.equal(Object.keys(LAZY_ASSETS).includes('local-page.mjs'), false);
  const toolbar = readFileSync(join(HERE, 'toolbar.js'), 'utf8');
  const tunnel = readFileSync(join(HERE, 'ctrl-tunnel.js'), 'utf8');
  assert.equal(toolbar.includes('__ttLocalAuth'), false);
  assert.equal(tunnel.includes('__ttLocalAuth'), false);
  assert.equal(tunnel.includes('/__local/rtc/offer'), false);
});

test('boot.js opens the app only from / and still holds no credential', async () => {
  await withPage(async ({ base, host, token }) => {
    const js = await (await hf(`${base}/__local/boot.js`, { headers: host })).text();
    assert.match(js, /location\.pathname === '\/'/);
    assert.match(js, /location\.replace\('\/__local\/app'\)/);
    assert.doesNotMatch(js, /later release/);
    assert.doesNotMatch(js, /sessionStorage|localStorage|document\.cookie|x-tt-local-token/);
    assert.equal(js.includes(token), false);
    assert.doesNotThrow(() => new Function(js));
  });
});

test('the app document is gated, carries the public key and the shim, and a missing session is the shell', async () => {
  await withPage(async ({ base, host, dir, token }) => {
    const no = await hf(`${base}/__local/app`, { headers: host });
    assert.equal(no.status, 403);
    const nobody = await no.text();
    assert.match(nobody, /local open/);
    assert.match(nobody, /\/__local\/boot\.js/);
    assert.doesNotMatch(nobody, /__TT_LOCAL_KEY|__ttLocalAuth|toolbar-bytes-marker|ttyd\(\)/);
    assert.match(no.headers.get('content-security-policy'), /script-src 'self'/);
    assert.doesNotMatch(no.headers.get('content-security-policy'), /unsafe-inline/);
    const jsNo = await hf(`${base}/__local/app.js`, { headers: host });
    assert.equal(jsNo.status, 403);
    assert.equal((await jsNo.text()).includes('__ttLocalAuth'), false);
    const tbNo = await hf(`${base}/__termtether/toolbar.js`, { headers: host });
    assert.equal(tbNo.status, 403);
    assert.equal((await tbNo.text()).includes('toolbar-bytes-marker'), false);

    const cookie = cookieOf(await hf(`${base}/__local/redeem`, { method: 'POST', headers: { ...host, 'content-type': 'application/json' }, body: JSON.stringify({ code: mintCode(dir) }) }));
    const yes = await hf(`${base}/__local/app`, { headers: { ...host, cookie } });
    assert.equal(yes.status, 200);
    const html = await yes.text();
    assert.match(html, /window\.__TT_LOCAL_KEY=\{"kty":"EC","crv":"P-256","x":"abc","y":"def"\}/);
    assert.match(html, /src="\/__local\/app\.js"/);
    assert.match(html, /toolbar\.js\?v=t/);
    assert.match(html, /ttyd\(\)/);
    assert.equal(html.includes(token), false);
    assert.equal(yes.headers.get('content-security-policy'), APP_CSP);
    assert.doesNotMatch(yes.headers.get('content-security-policy'), /sha256-/);
    assert.equal(yes.headers.get('cache-control'), 'no-store');
    assert.equal(yes.headers.get('x-frame-options'), 'DENY');
    for (const [k] of yes.headers.entries()) assert.doesNotMatch(k, /^access-control-/i);

    const js = await hf(`${base}/__local/app.js`, { headers: { ...host, cookie } });
    assert.equal(await js.text(), APP_JS);
    const tb = await hf(`${base}/__termtether/toolbar.js?v=t`, { headers: { ...host, cookie } });
    assert.equal(tb.status, 200);
    assert.equal(tb.raw.equals(TB), true);
    assert.equal(tb.headers.get('cache-control'), 'no-store');
    const sw = await hf(`${base}/__termtether/sw.js`, { headers: { ...host, [TOKEN_HEADER]: token } });
    assert.equal(sw.status, 404);
    assert.equal((await sw.text()).includes('sw-bytes'), false);
    const post = await hf(`${base}/__local/app`, { method: 'POST', headers: { ...host, cookie } });
    assert.equal(post.status, 405);
  });
});

test('a font is served only with a session, and a rotate during the page build refuses it', async () => {
  let fontCalls = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  let started = false;
  await withPage(async ({ base, host, dir, token }) => {
    const no = await hf(`${base}/__termtether/fonts/JetBrainsMonoNerdFont-Regular.woff2`, { headers: host });
    assert.equal(no.status, 403);
    assert.equal(fontCalls, 0);
    const cookie = cookieOf(await hf(`${base}/__local/redeem`, { method: 'POST', headers: { ...host, 'content-type': 'application/json' }, body: JSON.stringify({ code: mintCode(dir) }) }));
    const font = await hf(`${base}/__termtether/fonts/JetBrainsMonoNerdFont-Regular.woff2`, { headers: { ...host, cookie } });
    assert.equal(font.status, 200);
    assert.equal(await font.text(), 'font-bytes');
    assert.equal(fontCalls, 1);
    const pending = hf(`${base}/__local/app`, { headers: { ...host, cookie } });
    assert.equal(await until(() => started), true);
    rotateToken(dir);
    release();
    const refused = await pending;
    assert.equal(refused.status, 403);
    assert.equal((await refused.text()).includes('ttyd()'), false);
    assert.equal((await hf(`${base}/__local/check`, { headers: { ...host, [TOKEN_HEADER]: token } })).status, 403);
  }, assets({
    serveFont(req, res, path) {
      fontCalls++;
      assert.match(path, /fonts\/JetBrains/);
      res.writeHead(200, { 'content-type': 'font/woff2' });
      res.end('font-bytes');
      return true;
    },
    publicKey: () => { started = true; return gate.then(() => KEY); },
  }));
});

test('the offer route still answers on this listener, with the cookie', async () => {
  await withPage(async ({ base, host, dir }) => {
    const cookie = cookieOf(await hf(`${base}/__local/redeem`, { method: 'POST', headers: { ...host, 'content-type': 'application/json' }, body: JSON.stringify({ code: mintCode(dir) }) }));
    const r = await hf(`${base}/__local/rtc/offer`, { method: 'POST', headers: { ...host, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ sdp: 'v=0' }) });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).auth, 'cd'.repeat(32));
  });
});

test('a page that cannot be built is a 500 and does not throw out of the listener', async () => {
  const logs = [];
  const d = mkdtempSync(join(tmpdir(), 'tt-local-page-'));
  const dir = join(d, 'cfg');
  const token = ensureToken(dir);
  let inner = null;
  const server = await startLocalServer({ port: 0, handler: (req, res) => inner(req, res) });
  const port = server.address().port;
  const auth = `${NAME}:${port}`;
  inner = createLocalHandler({
    authority: auth,
    token: () => readToken(dir),
    redeem: () => false,
    session: { mint: () => '', check: () => false },
    log: (m) => logs.push(m),
    assets: { get ttydHtml() { throw new Error('boom'); }, inject: '', publicKey: null, files: {}, serveFont: () => false },
  });
  try {
    const r = await hf(`http://127.0.0.1:${port}/__local/app`, { headers: { host: auth, [TOKEN_HEADER]: token } });
    assert.equal(r.status, 500);
    assert.match(logs.join('\n'), /boom/);
  } finally { server.close(); rmSync(d, { recursive: true, force: true }); }
});

test('the shim pins the public key, rewrites the offer, forces empty ICE, and sends the ticket once', async () => {
  const s = bootShim();
  assert.equal(s.store.get('ttbox:?'), JSON.stringify(KEY));
  assert.equal(s.fetches.length, 0, 'pinning does not fetch');
  const ice = await s.window.fetch('/__termtether/rtc/ice');
  assert.deepEqual(await ice.json(), { iceServers: [] });
  assert.equal(s.fetches.length, 0, 'ice is answered locally');
  const offer = await s.window.fetch('/__termtether/rtc/offer', { method: 'POST', body: '{"sdp":"v"}' });
  assert.equal(s.fetches[0].input, '/__local/rtc/offer');
  assert.equal(s.fetches[0].init.body, '{"sdp":"v"}');
  assert.equal(s.window.__ttLocalAuth, 'ab'.repeat(32));
  assert.equal((await offer.json()).sdp, 'v=0');
  await s.window.fetch('/__termtether/rtc/diag', { method: 'POST' });
  assert.equal(s.fetches[1].input, '/__termtether/rtc/diag');

  const pc = new s.window.RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }], iceTransportPolicy: 'relay' });
  assert.equal(JSON.stringify(s.pcs[0].cfg), JSON.stringify({ iceServers: [] }));
  const term = pc.createDataChannel('term');
  term.send('bytes');
  assert.deepEqual(term.sent, ['bytes']);
  const ctrl = pc.createDataChannel('ctrl');
  ctrl.send('early');
  assert.deepEqual(ctrl.sent[0] && JSON.parse(ctrl.sent[0]), { type: 'auth', token: 'ab'.repeat(32) });
  assert.equal(ctrl.sent[1], 'early');
  ctrl.fire('open');
  ctrl.send('later');
  assert.equal(ctrl.sent.length, 3);
  assert.equal(ctrl.sent[2], 'later');
  assert.equal(s.registers.length, 0);
  await s.window.navigator.serviceWorker.register('/__termtether/sw.js');
  assert.equal(s.registers.length, 0);

  const late = bootShim((w) => { w.__TT_LOCAL_KEY = null; });
  assert.equal(late.store.size, 0);
  const dc = new late.window.RTCPeerConnection().createDataChannel('ctrl');
  dc.fire('open');
  assert.equal(dc.sent.length, 0, 'no ticket, no auth frame');
  late.window.__ttLocalAuth = 'ef'.repeat(32);
  late.window.__ttLocalDeliver();
  assert.equal(JSON.parse(dc.sent[0]).token, 'ef'.repeat(32));
  dc.send('held-then');
  assert.equal(dc.sent[1], 'held-then');
});

test('the box routes this listener does not serve are answered in the page, with no request', async () => {
  const streams = [];
  const s = bootShim((w) => {
    w.setTimeout = setTimeout;
    w.EventSource = function EventSource(url) { streams.push(url); this.url = url; };
  });
  const unserved = ['/__termtether/server-version', '/__termtether/notifs', '/__termtether/restore-alarm',
    '/__termtether/term-notice', '/__termtether/events', '/__termtether/metrics'];
  for (const p of [...unserved, '/__termtether/notifs?op=clear&win=w1', 'http://tt-abcdefghijklmnop.localhost:4040/__termtether/server-version']) {
    const r = await s.window.fetch(p, { method: p.includes('op=') ? 'POST' : 'GET' });
    assert.equal(r.status, 503, p);
    assert.deepEqual(await r.json(), { ok: false, error: 'local-mode' }, p);
  }
  assert.equal(s.fetches.length, 0, 'none of them reaches the listener');
  await s.window.fetch('/__termtether/prefs');
  await s.window.fetch('/__termtether/notifs-extra');
  assert.deepEqual(s.fetches.map((f) => f.input), ['/__termtether/prefs', '/__termtether/notifs-extra'], 'every other route still goes out');

  for (const p of ['/__termtether/events', '/__termtether/metrics?detail=1']) {
    const es = new s.window.EventSource(p);
    assert.equal(es.readyState, 2, p);
    const seen = [];
    es.onerror = (e) => seen.push(['on', e.type, e.target.readyState]);
    es.addEventListener('error', (e) => seen.push(['listener', e.type]));
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(seen, [['on', 'error', 2], ['listener', 'error']], p);
  }
  assert.deepEqual(streams, [], 'no stream opened for them');
  const other = new s.window.EventSource('/__termtether/agent-stream');
  assert.deepEqual(streams, ['/__termtether/agent-stream']);
  assert.equal(other.url, '/__termtether/agent-stream');
});

test('the real inject string is what the app page would serve, ahead of ttyd and after the shim', async () => {
  const { INJECT: real } = await import('./bundle.mjs');
  const html = assembleLocalApp({ ttydHtml: TTYD, inject: real, publicKey: KEY });
  const shim = html.indexOf('/__local/app.js');
  const tb = html.indexOf('/__termtether/toolbar.js?v=');
  const ttyd = html.indexOf('ttyd()');
  assert.ok(shim > 0 && tb > shim && ttyd > tb);
  assert.match(html, /window\.__TT_RTC=1/);
  assert.doesNotMatch(html, /window\.__TT_ID_HOST\s*=/);
  assert.doesNotMatch(html, /window\.__TT_SIGNAL_HOST\s*=/);
  assert.doesNotMatch(real, /local-page|__ttLocalAuth|__local\/app\.js/);
});

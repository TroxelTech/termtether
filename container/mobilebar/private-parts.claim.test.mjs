import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import '../scratch-home.mjs';
import { loadPrivateParts, servePartList, PARTS_DIR } from './private-parts.mjs';
import { dispatchRoutes, routeTable } from './route-registry.mjs';
import { classify, isOwnerOnly, readOnlyAllowed } from './route-policy.mjs';
import { eventFrames } from './owner-guard.mjs';
import { mcpRouteAllowed, mcpRoutes } from './mcp-token.mjs';
import { effectiveSettings, mcpSettable, settingSpec, settingKeys } from './settings.mjs';
import { createCtrlEvents, ctrlEventFrame } from './ctrl-events.mjs';
import { serveSettings } from './settings-api.mjs';
import { CONFIG_DIR } from './config.mjs';

const made = [];
after(() => { for (const d of made.splice(0)) { try { chmodSync(d, 0o700); } catch {} rmSync(d, { recursive: true, force: true }); } });
const scratch = () => { const d = mkdtempSync(join(tmpdir(), 'tt-parts-')); made.push(d); return d; };
const DEV = 'termtether.dev';

function partsDir(parts) {
  const dir = scratch();
  for (const [name, files] of Object.entries(parts)) {
    mkdirSync(join(dir, name));
    for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, name, f), text);
  }
  return dir;
}
function fullPart(tag) {
  return {
    'part.mjs': `export let api;
export function register(a) {
  api = a;
  a.route('list', (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
  globalThis.__partOn_${tag.replace(/-/g, '_')} = a.setting('demo${tag.replace(/-/g, '')}.view', { label: 'Demo view', help: 'Off by default.', env: 'TT_DEMO_${tag.replace(/-/g, '_').toUpperCase()}' });
  a.pagePart('view.js');
}
`,
    'view.js': 'window.__partView = 1;\n',
    'budget.json': JSON.stringify({ 'view.js': { raw: 100, gzip: 100, brotli: 100 } }),
  };
}
const quiet = () => {};
const reqOf = (over = {}) => ({ method: 'GET', url: '/', headers: {}, socket: {}, ...over });
function call(path, req = reqOf()) {
  const res = { status: 0, headers: {}, body: '', writeHead(s, h) { this.status = s; this.headers = h || {}; }, end(b) { this.body = b == null ? '' : String(b); } };
  const hit = dispatchRoutes(req, res, path);
  return { hit, ...res };
}
function partList() {
  const res = { status: 0, body: '', writeHead(s) { this.status = s; }, end(b) { this.body = b || ''; } };
  servePartList(reqOf(), res);
  return JSON.parse(res.body).parts;
}

test('no folder, an empty folder and an unreadable folder give no parts, and nothing is added', async () => {
  const before = routeTable().length;
  const keys = settingKeys().length;
  const empty = scratch();
  const locked = partsDir({ hidden: fullPart('hidden') });
  chmodSync(locked, 0o000);
  for (const dir of [join(scratch(), 'absent'), empty, locked]) {
    const r = await loadPrivateParts({ relayBase: DEV, dir, log: quiet });
    assert.deepEqual(r, { loaded: [], skipped: [] }, dir);
  }
  assert.equal(routeTable().length, before, 'no route');
  assert.equal(settingKeys().length, keys, 'no setting');
  assert.deepEqual(partList(), [], 'the page is told of no part');
  chmodSync(locked, 0o700);
});

test('the real parts folder: each part in it loads, none is skipped, and /parts answers (the exported tree has none)', async () => {
  let names = [];
  try { names = readdirSync(PARTS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(PARTS_DIR, d.name, 'part.mjs'))).map((d) => d.name).sort(); } catch { names = []; }
  const logs = [];
  const r = await loadPrivateParts({ relayBase: DEV, log: (m) => logs.push(m) });
  assert.deepEqual(r, { loaded: names, skipped: [] }, logs.join('\n'));
  assert.equal(typeof PARTS_DIR, 'string');
  assert.ok(!existsSync(join(PARTS_DIR, 'part.mjs')), 'the folder itself is not a part');
  const res = { status: 0, body: '', writeHead(s) { this.status = s; }, end(b) { this.body = b || ''; } };
  servePartList(reqOf(), res);
  assert.equal(res.status, 200);
});

const OFF_TIER_BASES = ['termtether.io', 'qa.termtether.io', 'tt.example.com', '', '   ', undefined, null, 'termtether.dev.example.com'];
const LOOKALIKE_BASES = [
  'evil.com/.termtether.dev', 'evil.com#.termtether.dev', 'evil.com?.termtether.dev', 'user@evil.com/.termtether.dev',
  'termtether.dev@evil.com', 'evil.com@termtether.dev', 'https://termtether.dev', '//termtether.dev', 'termtether.dev/',
  'evil.com\\.termtether.dev', 'evil.com\\termtether.dev', 'evil.com%2F.termtether.dev', 'evil%2Etermtether.dev', 'termtether%2Edev',
  'termtether.dev:443', 'x.termtether.dev:8443', '.termtether.dev', 'x..termtether.dev', 'termtether.dev..', '-x.termtether.dev',
  'x y.termtether.dev', 'x\ty.termtether.dev', 'termt\u0435ther.dev', 'termtether\uff0edev', 'x.termtether\u3002dev', '\u0442ermtether.dev',
  'xn--termtther-xxx.dev', 'termtether.dev.evil.com', 'xtermtether.dev', 'x-termtether.dev', 'termtether.devx', 'termtether.de',
  '\u212A.termtether.dev', 'x\u212A.termtether.dev', '\u017F.termtether.dev',
];
test('off the dev tier nothing registers, whatever prefs.json and the environment say', async () => {
  for (const [i, base] of [...OFF_TIER_BASES, ...LOOKALIKE_BASES].entries()) {
    const tag = 'gate' + i;
    const dir = partsDir({ [tag]: fullPart(tag) });
    const cfg = scratch();
    const key = `demo${tag}.view`;
    writeFileSync(join(cfg, 'prefs.json'), JSON.stringify({ settings: { [key]: true } }));
    const events = [];
    const r = await loadPrivateParts({ relayBase: base, dir, configDir: cfg, env: { [`TT_DEMO_${tag.toUpperCase()}`]: '1' }, publish: (e) => events.push(e), log: quiet });
    assert.deepEqual(r, { loaded: [], skipped: [] }, String(base));
    assert.equal(classify(`/__termtether/p/${tag}/list`), null, `${base}: the route is unknown, so the dispatcher answers 404`);
    assert.equal(call(`/__termtether/p/${tag}/list`).hit, false);
    assert.equal(settingSpec(key), null, `${base}: no setting, so Settings draws no row`);
    assert.ok(!effectiveSettings({}).some((s) => s.key === key));
    assert.ok(!partList().some((p) => p.name === tag), `${base}: no page part`);
    assert.equal(globalThis[`__partOn_${tag}`], undefined, `${base}: register never ran`);
    assert.deepEqual(events, []);
  }
});

test('on the dev tier a part adds its route, its setting and its page part, and nothing else', async () => {
  const before = routeTable().length;
  const dir = partsDir({ alpha: fullPart('alpha') });
  const r = await loadPrivateParts({ relayBase: DEV, dir, log: quiet });
  assert.deepEqual(r, { loaded: ['alpha'], skipped: [] });
  assert.equal(routeTable().length, before + 2, 'the route and the page file');
  assert.deepEqual(JSON.parse(call('/__termtether/p/alpha/list').body), { ok: true });
  const page = call('/__termtether/p/alpha/view.js');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /javascript/);
  assert.equal(page.body, 'window.__partView = 1;\n');
  const listed = partList().find((p) => p.name === 'alpha');
  assert.deepEqual(listed.pages.map((p) => p.url), ['/__termtether/p/alpha/view.js']);
  assert.match(listed.pages[0].sri, /^sha256-[A-Za-z0-9+/]{43}=$/);
  assert.deepEqual(listed.settings, [{ key: 'demoalpha.view', label: 'Demo view (experimental)', help: 'Off by default.' }]);
  assert.equal(call('/__termtether/p/alpha/other').hit, false, 'a path the part did not register is not served');
  assert.equal(classify('/__termtether/p/alpha/other'), null);
});

test('a declared setting is off by default, a product-scope boolean, not MCP-settable, and drawn from the declared list', async () => {
  const dir = partsDir({ beta: fullPart('beta') });
  const cfg = scratch();
  await loadPrivateParts({ relayBase: DEV, dir, configDir: cfg, env: {}, log: quiet });
  const key = 'demobeta.view';
  const row = effectiveSettings({}).find((s) => s.key === key);
  assert.deepEqual([row.value, row.source, row.default, row.type, row.scope, row.part], [false, 'default', false, 'boolean', 'product', 'beta']);
  assert.equal(mcpSettable(key), false, 'never MCP-settable');
  const on = globalThis.__partOn_beta;
  assert.equal(on(), false, 'off with nothing set');
  writeFileSync(join(cfg, 'prefs.json'), JSON.stringify({ settings: { [key]: true } }));
  assert.equal(on(), true, 'prefs.json turns it on');
  writeFileSync(join(cfg, 'prefs.json'), '{ not json');
  assert.equal(on(), false, 'an unreadable store is off');
  const locked = effectiveSettings({ env: { TT_DEMO_BETA: '1' } }).find((s) => s.key === key);
  assert.deepEqual([locked.value, locked.locked], [true, true], 'the operator env locks it');
});

function postSetting(body, over) {
  return new Promise((resolve) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { method: 'POST', url: '/__termtether/settings', headers: {}, ...over });
    const res = { status: 0, writeHead(s) { this.status = s; }, end(b) { resolve({ status: this.status, json: JSON.parse(String(b)) }); } };
    serveSettings(req, res);
  });
}
const stored = () => { try { return JSON.parse(readFileSync(join(CONFIG_DIR, 'prefs.json'), 'utf8')).settings || {}; } catch { return {}; } };
test('a part\'s setting is written only by the owner: a co-owner, a standard or read-only guest and the box MCP are refused', async () => {
  const dir = partsDir({ omega: fullPart('omega') });
  await loadPrivateParts({ relayBase: DEV, dir, configDir: CONFIG_DIR, env: {}, log: quiet });
  const key = 'demoomega.view';
  const on = globalThis.__partOn_omega;
  const refusals = [
    ['co-owner', { _ttRole: 'co-owner' }], ['standard', { _ttRole: 'standard' }], ['read-only', { _ttRole: 'read-only' }],
    ['no role', { _ttRole: null }], ['no role stamped', {}], ['the box MCP', { _ttRole: null, _ttMcp: true }],
  ];
  for (const [who, over] of refusals) {
    for (const body of [{ key, value: true }, { key, reset: true }]) {
      const r = await postSetting(body, over);
      assert.equal(r.status, 403, `${who} ${JSON.stringify(body)}`);
      assert.equal(r.json.ok, false);
      assert.ok(!Object.prototype.hasOwnProperty.call(stored(), key), `${who}: nothing stored`);
      assert.equal(on(), false, `${who}: still off`);
    }
  }
  const coOwnerBuiltIn = await postSetting({ key: 'files.deleteWarn', value: false }, { _ttRole: 'co-owner' });
  assert.equal(coOwnerBuiltIn.status, 200, 'a co-owner still manages the built-in settings');
  const own = await postSetting({ key, value: true }, { _ttRole: 'owner' });
  assert.equal(own.status, 200);
  assert.equal(stored()[key], true);
  assert.equal(on(), true, 'the owner turned it on');
  const coOff = await postSetting({ key, value: false }, { _ttRole: 'co-owner' });
  assert.equal(coOff.status, 403, 'nor can a co-owner turn it off');
  assert.equal(on(), true);
});

test('a part route and /parts are owner only, off READONLY_ALLOW and the MCP allowlist; the handlers refuse MCP themselves', async () => {
  const dir = partsDir({ gamma: fullPart('gamma') });
  await loadPrivateParts({ relayBase: DEV, dir, log: quiet });
  assert.equal(classify('/__termtether/parts'), 'box');
  for (const p of ['/__termtether/p/gamma/list', '/__termtether/p/gamma/view.js', '/__termtether/parts']) {
    assert.equal(isOwnerOnly(p), true, p);
    assert.equal(readOnlyAllowed(p, 'GET'), false, `${p} is not on READONLY_ALLOW`);
    assert.ok(!mcpRoutes().some((r) => r.path === p) && !mcpRouteAllowed('GET', p), `${p} is not on the MCP allowlist`);
  }
  const direct = call('/__termtether/p/gamma/list', reqOf({ _ttMcp: true }));
  assert.equal(direct.status, 403);
  assert.doesNotMatch(direct.body, /"ok":true/);
  const res = { status: 0, body: '', writeHead(s) { this.status = s; }, end(b) { this.body = b || ''; } };
  servePartList(reqOf({ _ttMcp: true }), res);
  assert.equal(res.status, 403);
  const head = { status: 0, body: 'unset', writeHead(s) { this.status = s; }, end(b) { this.body = b; } };
  servePartList(reqOf({ method: 'HEAD' }), head);
  assert.equal(head.status, 200);
  assert.equal(head.body, undefined, 'HEAD gets the headers and no body');
});

test('api.ownerEvent reaches the owner on SSE and ctrl, never a guest\'s stream or ctrl channel', async () => {
  const events = [];
  const dir = partsDir({ delta: {
    'part.mjs': 'export let api;\nexport function register(a) { api = a; }\n',
  } });
  await loadPrivateParts({ relayBase: DEV, dir, publish: (e) => events.push(e), log: quiet });
  const { api } = await import(pathToFileURL(join(dir, 'delta', 'part.mjs')).href);
  api.ownerEvent('delta', { pane: '%12', seq: 3, busy: true });
  assert.deepEqual(events, [{ pane: '%12', seq: 3, busy: true, type: 'part-event', what: 'delta' }]);
  const f = eventFrames(events[0]);
  assert.match(f.owner, /"type":"part-event"/);
  assert.equal(f.guest, null, 'a guest\'s SSE stream gets nothing');
  const feed = createCtrlEvents({ isOwner: (s) => s === 'github:owner' });
  const owner = [], guest = [];
  feed.subscribe((x) => owner.push(x), 'github:owner');
  feed.subscribe((x) => guest.push(x), 'github:carol');
  feed.subscribe((x) => guest.push(x), '');
  feed.publish(events[0]);
  assert.deepEqual(owner, [{ pane: '%12', seq: 3, busy: true, type: 'box-event', what: 'delta' }]);
  assert.deepEqual(guest, [], 'no guest ctrl channel, and no nameless one');
  assert.throws(() => api.ownerEvent('chat', { a: 1 }), /what must be delta/);
  assert.throws(() => api.ownerEvent('delta', { text: 'x'.repeat(500) }), /short scalar/);
  assert.throws(() => api.ownerEvent('delta', { nested: { a: 1 } }), /short scalar/);
  assert.equal(events.length, 1);
  assert.equal(ctrlEventFrame({ type: 'part-event', what: 'event', a: 1 }), null, 'a part never takes a kind the feed carries');
  assert.equal(ctrlEventFrame({ type: 'part-event', what: 'delta', a: { b: 1 } }), null);
});

test('a part that throws on import or in register is skipped, logged by name and message only, and adds nothing', async () => {
  const before = routeTable().length;
  const logs = [];
  const dir = partsDir({
    'boom-import': { 'part.mjs': 'throw new Error("bad import\\nsecond line");\n' },
    'boom-register': {
      'part.mjs': `export let api;
export function register(a) {
  api = a;
  a.route('list', () => {});
  a.setting('boomreg.view', { label: 'X' });
  throw new Error('bad register');
}
`,
    },
    'no-register': { 'part.mjs': 'export const x = 1;\n' },
    'no-budget': { 'part.mjs': "export function register(a) { a.pagePart('v.js'); }\n", 'v.js': '1\n' },
    'taken-key': { 'part.mjs': "export function register(a) { a.route('list', () => {}); a.setting('files.deleteWarn', { label: 'Y' }); }\n" },
    'zeta-ok': { 'part.mjs': "export function register(a) { a.route('list', (q, s) => { s.writeHead(200); s.end('ok'); }); }\n" },
  });
  const r = await loadPrivateParts({ relayBase: DEV, dir, log: (m) => logs.push(m) });
  assert.deepEqual(r, { loaded: ['zeta-ok'], skipped: ['boom-import', 'boom-register', 'no-budget', 'no-register', 'taken-key'] });
  assert.equal(routeTable().length, before + 1, 'only the good part\'s route');
  for (const p of ['/__termtether/p/boom-register/list', '/__termtether/p/taken-key/list']) assert.equal(classify(p), null, p);
  assert.equal(settingSpec('boomreg.view'), null);
  assert.equal(settingSpec('files.deleteWarn').part, undefined, 'the built-in setting is untouched');
  assert.equal(logs.length, 5);
  assert.equal(logs[0], '[termtether/parts] boom-import skipped: bad import\\x0asecond line', 'one line, the message only');
  for (const l of logs) assert.doesNotMatch(l, /\n|tt-parts-|at file:/, 'no path, no stack');
  assert.equal(call('/__termtether/p/zeta-ok/list').body, 'ok', 'the box still answers');
  const { api } = await import(pathToFileURL(join(dir, 'boom-register', 'part.mjs')).href);
  assert.throws(() => api.ownerEvent('boom-register', {}), /skipped/, 'a skipped part has no event either');
  assert.throws(() => api.route('late', () => {}), /after register/);
});

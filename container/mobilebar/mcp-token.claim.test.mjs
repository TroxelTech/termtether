import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import '../scratch-home.mjs';
import { ownerOnlyRefused, requestIsOwner, OWNER_ONLY_BODY, requestRole, READ_ONLY_BODY } from './owner-guard.mjs';
import { ownerOnlyRoutes, classify, methodAllowed, readOnlyAllowed } from './route-policy.mjs';
import { ownerTag, OWNER_TAG_RE } from './client-owner.mjs';
import { safeEqual, sameOrigin, JSON_HEADERS } from './http-util.mjs';
import { PUBLIC_PATHS } from './public-paths.mjs';
import { ROLE_READ_ONLY } from './share-role-gate.mjs';
import {
  mcpTokenOffered, mcpRefusal, mcpRoutes, mcpPushMessage, MCP_TOKEN_HEADER, MCP_TOKEN_BODY, MCP_ROUTE_BODY,
  createMcpClassLimiter, mcpOwnerOnlyExceptions,
} from './mcp-token.mjs';
import { boxSrc } from './box-src.mjs';
import { sendMcpPush, sendQuestionPush } from './push-quiet.mjs';

const T = '/__termtether';
const PROXY = readFileSync(new URL('./proxy.mjs', import.meta.url), 'utf8');
const between = (src, from, to, what) => {
  const a = src.indexOf(from); const b = src.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `could not find ${what} — update this extractor if it moved`);
  return src.slice(a, b);
};

const PRELUDE = between(PROXY, "  const publicPath = PUBLIC_PATHS.has(path);", "  if (dispatchRoutes(req, res, path) !== false) return", 'the dispatcher prelude');
assert.match(PRELUDE, /ownerOnlyRefused\(req, path, ownerSubs\(\), req\._ttRole\)/, 'the prelude must end in the owner-only guard');
assert.match(PRELUDE, /mcpRefusal\(req, MCP_TOKEN\)/, 'the prelude must run the MCP decision');
const LOOPBACK_SUBJECT = between(PROXY, 'function loopbackSubject(h)', '\n', 'loopbackSubject');
const PUSH_TOKEN = 'p'.repeat(48);
const MCP = 'a1'.repeat(32);
const OWNER = 'github:owner';
const OWNER_SET = new Set([OWNER]);
const dispatch = new Function(
  'passGate', 'PUSH_TOKEN', 'safeEqual', 'SEC_HEADERS', 'JSON_HEADERS', 'ownerTag', 'OWNER_TAG_RE', 'methodAllowed',
  'sameOrigin', 'classifyRoute', 'ownerOnlyRefused', 'ownerSubs', 'OWNER_ONLY_BODY', 'MCP_TOKEN', 'mcpTokenOffered', 'mcpRefusal',
  'PUBLIC_PATHS', 'shareListFailed',
  'callerRole', 'ROLE_READ_ONLY', 'readOnlyAllowed', 'READ_ONLY_BODY',
  `${LOOPBACK_SUBJECT}\nreturn function (req, res, path) {\n${PRELUDE}\nreturn 'ROUTE';\n};`,
);
function box({ mcpToken = MCP, sessionSub = OWNER, shareListFailed = () => false } = {}) {
  const passGate = () => (sessionSub ? { ok: true, sub: sessionSub, iat: 100 } : { ok: false, status: 403 });
  return dispatch(passGate, PUSH_TOKEN, safeEqual, {}, JSON_HEADERS, ownerTag, OWNER_TAG_RE, methodAllowed,
    sameOrigin, classify, ownerOnlyRefused, () => OWNER_SET, OWNER_ONLY_BODY, mcpToken, mcpTokenOffered, mcpRefusal,
    PUBLIC_PATHS, shareListFailed,
    (req) => requestRole(req, { owners: OWNER_SET, roleOf: () => 'standard' }), ROLE_READ_ONLY, readOnlyAllowed, READ_ONLY_BODY);
}
function send(handler, { url, method = 'GET', tls = false, headers = {}, token = MCP }) {
  const h = { ...headers };
  if (token !== null) h[MCP_TOKEN_HEADER] = token;
  const req = { url, method, headers: h, socket: { _ttTls: tls } };
  const res = { status: 0, body: '', writeHead(s) { this.status = s; }, end(b) { this.body = b || ''; } };
  const out = handler(req, res, url.split('?')[0]);
  return out === 'ROUTE' ? { reached: true, req } : { reached: false, status: res.status, body: res.body, req };
}
const OWNER_HEADERS = { 'x-termtether-sub': ownerTag(OWNER), 'x-termtether-subject': encodeURIComponent(OWNER), 'x-termtether-iat': '100' };

const EXCEPTIONS = new Set(mcpOwnerOnlyExceptions());

test('the allowlist through the real dispatcher: every listed (method, path) reaches its handler as MCP class with no grant (2026-11-16)', () => {
  const owner = new Set(ownerOnlyRoutes());
  const ownerRows = [];
  for (const r of mcpRoutes()) {
    const url = r.op ? `${r.path}?op=${r.op}&s=main` : r.path;
    const out = send(box(), { url, method: r.method });
    assert.equal(out.reached, true, `${r.method} ${url}: ${out.status} ${out.body}`);
    assert.equal(out.req._ttMcp, true);
    if (owner.has(r.path)) ownerRows.push(`${r.method} ${r.path}`);
  }
  assert.deepEqual(ownerRows.sort(), [...EXCEPTIONS].sort());
  assert.doesNotMatch(PRELUDE, /mcpGrantCandidate|admitMcpGrant/, 'no grant path in the dispatcher');
});

test('the allowlist through the real dispatcher: wrong method, other /win ops, unknown ops and unlisted routes get 403 mcp-route', () => {
  const h = box();
  const refused = [
    ['POST', `${T}/notifs`], ['GET', `${T}/send`], ['GET', `${T}/push`], ['PUT', `${T}/forwards`], ['DELETE', `${T}/snippets`],
    ['POST', `${T}/capture?t=%17`], ['POST', `${T}/status`],
    ['GET', `${T}/win?op=new`], ['POST', `${T}/win`], ['POST', `${T}/win?op=kill&t=main:1`], ['POST', `${T}/win?op=newsession&name=x`],
    ['POST', `${T}/win?op=renamews&from=a&name=b`], ['POST', `${T}/win?op=switch&s=a`], ['POST', `${T}/win?op=split&cmd=id`],
    ['POST', `${T}/win?op=frobnicate`], ['POST', `${T}/win?op=new&op=kill`],
    ['POST', `${T}/winevent`], ['POST', `${T}/approve`], ['GET', `${T}/events`], ['POST', `${T}/select`], ['GET', `${T}/role`],
    ['POST', `${T}/upload`], ['GET', '/'], ['GET', `${T}/no-such-route`],
  ];
  for (const [method, url] of refused) {
    const out = send(h, { url, method });
    assert.deepEqual([out.reached, out.status, out.body], [false, 403, MCP_ROUTE_BODY], `${method} ${url}`);
    assert.notEqual(out.req._ttMcp, true);
  }
});

test('a wrong, empty or unconfigured MCP token is 403 mcp-token — and a valid PUSH_TOKEN alongside does not rescue it', () => {
  for (const [token, conf] of [['b'.repeat(64), MCP], ['', MCP], [MCP, '']]) {
    const out = send(box({ mcpToken: conf }), { url: `${T}/windows`, token, headers: { 'x-termtether-token': PUSH_TOKEN } });
    assert.deepEqual([out.reached, out.status, out.body], [false, 403, MCP_TOKEN_BODY], `token=${token.slice(0, 4)} conf=${conf.slice(0, 4)}`);
  }
  const tool = send(box(), { url: `${T}/settings`, token: null, headers: { 'x-termtether-token': PUSH_TOKEN } });
  assert.equal(tool.reached, true, 'a PUSH_TOKEN local tool is still the owner');
  assert.notEqual(tool.req._ttMcp, true);
});

test('(a) x-termtether-sub, -subject and -iat are ignored on an MCP request: no owner tag, no subject, no iat, not the owner', () => {
  const out = send(box(), { url: `${T}/windows`, headers: OWNER_HEADERS });
  assert.equal(out.reached, true);
  assert.equal(out.req._ttOwner, undefined);
  assert.equal(out.req._ttSubject, undefined);
  assert.equal(out.req._ttIat, undefined);
  assert.equal(requestIsOwner(out.req, OWNER_SET), false, 'never the owner, even with the owner\'s relay headers');
  const bare = send(box(), { url: `${T}/windows` });
  assert.equal(bare.reached, true);
  assert.equal(bare.req.headers['x-termtether-sub'], undefined);
  assert.equal(requestIsOwner(bare.req, OWNER_SET), false, 'an MCP request with no relay headers is not a local tool');
  const relayed = send(box(), { url: `${T}/windows`, token: null, headers: { ...OWNER_HEADERS, 'x-termtether-token': PUSH_TOKEN } });
  assert.equal(relayed.req._ttOwner, ownerTag(OWNER));
  assert.equal(relayed.req._ttSubject, OWNER);
  assert.equal(requestIsOwner(relayed.req, OWNER_SET), true);
});

test('(e) the MCP token never reaches an owner-only route — owner headers, a grant header, any method — except the named exceptions', () => {
  const h = box();
  const exceptionFor = (method, p) => EXCEPTIONS.has(`${method} ${p}`);
  for (const p of ownerOnlyRoutes()) {
    for (const method of ['GET', 'POST']) {
      const out = send(h, { url: p, method, headers: { ...OWNER_HEADERS, 'x-termtether-mcp-grant': 'A'.repeat(32) } });
      if (exceptionFor(method, p)) assert.equal(out.reached, true, `${method} ${p}`);
      else assert.deepEqual([out.reached, out.status], [false, 403], `${method} ${p} reached`);
    }
  }
});

test('(e) defence in depth: the owner-only guard refuses the MCP class on its own, even for a route the allowlist might gain', () => {
  for (const p of ownerOnlyRoutes()) {
    for (const method of ['GET', 'POST']) {
      const req = { method, url: p, _ttMcp: true, headers: { ...OWNER_HEADERS, 'x-termtether-mcp-grant': 'g' }, socket: {} };
      assert.equal(ownerOnlyRefused(req, p, OWNER_SET), !EXCEPTIONS.has(`${method} ${p}`), `${method} ${p}`);
    }
  }
});

test('an MCP header on a passthrough (TLS) request does nothing: passGate decides, and it is not MCP class', () => {
  const out = send(box(), { url: `${T}/settings`, tls: true, token: 'whatever' });
  assert.equal(out.reached, true, 'the owner\'s own browser session is unaffected');
  assert.notEqual(out.req._ttMcp, true);
  assert.equal(send(box({ sessionSub: null }), { url: `${T}/windows`, tls: true }).status, 403, 'and it does not stand in for a session');
});

const SERVE_PUSH = (() => {
  const src = boxSrc([/function servePush\(/]);
  const at = src.indexOf('function servePush(');
  return src.slice(at, src.indexOf('\n}\n', at) + 2);
})();
function push({ mcp = false, token = '', body, enabled = true, allow = () => true, inView = () => false }) {
  const sent = [];
  const serve = new Function('PUSH_ENABLED', 'PUSH_TOKEN', 'safeEqual', 'JSON_HEADERS', 'readJsonBody', 'broadcastPush', 'mcpPushMessage', 'TT_HANDLE', 'mcpClassPushAllowed', 'sendMcpPush', 'sendQuestionPush',
    `${SERVE_PUSH}\nreturn servePush;`)(enabled, PUSH_TOKEN, safeEqual, JSON_HEADERS, (_r, _s, cb) => cb(body),
    (m, cb) => { sent.push(m); cb({ sent: 1 }); }, mcpPushMessage, 'box1', allow,
    (built, send, reply) => sendMcpPush(built, send, reply, (b, cb) => cb(inView(b.win))),
    (m, send, reply) => sendQuestionPush(m, send, reply, (b, cb) => cb(inView(b.win))));
  const req = { method: 'POST', headers: token ? { 'x-termtether-token': token } : {}, ...(mcp ? { _ttMcp: true } : {}) };
  const res = { status: 0, body: '', writeHead(s) { this.status = s; }, end(b) { this.body = b || ''; } };
  serve(req, res);
  return { status: res.status, sent, body: res.body };
}
const HOOKISH = { title: 'Claude needs you', body: 'allow?', win: 'main:3', key: 'enter', n: 'x', tag: 'termtether:box1:main:3', urgent: true, agent: 'claude' };

test('(c) servePush admits the MCP class without PUSH_TOKEN; with neither it is 403, as before', () => {
  assert.equal(push({ mcp: true, body: { body: 'hi' } }).status, 200);
  assert.equal(push({ body: { body: 'hi' } }).status, 403);
  assert.equal(push({ token: 'nope', body: { body: 'hi' } }).status, 403);
  assert.equal(push({ mcp: true, enabled: false, body: { body: 'hi' } }).status, 403, 'no VAPID keys: still off');
});

test('(d) an MCP push reaches broadcastPush with key stripped and the title forced', () => {
  const { sent } = push({ mcp: true, body: HOOKISH });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { title: 'Agent: claude in main:3', body: 'allow?', win: 'main:3', urgent: true, tag: 'termtether-mcp:box1:main:3' });
  assert.ok(!('key' in sent[0]), 'no key, so broadcastPush mints no Approve nonce (it needs win && key)');
});

test('an MCP push for a window the person has open is held for later, an urgent one goes, and a hook push is not held', () => {
  const mine = { ...HOOKISH, urgent: false, pane: '%3' };
  const held = push({ mcp: true, body: mine, inView: (w) => w === 'main:3' });
  assert.equal(held.status, 200);
  assert.deepEqual(held.sent, []);
  assert.deepEqual(JSON.parse(held.body), { ok: true, sent: 0, suppressed: 'visible', later: true });
  assert.equal(push({ mcp: true, body: mine, inView: (w) => w === 'main:4' }).sent[0].pane, '%3', 'another window: sent');
  assert.ok(!('pane' in push({ mcp: true, body: { ...mine, pane: '%3;x' }, inView: () => false }).sent[0]), 'only a pane id');
  assert.equal(push({ mcp: true, body: HOOKISH, inView: () => true }).sent.length, 1, 'urgent: at once');
  assert.equal(push({ token: PUSH_TOKEN, body: mine, inView: () => true }).sent.length, 1, 'the hook\'s own push keeps its rules');
  const ask = { ...HOOKISH, question: { pane: '%3', id: 'p1-2' } };
  assert.equal(push({ token: PUSH_TOKEN, body: ask, inView: () => true }).sent.length, 0);
  assert.equal(push({ token: PUSH_TOKEN, body: ask, inView: () => false }).sent[0].urgent, true);
  assert.equal(push({ mcp: true, body: ask, inView: () => true }).sent.length, 1);
});

test('(d) a PUSH_TOKEN push (the notify hook) still goes through untouched', () => {
  const { status, sent } = push({ token: PUSH_TOKEN, body: HOOKISH });
  assert.equal(status, 200);
  assert.deepEqual(sent[0], HOOKISH);
});

test('an empty or bidi-only MCP push is 400 and does not spend a rate slot or broadcast', () => {
  let spent = 0;
  const allow = () => { spent += 1; return true; };
  for (const body of ['', '   ', '\u202a\u202e\u2066\u200f']) {
    const out = push({ mcp: true, body: { body }, allow });
    assert.equal(out.status, 400, JSON.stringify(body));
    assert.equal(JSON.parse(out.body).error, 'empty');
    assert.equal(out.sent.length, 0);
  }
  assert.equal(spent, 0);
  const hook = push({ token: PUSH_TOKEN, body: { title: 'hook', body: '' }, allow });
  assert.equal(hook.status, 200);
  assert.equal(hook.sent.length, 1, 'a hook push is not the MCP empty-body rule');
  assert.equal(spent, 0);
});

test('MCP pushes share one bucket of 60 per 10 minutes, urgent included; a hook push does not', () => {
  const lim = createMcpClassLimiter();
  const allow = () => lim.push();
  for (let i = 0; i < 60; i++) {
    const out = push({ mcp: true, body: { body: `n${i}`, urgent: i % 2 === 0 }, allow });
    assert.equal(out.status, 200, String(i));
    assert.equal(out.sent.length, 1);
  }
  const blocked = push({ mcp: true, body: { body: 'more', urgent: true }, allow });
  assert.equal(blocked.status, 429);
  assert.equal(JSON.parse(blocked.body).error, 'rate');
  assert.equal(blocked.sent.length, 0);
  const stillEmpty = push({ mcp: true, body: { body: '\u202e' }, allow });
  assert.equal(stillEmpty.status, 400, 'an empty body is refused before the rate check');
  const hook = push({ token: PUSH_TOKEN, body: HOOKISH, allow });
  assert.equal(hook.status, 200);
  assert.deepEqual(hook.sent[0], HOOKISH);
});

test('broadcastPush mints no Approve nonce and sends no key for any caller (Approve is parked)', () => {
  const src = boxSrc([/function broadcastPush\(/]);
  const at = src.indexOf('function broadcastPush(');
  const push = src.slice(at, src.indexOf('\n}\n', at));
  assert.ok(at >= 0 && push.length > 0);
  assert.doesNotMatch(push, /approveNonces|\.mint\(|\bkey: |\bn: /);
});

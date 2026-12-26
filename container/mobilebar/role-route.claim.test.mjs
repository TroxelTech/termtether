import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import '../scratch-home.mjs';
import { ownerOnlyRefused, OWNER_ONLY_BODY, RELAYED_NO_CALLER, requestIsOwner, requestRole, READ_ONLY_BODY } from './owner-guard.mjs';
import { createRoleRoute } from './role-route.mjs';
import { isOwnerOnly, classify, methodAllowed, CALLER, readOnlyAllowed } from './route-policy.mjs';
import { ownerTag, OWNER_TAG_RE } from './client-owner.mjs';
import { normSub } from './authz.mjs';
import { safeEqual, sameOrigin, JSON_HEADERS } from './http-util.mjs';
import { PUBLIC_PATHS } from './public-paths.mjs';
import { ROLE_READ_ONLY } from './share-role-gate.mjs';
import { mcpTokenOffered, mcpRefusal } from './mcp-token.mjs';
import { routeFor } from './routes.mjs';

const PROXY = readFileSync(new URL('./proxy.mjs', import.meta.url), 'utf8');
const RTC = readFileSync(new URL('./rtc.mjs', import.meta.url), 'utf8');
const between = (src, from, to, what) => {
  const a = src.indexOf(from); const b = src.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `could not find ${what} — update this extractor if it moved`);
  return src.slice(a, b);
};

const PRELUDE = between(PROXY, "  const publicPath = PUBLIC_PATHS.has(path);", "  if (dispatchRoutes(req, res, path) !== false) return", 'the dispatcher prelude');
assert.match(PRELUDE, /ownerOnlyRefused\(req, path, ownerSubs\(\), req\._ttRole\)/, 'the prelude must end in the owner-only guard');
const LOOPBACK_SUBJECT = between(PROXY, 'function loopbackSubject(h)', '\n', 'loopbackSubject');
const PUSH_TOKEN = 'tok-' + 'x'.repeat(20);
const OWNER_SET = new Set([normSub('github:Owner'), 'email:alex@example.io']);
const dispatch = new Function(
  'passGate', 'PUSH_TOKEN', 'safeEqual', 'SEC_HEADERS', 'JSON_HEADERS', 'ownerTag', 'OWNER_TAG_RE', 'methodAllowed',
  'sameOrigin', 'classifyRoute', 'ownerOnlyRefused', 'ownerSubs', 'OWNER_ONLY_BODY',
  'MCP_TOKEN', 'mcpTokenOffered', 'mcpRefusal',
  'PUBLIC_PATHS', 'shareListFailed',
  'callerRole', 'ROLE_READ_ONLY', 'readOnlyAllowed', 'READ_ONLY_BODY',
  `${LOOPBACK_SUBJECT}\nreturn function (req, res, path) {\n${PRELUDE}\nreturn 'ROUTE';\n};`,
);
function box(sessionSub, shareListFailed = () => false) {
  const passGate = () => (sessionSub ? { ok: true, sub: sessionSub, iat: 100 } : { ok: false, status: 403 });
  return dispatch(passGate, PUSH_TOKEN, safeEqual, {}, JSON_HEADERS, ownerTag, OWNER_TAG_RE, methodAllowed,
    sameOrigin, classify, ownerOnlyRefused, () => OWNER_SET, OWNER_ONLY_BODY, 'm'.repeat(64), mcpTokenOffered, mcpRefusal,
    PUBLIC_PATHS, shareListFailed,
    (req) => requestRole(req, { owners: OWNER_SET, roleOf: () => 'standard' }), ROLE_READ_ONLY, readOnlyAllowed, READ_ONLY_BODY);
}
function send(handler, { path, method = 'GET', tls = false, headers = {} }) {
  const req = { url: path, method, headers: { 'sec-fetch-site': 'same-origin', ...headers }, socket: { _ttTls: tls } };
  const res = { status: 0, body: '', writeHead(s) { this.status = s; }, end(b) { this.body = b || ''; } };
  const out = handler(req, res, path);
  return out === 'ROUTE' ? { reached: true, req } : { reached: false, status: res.status, body: res.body };
}

const PREPARE = between(RTC, '  const prepare = (m) => {', '\n  };\n', 'rtc prepare()') + '\n  };\n';
function relay(sub) {
  const prepare = new Function('CTRL_LOOPBACK', 'CTRL_HOST', 'process', 'ownerTag', 'RELAYED_NO_CALLER', 'session', 'currentSub', 'currentIat', 'URL', 'role',
    `${PREPARE}\nreturn prepare;`)('http://127.0.0.1:4020', '127.0.0.1', { env: { PUSH_TOKEN } }, ownerTag, RELAYED_NO_CALLER, '', () => sub, () => 100, URL, () => 'owner');
  return (path, method = 'GET') => {
    const p = prepare({ path, headers: { 'x-termtether-sub': 'forged', 'x-termtether-subject': 'forged' } });
    assert.ok(p && p.headers, 'prepare refused the path');
    return { path, method, tls: false, headers: p.headers };
  };
}


const serve = (owners = OWNER_SET) => createRoleRoute({ ownerSubs: () => owners });
function role(r, handler = serve()) {
  assert.equal(r.reached, true, 'the role route is reachable by everyone the gate lets in');
  const res = { status: 0, headers: null, body: '', writeHead(s, h) { this.status = s; this.headers = h; }, end(b) { this.body = b || ''; } };
  handler(r.req, res);
  return { status: res.status, headers: res.headers, body: res.body ? JSON.parse(res.body) : null };
}
const P = '/__termtether/role';

test('the route is classified, and is NOT owner-only: a guest must be able to learn it is a guest', () => {
  assert.equal(classify(P), CALLER, 'the answer varies by caller');
  assert.equal(isOwnerOnly(P), false);
  assert.equal(methodAllowed(P, 'GET'), true);
});

test('passthrough: the owner is told isOwner — mixed-case GitHub login and email included', () => {
  for (const sub of ['github:Owner', 'github:owner', 'email:Alex@Example.io']) {
    const r = role(send(box(sub), { path: P, tls: true }));
    assert.deepEqual([r.status, r.body], [200, { ok: true, isOwner: true, role: 'owner', notifications: true, telemetryOff: false }], sub);
    assert.equal(r.headers['cache-control'], 'no-store', 'never cached: a shared browser must not keep one caller\'s role');
  }
});

test('passthrough: a guest, and a look-alike of the owner, are told they are not the owner', () => {
  for (const sub of ['github:carol', 'github:0wner', 'email:carol@example.io']) {
    assert.deepEqual(role(send(box(sub), { path: P, tls: true })).body, { ok: true, isOwner: false, role: 'read-only', notifications: false, telemetryOff: true }, sub);
  }
});

test('missing subject: a TLS request with no verified subject is a guest (fail closed)', () => {
  const req = { method: 'GET', headers: {}, socket: { _ttTls: true } };
  assert.deepEqual(role({ reached: true, req }).body, { ok: true, isOwner: false, role: 'read-only', notifications: false, telemetryOff: true });
  const empty = { method: 'GET', headers: {}, socket: { _ttTls: true }, _ttSubject: '' };
  assert.deepEqual(role({ reached: true, req: empty }).body, { ok: true, isOwner: false, role: 'read-only', notifications: false, telemetryOff: true });
});

test('ctrl relay (real prepare): owner -> true, guest -> false, a bridge with no verified sub -> false', () => {
  for (const sub of ['github:Owner', 'email:alex@example.io']) {
    assert.deepEqual(role(send(box(null), relay(sub)(P))).body, { ok: true, isOwner: true, role: 'owner', notifications: true, telemetryOff: false }, sub);
  }
  assert.deepEqual(role(send(box(null), relay('github:carol')(P))).body, { ok: true, isOwner: false, role: 'read-only', notifications: false, telemetryOff: true });
  const nameless = relay('')(P);
  assert.equal(nameless.headers['x-termtether-sub'], RELAYED_NO_CALLER);
  assert.deepEqual(role(send(box(null), nameless)).body, { ok: true, isOwner: false, role: 'read-only', notifications: false, telemetryOff: true });
});

test('nothing the client sends moves the answer: forged headers, a query, a subject that does not hash to the tag', () => {
  const q = send(box(null), relay('github:carol')(P));
  q.req.url = P + '?isOwner=1&sub=github:owner';
  assert.deepEqual(role(q).body, { ok: true, isOwner: false, role: 'read-only', notifications: false, telemetryOff: true });
  const r = relay('github:carol')(P);
  r.headers['x-termtether-subject'] = encodeURIComponent('github:owner');
  assert.deepEqual(role(send(box(null), r)).body, { ok: true, isOwner: false, role: 'read-only', notifications: false, telemetryOff: true });
  const g = send(box('github:carol'), { path: P, tls: true, headers: { 'x-termtether-subject': 'github:owner' } });
  assert.deepEqual(role(g).body, { ok: true, isOwner: false, role: 'read-only', notifications: false, telemetryOff: true });
});

test('the role is exactly the owner-only guard\'s decision on the same request', () => {
  const cases = [
    send(box('github:Owner'), { path: P, tls: true }), send(box('github:carol'), { path: P, tls: true }),
    send(box(null), relay('email:alex@example.io')(P)), send(box(null), relay('github:carol')(P)), send(box(null), relay('')(P)),
  ];
  for (const c of cases) {
    const refused = ownerOnlyRefused(c.req, '/__termtether/share', OWNER_SET);
    assert.equal(role(c).body.isOwner, !refused);
    assert.equal(role(c).body.isOwner, requestIsOwner(c.req, OWNER_SET));
  }
});

test('fail closed: no owners configured, or an ownerSubs that throws, is a guest', () => {
  const r = send(box('github:Owner'), { path: P, tls: true });
  assert.equal(role(r, serve(new Set())).body.isOwner, false);
  assert.equal(role(r, createRoleRoute({ ownerSubs: () => { throw new Error('boom'); } })).body.isOwner, false);
  assert.equal(role(r, createRoleRoute({ ownerSubs: () => undefined })).body.isOwner, false);
});

test('GET only: anything else is 405 and answers no role', () => {
  const r = send(box('github:Owner'), { path: P, method: 'POST', tls: true });
  r.req.method = 'POST';
  const out = role(r);
  assert.equal(out.status, 405);
  assert.equal(out.body.isOwner, undefined);
});

test('proxy.mjs serves /role from role-route.mjs with its own ownerSubs, after the owner-only guard', () => {
  assert.match(PROXY, /import \{ createRoleRoute \} from '\.\/role-route\.mjs';/);
  assert.match(PROXY, /const serveRole = createRoleRoute\(\{\s*ownerSubs,/);
  const guard = PROXY.indexOf('if (ownerOnlyRefused(req, path, ownerSubs(), req._ttRole))');
  const dispatch = PROXY.indexOf('if (dispatchRoutes(req, res, path) !== false) return;');
  assert.ok(guard > 0 && dispatch > guard, 'the table runs after the prelude, like every other route');
  assert.equal(routeFor('/__termtether/role')?.name, 'serveRole');
});

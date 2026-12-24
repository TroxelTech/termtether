import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callerIsOwner, ownerOnlyRefused, OWNER_ONLY_BODY, RELAYED_NO_CALLER, requestRole, READ_ONLY_BODY } from './owner-guard.mjs';
import { ROLE_READ_ONLY } from './share-role-gate.mjs';
import { isOwnerOnly, ownerOnlyRoutes, classify, methodAllowed, readOnlyAllowed, managerRoutes, strictOwnerOnlyRoutes, knownRoutes, readOnlyAllowRoutes } from './route-policy.mjs';
import { ownerTag, OWNER_TAG_RE } from './client-owner.mjs';
import { normSub } from './authz.mjs';
import { safeEqual, sameOrigin, JSON_HEADERS } from './http-util.mjs';
import { PUBLIC_PATHS } from './public-paths.mjs';
import { mcpTokenOffered, mcpRefusal } from './mcp-token.mjs';
import { loadPrivateParts, servePartList } from './private-parts.mjs';
import { dispatchRoutes } from './route-registry.mjs';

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
const SHARES = { 'github:carol': 'standard', 'github:cora': 'co-owner', 'github:rita': 'read-only' };
const ALLOWED = new Set(['github:allie']);
function box(sessionSub, shareListFailed = () => false, shares = SHARES) {
  const passGate = () => (sessionSub ? { ok: true, sub: sessionSub, iat: 100 } : { ok: false, status: 403 });
  const roleOf = (s) => (Object.prototype.hasOwnProperty.call(shares, s) ? shares[s] : null);
  const callerRole = (req) => requestRole(req, { owners: OWNER_SET, roleOf, allowedSubs: ALLOWED });
  return dispatch(passGate, PUSH_TOKEN, safeEqual, {}, JSON_HEADERS, ownerTag, OWNER_TAG_RE, methodAllowed,
    sameOrigin, classify, ownerOnlyRefused, () => OWNER_SET, OWNER_ONLY_BODY, 'm'.repeat(64), mcpTokenOffered, mcpRefusal,
    PUBLIC_PATHS, shareListFailed, callerRole, ROLE_READ_ONLY, readOnlyAllowed, READ_ONLY_BODY);
}
function send(handler, { path, method = 'GET', tls = false, headers = {} }) {
  const req = { url: path, method, headers: { 'sec-fetch-site': 'same-origin', ...headers }, socket: { _ttTls: tls } };
  const res = { status: 0, body: '', writeHead(s) { this.status = s; }, end(b) { this.body = b || ''; } };
  const out = handler(req, res, path);
  return out === 'ROUTE' ? { reached: true, req } : { reached: false, status: res.status, body: res.body };
}

const PREPARE = between(RTC, '  const prepare = (m) => {', '\n  };\n', 'rtc prepare()') + '\n  };\n';
function relay(sub, transport = () => 'turn', clientHeaders = {}, bridgeRole = 'owner') {
  const prepare = new Function('CTRL_LOOPBACK', 'CTRL_HOST', 'process', 'ownerTag', 'RELAYED_NO_CALLER', 'session', 'currentSub', 'currentIat', 'URL', 'transport', 'role',
    `${PREPARE}\nreturn prepare;`)('http://127.0.0.1:4020', '127.0.0.1', { env: { PUSH_TOKEN } }, ownerTag, RELAYED_NO_CALLER, '', () => sub, () => 100, URL, transport, () => bridgeRole);
  return (path, method = 'GET') => {
    const p = prepare({ path, headers: { 'x-termtether-sub': 'forged', 'x-termtether-subject': 'forged', ...clientHeaders } });
    assert.ok(p && p.headers, 'prepare refused the path');
    return { path, method, tls: false, headers: p.headers };
  };
}

const POST_OK = (p) => (methodAllowed(p, 'GET') ? 'GET' : 'POST');

test('passthrough: the owner reaches every owner-only route — INCLUDING a mixed-case GitHub login (H1)', () => {
  for (const sub of ['github:Owner', 'github:owner', 'email:Alex@Example.io']) {
    const h = box(sub);
    for (const p of ownerOnlyRoutes()) assert.equal(send(h, { path: p, method: POST_OK(p), tls: true }).reached, true, `${sub} refused on ${p}`);
  }
});

test('passthrough: a guest gets 403 owner-only on every owner-only route, and keeps the terminal\'s routes', () => {
  const h = box('github:carol');
  for (const p of ownerOnlyRoutes()) {
    const r = send(h, { path: p, method: POST_OK(p), tls: true });
    assert.deepEqual([r.reached, r.status, r.body], [false, 403, OWNER_ONLY_BODY], p);
  }
  for (const p of ['/__termtether/send', '/__termtether/windows', '/__termtether/forwards', '/__termtether/capture']) {
    assert.equal(send(h, { path: p, method: 'GET', tls: true }).reached, true, p);
  }
});

test('passthrough: a look-alike of the owner is a guest', () => {
  const h = box('github:ownerK');
  assert.equal(send(h, { path: '/__termtether/settings', tls: true }).status, 403);
});

test('subscribe 403 is owner-only only for a verified caller; nameless and a failed-closed share list are {"ok":false}', () => {
  const BARE = '{"ok":false}';
  const p = '/__termtether/subscribe';
  const guest = send(box('github:carol'), { path: p, method: 'POST', tls: true });
  assert.deepEqual([guest.reached, guest.status, guest.body], [false, 403, OWNER_ONLY_BODY], 'verified guest, no grant');
  const nameless = send(box(null), relay('')(p, 'POST'));
  assert.deepEqual([nameless.reached, nameless.status, nameless.body], [false, 403, BARE], 'ctrl bridge with no verified subject');
  const failed = send(box('github:carol', () => true), { path: p, method: 'POST', tls: true });
  assert.deepEqual([failed.reached, failed.status, failed.body], [false, 403, BARE], 'share list failed closed');
  const other = send(box('github:carol', () => true), { path: '/__termtether/settings', method: 'POST', tls: true });
  assert.deepEqual([other.reached, other.status, other.body], [false, 403, OWNER_ONLY_BODY], 'another route stays owner-only');
  assert.equal(send(box(null), relay('')('/__termtether/share')).body, READ_ONLY_BODY, 'a nameless refusal of another route is read-only');
});

test('ctrl relay (real prepare): owner — mixed case included — passes; a guest and a nameless relay are refused', () => {
  for (const sub of ['github:Owner', 'email:alex@example.io']) {
    const r = send(box(null), relay(sub)('/__termtether/share'));
    assert.equal(r.reached, true, sub);
    assert.equal(r.req._ttSubject, sub, 'the relayed subject is adopted (it hashes to the relayed tag)');
  }
  const guest = send(box(null), relay('github:carol')('/__termtether/share'));
  assert.deepEqual([guest.reached, guest.status], [false, 403]);
  const nameless = relay('');
  const req = nameless('/__termtether/share');
  assert.equal(req.headers['x-termtether-sub'], RELAYED_NO_CALLER, 'a bridge with no sub still marks the request relayed');
  assert.deepEqual([send(box(null), req).reached, send(box(null), req).status], [false, 403], 'missing caller is refused');
  assert.deepEqual([send(box(null), nameless('/__termtether/send')).status, send(box(null), nameless('/__termtether/send')).body], [403, READ_ONLY_BODY], 'a nameless relay cannot type');
  assert.equal(send(box(null), nameless('/__termtether/capture')).reached, true, 'and keeps the screen');
});

test('ctrl relay: a subject header that does not hash to the tag is ignored, so it cannot claim the owner', () => {
  const r = relay('github:carol')('/__termtether/settings');
  r.headers['x-termtether-subject'] = encodeURIComponent('github:owner');
  assert.equal(send(box(null), r).status, 403);
});

test('a token-authed local tool (no relay header) is the owner\'s account; no token is refused before the guard', () => {
  assert.equal(send(box(null), { path: '/__termtether/settings', headers: { 'x-termtether-token': PUSH_TOKEN } }).reached, true);
  assert.equal(send(box(null), { path: '/__termtether/settings' }).status, 403);
});

test('transfer transport: box-derived on the ctrl relay; a client header can only tighten it', () => {
  const tr = (transport, h) => send(box(null), relay('github:Owner', transport, h)('/__termtether/ls')).req._ttTransport;
  assert.equal(tr(() => 'direct', { 'x-tt-transport': 'turn' }), 'turn', 'box direct + client turn: the client may tighten (a late relay reads as prflx)');
  assert.equal(tr(() => 'direct', { 'X-TT-Transport': 'WS' }), 'turn', 'box direct + client ws: capped, any case');
  assert.equal(tr(() => 'direct', {}), 'direct', 'box direct + no header: direct');
  assert.equal(tr(() => 'direct', { 'x-tt-transport': 'direct' }), 'direct');
  assert.equal(tr(() => 'direct', { 'x-tt-transport': 'unlimited' }), 'direct', 'an unknown value is ignored, not a loosening');
  assert.equal(tr(() => 'turn', { 'x-tt-transport': 'direct' }), 'turn', 'box turn + client direct: capped, the client cannot loosen');
  assert.equal(tr(() => 'turn', {}), 'turn', 'omitting the header no longer means unlimited');
  assert.equal(tr(() => { throw new Error('closed'); }, { 'x-tt-transport': 'direct' }), 'turn', 'an unreadable pair is the TURN cap');
  assert.equal(tr(() => 'DIRECT ', {}), 'turn', 'only the exact value counts');
  const tls = send(box('github:Owner'), { path: '/__termtether/ls', tls: true, headers: { 'x-tt-transport': 'direct' } });
  assert.equal(tls.reached, true); assert.equal(tls.req._ttTransport, 'turn', 'a passthrough request names its own transport: never trusted');
  const local = send(box(null), { path: '/__termtether/ls', headers: { 'x-termtether-token': PUSH_TOKEN } });
  assert.equal(local.req._ttTransport, 'turn', 'a token-authed local tool with no header gets the stricter cap');
});

test('callerIsOwner: the decision table', () => {
  const owners = new Set(['github:me']);
  for (const via of [{ tls: true }, { relayed: true }]) {
    assert.equal(callerIsOwner({ ...via, subject: 'github:Me', owners }), true);
    assert.equal(callerIsOwner({ ...via, subject: 'github:guest', owners }), false);
    assert.equal(callerIsOwner({ ...via, subject: '', owners }), false);
    assert.equal(callerIsOwner({ ...via, subject: 'github:me' }), false, 'no owner set: refused');
  }
  assert.equal(callerIsOwner({}), true, 'local tool');
});

test('OWNER_ONLY is exactly the issue\'s list (plus /rewrite/models), all classified; the refusal body is fixed', () => {
  assert.deepEqual(ownerOnlyRoutes().sort(), [
    '/__termtether/autoupdate', '/__termtether/dev-usage', '/__termtether/handles', '/__termtether/revoke-all',
    '/__termtether/rewrite', '/__termtether/rewrite/models', '/__termtether/say', '/__termtether/shell-talk',
    '/__termtether/server-update',
    '/__termtether/sys-job',
    '/__termtether/settings', '/__termtether/share', '/__termtether/subscribe', '/__termtether/summary',
    '/__termtether/collab/setup',
    '/__termtether/telemetry',
    '/__termtether/feedback', '/__termtether/mute', '/__termtether/notifs', '/__termtether/quiet',
    '/__termtether/automode',
    '/__termtether/status',
    '/__termtether/mcp/audit',
    '/__termtether/collab/transcript',
    '/__termtether/collab/roster',
    '/__termtether/box-mcp',
    '/__termtether/setup-window', '/__termtether/setup-window/status',
    '/__termtether/backup',
    '/__termtether/tmux-options',
    '/__termtether/tmux.conf',
    '/__termtether/quickstart',
    '/__termtether/agent-cost',
    '/__termtether/metrics',
    '/__termtether/social',
    '/__termtether/chat',
    '/__termtether/chat-read',
    '/__termtether/parts',
  ].sort());
  for (const p of ownerOnlyRoutes()) assert.ok(classify(p), `${p} is owner-only but unclassified`);
  assert.equal(isOwnerOnly('/__termtether/share?x=1'), false, 'bare paths only — the dispatcher strips the query');
  assert.deepEqual(JSON.parse(OWNER_ONLY_BODY), { ok: false, code: 'owner-only', error: 'only the box owner can do that' });
  assert.ok(!OWNER_TAG_RE.test(RELAYED_NO_CALLER));
});

test('the owner set is the owner\'s identities (+ bootstrap stand-in); never the share list', () => {
  const fn = between(PROXY, 'function ownerIdentitySubs() {', 'const tenantTls', 'ownerIdentitySubs/ownerSubs');
  assert.match(fn, /if \(TT_OWNER\) subs\.add\(TT_OWNER\)/);
  assert.match(fn, /ghOwner\.ownerEmailSubs\(\)/);
  assert.match(fn, /if \(!subs\.size\) for \(const s of ALLOWED_SUBS\)/);
  assert.doesNotMatch(fn, /shares/, 'a guest can never be an owner');
});

test('/notifs, /mute, /quiet, /feedback — owner in (mixed case, both transports), guest 403', () => {
  const ROUTES = ['/__termtether/notifs', '/__termtether/mute', '/__termtether/quiet', '/__termtether/feedback'];
  for (const p of ROUTES) {
    assert.equal(send(box('github:Owner'), { path: p, method: POST_OK(p), tls: true }).reached, true, `owner refused on ${p}`);
    assert.equal(send(box(null), relay('github:Owner')(p, POST_OK(p))).reached, true, `relayed owner refused on ${p}`);
    const g = send(box('github:carol'), { path: p, method: POST_OK(p), tls: true });
    assert.deepEqual([g.reached, g.status, g.body], [false, 403, OWNER_ONLY_BODY], p);
    assert.equal(send(box(null), relay('github:carol')(p, POST_OK(p))).status, 403, `relayed guest on ${p}`);
  }
});

test('/chat — GET and POST, owner in on both transports, guest 403 on both (CHAT.md §7)', () => {
  const p = '/__termtether/chat';
  for (const method of ['GET', 'POST']) {
    assert.equal(send(box('github:Owner'), { path: p, method, tls: true }).reached, true, `owner refused ${method}`);
    assert.equal(send(box(null), relay('github:Owner')(p, method)).reached, true, `relayed owner refused ${method}`);
    const g = send(box('github:carol'), { path: p, method, tls: true });
    assert.deepEqual([g.reached, g.status, g.body], [false, 403, OWNER_ONLY_BODY], `guest ${method}`);
    assert.equal(send(box(null), relay('github:carol')(p, method)).status, 403, `relayed guest ${method}`);
  }
});

test('/automode — GET and POST, owner in on both transports (mixed case), guest 403', () => {
  const p = '/__termtether/automode';
  assert.equal(isOwnerOnly(p), true);
  for (const method of ['GET', 'POST']) {
    assert.equal(methodAllowed(p, method), true, `${method} is a real automode method`);
    for (const sub of ['github:Owner', 'email:Alex@Example.io']) {
      assert.equal(send(box(sub), { path: p, method, tls: true }).reached, true, `owner ${sub} refused on ${method}`);
      assert.equal(send(box(null), relay(sub)(p, method)).reached, true, `relayed owner ${sub} refused on ${method}`);
    }
    const g = send(box('github:carol'), { path: p, method, tls: true });
    assert.deepEqual([g.reached, g.status, g.body], [false, 403, OWNER_ONLY_BODY], `guest ${method}`);
    const rg = send(box(null), relay('github:carol')(p, method));
    assert.deepEqual([rg.reached, rg.status, rg.body], [false, 403, OWNER_ONLY_BODY], `relayed guest ${method}`);
    assert.equal(send(box(null), relay('')(p, method)).status, 403, `relay with no caller ${method}`);
  }
  assert.equal(send(box(null), { path: p, method: 'POST', headers: { 'x-termtether-token': PUSH_TOKEN } }).reached, true, 'the local tool (owner\'s account)');
});

test('/box-mcp: owner in on both transports (mixed case), guest and nameless relay 403, MCP token 403', () => {
  const p = '/__termtether/box-mcp';
  assert.equal(isOwnerOnly(p), true);
  for (const sub of ['github:Owner', 'email:Alex@Example.io']) {
    assert.equal(send(box(sub), { path: p, tls: true }).reached, true, `owner ${sub} refused`);
    assert.equal(send(box(null), relay(sub)(p)).reached, true, `relayed owner ${sub} refused`);
  }
  const g = send(box('github:carol'), { path: p, tls: true });
  assert.deepEqual([g.reached, g.status, g.body], [false, 403, OWNER_ONLY_BODY], 'guest');
  const rg = send(box(null), relay('github:carol')(p));
  assert.deepEqual([rg.reached, rg.status, rg.body], [false, 403, OWNER_ONLY_BODY], 'relayed guest');
  assert.equal(send(box(null), relay('')(p)).status, 403, 'relay with no caller');
  const m = send(box(null), { path: p, headers: { 'x-termtether-mcp-token': 'm'.repeat(64), 'x-termtether-sub': 'forged' } });
  assert.deepEqual([m.reached, m.status], [false, 403], 'MCP token class');
  assert.equal(send(box(null), { path: p, headers: { 'x-termtether-token': PUSH_TOKEN } }).reached, true, 'the local tool (owner\'s account)');
});

test('rtc.mjs hands the ctrl bridge the box-derived transport of THIS peer connection', () => {
  assert.match(RTC, /^import \{[^}]*\bpcTransport\b[^}]*\} from '\.\/box-link\.mjs';$/m);
  assert.match(RTC, /if \(label === 'ctrl'\) bridgeControl\(ctrlDc = dc, [^\n]*, \(\) => pcTransport\(pc\), \(\) => authedRole, boxMetrics\);/);
  assert.match(RTC, /function bridgeControl\([^\n]*, transport = \(\) => 'turn', currentRole = \(\) => 'read-only', metrics = null\) \{/);
});


const methodFor = (p) => (methodAllowed(p, 'GET') ? 'GET' : 'POST');
const relayable = (p) => !['/__termtether/push', '/__termtether/winevent', '/__termtether/question-over', '/__termtether/chat-read'].includes(p)
  && (!p.startsWith('/__termtether/collab/') || p === '/__termtether/collab/transcript' || p === '/__termtether/collab/setup');

test('read-only, deny by default: EVERY classified route except the allowlist answers 403 read-only (passthrough and relay)', () => {
  const allow = new Map(readOnlyAllowRoutes());
  for (const p of knownRoutes()) {
    if (PUBLIC_PATHS.has(p)) continue;
    for (const method of ['GET', 'POST']) {
      if (!methodAllowed(p, method)) continue;
      const methods = allow.has(p) ? allow.get(p) : undefined;
      const allowed = methods === null || (Array.isArray(methods) && methods.includes(method));
      const tries = [send(box('github:rita'), { path: p, method, tls: true })];
      if (relayable(p)) tries.push(send(box(null), relay('github:rita')(p, method)));
      for (const r of tries) {
        if (allowed && p !== '/__termtether/subscribe') assert.equal(r.reached, true, `${method} ${p} is allowlisted`);
        else if (!allowed) assert.deepEqual([r.reached, r.status, r.body], [false, 403, READ_ONLY_BODY], `${method} ${p}`);
      }
    }
  }
});

test('read-only: every input and tmux route the spec names is refused, whatever the method', () => {
  const INPUT = ['/send', '/win', '/select', '/last', '/exitcopy', '/open', '/snippets', '/restore-alarm', '/lint', '/upload',
    '/approve', '/forwards', '/prefs', '/ls', '/dl', '/zip', '/pview', '/pzip', '/pathstat', '/openfiles', '/share', '/settings', '/say', '/rewrite', '/summary']
    .map((p) => '/__termtether' + p);
  for (const p of INPUT) {
    const r = send(box('github:rita'), { path: p, method: 'POST', tls: true });
    assert.deepEqual([r.reached, r.status, r.body], [false, 403, READ_ONLY_BODY], p);
  }
  for (const p of ['/__termtether/capture', '/__termtether/windows', '/__termtether/panes', '/__termtether/role', '/__termtether/events']) {
    assert.equal(send(box('github:rita'), { path: p, tls: true }).reached, true, p);
  }
  assert.equal(send(box('github:rita'), { path: '/__termtether/urlat', method: 'POST', tls: true }).reached, true, 'urlat reads the pane');
  assert.equal(send(box('github:rita'), { path: '/__termtether/fonts/x.woff2', tls: true }).reached, true, 'fonts prefix');
});

test('read-only /subscribe: still the owner guard\'s share-cap decision (no cap: owner-only)', () => {
  const r = send(box('github:rita'), { path: '/__termtether/subscribe', method: 'POST', tls: true });
  assert.deepEqual([r.reached, r.status, r.body], [false, 403, OWNER_ONLY_BODY]);
});

test('co-owner: reaches every MANAGER route, is refused every OWNER_ONLY route (AI included); standard reaches neither', () => {
  for (const [h, req] of [[box('github:cora'), (p) => ({ path: p, method: methodFor(p), tls: true })], [box(null), (p) => relay('github:cora')(p, methodFor(p))]]) {
    for (const p of managerRoutes()) assert.equal(send(h, req(p)).reached, true, `co-owner on ${p}`);
    for (const p of strictOwnerOnlyRoutes().filter(relayable)) {
      const r = send(h, req(p));
      assert.deepEqual([r.reached, r.status, r.body], [false, 403, OWNER_ONLY_BODY], `co-owner on ${p}`);
    }
  }
  for (const p of ['/__termtether/say', '/__termtether/shell-talk', '/__termtether/rewrite', '/__termtether/summary', '/__termtether/revoke-all', '/__termtether/box-mcp', '/__termtether/automode']) {
    assert.ok(strictOwnerOnlyRoutes().includes(p), `${p} is owner-only`);
  }
  const std = box('github:carol');
  for (const p of [...managerRoutes(), ...strictOwnerOnlyRoutes()]) assert.equal(send(std, { path: p, method: methodFor(p), tls: true }).reached, false, `standard on ${p}`);
});

test('owner is resolved first: a stale share entry for an owner identity never demotes the owner', () => {
  const h = box('github:Owner', () => false, { ...SHARES, 'github:owner': 'read-only' });
  for (const p of ownerOnlyRoutes()) assert.equal(send(h, { path: p, method: methodFor(p), tls: true }).reached, true, p);
  assert.equal(send(h, { path: '/__termtether/send', method: 'POST', tls: true }).reached, true);
});

test('"no share entry" is standard ONLY for a TT_ALLOWED_SUBS guest; a share caller whose entry is gone is read-only', () => {
  assert.equal(send(box('github:allie'), { path: '/__termtether/send', method: 'POST', tls: true }).reached, true, 'TT_ALLOWED_SUBS guest: standard');
  const gone = send(box('github:zed'), { path: '/__termtether/send', method: 'POST', tls: true });
  assert.deepEqual([gone.status, gone.body], [403, READ_ONLY_BODY], 'verified, no entry, not in TT_ALLOWED_SUBS: read-only');
  const unknown = send(box('github:carol', () => false, { 'github:carol': 'superuser' }), { path: '/__termtether/send', method: 'POST', tls: true });
  assert.deepEqual([unknown.status, unknown.body], [403, READ_ONLY_BODY], 'an unknown role is read-only');
});

test('relay: the stamped role is a ceiling — a read-only channel stays read-only even if the share was upgraded, and a forged-up header is ignored', () => {
  const down = send(box(null), relay('github:carol', () => 'turn', {}, 'read-only')('/__termtether/send', 'POST'));
  assert.deepEqual([down.status, down.body], [403, READ_ONLY_BODY], 'least of (stamped read-only, resolved standard)');
  const up = send(box(null), relay('github:rita', () => 'turn', {}, 'owner')('/__termtether/send', 'POST'));
  assert.deepEqual([up.status, up.body], [403, READ_ONLY_BODY], 'least of (stamped owner, resolved read-only)');
  const bad = send(box(null), relay('github:carol', () => 'turn', {}, 'admin')('/__termtether/send', 'POST'));
  assert.deepEqual([bad.status, bad.body], [403, READ_ONLY_BODY], 'an unparseable stamped role is read-only');
  const r = relay('github:carol', () => 'turn', { 'x-termtether-role': 'owner' }, 'standard')('/__termtether/send', 'POST');
  assert.equal(r.headers['x-termtether-role'], 'standard', 'prepare never forwards the browser\'s own role header');
});

test('passthrough: a browser-sent x-termtether-role is ignored (only the verified subject decides)', () => {
  const r = send(box('github:rita'), { path: '/__termtether/send', method: 'POST', tls: true, headers: { 'x-termtether-role': 'owner' } });
  assert.deepEqual([r.status, r.body], [403, READ_ONLY_BODY]);
});

test('a token-authed local tool is the owner for roles too; the MCP token is not a role caller', () => {
  assert.equal(send(box(null), { path: '/__termtether/send', method: 'POST', headers: { 'x-termtether-token': PUSH_TOKEN } }).reached, true);
  assert.equal(requestRole({ _ttMcp: true, headers: {} }, { owners: OWNER_SET }), null);
});

const partDirs = [];
after(() => { for (const d of partDirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
async function loadPart(name) {
  const dir = mkdtempSync(join(tmpdir(), 'tt-og-parts-'));
  partDirs.push(dir);
  mkdirSync(join(dir, name));
  writeFileSync(join(dir, name, 'part.mjs'), "export function register(a) {\n  a.route('list', (req, res) => { res.writeHead(200); res.end('{\"ok\":true}'); });\n  a.pagePart('view.js');\n}\n");
  writeFileSync(join(dir, name, 'view.js'), 'window.__ogPart = 1;\n');
  writeFileSync(join(dir, name, 'budget.json'), JSON.stringify({ 'view.js': { raw: 100, gzip: 100, brotli: 100 } }));
  const r = await loadPrivateParts({ relayBase: 'termtether.dev', dir, log: () => {} });
  assert.deepEqual(r.loaded, [name]);
}
function partRequest(sub, path, headers = {}) {
  const r = send(box(sub), { path, tls: !!sub, headers });
  if (!r.reached) return r;
  const res = { status: 0, body: '', writeHead(s) { this.status = s; }, end(b) { this.body = b == null ? '' : String(b); } };
  if (dispatchRoutes(r.req, res, path) === false && path === '/__termtether/parts') servePartList(r.req, res);
  return { reached: true, status: res.status, body: res.body };
}

test('optional parts: a part route and /parts reach the owner and the owner\'s local tool; every guest role and the MCP are refused', async () => {
  await loadPart('ogpart');
  const MCP = { 'x-termtether-mcp-token': 'm'.repeat(64), 'x-termtether-sub': 'forged' };
  for (const p of ['/__termtether/p/ogpart/list', '/__termtether/p/ogpart/view.js', '/__termtether/parts']) {
    const own = partRequest('github:Owner', p);
    assert.deepEqual([own.reached, own.status], [true, 200], `owner ${p}`);
    assert.equal(partRequest(null, p, { 'x-termtether-token': PUSH_TOKEN }).reached, true, `the owner's local tool ${p}`);
    for (const guest of ['github:cora', 'github:carol']) {
      const g = partRequest(guest, p);
      assert.deepEqual([g.reached, g.status, g.body], [false, 403, OWNER_ONLY_BODY], `${guest} ${p}`);
    }
    const ro = partRequest('github:rita', p);
    assert.deepEqual([ro.reached, ro.status, ro.body], [false, 403, READ_ONLY_BODY], `read-only ${p}`);
    const m = partRequest(null, p, MCP);
    assert.deepEqual([m.reached, m.status], [false, 403], `MCP ${p}`);
  }
  assert.deepEqual(JSON.parse(partRequest('github:Owner', '/__termtether/p/ogpart/list').body), { ok: true });
});

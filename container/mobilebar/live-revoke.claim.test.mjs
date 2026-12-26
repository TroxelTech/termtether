import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeFetchError } from './fetch-cause.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evalSub, authzStale, entitlementActive, mergeUnsignedAuthz, MAX_AUTHZ_AGE_MS } from './authz.mjs';
import { serialGate } from './serial-gate.mjs';
import { createLiveSessions, wsCloseFrame, revokedCtrlFrame, REVOKED_WS_CODE, REVOKED_WS_REASON } from './live-revoke.mjs';
import { createFwdJars, revokedJar } from './fwd-jar.mjs';
import { ownerTag } from './client-owner.mjs';

const read = (n) => readFileSync(fileURLToPath(new URL('./' + n, import.meta.url)), 'utf8');
const PROXY = read('proxy.mjs');
const AUTH = read('session-auth.mjs');
const RTC = read('rtc.mjs');

const snap = (over = {}) => ({
  subs: new Set(['github:alice', 'github:bob']), active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set(), ...over,
});


test('claim: a deny closes terminals that are already open — a live session is closed once a sign-out-all cutoff lands after it opened; a newer one survives', () => {
  const live = createLiveSessions();
  const closed = [];
  live.track({ kind: 'rtc', sub: 'github:alice', iat: 100, close: (why) => closed.push(['old', why]) });
  live.track({ kind: 'rtc', sub: 'github:alice', iat: 300, close: (why) => closed.push(['new', why]) });
  assert.equal(live.recheck(snap()), 0, 'nothing is denied before the revoke');
  assert.equal(live.recheck(snap({ revokeBefore: 200 })), 1);
  assert.deepEqual(closed, [['old', 'revoked-before']]);
  assert.equal(live.size(), 1, 'the unrevoked session stays tracked');
  assert.equal(live.recheck(snap({ revokeBefore: 200 })), 0, 'and a revoked one is closed exactly once');
});

test('per-sub revoke closes only that user; suspension and superseded close everyone', () => {
  const live = createLiveSessions();
  const closed = [];
  const add = (sub) => live.track({ sub, iat: 100, close: (why) => closed.push([sub, why]) });
  add('github:alice'); add('github:bob');
  live.recheck(snap({ revokeSubs: new Set(['github:bob']) }));
  assert.deepEqual(closed, [['github:bob', 'revoked-sub']]);
  live.recheck(snap({ active: false }));
  assert.deepEqual(closed.at(-1), ['github:alice', 'suspended']);

  const live2 = createLiveSessions();
  const c2 = [];
  live2.track({ sub: 'github:alice', iat: 100, close: (why) => c2.push(why) });
  live2.recheck(snap({ superseded: true }));
  assert.deepEqual(c2, ['superseded']);
});

test('recheck uses the same decision a new connection gets (evalSub), fail closed on no snapshot', () => {
  const live = createLiveSessions();
  const c = [];
  live.track({ sub: 'github:alice', iat: 0, close: (why) => c.push(why) });
  assert.equal(live.recheck(snap()), 0, 'no cutoff: an iat-less session is fine, as at connect time');
  live.recheck(snap({ revokeBefore: 1 }));
  assert.deepEqual(c, ['revoked-before'], 'a session that cannot prove it is newer dies while a revoke is active');
  const live2 = createLiveSessions();
  const c2 = [];
  live2.track({ sub: 'github:alice', iat: 100, close: (why) => c2.push(why) });
  live2.recheck(null);
  assert.deepEqual(c2, ['suspended']);
});

test('untrack removes a connection that ended on its own; a throwing close cannot wedge the sweep', () => {
  const live = createLiveSessions();
  const untrack = live.track({ sub: 'github:alice', iat: 1, close: () => { throw new Error('boom'); } });
  const later = [];
  live.track({ sub: 'github:alice', iat: 1, close: () => later.push(1) });
  assert.equal(live.recheck(snap({ revokeBefore: 5 })), 2);
  assert.deepEqual(later, [1]);
  assert.equal(live.size(), 0);
  untrack();
  const u2 = live.track({ sub: 'github:alice', iat: 1, close: () => assert.fail('untracked must not be closed') });
  u2();
  assert.equal(live.recheck(snap({ revokeBefore: 5 })), 0);
});

test('the log hook names the kind and the verdict, never the subject', () => {
  const lines = [];
  const live = createLiveSessions({ log: (...a) => lines.push(a) });
  live.track({ kind: 'ws', sub: 'email:alice@example.com', iat: 1, close: () => {} });
  live.recheck({ ...snap({ revokeBefore: 5 }), subs: new Set(['email:alice@example.com']) });
  assert.deepEqual(lines, [['ws', 'revoked-before']]);
});

test('wire formats: a valid unmasked WS close frame with the revoked code; an id-less ctrl frame', () => {
  const f = wsCloseFrame();
  assert.equal(f[0], 0x88, 'FIN + opcode close');
  assert.equal(f[1], 2 + Buffer.byteLength(REVOKED_WS_REASON), 'unmasked, payload length');
  assert.equal(f.readUInt16BE(2), REVOKED_WS_CODE);
  assert.equal(REVOKED_WS_CODE, 4403);
  assert.equal(f.subarray(4).toString(), REVOKED_WS_REASON);
  assert.ok(wsCloseFrame(4403, 'x'.repeat(500)).length <= 127, 'control frames stay within 125 payload bytes');
  const m = JSON.parse(revokedCtrlFrame('revoked-before'));
  assert.deepEqual(m, { type: 'revoked', reason: 'revoked-before' });
  assert.equal(m.id, undefined, 'must never look like a reply to a control request');
});


function fnText(sig, src = AUTH) {
  const at = src.indexOf(sig);
  assert.ok(at >= 0, `could not find \`${sig}\``);
  const open = src.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  assert.fail(`unbalanced braces extracting \`${sig}\``);
}
function stmt(re, what, src = AUTH) {
  const m = src.match(re);
  assert.ok(m, `could not find ${what}`);
  return m[0];
}

function load() {
  const hooks = { payload: { active: true }, session: null, down: false, shares: new Set() };
  const clock = { now: Date.now() };
  const fetchStub = async () => { if (hooks.down) throw new Error('ECONNREFUSED'); return { ok: true, json: async () => hooks.payload }; };
  const quiet = { log() {}, warn() {}, error() {} };
  const src =
    "const TT_HANDLE = 'h', TT_CRED = 'c', AUTHZ_URL = 'https://auth.test/__authz';\n" +
    "const TT_OWNER = 'github:alice', ALLOWED_SUBS = new Set(), EMPTY_SET = new Set();\n" +
    "const ghOwner = { ownerEmailSubs: () => new Set(), noteMiss: () => false };   // no GitHub link in these harnesses\n" +
    'const shares = { subs: () => hooks.shares };\n' +
    fnText('function ownerIdentitySubs()', PROXY) + '\n' +
    "const OIDC_ON = false, RELAY_BASE = 'relay.test';\n" +
    'const PINSET_ON = false, BOOTSTRAP_PIN_ON = false; let acceptedPinset = null;\n' +
    "const FWD_BASE = '', FWD_PIN_ON = false, FWD_PINSET_ON = false; let acceptedFwdPinset = null; const adoptFwdPinset = () => ({ ok: false, reason: 'stale-seq' });\n" +
    'const adoptPinset = () => ({ ok: false }); const pinSet = { describeRejection: () => "" };\n' +
    'const verifySession = () => hooks.session; const verifyAccessToken = () => null;\n' +
    'const persistAuthz = () => {};\n' +
    'const AUTHZ_TRUST = { required: false }; let authzRefusal = \'\';\n' +
    'const authzGate = serialGate(); let authzClockAheadMs = 0;\n' +
    'const onAuthzOidc = () => {};\n' +
    'const Date = { now: () => clock.now };\n' +
    stmt(/let dynAuthz = \{[^\n]*\};/, 'the dynAuthz initializer') + '\n' +
    fnText('async function refreshAuthz()') + '\n' +
    fnText('function authzSnapshot()') + '\n' +
    fnText('function passGate(req)') + '\n' +
    stmt(/const liveSessions = createLiveSessions\(\{[\s\S]*?\n\}\);/, 'the liveSessions registry', PROXY) + '\n' +
    stmt(/const fwdJars = createFwdJars\(\);/, 'the forwarding cookie jars', PROXY) + '\n' +
    stmt(/const turnRevoke = \{ fn: null \};/, 'the TURN revoke holder', PROXY) + '\n' +
    fnText('function recheckLive()', PROXY) + '\n' +
    'return { refreshAuthz, passGate, recheckLive, liveSessions, fwdJars, turnRevoke };';
  const scope = new Function(
    'fetch', 'console', 'evalSub', 'hooks', 'clock', 'authzStale', 'entitlementActive', 'mergeUnsignedAuthz', 'MAX_AUTHZ_AGE_MS', 'createLiveSessions', 'createFwdJars', 'revokedJar', 'ownerTag', 'serialGate', 'describeFetchError', src,
  )(fetchStub, quiet, evalSub, hooks, clock, authzStale, entitlementActive, mergeUnsignedAuthz, MAX_AUTHZ_AGE_MS, createLiveSessions, createFwdJars, revokedJar, ownerTag, serialGate, describeFetchError);
  return { ...scope, hooks, clock };
}

function connect(box, iat, sub = 'github:alice') {
  box.hooks.session = { sub, iat };
  const g = box.passGate({ headers: {} });
  assert.equal(g.ok, true);
  assert.equal(g.iat, iat, 'passGate hands back the iat it verified, so the socket can be re-checked');
  const conn = { closed: null };
  box.liveSessions.track({ kind: 'ws', sub: g.sub, iat: g.iat, close: (why) => { conn.closed = why; } });
  return conn;
}

test('proxy: a shared guest gets in, and un-sharing closes the guest\'s OPEN session only', async () => {
  const box = load();
  await box.refreshAuthz();
  box.hooks.session = { sub: 'github:carol', iat: 1000 };
  assert.equal(box.passGate({ headers: {} }).ok, false, 'not shared yet: refused');
  box.hooks.shares = new Set(['github:carol']);
  const guest = connect(box, 1000, 'github:carol');
  const owner = connect(box, 1000);
  assert.equal(box.recheckLive(), 0);
  box.hooks.shares = new Set();
  assert.equal(box.recheckLive(), 1);
  assert.equal(guest.closed, 'not-allowed');
  assert.equal(owner.closed, null, 'the owner is never a share, so un-sharing cannot cut the owner');
});

test('proxy: infra\'s per-sub revoke never refuses the OWNER, and still cuts a guest live', async () => {
  const box = load();
  await box.refreshAuthz();
  box.hooks.shares = new Set(['github:carol']);
  const guest = connect(box, 1000, 'github:carol');
  const owner = connect(box, 1000);
  box.hooks.payload = { active: true, revokeSubs: ['github:carol', 'GitHub:Alice'] };
  await box.refreshAuthz();
  assert.equal(box.recheckLive(), 1);
  assert.equal(guest.closed, 'revoked-sub', 'a revoked guest is cut, open session included');
  assert.equal(owner.closed, null, 'the owner stays in despite being in revokeSubs');
  box.hooks.session = { sub: 'github:alice', iat: 1000 };
  assert.equal(box.passGate({ headers: {} }).ok, true, 'and a new owner connection is admitted');
  box.hooks.session = { sub: 'github:carol', iat: 1000 };
  assert.equal(box.passGate({ headers: {} }).ok, false);
  box.hooks.payload = { active: true, revokeSubs: ['github:alice'], revokeBefore: 2000 };
  await box.refreshAuthz();
  box.recheckLive();
  assert.equal(owner.closed, 'revoked-before');
});

test('proxy: the sign-out-all cutoff arriving on a refresh drops the open session and spares a newer one', async () => {
  const box = load();
  await box.refreshAuthz();
  const before = connect(box, 1000);
  const after = connect(box, 3000);
  assert.equal(box.recheckLive(), 0);
  box.hooks.payload = { active: true, revokeBefore: 2000 };
  await box.refreshAuthz();
  assert.equal(box.recheckLive(), 1);
  assert.equal(before.closed, 'revoked-before');
  assert.equal(after.closed, null, 'a session minted after the cutoff is not a revoked one');
});

test('proxy: the sign-out-all cutoff arriving on a refresh also drops the forwarded-app cookie jars it covers', async () => {
  const box = load();
  await box.refreshAuthz();
  const tag = ownerTag('github:alice');
  box.fwdJars.jar(`cockpit|${tag}|fp`, { owner: tag, iat: 1000 }).store('cockpit=old');
  box.fwdJars.jar(`grafana|${tag}|fp`, { owner: tag, iat: 3000 }).store('grafana_session=new');
  box.fwdJars.jar(`other|${ownerTag('github:mallory')}|fp`, { owner: ownerTag('github:mallory'), iat: 3000 }).store('s=1');
  box.recheckLive();
  assert.equal(box.fwdJars.size(), 2, 'a caller this box never allowed has no jar to keep');
  assert.equal(box.fwdJars.has(`cockpit|${tag}|fp`), true);
  box.hooks.payload = { active: true, revokeBefore: 2000 };
  await box.refreshAuthz();
  box.recheckLive();
  assert.equal(box.fwdJars.has(`cockpit|${tag}|fp`), false, 'the session from before the cutoff loses its app login');
  assert.equal(box.fwdJars.has(`grafana|${tag}|fp`), true, 'one minted after it keeps its own');
  assert.equal(box.fwdJars.jar(`cockpit|${tag}|fp`, { owner: tag, iat: 4000 }).header('/'), '');
});

test('proxy: suspension and superseded arriving on a refresh drop every live session', async () => {
  for (const payload of [{ active: false }, { active: true, superseded: true }]) {
    const box = load();
    await box.refreshAuthz();
    const c = connect(box, 5000);
    box.hooks.payload = payload;
    await box.refreshAuthz();
    box.recheckLive();
    assert.ok(c.closed, `closed on ${JSON.stringify(payload)}`);
  }
});

test('proxy: a FAILED refresh re-checks but closes nothing until the 72h bound is actually crossed', async () => {
  const box = load();
  await box.refreshAuthz();
  const c = connect(box, 1000);
  box.hooks.down = true;
  for (const step of [60_000, 3_600_000, MAX_AUTHZ_AGE_MS - 3_600_000 - 60_000 - 1]) {
    box.clock.now += step;
    await box.refreshAuthz();
    assert.equal(box.recheckLive(), 0, `nothing closed after another ${step}ms of outage`);
  }
  assert.equal(c.closed, null, 'the owner is still connected right up to the bound');
  box.clock.now += 2;
  await box.refreshAuthz();
  assert.equal(box.recheckLive(), 1);
  assert.equal(c.closed, 'suspended');
  box.hooks.down = false;
  await box.refreshAuthz();
  const again = connect(box, 1000);
  assert.equal(box.recheckLive(), 0);
  assert.equal(again.closed, null);
});


test('proxy: recheckLive runs after the startup refresh and after every 60s refresh', () => {
  assert.match(PROXY, /refreshAuthz\(\)\.then\(\(\) => \{\s*noteAuthzStaleness\(\);\s*recheckLive\(\);/,
    'the startup refresh must re-check live connections');
  assert.match(PROXY, /setInterval\(\(\) => \{ refreshAuthz\(\)\.then\(\(\) => \{ noteAuthzStaleness\(\); recheckLive\(\); \}\); \}, 60_000\)/,
    'the 60s poll must re-check live connections');
});

test('proxy: sign-out-all answers the pressing tab FIRST, then cuts off every live terminal including it', () => {
  const body = fnText('function serveRevokeAll(req, res)');
  const ok = body.indexOf('j(200, { ok: true })');
  const cut = body.indexOf('setTimeout(recheckLive, REVOKE_SELF_GRACE_MS)');
  assert.ok(ok > 0 && cut > ok, 'the 200 must be written before the re-check closes the peer it rides');
  assert.ok(body.indexOf('await refreshAuthz()') < ok, 'the new cutoff is pulled before answering');
});

test('proxy: the terminal WebSocket is tracked under the passGate identity and closed with the revoked code', () => {
  const up = PROXY.slice(PROXY.indexOf("server.on('upgrade'"));
  assert.match(up, /let gSub, gIat, gRole;/);
  assert.match(up, /gSub = g\.sub; gIat = g\.iat;/);
  assert.match(up, /liveSessions\.track\(\{\s*kind: 'ws', sub: gSub, iat: gIat, role: gRole,/);
  assert.match(up, /socket\.end\(why === ROLE_CHANGED \? wsCloseFrame\(REVOKED_WS_CODE, ROLE_CHANGED\) : wsCloseFrame\(\)\)/);
  assert.match(up, /socket\.on\('close', untrack\)/, 'a socket that ends on its own leaves the registry');
});

test('proxy: all three WebRTC offer paths hand rtc the registry, with the iat it will be held to', () => {
  const client = read('signal-client.mjs');
  const signalOffers = client.match(/rtc\.handleOffer\(/g) || [];
  const httpOffers = PROXY.match(/rtc\.handleOffer\(/g) || [];
  assert.equal(signalOffers.length, 2, 'signal OIDC and signal legacy');
  assert.equal(httpOffers.length, 1, 'HTTP /rtc/offer, the one handleOffer still in the root');
  assert.equal((client.match(/live: liveSessions/g) || []).length, 2, 'signal OIDC and signal legacy');
  assert.equal((PROXY.match(/live: liveSessions/g) || []).length, 1, 'HTTP /rtc/offer');
  assert.match(client, /\{ session: m\.session, sub: sess\.sub, iat: sess\.iat, nonce: m\.nonce, live: liveSessions \}/);
  assert.match(PROXY, /opts\.sub = sess\.sub; opts\.iat = sess\.iat;/);
  assert.match(client, /return \{ sub, iat: s\.iat \};/);
  assert.match(PROXY, /\? \{ sub: s\.sub, iat: s\.iat \} : ctrlRefusal\(s\);/, 'a refusal carries no sub');
  assert.equal([...PROXY.matchAll(/\bstartSignalClient\(/g)].length, 1);
});

test('rtc: an authorized peer is tracked; on revoke it is told why on ctrl and then closed', () => {
  const offer = RTC.slice(RTC.indexOf('export async function handleOffer('), RTC.indexOf('function termArgsFromDc('));
  assert.match(offer, /opts\.live\.track\(\{ kind: 'rtc', sub, iat, role, close: revokePeer \}\)/);
  assert.match(offer, /if \(!gate\) trackLive\(authedSub, opts\.iat, authedRole\);/, 'legacy peers are live from the offer');
  assert.match(offer, /trackLive\(authedSub, who && who\.iat, authedRole\);/, 'OIDC peers are live from ctrl-auth');
  const revoke = offer.slice(offer.indexOf('const revokePeer'), offer.indexOf('const trackLive'));
  assert.ok(revoke.indexOf('revokedCtrlFrame(why)') >= 0 && revoke.indexOf('revokedCtrlFrame(why)') < revoke.indexOf('closePc'),
    'the revoked frame goes out before the peer closes');
  assert.match(revoke, /\n\s*setTimeout\(closePc, signOut \? REVOKE_FLUSH_MS : 0\);\n/, 'every revoked peer closes, leased or not');
  assert.match(offer, /const closePc = \(\) => \{[^\n]*untrackLive\(\);/, 'a peer that closes for any reason leaves the registry');
  const ctrl = RTC.slice(RTC.indexOf('function bridgeControl('));
  assert.match(ctrl, /const who = gate\.authorize\(a\.token\);\s*if \(!who \|\| !who\.sub\)/);
  assert.match(ctrl, /gate\.onAuthed\(who\)/);
});

test('proxy: un-sharing also sweeps TURN with the evalSub decision (the guest denied, the owner not)', async () => {
  const box = load();
  await box.refreshAuthz();
  const seen = [];
  box.turnRevoke.fn = async (denied) => { seen.push(denied); return { revoked: 0, failed: 0 }; };
  box.hooks.shares = new Set(['email:guest@x.io']);
  box.recheckLive();
  assert.equal(seen.length, 1);
  assert.equal(seen[0]('email:guest@x.io', 0), false, 'still shared: not denied');
  box.hooks.shares = new Set();
  box.recheckLive();
  assert.equal(seen[1]('email:guest@x.io', 0), true, 'un-shared: denied, so revoked');
  assert.equal(seen[1]('github:alice', 0), false, 'the owner is never swept by an un-share');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeFetchError } from './fetch-cause.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evalSub, authzStale, entitlementActive, mergeUnsignedAuthz, MAX_AUTHZ_AGE_MS } from './authz.mjs';
import { serialGate } from './serial-gate.mjs';
import * as authzLive from './authz-live.mjs';

const SRC = readFileSync(fileURLToPath(new URL('./session-auth.mjs', import.meta.url)), 'utf8');
const HOUR = 3_600_000;

function fnText(sig) {
  const at = SRC.indexOf(sig);
  assert.ok(at >= 0, `could not find \`${sig}\` in proxy.mjs — update this extractor if it was renamed`);
  const open = SRC.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}' && --depth === 0) return SRC.slice(at, i + 1);
  }
  assert.fail(`unbalanced braces extracting \`${sig}\``);
}

function dynAuthzInit() {
  const m = SRC.match(/let dynAuthz = \{[^\n]*\};/);
  assert.ok(m, 'could not find the `let dynAuthz = {...};` initializer in proxy.mjs');
  return m[0];
}

function load(cfg = {}) {
  const logs = { log: [], warn: [], error: [] };
  const consoleStub = {
    log: (...a) => logs.log.push(a.join(' ')),
    warn: (...a) => logs.warn.push(a.join(' ')),
    error: (...a) => logs.error.push(a.join(' ')),
  };
  const clock = { now: 1_000_000_000_000 };
  const DateStub = { now: () => clock.now };
  const hooks = {
    payload: { active: true },
    fetchFails: false,
    session: null,
    pinsetVerdict: { ok: false, reason: 'stale-seq' },
    adopted: [],
    fwdVerdict: { ok: false, reason: 'stale-seq' },
    fwdAdopted: [],
    urls: [],
  };
  const fetchStub = async (url) => {
    hooks.urls.push(String(url));
    if (hooks.fetchFails) throw (hooks.fetchError || new Error('network down'));
    return { ok: true, json: async () => hooks.payload };
  };
  const handle = cfg.handle ?? 'testhandle';
  const cred = cfg.cred ?? 'cred';
  const authzUrl = cfg.authzUrl ?? 'https://auth.test/__authz';
  const src =
    `const TT_HANDLE = ${JSON.stringify(handle)}, TT_CRED = ${JSON.stringify(cred)}, AUTHZ_URL = ${JSON.stringify(authzUrl)};\n` +
    "const TT_OWNER = 'github:alice', ALLOWED_SUBS = new Set(), EMPTY_SET = new Set();\n" +
    "const ghOwner = { ownerEmailSubs: () => new Set(), noteMiss: () => false };   // no GitHub link in these harnesses\n" +
    "const shares = { subs: () => new Set() };   // no shares in these harnesses\n" +
    "function ownerIdentitySubs() { return new Set(TT_OWNER ? [TT_OWNER] : []); }   // owner exemption\n" +
    "const OIDC_ON = false, RELAY_BASE = 'relay.test';\n" +
    'const PINSET_ON = true, BOOTSTRAP_PIN_ON = true;\n' +
    'let acceptedPinset = null;\n' +
    'const adoptPinset = (a) => { hooks.adopted.push(a); const v = hooks.pinsetVerdict; if (v.ok) acceptedPinset = v.pinset; return v; };\n' +
    "const FWD_BASE = 'fwd.test', FWD_PIN_ON = true, FWD_PINSET_ON = true; let acceptedFwdPinset = null;\n" +
    'const adoptFwdPinset = (a) => { hooks.fwdAdopted.push(a); const v = hooks.fwdVerdict; if (v.ok) acceptedFwdPinset = v.pinset; return v; };\n' +
    "const pinSet = { describeRejection: (res, tier, tag) => `REJECTED ${tag ? tag + ' ' : ''}${res.reason}` };\n" +
    'const verifySession = (req) => hooks.session;\n' +
    'const verifyAccessToken = () => null;\n' +
    'let authzWasStale = false;\n' +
    'const persistAuthz = () => {};\n' +
    'const AUTHZ_TRUST = { required: false }; let authzRefusal = \'\'; let fwdPinsetNoKeyLogged = false;\n' +
    'const authzGate = serialGate(); let authzClockAheadMs = 0;\n' +
    'const onAuthzOidc = () => {};\n' +
    dynAuthzInit() + '\n' +
    fnText('async function refreshAuthz()') + '\n' +
    fnText('function authzSnapshot()') + '\n' +
    fnText('function passGate(req)') + '\n' +
    fnText('function noteAuthzStaleness(') + '\n' +
    'return { refreshAuthz, authzSnapshot, passGate, noteAuthzStaleness, dyn: () => dynAuthz };';
  const scope = new Function(
    'fetch', 'console', 'evalSub', 'hooks', 'Date', 'authzStale', 'entitlementActive', 'mergeUnsignedAuthz', 'MAX_AUTHZ_AGE_MS', 'serialGate', 'authzLive', 'describeFetchError', src,
  )(fetchStub, consoleStub, evalSub, hooks, DateStub, authzStale, entitlementActive, mergeUnsignedAuthz, MAX_AUTHZ_AGE_MS, serialGate, authzLive, describeFetchError);
  return { ...scope, hooks, logs, clock };
}


test('claim: past 72h without a refresh the box denies everyone — MAX_AUTHZ_AGE_MS is a NAMED constant and is exactly 72h — the decided bound, not an accident', () => {
  assert.equal(MAX_AUTHZ_AGE_MS, 72 * 60 * 60 * 1000);
  assert.equal(MAX_AUTHZ_AGE_MS, 259_200_000);
  assert.equal(typeof MAX_AUTHZ_AGE_MS, 'number');
});


test('authzStale: fresh inside the bound, stale strictly past it, boundary inclusive-fresh', () => {
  const dyn = { ok: true, active: true, lastOkAt: 10 * HOUR };
  assert.equal(authzStale(dyn, 10 * HOUR), false);
  assert.equal(authzStale(dyn, 10 * HOUR + MAX_AUTHZ_AGE_MS), false, 'exactly at the bound is still fresh');
  assert.equal(authzStale(dyn, 10 * HOUR + MAX_AUTHZ_AGE_MS + 1), true);
});

test('authzStale: no lastOkAt at all is STALE (fail closed — never treat an unknown clock as fresh)', () => {
  assert.equal(authzStale({ ok: true, active: true }, 1), true);
  assert.equal(authzStale({ ok: true, active: true, lastOkAt: 0 }, 1), true);
  assert.equal(authzStale(null, 1), true);
  assert.equal(authzStale(undefined, 1), true);
});

test('entitlementActive: fresh + wire says active -> true; fresh + wire says suspended -> false', () => {
  assert.equal(entitlementActive({ ok: true, active: true, lastOkAt: 100 }, 100), true);
  assert.equal(entitlementActive({ ok: true, active: false, lastOkAt: 100 }, 100), false);
});

test('entitlementActive: pre-first-fetch stays permissive INSIDE the bound (bootstrap unchanged) and denies past it', () => {
  const booted = { ok: false, active: true, lastOkAt: 100 };
  assert.equal(entitlementActive(booted, 100 + MAX_AUTHZ_AGE_MS), true);
  assert.equal(entitlementActive(booted, 100 + MAX_AUTHZ_AGE_MS + 1), false, 'never reached auth since boot ages out too');
});

test('entitlementActive: a stale snapshot denies even though the last wire value said active', () => {
  const dyn = { ok: true, active: true, lastOkAt: 100 };
  assert.equal(entitlementActive(dyn, 100 + 71 * HOUR), true);
  assert.equal(entitlementActive(dyn, 100 + 73 * HOUR), false);
});

test('entitlementActive: a clock that jumps BACKWARDS does not manufacture staleness', () => {
  assert.equal(entitlementActive({ ok: true, active: true, lastOkAt: 10 * HOUR }, 1 * HOUR), true);
});


test('a successful refresh stamps lastOkAt, and the owner gets in', async () => {
  const { refreshAuthz, authzSnapshot, passGate, hooks, dyn, clock } = load();
  await refreshAuthz();
  assert.equal(authzSnapshot().active, true);
  hooks.session = { sub: 'github:alice', iat: 1000 };
  assert.deepEqual(passGate({ headers: {} }), { ok: true, sub: 'github:alice', iat: 1000 });
  assert.equal(dyn().lastOkAt, clock.now);
});

test('auth.<base> blocked: the box serves for 72h, then STOPS — the fail-open hole is closed', async () => {
  const { refreshAuthz, authzSnapshot, passGate, hooks, clock } = load();
  await refreshAuthz();
  hooks.fetchFails = true;
  hooks.session = { sub: 'github:alice', iat: 1000 };

  clock.now += 71 * HOUR;
  await refreshAuthz();
  assert.equal(authzSnapshot().active, true, 'an ordinary outage inside the bound must not lock the owner out');
  assert.equal(passGate({ headers: {} }).ok, true);

  clock.now += 2 * HOUR;
  await refreshAuthz();
  assert.equal(authzSnapshot().active, false);
  assert.equal(evalSub(authzSnapshot(), 'github:alice', 1000), 'suspended', 'stale entitlement denies box-wide');
  assert.deepEqual(passGate({ headers: {} }), { ok: false, status: 403 });
});

test('ANY successful reach RESETS the clock to a full 72h', async () => {
  const { refreshAuthz, authzSnapshot, hooks, clock } = load();
  await refreshAuthz();
  hooks.fetchFails = true;
  clock.now += 71 * HOUR;
  await refreshAuthz();
  hooks.fetchFails = false;
  await refreshAuthz();
  hooks.fetchFails = true;

  clock.now += 71 * HOUR;
  await refreshAuthz();
  assert.equal(authzSnapshot().active, true, 'the clock runs from the LAST success, not the first');

  clock.now += 2 * HOUR;
  await refreshAuthz();
  assert.equal(authzSnapshot().active, false);
});

test('a box that NEVER reaches auth also ages out — the timer starts at process start', async () => {
  const { refreshAuthz, authzSnapshot, hooks, clock } = load();
  hooks.fetchFails = true;
  await refreshAuthz();
  assert.equal(authzSnapshot().active, true, 'a box booting into an outage keeps serving inside the bound');
  clock.now += 73 * HOUR;
  await refreshAuthz();
  assert.equal(authzSnapshot().active, false);
});

test('a box not enrolled to poll /__authz is not aged out — there is no entitlement signal to go stale', async () => {
  const { refreshAuthz, authzSnapshot, passGate, hooks, clock } = load({ cred: '', authzUrl: '' });
  hooks.session = { sub: 'github:alice', iat: 1000 };
  await refreshAuthz();
  clock.now += 73 * HOUR;
  await refreshAuthz();
  assert.equal(authzSnapshot().active, true, 'self-host / unenrolled must not lock out after 72h of never polling');
  assert.equal(passGate({ headers: {} }).ok, true);
});

test('scope is ENTITLEMENT-ONLY: staleness does not touch WHO may connect (the local allow set is untouched)', async () => {
  const { refreshAuthz, authzSnapshot, hooks, clock } = load();
  await refreshAuthz();
  hooks.fetchFails = true;
  clock.now += 73 * HOUR;
  await refreshAuthz();
  const az = authzSnapshot();
  assert.deepEqual([...az.subs], ['github:alice'], 'the pinned owner is still the local allow set');
  assert.equal(az.superseded, false, 'staleness must not fabricate a supersede');
  assert.equal(az.revokeBefore, 0, 'staleness must not fabricate a sign-out-all cutoff');
  assert.equal(az.revokeSubs.size, 0, 'staleness must not fabricate per-sub revokes');
});

test('an explicit wire suspend still denies immediately — the bound only ADDS a deny, never delays one', async () => {
  const { refreshAuthz, authzSnapshot, hooks } = load();
  hooks.payload = { active: false };
  await refreshAuthz();
  assert.equal(authzSnapshot().active, false);
});

test('the box SAYS WHY it stood down, once per transition, and says so again when it recovers', async () => {
  const { refreshAuthz, noteAuthzStaleness, hooks, logs, clock } = load();
  await refreshAuthz();
  noteAuthzStaleness();
  assert.equal(logs.error.length, 0, 'a healthy box is quiet');

  hooks.fetchFails = true;
  clock.now += 73 * HOUR;
  await refreshAuthz();
  noteAuthzStaleness();
  const stale = logs.error.filter((l) => l.includes('STALE'));
  assert.equal(stale.length, 1);
  assert.match(stale[0], /testhandle/, 'the log must name the handle');
  assert.match(stale[0], /DENIES ALL/i, 'the log must state the consequence');
  assert.match(stale[0], /72h/, 'the log must state the bound that tripped');

  clock.now += 1 * HOUR;
  await refreshAuthz();
  noteAuthzStaleness();
  assert.equal(logs.error.filter((l) => l.includes('STALE')).length, 1, 'no re-spam while the state is unchanged');

  hooks.fetchFails = false;
  await refreshAuthz();
  noteAuthzStaleness();
  assert.equal(logs.error.filter((l) => l.includes('staleness cleared')).length, 1);
});

test('the failure log reports HOW stale, so the drift is visible before the cliff', async () => {
  const { refreshAuthz, hooks, logs, clock } = load();
  await refreshAuthz();
  hooks.fetchFails = true;
  clock.now += 2 * HOUR;
  await refreshAuthz();
  assert.match(logs.log.join('\n'), /last ok 120m ago/);
});


test('a pin set only reaches the verifier when infra sends BOTH the blob and its signature', async () => {
  const { refreshAuthz, hooks } = load();
  hooks.payload = { active: true };
  await refreshAuthz();
  assert.equal(hooks.adopted.length, 0, 'no blob, nothing to verify');
  hooks.payload = { active: true, pinset: '{"v":1}' };
  await refreshAuthz();
  assert.equal(hooks.adopted.length, 0, 'a blob with no signature is not a candidate');
  hooks.payload = { active: true, pinset: '{"v":1}', pinsetSig: 'sig' };
  await refreshAuthz();
  assert.deepEqual(hooks.adopted, [{ raw: '{"v":1}', sig: 'sig', persist: true }]);
});

test('a REJECTED pin set is loud, and leaves the entitlement snapshot untouched', async () => {
  const { refreshAuthz, authzSnapshot, hooks, logs } = load();
  hooks.payload = { active: true, pinset: '{"v":1}', pinsetSig: 'forged' };
  hooks.pinsetVerdict = { ok: false, reason: 'bad-signature' };
  await refreshAuthz();
  const snap = authzSnapshot();
  assert.match(logs.error.join('\n'), /REJECTED bad-signature/, 'a refused pin set must not be silent');
  assert.equal(snap.active ?? true, true, 'a bad pin set is not an entitlement signal');
});

test('the steady state — infra re-sending the SAME set every 60s — is not logged as a failure', async () => {
  const { refreshAuthz, hooks, logs } = load();
  hooks.payload = { active: true, pinset: '{"v":1}', pinsetSig: 'sig' };
  hooks.pinsetVerdict = { ok: false, reason: 'stale-seq' };
  for (let i = 0; i < 5; i++) await refreshAuthz();
  assert.equal(logs.error.filter((l) => l.includes('REJECTED')).length, 0);
});

test('the accepted seq rides the NEXT poll as the convergence ack', async () => {
  const { refreshAuthz, hooks } = load();
  hooks.payload = { active: true, pinset: '{"v":1}', pinsetSig: 'sig' };
  await refreshAuthz();
  assert.ok(!hooks.urls[0].includes('pinset='), 'nothing accepted yet, nothing to ack');
  hooks.pinsetVerdict = { ok: true, pinset: { seq: 1758110400, tier: 'relay.test', issued: 'now', files: [] } };
  await refreshAuthz();
  await refreshAuthz();
  assert.match(hooks.urls[hooks.urls.length - 1], /&pinset=1758110400$/);
});

test('a pin-set failure can never cost this poll its deny signals', async () => {
  const { refreshAuthz, authzSnapshot, hooks, logs } = load();
  hooks.payload = { active: false, pinset: '{"v":1}', pinsetSig: 'sig', revokeBefore: 42 };
  hooks.adopted = { push() { throw new Error('verifier blew up'); } };
  await refreshAuthz();
  assert.equal(authzSnapshot().revokeBefore, 42, 'the deny cutoff landed anyway');
  assert.match(logs.log.join('\n'), /authz refresh failed/, 'and the blow-up is still reported');
});


test('a fwd set reaches its own verifier only with BOTH halves, and its seq acks as &fwdPinset=', async () => {
  const { refreshAuthz, hooks } = load();
  hooks.payload = { active: true, fwdPinset: '{"v":1,"kind":"fwd"}' };
  await refreshAuthz();
  assert.equal(hooks.fwdAdopted.length, 0);
  hooks.payload = { active: true, fwdPinset: '{"v":1,"kind":"fwd"}', fwdPinsetSig: 'sig' };
  hooks.fwdVerdict = { ok: true, pinset: { seq: 1760000000, kind: 'fwd', tier: 'fwd.test', issued: 'now', files: [] } };
  await refreshAuthz();
  assert.deepEqual(hooks.fwdAdopted, [{ raw: '{"v":1,"kind":"fwd"}', sig: 'sig', persist: true }]);
  assert.equal(hooks.adopted.length, 0, 'never handed to the bootstrap verifier');
  await refreshAuthz();
  const last = hooks.urls[hooks.urls.length - 1];
  assert.match(last, /&fwdPinset=1760000000$/);
  assert.doesNotMatch(last, /[?&]pinset=/, 'the bootstrap ack is its own field; nothing was accepted there');
});

test('a rejected fwd set is loud under its own tag, the steady state is quiet, and denies still land', async () => {
  const { refreshAuthz, authzSnapshot, hooks, logs } = load();
  hooks.payload = { active: false, revokeBefore: 7, fwdPinset: '{}', fwdPinsetSig: 'forged' };
  hooks.fwdVerdict = { ok: false, reason: 'wrong-kind' };
  await refreshAuthz();
  assert.match(logs.error.join('\n'), /REJECTED fwd-pinset wrong-kind/);
  assert.equal(authzSnapshot().revokeBefore, 7, 'a bad fwd set is not an entitlement signal and cannot swallow one');
  logs.error.length = 0;
  hooks.fwdVerdict = { ok: false, reason: 'stale-seq' };
  for (let i = 0; i < 3; i++) await refreshAuthz();
  assert.equal(logs.error.filter((l) => l.includes('REJECTED')).length, 0);
});

test('a fwd set with no verification key is logged once, not on every poll', async () => {
  const { refreshAuthz, hooks, logs } = load();
  hooks.payload = { active: true, fwdPinset: '{}', fwdPinsetSig: 'sig' };
  hooks.fwdVerdict = { ok: false, reason: 'no-verification-key' };
  for (let i = 0; i < 3; i++) await refreshAuthz();
  assert.equal(logs.error.filter((l) => l.includes('no-verification-key')).length, 1);
  logs.error.length = 0;
  hooks.fwdVerdict = { ok: false, reason: 'wrong-kind' };
  await refreshAuthz();
  await refreshAuthz();
  assert.equal(logs.error.filter((l) => l.includes('wrong-kind')).length, 2, 'any other rejection stays loud');
});


test('a failed poll logs the cause code (DNS), not only "fetch failed", and still serves last-known', async () => {
  const { refreshAuthz, authzSnapshot, hooks, logs, clock } = load();
  await refreshAuthz();
  hooks.fetchFails = true;
  hooks.fetchError = new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo EAI_AGAIN auth.test'), { code: 'EAI_AGAIN', syscall: 'getaddrinfo' }) });
  clock.now += 60_000;
  await refreshAuthz();
  const line = logs.log.find((l) => /authz refresh failed/.test(l));
  assert.match(line, /\[termtether\/passthrough\] authz refresh failed \(serving last-known, last ok 1m ago\): fetch failed \(cause=EAI_AGAIN syscall=getaddrinfo\)$/);
  assert.equal(authzSnapshot().active, true, 'serving stale is unchanged');
});

test('a timeout, an HTTP error and an undici code each read as themselves', async () => {
  const { refreshAuthz, hooks, logs } = load();
  hooks.fetchFails = true;
  const cases = [
    [new DOMException('The operation was aborted due to timeout', 'TimeoutError'), /: The operation was aborted due to timeout \(cause=TimeoutError\)$/],
    [new Error('HTTP 503'), /: HTTP 503$/],
    [new TypeError('fetch failed', { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) }), /: fetch failed \(cause=UND_ERR_SOCKET\)$/],
  ];
  for (const [err, re] of cases) {
    logs.log.length = 0;
    hooks.fetchError = err;
    await refreshAuthz();
    assert.match(logs.log.join('\n'), re);
  }
});

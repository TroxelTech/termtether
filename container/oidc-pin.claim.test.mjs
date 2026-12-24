import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import './scratch-home.mjs';
import { createCliBox } from './cli-box-kit.mjs';
import { startProxy, proxySkipReason } from './proxy-box-kit.mjs';
import { isTestIdpIssuer, mayPinIssuer } from './mobilebar/test-issuer.mjs';
import { createHdnAudLive } from './mobilebar/hdn-aud-live.mjs';

const kit = createCliBox({ prefix: 'tt-oidc-pin-' });
test.after(kit.cleanup);
const { box } = kit;

const A = 'https://a.cloudflareaccess.com', B = 'https://evil.example';
const AUD_A = 'aud-a', AUD_B = 'aud-b';
const SELF = 'selfhost.example';
const enrolled = ({ base = SELF, owner = 'email:owner@x.io', iss = '', aud = '', extra = '' } = {}) =>
  `RELAY_BASE_DOMAIN=${base}\nTT_HANDLE=h\nTT_CONNECTOR_CRED=OLDCRED\n`
  + (owner ? `TT_OWNER=${owner}\n` : '') + (iss ? `TT_OIDC_ISSUER=${iss}\n` : '') + (aud ? `TT_OIDC_AUD=${aud}\n` : '') + extra;
const pinned = (o = {}) => enrolled({ iss: A, aud: AUD_A, ...o });
const run = (cfg, argv, { iss = A, aud = AUD_A, ...opts } = {}) => kit.run(cfg, argv, { iss, aud, ...opts });
const login = (cfg, opts = {}) => run(cfg, ['login', 'h', ...(opts.flags || [])], opts);
const doctor = (cfg, opts = {}) => run(cfg, ['doctor'], opts);
const update = (cfg, opts = {}) => run(cfg, ['update'], { ...opts, env: { TT_UPDATE_PHASE: '2', ...(opts.env || {}) } });
const optIn = (v = '1', env = {}) => ({ env: { TT_PIN_FROM_AUTHZ: v, ...env } });
const said = (r) => r.stdout + r.stderr;
const relayOf = (cfg) => readFileSync(join(cfg, 'relay.env'), 'utf8');
const TRUST_KEYS = ['TT_OWNER', 'TT_OIDC_ISSUER', 'TT_OIDC_AUD', 'TT_OIDC_BIND_JWK', 'TT_HDN_AUD'];
const trust = (text) => Object.fromEntries(TRUST_KEYS.map((k) => [k, (new RegExp(`^${k}=(.*)$`, 'm').exec(text) || [])[1] ?? null]));
const jwk = () => JSON.stringify(generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }));
const KEY1 = jwk(), KEY2 = jwk();

const OWNER_REFUSAL = /owner is NOT pinned, and the only value available came from \/__authz[\s\S]*Refusing to let a background `update`\/`doctor` choose who owns this box/;
const OIDC_REFUSAL = /OIDC issuer\/aud are NOT pinned, and \/__authz \(infra, untrusted\) is the only source\.[\s\S]*Refusing to establish the trust root from a background run/;

test('claim: only an owner-authenticated login may establish the OIDC trust root — a background update/doctor may NOT establish the trust root', () => {
  for (const [name, bg] of [['doctor', doctor], ['update', update]]) {
    const bare = box(enrolled({ owner: '' }));
    const before = relayOf(bare);
    const r = bg(bare);
    assert.match(r.fetched, /__authz/, `${name}: /__authz was asked`);
    assert.match(said(r), OWNER_REFUSAL, `${name}:\n${said(r)}`);
    assert.deepEqual(trust(r.env), trust(before), `${name}: no trust root written — infra did not choose the owner`);
    const half = box(enrolled());
    const before2 = relayOf(half);
    const r2 = bg(half);
    assert.match(said(r2), OIDC_REFUSAL, `${name}:\n${said(r2)}`);
    assert.deepEqual(trust(r2.env), trust(before2), `${name}: no issuer, no aud`);
  }
});

test('an owner-authenticated login MAY establish it', () => {
  const cfg = box(enrolled());
  const r = login(cfg);
  assert.match(r.stdout, /pinned OIDC trust root at enroll/, said(r));
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
  assert.equal(r.key('TT_OIDC_AUD'), AUD_A);
  const fresh = box(`RELAY_BASE_DOMAIN=${SELF}\n`);
  const f = login(fresh);
  assert.equal(f.key('TT_OWNER'), 'email:owner@x.io', said(f));
  assert.equal(f.key('TT_OIDC_ISSUER'), A);
});

test('an enroll approved on the dashboard establishes it the way login does', () => {
  const cfg = box(`RELAY_BASE_DOMAIN=${SELF}\n`);
  const r = run(cfg, ['login', 'h', '--owner', 'owner@x.io'], { env: { MOCK_ENROLL: '1' } });
  assert.match(r.fetched, /__enroll\/poll/, said(r));
  assert.doesNotMatch(r.fetched, /__device/, 'the enroll path, not the device flow');
  assert.equal(r.key('TT_OWNER'), 'email:owner@x.io');
  assert.equal(r.key('TT_OIDC_ISSUER'), A, said(r));
  assert.equal(r.key('TT_OIDC_AUD'), AUD_A);
});

test('the automated-enroll escape hatch is explicit, never implicit', () => {
  for (const [name, bg] of [['doctor', doctor], ['update', update]]) {
    const cfg = box(enrolled({ owner: '' }));
    const r = bg(cfg, optIn('1'));
    assert.match(r.stdout, /pinned owner: email:owner@x\.io {3}← trust root, from TT_PIN_FROM_AUTHZ/, `${name}:\n${said(r)}`);
    assert.equal(r.key('TT_OWNER'), 'email:owner@x.io');
    assert.equal(r.key('TT_OIDC_ISSUER'), A, `${name}:\n${said(r)}`);
    assert.equal(r.key('TT_OIDC_AUD'), AUD_A);
  }
});

test('the opt-in is read from TT_PIN_FROM_AUTHZ and parsed strictly', () => {
  for (const v of ['1', 'true', 'yes', 'on', 'TRUE', 'On']) {
    assert.equal(doctor(box(enrolled()), optIn(v)).key('TT_OIDC_ISSUER'), A, `${JSON.stringify(v)} is an explicit yes`);
  }
  for (const v of ['0', 'false', 'no', 'y', '2', 'enabled', ' 1', '1 ', 'yes please']) {
    const cfg = box(enrolled());
    const before = relayOf(cfg);
    const r = doctor(cfg, optIn(v));
    assert.match(said(r), OIDC_REFUSAL, `${JSON.stringify(v)} must not count as the opt-in`);
    assert.equal(r.env, before, `${JSON.stringify(v)}: nothing written`);
  }
});

test('the opt-in is reachable from the PROCESS env, not just relay.env', () => {
  const r = doctor(box(enrolled()), optIn('1'));
  assert.doesNotMatch(said(r), OIDC_REFUSAL);
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
});

test('the opt-in is NEVER read from relay.env', () => {
  for (const [name, bg] of [['doctor', doctor], ['update', update]]) {
    const noOwner = box(enrolled({ owner: '', extra: 'TT_PIN_FROM_AUTHZ=1\n' }));
    const r = bg(noOwner);
    assert.match(said(r), OWNER_REFUSAL, `${name}: a relay.env opt-in does not pin the owner`);
    assert.equal(r.key('TT_OWNER'), null);
    const noIss = box(enrolled({ extra: 'TT_PIN_FROM_AUTHZ=1\n' }));
    const r2 = bg(noIss);
    assert.match(said(r2), OIDC_REFUSAL, `${name}: nor the issuer`);
    assert.equal(r2.key('TT_OIDC_ISSUER'), null);
  }
});

test('the opt-in is ignored under the unattended auto-update', () => {
  const unattended = optIn('1', { TT_AUTO_UPDATE: '1' });
  const noOwner = box(enrolled({ owner: '' }));
  const before = relayOf(noOwner);
  const r = doctor(noOwner, unattended);
  assert.match(said(r), OWNER_REFUSAL, said(r));
  assert.equal(r.env, before);
  const noIss = box(enrolled());
  const r2 = doctor(noIss, unattended);
  assert.match(said(r2), OIDC_REFUSAL, said(r2));
  assert.equal(r2.key('TT_OIDC_ISSUER'), null);
});

test('a CHANGED issuer/aud is not authorised by mayPin alone', () => {
  const viaOptIn = box(pinned());
  const before = relayOf(viaOptIn);
  const r = doctor(viaOptIn, { iss: B, aud: AUD_B, ...optIn('1') });
  assert.match(said(r), /DIFFERENT from the pinned values — REFUSING to adopt it/, said(r));
  assert.equal(r.env, before, 'the opt-in never changes a pin');
  const viaLogin = box(pinned());
  const l = login(viaLogin, { iss: B });
  assert.notEqual(l.status, 0, 'an unconfirmed change is a failed login');
  assert.match(l.stderr, /--accept-new-oidc/, 'and says how to confirm it on this box');
  assert.equal(l.key('TT_OIDC_ISSUER'), A);
  const confirmed = login(box(pinned()), { iss: B, aud: AUD_B, flags: ['--accept-new-oidc'] });
  assert.equal(confirmed.key('TT_OIDC_ISSUER'), B, 'the on-box confirmation does move it');
  assert.equal(confirmed.key('TT_OIDC_AUD'), AUD_B);
});

test('refusing to pin does not silently continue', () => {
  const ORIGIN = 'https://sec-' + 'c'.repeat(32) + '.' + SELF;
  const served = { env: { MOCK_BIND: jwk(), MOCK_HDN_AUD: ORIGIN } };
  for (const relay of [enrolled({ owner: '' }), enrolled()]) {
    const cfg = box(relay);
    const before = relayOf(cfg);
    const r = doctor(cfg, served);
    assert.match(said(r), relay.includes('TT_OWNER') ? OIDC_REFUSAL : OWNER_REFUSAL);
    assert.equal(r.env, before, 'no bind key and no origin either');
  }
});

test('a changed issuer/aud is refused (the mismatch refusal)', () => {
  const r = doctor(box(pinned()), { iss: B });
  assert.match(said(r), /REFUSING to adopt it/, 'the runtime-repoint guard must not be lost while changing the first-pin path');
  const warn = said(r).slice(said(r).indexOf('REFUSING to adopt it'));
  assert.match(warn, /possible control-plane compromise\./);
  assert.doesNotMatch(said(r), /audit H\d/, 'the warning the owner reads must not name an internal audit id');
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
});


test('handle-bind JWK is filled if absent even on a background update', () => {
  for (const [name, bg] of [['doctor', doctor], ['update', update]]) {
    const cfg = box(pinned());
    const r = bg(cfg, { env: { MOCK_BIND: KEY1 } });
    assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY1, `${name}:\n${said(r)}`);
  }
});


test('a prod box refuses a test issuer EVEN under mayPin', () => {
  assert.equal(mayPinIssuer('https://id-test.termtether.dev', 'termtether.io'), false);
  assert.equal(mayPinIssuer('https://id-test.termtether.dev', 'qa.termtether.io'), false);
  assert.equal(mayPinIssuer('https://id-test.evil.example', 'termtether.io'), false);
});

test('a box on the test tier accepts its own issuer — the harness must still work', () => {
  assert.equal(mayPinIssuer('https://id.termtether.test', 'termtether.test'), true);
  assert.equal(mayPinIssuer('https://id.termtether.test', 'TermTether.TEST'), true, 'the base compare is case-insensitive');
  assert.equal(mayPinIssuer('https://id-test.termtether.dev', 'termtether.test'), true, 'legacy shape, on the test base');
});

test('neither a dev nor a prod box pins ANY test issuer (prod, dev, test bases)', () => {
  const testIssuers = ['https://id.termtether.test', 'https://termtether.test', 'https://a.b.termtether.test/x',
    'https://ID.TERMTETHER.TEST', 'https://id.termtether.test./', 'https://id-test.termtether.dev', 'https://id-test.termtether.io'];
  for (const iss of testIssuers) {
    assert.equal(isTestIdpIssuer(iss), true, iss);
    for (const base of ['termtether.io', 'termtether.dev', 'qa.termtether.io', 'sub.termtether.dev', 'test.termtether.dev', 'x.termtether.test', 'termtether.testing', '']) {
      assert.equal(mayPinIssuer(iss, base), false, `${iss} on ${base}`);
    }
  }
  for (const iss of ['https://termtether.test.evil.example', 'https://eviltermtether.test', 'https://termtether.testing', 'https://id.test.termtether.dev', 'https://id.termtether.dev', 'https://example-team.cloudflareaccess.com']) {
    assert.equal(isTestIdpIssuer(iss), false, iss);
  }
  assert.equal(mayPinIssuer('https://example-team.cloudflareaccess.com', 'termtether.io'), true);
  assert.equal(mayPinIssuer('https://example-team.cloudflareaccess.com', 'termtether.dev'), true);
});

test('the guard has no opinion on ordinary issuers, so it cannot fail an ordinary box closed', () => {
  for (const base of ['termtether.io', 'termtether.dev', 'qa.termtether.io', '']) {
    assert.equal(mayPinIssuer('https://example-team.cloudflareaccess.com', base), true, `real CF Access on ${base}`);
    assert.equal(mayPinIssuer('', base), true, 'an absent issuer is handled by the existing checks');
    assert.equal(mayPinIssuer('not a url', base), true);
  }
});

test('only the id-test host shape is treated as a test issuer', () => {
  assert.equal(isTestIdpIssuer('https://id-test.termtether.dev'), true);
  assert.equal(isTestIdpIssuer('https://ID-TEST.termtether.dev/x'), true, 'hostnames are case-insensitive');
  assert.equal(isTestIdpIssuer('https://id.termtether.dev'), false, 'the real id host is not the test one');
  assert.equal(isTestIdpIssuer('https://myid-test.termtether.dev'), false, 'the label must START with id-test');
  assert.equal(isTestIdpIssuer('https://example-team.cloudflareaccess.com'), false);
  assert.equal(isTestIdpIssuer('https://evil.example/?x=id-test.termtether.dev'), false);
  assert.equal(isTestIdpIssuer('https://evil.example/id-test.termtether.dev'), false);
  assert.equal(isTestIdpIssuer(null), false);
  assert.equal(isTestIdpIssuer('id-test.termtether.dev'), false, 'a bare host is not a URL and is left to the existing checks');
});

test('the refusal runs BEFORE any pin is collected, and returns', () => {
  const cfg = box(pinned({ base: 'termtether.io' }));
  const r = login(cfg, { iss: 'https://id.termtether.test', aud: AUD_B, flags: ['--accept-new-oidc'] });
  assert.match(said(r), /offered a TEST IdP issuer \(https:\/\/id\.termtether\.test\) to a box on termtether\.io — REFUSING to pin it/, said(r));
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
  assert.equal(r.key('TT_OIDC_AUD'), AUD_A, 'the aud offered with it is not pinned either');
  const first = box(enrolled({ base: 'termtether.io' }));
  const before = relayOf(first);
  const d = doctor(first, { iss: 'https://id-test.termtether.dev', ...optIn('1', { MOCK_BIND: KEY1 }) });
  assert.match(said(d), /REFUSING to pin it/, said(d));
  assert.equal(d.env, before, 'relay.env is byte-identical');
});

test('the guard is judged against the box\'s OWN base, never a value from /__authz', () => {
  const TEST_ISS = 'https://id.termtether.test';
  const served = JSON.stringify({ base: 'termtether.test', relayBase: 'termtether.test', RELAY_BASE_DOMAIN: 'termtether.test', apex: 'termtether.test' });
  const r = doctor(box(enrolled({ base: 'termtether.io' })), { iss: TEST_ISS, ...optIn('1', { MOCK_AUTHZ_EXTRA: served }) });
  assert.match(said(r), /to a box on termtether\.io — REFUSING to pin it/, said(r));
  assert.equal(r.key('TT_OIDC_ISSUER'), null);
  const MIXED = /RELAY_BASE_DOMAIN \(termtether\.test\) is not the service this box is registered with \(termtether\.io\)/;
  for (const [name, go, extra] of [['doctor', doctor, {}], ['update', update, {}], ['login', login, {}], ['enroll login', login, { MOCK_ENROLL: '1' }]]) {
    const mixedCfg = box(enrolled({ base: 'termtether.io' }));
    const before = relayOf(mixedCfg);
    const mixed = go(mixedCfg, { iss: TEST_ISS, ...optIn('1', { RELAY_BASE_DOMAIN: 'termtether.test', ...extra }) });
    assert.match(said(mixed), MIXED, `${name}:\n${said(mixed)}`);
    assert.doesNotMatch(mixed.fetched, /__authz/, `${name}: infra was not asked`);
    assert.equal(mixed.key('TT_OIDC_ISSUER'), null, `${name}: no issuer pinned`);
    assert.equal(mixed.key('RELAY_BASE_DOMAIN'), 'termtether.io', `${name}: the box keeps its base`);
    if (name === 'doctor') { assert.notEqual(mixed.status, 0); assert.equal(mixed.env, before, 'nothing written'); }
  }
  const own = doctor(box(enrolled({ base: 'termtether.test' })), { iss: TEST_ISS, ...optIn('1') });
  assert.equal(own.key('TT_OIDC_ISSUER'), TEST_ISS, said(own));
});

const withBind = (k = KEY1, extra = '') => pinned({ extra: `${extra}TT_OIDC_BIND_JWK=${k}\n` });

test('handle-bind JWK is CLEARED when /__authz withdraws bindJwk — but only on an owner-authenticated run', () => {
  for (const [name, bg] of [['doctor', doctor], ['update', update]]) {
    const cfg = box(withBind());
    const before = relayOf(cfg);
    const r = bg(cfg, { env: { MOCK_BIND: '' } });
    assert.match(said(r), /served no handle-bind key — KEEPING the pinned TT_OIDC_BIND_JWK/, `${name}:\n${said(r)}`);
    assert.match(said(r), /login h` on this box to clear it/, 'and how the owner clears it on purpose');
    assert.deepEqual(trust(r.env), trust(before), `${name}: the pin is kept`);
  }
  const unconfirmed = login(box(withBind()), { env: { MOCK_BIND: '' } });
  assert.match(said(unconfirmed), /NOT confirmed on this box, so the pinned TT_OIDC_BIND_JWK is KEPT/, said(unconfirmed));
  assert.match(said(unconfirmed), /--accept-bind-change/, 'and says how to confirm the clear');
  assert.equal(unconfirmed.key('TT_OIDC_BIND_JWK'), KEY1);
  const cleared = login(box(withBind()), { env: { MOCK_BIND: '' }, flags: ['--accept-bind-change'] });
  assert.equal(cleared.key('TT_OIDC_BIND_JWK'), null, said(cleared));
  assert.match(said(cleared), /cleared TT_OIDC_BIND_JWK — handle-bind is OFF: a sign-in token minted for another box is now accepted here/);
  assert.match(said(cleared), /treat this as a possible control-plane compromise/);
});

test('only the FILL of the handle-bind key skips mayPin; a change or a clear of a pinned key needs it', () => {
  const cfg = box(withBind());
  const before = relayOf(cfg);
  const rot = doctor(cfg, { env: { MOCK_BIND: KEY2 } });
  assert.match(said(rot), /served a DIFFERENT handle-bind key — KEEPING the pinned TT_OIDC_BIND_JWK/, said(rot));
  assert.equal(rot.env, before);
  doctor(cfg, { env: { MOCK_BIND: '' } });
  assert.equal(doctor(cfg, { env: { MOCK_BIND: KEY2 } }).key('TT_OIDC_BIND_JWK'), KEY1, 'blank then a new key: still the first key');
  const confirmed = login(box(withBind()), { env: { MOCK_BIND: KEY2 }, flags: ['--accept-bind-change'] });
  assert.equal(confirmed.key('TT_OIDC_BIND_JWK'), KEY2, said(confirmed));
});

test('clear-when-empty uses the same atomic writeRelayEnv path as pins (unset, not a second writer)', () => {
  const cfg = box(withBind(KEY1, '# kept: an operator note\n'));
  const before = relayOf(cfg);
  const r = doctor(cfg, { env: { MOCK_BIND: '' }, ...optIn('1', { MOCK_BIND: '' }) });
  assert.equal(r.key('TT_OIDC_BIND_JWK'), null, said(r));
  assert.equal(r.env, before.replace(`TT_OIDC_BIND_JWK=${KEY1}\n`, ''), 'only the bind line is gone');
  assert.equal(statSync(join(cfg, 'relay.env')).mode & 0o777, 0o600);
});

test('doctor surfaces hdn-bind on/off so a green doctor cannot hide a bind lockout', () => {
  const bindCheck = (cfg, opts) => {
    const r = run(cfg, ['doctor', '--json'], opts);
    const c = JSON.parse(r.stdout).checks.find((x) => x.name === 'handle-bind');
    assert.ok(c, `doctor --json has a handle-bind check:\n${r.stdout}`);
    return { ...c, ok: JSON.parse(r.stdout).ok };
  };
  const off = bindCheck(box(pinned()));
  assert.deepEqual([off.status, off.detail], ['ok', '✓ hdn-bind: off']);
  const on = bindCheck(box(withBind()), { env: { MOCK_BIND: KEY1 } });
  assert.equal(on.status, 'warn', 'on, with a ⚠ only because this box pins no origin yet');
  assert.match(on.detail, /^✓ hdn-bind: on — raw Access JWTs are rejected; browser must present typ=tt-hdn from \/bridge2/m);
  const bad = bindCheck(box(withBind('not-a-jwk')), { env: { MOCK_BIND: 'not-a-jwk' } });
  assert.equal(bad.status, 'fail', bad.detail);
  assert.match(bad.detail, /✗ hdn-bind: ON but TT_OIDC_BIND_JWK is not a usable JWK/);
  assert.equal(bad.ok, false, 'and the run as a whole is not ok');
});

const ORIGIN1 = 'https://sec-' + 'a'.repeat(32) + '.termtether.io', ORIGIN2 = 'https://sec-' + 'b'.repeat(32) + '.termtether.io';
const withAud = (aud) => pinned({ base: 'termtether.io', extra: (aud ? `TT_HDN_AUD=${aud}\n` : '') + `TT_OIDC_BIND_JWK=${KEY1}\n` });

test('TT_HDN_AUD follows a served /__authz oidc.hdnAud on every update; only a mayPin run clears it', () => {
  const served = (aud, more = {}) => ({ env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: aud, ...more } });
  for (const [name, bg] of [['doctor', doctor], ['update', update]]) {
    assert.equal(bg(box(withAud('')), served(ORIGIN1)).key('TT_HDN_AUD'), ORIGIN1, `${name}: filled when absent`);
    assert.equal(bg(box(withAud(ORIGIN1)), served(ORIGIN2)).key('TT_HDN_AUD'), ORIGIN2, `${name}: moved when different`);
    const kept = bg(box(withAud(ORIGIN1)), served(''));
    assert.equal(kept.key('TT_HDN_AUD'), ORIGIN1, `${name}: a blank origin does not clear it`);
    assert.match(said(kept), /served no origin for this box — KEEPING the pinned TT_HDN_AUD/);
  }
  const l = login(box(withAud(ORIGIN1)), served(''));
  assert.equal(l.key('TT_HDN_AUD'), null, said(l));
  assert.match(l.stdout, /cleared TT_HDN_AUD/);
});


test('the proxy refuses a pinned test issuer when its own base is not termtether.test', async (t) => {
  const why = proxySkipReason();
  if (why) { t.skip(why); return; }
  const TEST_ISS = 'https://id.termtether.test';
  const relay = (base) => `RELAY_BASE_DOMAIN=${base}\nTT_OIDC_ISSUER=${TEST_ISS}\nTT_OIDC_AUD=${AUD_A}\n`;
  const ready = /\[termtether\/control-socket\] listening on /;
  const prod = startProxy({ relayEnv: relay('termtether.io') });
  t.after(() => prod.stop());
  const out = await prod.waitFor(ready);
  assert.match(out, /REFUSING the pinned issuer: it is a test-tier issuer and this box's base, termtether\.io, is not on a tier that may hold one/);
  assert.doesNotMatch(out, /OIDC identity verification ENABLED/, 'OIDC is off when the issuer was refused');
  const own = startProxy({ relayEnv: relay('termtether.test') });
  t.after(() => own.stop());
  const ok = await own.waitFor(ready);
  assert.doesNotMatch(ok, /REFUSING the pinned issuer/);
  assert.match(ok, /OIDC identity verification ENABLED — issuer=https:\/\/id\.termtether\.test, aud=aud-a/);
});

test('the running proxy follows a served origin: moves only to this base\'s sec- shape, never clears, and an operator value wins', () => {
  const quiet = { log: () => {}, warn: () => {} };
  const written = [];
  const live = createHdnAudLive({ initial: ORIGIN1, base: 'termtether.io', source: 'relay.env', persist: (v) => written.push(v), ...quiet });
  assert.equal(live.offer({ hdnAud: ORIGIN2 }).outcome, 'adopted');
  assert.equal(live.get(), ORIGIN2, 'enforced at once');
  assert.deepEqual(written, [ORIGIN2], 'and persisted');
  for (const bad of ['https://sec-' + 'c'.repeat(32) + '.termtether.dev', 'https://evil.example', 'https://sec-ABC.termtether.io']) {
    assert.equal(live.offer({ hdnAud: bad }).outcome, 'refused', bad);
  }
  for (const none of [{}, { hdnAud: '' }, { hdnAud: '  ' }, null]) live.offer(none);
  assert.equal(live.get(), ORIGIN2, 'never cleared, never moved off-shape');
  const operator = createHdnAudLive({ initial: ORIGIN1, base: 'termtether.io', source: 'site.env', ...quiet });
  assert.equal(operator.offer({ hdnAud: ORIGIN2 }).outcome, 'operator');
  assert.equal(operator.get(), ORIGIN1, 'a site.env value outranks infra');
});

test('the running proxy follows a served origin from a counted /__authz refresh: moves it, never across bases, never over an operator value, never from an uncounted answer', async (t) => {
  if (process.platform !== 'linux') { t.skip('runs the proxy as on a box'); return; }
  const why = proxySkipReason();
  if (why) { t.skip(why); return; }
  const at = (base, c) => 'https://sec-' + c.repeat(32) + '.' + base;
  const relay = (base, aud) => `RELAY_BASE_DOMAIN=${base}\nTT_HANDLE=h\nTT_CONNECTOR_CRED=NOT-A-REAL-CRED\nTT_OWNER=email:owner@x.io\n`
    + `TT_OIDC_ISSUER=${A}\nTT_OIDC_AUD=${AUD_A}\nTT_HDN_AUD=${aud}\n`;
  const run = async ({ base, served, env = {} }) => {
    const p = startProxy({ relayEnv: relay(base, at(base, 'a')), env, authz: { active: true, oidc: { iss: A, aud: AUD_A, hdnAud: served } } });
    t.after(() => p.stop());
    return p;
  };
  const relayAud = (p) => (/^TT_HDN_AUD=(.*)$/m.exec(readFileSync(join(p.cfg, 'relay.env'), 'utf8')) || [])[1];

  const moved = await run({ base: SELF, served: at(SELF, 'b') });
  await moved.waitFor(new RegExp(`hdn-bind origin moved ${at(SELF, 'a')} -> ${at(SELF, 'b')}`.replace(/\./g, '\\.')));
  assert.equal(relayAud(moved), at(SELF, 'b'), 'persisted to relay.env');

  const other = await run({ base: SELF, served: at('evil.example', 'b') });
  await other.waitFor(/served an hdn-bind origin that is not https:\/\/sec-<label>\.selfhost\.example .* ignored; still enforcing/);
  assert.equal(relayAud(other), at(SELF, 'a'));

  const op = await run({ base: SELF, served: at(SELF, 'b'), env: { TT_HDN_AUD: at(SELF, 'c') } });
  await op.waitFor(/TT_HDN_AUD is set in process — keeping/);
  assert.equal(relayAud(op), at(SELF, 'a'), 'relay.env untouched');

  const pinnedTier = await run({ base: 'termtether.io', served: at('termtether.io', 'b') });
  await pinnedTier.waitFor(/NOT counted as a refresh/);
  await pinnedTier.waitFor(/\[termtether\/authz\] box-local:/);
  assert.doesNotMatch(pinnedTier.output(), /hdn-bind origin moved/);
  assert.equal(relayAud(pinnedTier), at('termtether.io', 'a'));
});

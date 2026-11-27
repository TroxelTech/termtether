import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { loadAuthzKeys, trustFor, verifyAuthzDoc, tightenOnly, credHash, describeAuthzRejection, authzTier, fmtAuthzSkew, AUTHZ_MAX_KEYS, AUTHZ_MAX_FUTURE_MS } from './authz-sig.mjs';
import { restoreAuthz, serializeSignedAuthz, parseSignedAuthzState } from './authz-state.mjs';

const TIER = 'termtether.test';
const NOW = 1_800_000_000_000;
const K = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pubJwk = (k = K, kid = 'k1') => ({ ...k.publicKey.export({ format: 'jwk' }), kid });
const keysText = (list = [pubJwk()], tier = TIER) => JSON.stringify({ v: 1, tiers: { [tier]: { keys: list } } });
const TRUST = trustFor({ keysText: keysText(), tier: TIER, handle: 'box', cred: 'the-cred' });

function signed(fields = {}, key = K.privateKey) {
  const raw = JSON.stringify({ v: 1, typ: 'tt-authz', tier: TIER, handle: 'box', dev: credHash('the-cred'), active: true, superseded: false, revokeBefore: 0, revokeSubs: [], issuedAt: NOW - 1000, kid: 'k1', ...fields });
  return { raw, sig: cryptoSign('sha256', Buffer.from(raw), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url') };
}
const v = (s, o = {}) => verifyAuthzDoc({ raw: s.raw, sig: s.sig, trust: TRUST, now: NOW, ...o });

const INFRA_VECTOR = {
  pub: { kty: 'EC', crv: 'P-256', x: 'zo7XOF5V_cOLOL4LeNU7zClbKmGooFBIKfXeqy_C3_U', y: 'ypl5XZ-G-zR_67Xw_khxylWWSy6a51ehDPpYrXSWyUs', kid: 'tt-authz-vector' },
  cred: 'cred-vector',
  doc: '{"v":1,"typ":"tt-authz","tier":"termtether.test","handle":"vec-box","dev":"e34f8da1d9a4c9e8981eade19d14d0318ed5708e8e11ed392d5e814f574743c9","active":false,"superseded":false,"revokeBefore":0,"revokeSubs":[],"issuedAt":1790000000000,"kid":"tt-authz-vector"}',
  sig: 'glmwv4y_HSjrQwBRafbuJSUcxAuU6dxCJnjFQXexlVs0NvvN7cp24Sp8NngPinDqQtBzA-vWAntz3tV0zjstTw',
};

test('claim: only a deny document signed by the pinned key, for this tier, handle and device, counts — the infra signer\'s output verifies here (cross-repo wire format)', () => {
  const trust = trustFor({ keysText: keysText([INFRA_VECTOR.pub]), tier: TIER, handle: 'vec-box', cred: INFRA_VECTOR.cred });
  const r = verifyAuthzDoc({ raw: INFRA_VECTOR.doc, sig: INFRA_VECTOR.sig, trust, now: 1790000000000 + 5 });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.dyn.active, false);
  assert.equal(r.dyn.issuedAt, 1790000000000);
  assert.equal(r.dyn.lastOkAt, 1790000000000, 'the clock is the SIGNED issuedAt');
});

test('a valid document yields the deny set, lastOkAt = min(issuedAt, now)', () => {
  const r = v(signed({ active: false, superseded: true, revokeBefore: 42, revokeSubs: ['GitHub:Bob'] }));
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual({ ...r.dyn, revokeSubs: [...r.dyn.revokeSubs] },
    { ok: true, active: false, superseded: true, revokeBefore: 42, revokeSubs: ['github:bob'], lastOkAt: NOW - 1000, issuedAt: NOW - 1000 });
  const ahead = v(signed({ issuedAt: NOW + 30 * 60_000 }));
  assert.equal(ahead.ok, true, ahead.reason);
  assert.equal(ahead.dyn.lastOkAt, NOW, 'a box clock behind infra cannot stretch the ceiling past now');
});

test('forged: any edit to the signed bytes, or another key, fails', () => {
  const s = signed({ active: false });
  assert.equal(v({ raw: s.raw.replace('"active":false', '"active":true'), sig: s.sig }).reason, 'bad-signature');
  assert.equal(v({ raw: s.raw + ' ', sig: s.sig }).reason, 'bad-signature', 'even whitespace: bytes, not a re-parse');
  assert.equal(v(signed({}, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey)).reason, 'bad-signature');
  assert.equal(v({ raw: s.raw, sig: 'AAAA' }).reason, 'bad-signature');
  assert.equal(v({ raw: s.raw, sig: '' }).reason, 'no-document');
  assert.equal(v({ raw: null, sig: s.sig }).reason, 'no-document');
});

test('bindings: wrong tier, wrong handle, wrong device, wrong type/version are refused even when validly signed', () => {
  assert.equal(v(signed({ tier: 'termtether.io' })).reason, 'wrong-tier');
  assert.equal(v(signed({ handle: 'other' })).reason, 'wrong-handle');
  assert.equal(v(signed({ dev: credHash('another-device') })).reason, 'wrong-device');
  assert.equal(v(signed({ dev: 'nothex' })).reason, 'wrong-device');
  assert.equal(v(signed({ typ: 'session' })).reason, 'bad-type');
  assert.equal(v(signed({ v: 2 })).reason, 'bad-version');
});

test('malformed deny fields are refused whole, never partially applied', () => {
  for (const f of [{ active: 'false' }, { superseded: 1 }, { revokeBefore: -1 }, { revokeBefore: 'x' }, { revokeSubs: 'bob' }, { revokeSubs: [1] }, { issuedAt: 0 }, { issuedAt: 1.5 }, { issuedAt: '1' }]) {
    assert.equal(v(signed(f)).ok, false, JSON.stringify(f));
  }
});

test('replay: an issuedAt OLDER than the held floor is refused; equal or newer is fine', () => {
  const s = signed({ issuedAt: NOW - 1000 });
  assert.equal(v(s, { floorIssuedAt: NOW - 999 }).reason, 'replayed-older');
  assert.equal(v(s, { floorIssuedAt: NOW - 1000 }).ok, true);
  assert.equal(v(s, { floorIssuedAt: 0 }).ok, true);
});

test('loadAuthzKeys: unlisted tier = legacy; listed tier = required; absent file = fail closed', () => {
  const missing = loadAuthzKeys(null, TIER);
  assert.equal(missing.required, true);
  assert.equal(missing.keys.length, 0);
  assert.match(missing.problem, /missing/);
  assert.equal(loadAuthzKeys(null, 'termtether.io').required, true, 'for every tier, not only listed ones');
  assert.equal(loadAuthzKeys(keysText([pubJwk()], 'termtether.io'), TIER).required, false);
  const k = loadAuthzKeys(keysText([pubJwk(), pubJwk(generateKeyPairSync('ec', { namedCurve: 'P-256' }), 'k2')]), TIER.toUpperCase());
  assert.equal(k.required, true);
  assert.equal(k.keys.length, 2);
  assert.deepEqual(k.kids, ['k1', 'k2']);
});

test('loadAuthzKeys: a pin we cannot read FAILS CLOSED (required, no keys) — never relaxes to legacy', () => {
  const bad = [
    'not json',
    '{"v":1}',
    keysText([]),
    keysText(Array.from({ length: AUTHZ_MAX_KEYS + 1 }, (_, i) => pubJwk(generateKeyPairSync('ec', { namedCurve: 'P-256' }), `k${i}`))),
    keysText([{ ...pubJwk(), d: 'secret' }]),
    keysText([{ kty: 'RSA', n: 'x', e: 'AQAB' }]),
    keysText([{ kty: 'EC', crv: 'P-256', x: 'bad', y: 'bad' }]),
  ];
  for (const t of bad) {
    const k = loadAuthzKeys(t, TIER);
    assert.equal(k.required, true, t.slice(0, 60));
    assert.equal(k.keys.length, 0);
    assert.ok(k.problem);
    const trust = trustFor({ keysText: t, tier: TIER, handle: 'box', cred: 'the-cred' });
    assert.equal(verifyAuthzDoc({ ...signed(), trust, now: NOW }).reason, 'no-verification-key');
  }
});

test('the COMMITTED authz-keys.json parses, and every tier it lists is a usable pin', () => {
  const text = readFileSync(fileURLToPath(new URL('./authz-keys.json', import.meta.url)), 'utf8');
  const j = JSON.parse(text);
  assert.equal(typeof j.tiers, 'object');
  assert.ok(Object.keys(j.tiers).length > 0, 'authz-keys.json lists no tiers — nothing below would be checked');
  for (const tier of Object.keys(j.tiers)) {
    const k = loadAuthzKeys(text, tier);
    assert.equal(k.problem, '', `${tier}: ${k.problem}`);
    assert.ok(k.keys.length >= 1 && k.keys.length <= AUTHZ_MAX_KEYS);
  }
  assert.equal(loadAuthzKeys(text, 'not-a-tier.example').required, false);
});

test('the committed termtether.dev pin is ONE public-only P-256 JWK, and dev + prod are the ONLY pinned tiers', () => {
  const text = readFileSync(fileURLToPath(new URL('./authz-keys.json', import.meta.url)), 'utf8');
  const j = JSON.parse(text);
  assert.deepEqual(Object.keys(j.tiers).sort(), ['termtether.dev', 'termtether.io']);
  const tier = authzTier('termtether.dev');
  const list = j.tiers[tier].keys;
  assert.equal(list.length, 1);
  const [k] = list;
  assert.equal(k.kty, 'EC');
  assert.equal(k.crv, 'P-256');
  assert.ok(!('d' in k), 'a private scalar must never be committed');
  for (const c of ['x', 'y']) assert.match(k[c], /^[A-Za-z0-9_-]{43}$/, `${c} is a 32-byte base64url coordinate`);
  const pin = loadAuthzKeys(text, `  ${tier.toUpperCase()} `);
  assert.deepEqual({ required: pin.required, n: pin.keys.length, problem: pin.problem }, { required: true, n: 1, problem: '' });
  assert.equal(pin.keys[0].type, 'public');
  assert.equal(pin.keys[0].asymmetricKeyDetails.namedCurve, 'prime256v1');
  const trust = trustFor({ keysText: text, tier, handle: 'box', cred: 'the-cred' });
  assert.equal(verifyAuthzDoc({ ...signed({ tier }), trust, now: NOW }).reason, 'bad-signature');
  assert.equal(verifyAuthzDoc({ raw: '', sig: '', trust, now: NOW }).reason, 'no-document', 'an unsigned answer is not a refresh');
});

const PROD_AUTHZ_JWK = { kty: 'EC', crv: 'P-256', x: 'kD50Vj_F3zv7wgjfZii-tS8jHWZznyS_8Ub_h3oN9FE', y: 'YSJ-0lf6BMZyny9FtIs3AmS1aHQ4phV8vh8On8QTXhI', alg: 'ES256', use: 'sig', kid: 'tt-authz-prod-1' };
const PROD_AUTHZ_THUMBPRINT = 'fsdRkplIlUscwV2rMg_E3sRPz8JgmDm_T65BWunYTDg';
const DEV_AUTHZ_X = '3SdSKC6ftf97h5F7dZTBvBqZgIU1CTq4NpfFkG4IwyQ', DEV_AUTHZ_Y = 'Y5Tw8PgFVnhLekQGpuLse5Xk2_0HYjwyylbBTJUF2xY';

test('the committed termtether.io pin is exactly the prod key (kid/x/y), and dev and qa are untouched', () => {
  const text = readFileSync(fileURLToPath(new URL('./authz-keys.json', import.meta.url)), 'utf8');
  const j = JSON.parse(text);
  const tier = authzTier('termtether.io');
  assert.deepEqual(j.tiers[tier].keys, [PROD_AUTHZ_JWK], 'termtether.io must pin exactly the E4/E5 prod key');
  const [k] = j.tiers[tier].keys;
  assert.equal(k.kid, 'tt-authz-prod-1');
  assert.equal(k.x, PROD_AUTHZ_JWK.x);
  assert.equal(k.y, PROD_AUTHZ_JWK.y);
  assert.ok(!('d' in k), 'a private scalar must never be committed');
  const tp = createHash('sha256').update(JSON.stringify({ crv: k.crv, kty: k.kty, x: k.x, y: k.y })).digest('base64url');
  assert.equal(tp, PROD_AUTHZ_THUMBPRINT);

  const io = loadAuthzKeys(text, '  TermTether.IO ');
  assert.deepEqual({ required: io.required, n: io.keys.length, problem: io.problem, kids: io.kids }, { required: true, n: 1, problem: '', kids: ['tt-authz-prod-1'] });
  const ioPoint = io.keys[0].export({ format: 'jwk' });
  assert.deepEqual({ x: ioPoint.x, y: ioPoint.y }, { x: PROD_AUTHZ_JWK.x, y: PROD_AUTHZ_JWK.y });
  const ioTrust = trustFor({ keysText: text, tier, handle: 'box', cred: 'the-cred' });
  assert.equal(verifyAuthzDoc({ ...signed({ tier }), trust: ioTrust, now: NOW }).reason, 'bad-signature');

  const dev = loadAuthzKeys(text, 'termtether.dev');
  assert.deepEqual({ required: dev.required, n: dev.keys.length, problem: dev.problem }, { required: true, n: 1, problem: '' });
  const devPoint = dev.keys[0].export({ format: 'jwk' });
  assert.deepEqual({ x: devPoint.x, y: devPoint.y }, { x: DEV_AUTHZ_X, y: DEV_AUTHZ_Y });
  assert.notEqual(devPoint.x, PROD_AUTHZ_JWK.x, 'tiers must not share a key');

  for (const t of ['qa.termtether.io', 'example.org']) assert.deepEqual(loadAuthzKeys(text, t), { required: false, keys: [], kids: [], problem: '' }, t);
});

test('tightenOnly: unsigned fields can only NARROW; the clock and issuedAt never move', () => {
  const held = { ok: true, active: true, superseded: false, revokeBefore: 10, revokeSubs: new Set(['github:a']), lastOkAt: 5, issuedAt: 7 };
  const t = tightenOnly(held, { active: false, superseded: true, revokeBefore: 20, revokeSubs: ['GitHub:B'], lastOkAt: 999 });
  assert.deepEqual({ ...t, revokeSubs: [...t.revokeSubs].sort() },
    { ok: true, active: false, superseded: true, revokeBefore: 20, revokeSubs: ['github:a', 'github:b'], lastOkAt: 5, issuedAt: 7 });
  const denied = { ...held, active: false, superseded: true, revokeBefore: 30 };
  const u = tightenOnly(denied, { active: true, superseded: false, revokeBefore: 0, revokeSubs: [] });
  assert.equal(u.active, false, 'an unsigned "active" cannot lift a suspension');
  assert.equal(u.superseded, true);
  assert.equal(u.revokeBefore, 30);
  assert.ok(u.revokeSubs.has('github:a'), 'nor drop a revoke');
});

test('restoreAuthz (signed): missing / unsigned / other-handle wrapper / bad sig → STALE; valid → restored', () => {
  const FRESH = { ok: false, active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set(), lastOkAt: NOW };
  const signedCfg = { verify: (doc, sig) => verifyAuthzDoc({ raw: doc, sig, trust: TRUST, now: NOW }) };
  const s = signed({ active: false });
  const file = serializeSignedAuthz({ doc: s.raw, sig: s.sig }, 'box');
  assert.deepEqual(parseSignedAuthzState(file, 'box'), { doc: s.raw, sig: s.sig });
  assert.equal(restoreAuthz({ missing: true }, 'box', NOW, FRESH, signedCfg).reason, 'missing');
  assert.equal(restoreAuthz({ error: new Error('EACCES') }, 'box', NOW, FRESH, signedCfg).outcome, 'stale');
  assert.equal(restoreAuthz({ text: '{"v":1,"handle":"box"}' }, 'box', NOW, FRESH, signedCfg).outcome, 'stale');
  assert.equal(restoreAuthz({ text: file }, 'other', NOW, FRESH, signedCfg).outcome, 'stale');
  const forged = JSON.stringify({ ...JSON.parse(file), doc: s.raw.replace('false', 'true') });
  const f = restoreAuthz({ text: forged }, 'box', NOW, FRESH, signedCfg);
  assert.equal(f.outcome, 'stale');
  assert.equal(f.dyn.lastOkAt, 0, 'STALE means lastOkAt 0 — denies everyone');
  const ok = restoreAuthz({ text: file }, 'box', NOW, FRESH, signedCfg);
  assert.equal(ok.outcome, 'restored');
  assert.equal(ok.dyn.active, false);
  assert.equal(ok.dyn.issuedAt, NOW - 1000, 'the restored doc becomes the replay floor');
});

test('describeAuthzRejection names the reason code, so a refusal is greppable', () => {
  assert.match(describeAuthzRejection({ reason: 'wrong-device' }, 'at load'), /another device.*\[wrong-device\]/);
  assert.match(describeAuthzRejection({ reason: 'weird' }, 'x'), /rejected \[weird\]/);
});

test('the future-issued line states the skew window derived from AUTHZ_MAX_FUTURE_MS, not a literal', () => {
  assert.equal(fmtAuthzSkew(3_600_000), '1h');
  assert.equal(fmtAuthzSkew(2 * 3_600_000), '2h');
  assert.equal(fmtAuthzSkew(90 * 60_000), '90m', 'not "1.5h"');
  assert.equal(fmtAuthzSkew(45_000), '45s');
  const line = describeAuthzRejection({ reason: 'future-issued' }, 'x');
  assert.ok(line.includes(`more than ${fmtAuthzSkew(AUTHZ_MAX_FUTURE_MS)} AHEAD of this box's clock`), line);
  assert.match(line, /more than 1h AHEAD/, 'today\'s window, as the operator reads it');
  const src = readFileSync(fileURLToPath(new URL('./authz-sig.mjs', import.meta.url)), 'utf8');
  const entry = src.match(/'future-issued':\s*(`[^`]*`|'(?:[^'\\]|\\.)*')/);
  assert.ok(entry, 'describeAuthzRejection has a future-issued entry');
  assert.match(entry[1], /\$\{fmtAuthzSkew\(AUTHZ_MAX_FUTURE_MS\)\}/, 'the window comes from AUTHZ_MAX_FUTURE_MS');
  assert.doesNotMatch(entry[1], /more than \d+\s*[hms]\b/, 'no literal duration in the line');
});

test('future-dated: issuedAt beyond now + AUTHZ_MAX_FUTURE_MS is refused, at the boundary it is accepted', () => {
  assert.equal(AUTHZ_MAX_FUTURE_MS, 3_600_000);
  assert.equal(v(signed({ issuedAt: NOW + AUTHZ_MAX_FUTURE_MS })).ok, true);
  const r = v(signed({ issuedAt: NOW + AUTHZ_MAX_FUTURE_MS + 1 }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'future-issued');
  assert.equal(r.dyn, null, 'nothing derived: it cannot become a floor');
  assert.equal(v(signed({ issuedAt: NOW + 24 * 3600_000 })).reason, 'future-issued');
  assert.equal(verifyAuthzDoc({ ...signed(), trust: TRUST, now: undefined }).reason, 'future-issued', 'no clock, no bound: refuse');
  assert.match(describeAuthzRejection(r, 'x'), /AHEAD of this box's clock .*\[future-issued\]/);
});

test('future-dated is checked before the floor: a +1 day doc never locks out the correct later one', () => {
  const future = v(signed({ issuedAt: NOW + 24 * 3600_000 }));
  assert.equal(future.ok, false);
  const next = v(signed({ issuedAt: NOW - 10 }), { floorIssuedAt: NOW - 1000 });
  assert.equal(next.ok, true, next.reason);
});

test('restoreAuthz (signed): a persisted future-dated doc restores STALE, with no floor', () => {
  const s = signed({ active: false, issuedAt: NOW + 24 * 3600_000 });
  const seed = restoreAuthz({ text: serializeSignedAuthz({ doc: s.raw, sig: s.sig }, 'box') }, 'box', NOW,
    { ok: false, active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set(), lastOkAt: NOW },
    { verify: (doc, sig) => verifyAuthzDoc({ raw: doc, sig, trust: TRUST, now: NOW }) });
  assert.equal(seed.outcome, 'stale');
  assert.match(seed.reason, /future-issued/);
  assert.equal(seed.dyn.lastOkAt, 0);
  assert.equal(seed.dyn.issuedAt, undefined, 'no floor carried out of a refused doc');
});

const AUTHZ_TIER_VECTORS = [
  ['termtether.io', 'termtether.io'],
  ['qa.termtether.io', 'qa.termtether.io'],
  ['termtether.dev', 'termtether.dev'],
  ['  Termtether.Dev ', 'termtether.dev'],
  ['QA.TermTether.IO\n', 'qa.termtether.io'],
  ['termtether.io.', 'termtether.io'],
  [' QA.TermTether.IO. ', 'qa.termtether.io'],
  ['termtether.dev..', 'termtether.dev'],
  ['.', ''],
  ['', ''],
  [null, ''],
  [undefined, ''],
];
test('authzTier: the one normalisation both sides use (tier parity)', () => {
  for (const [input, want] of AUTHZ_TIER_VECTORS) assert.equal(authzTier(input), want, JSON.stringify(input));
  const trust = trustFor({ keysText: keysText(), tier: `  ${TIER.toUpperCase()} `, handle: 'box', cred: 'the-cred' });
  assert.equal(trust.tier, TIER);
  assert.equal(trust.required, true);
  assert.equal(verifyAuthzDoc({ ...signed(), trust, now: NOW }).ok, true);
});

test("authzTier('termtether.io.') === 'termtether.io' (a trailing-dot RELAY_BASE is still the pinned tier)", () => {
  assert.equal(authzTier('termtether.io.'), 'termtether.io');
  const committed = readFileSync(fileURLToPath(new URL('./authz-keys.json', import.meta.url)), 'utf8');
  const prod = trustFor({ keysText: committed, tier: 'termtether.io.', handle: 'box', cred: 'the-cred' });
  assert.equal(prod.required, true);
  assert.equal(prod.tier, 'termtether.io');
  assert.equal(prod.kids.length, 1);
  const trust = trustFor({ keysText: keysText(), tier: `${TIER}.`, handle: 'box', cred: 'the-cred' });
  assert.equal(verifyAuthzDoc({ ...signed(), trust, now: NOW }).ok, true);
});

test('tier parity: the box tier is derived from RELAY_BASE exactly as config.mjs + trustFor do', () => {
  const cfgSrc = readFileSync(fileURLToPath(new URL('./config.mjs', import.meta.url)), 'utf8');
  assert.match(cfgSrc, /export const RELAY_BASE = String\(cfg\('RELAY_BASE_DOMAIN', 'termtether\.io'\)\)\.trim\(\);/);
  const authSrc = readFileSync(fileURLToPath(new URL('./session-auth.mjs', import.meta.url)), 'utf8');
  const proxySrc = readFileSync(fileURLToPath(new URL('./proxy.mjs', import.meta.url)), 'utf8');
  assert.match(authSrc, /authzSig\.trustFor\(\{[\s\S]{0,300}?tier: RELAY_BASE,/);
  assert.doesNotMatch(proxySrc, /authzSig\.trustFor\(/, 'trustFor stayed with the session-auth move');
});

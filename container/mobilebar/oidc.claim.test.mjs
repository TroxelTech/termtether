import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { verifyAccessToken, parseBindJwk, oidcIdentity, HDN_TYP } from './oidc.mjs';

function ec() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { publicKey, privateKey, jwk: publicKey.export({ format: 'jwk' }) };
}
function jwt(priv, payload, kid = 'k1') {
  const hdr = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid })).toString('base64url');
  const pl = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = sign('sha256', Buffer.from(hdr + '.' + pl), { key: priv, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return hdr + '.' + pl + '.' + sig;
}

const now = 1_700_000_000;
const ISS = 'https://idp.example';
const AUD = 'box-aud';
const idp = ec();
const bind = ec();
const keys = new Map([['idp', idp.publicKey]]);
const inner = (over = {}) => jwt(idp.privateKey, {
  iss: ISS, aud: AUD, email: 'alice@example.com', iat: now, exp: now + 3600, ...over,
}, 'idp');
const wrap = (handle, at, over = {}) => jwt(bind.privateKey, {
  typ: HDN_TYP, iss: 'https://id.example', hdn: handle, email: 'alice@example.com',
  at, iat: now, exp: now + 3600, ...over,
}, bind.jwk.kid);
const cfg = (over = {}) => ({
  issuer: ISS, auds: new Set([AUD]), keys, now, idClaim: 'email', ...over,
});

test('claim: a token counts only if the pinned issuer signed it for the pinned audience', () => {
  assert.deepEqual(verifyAccessToken(inner(), cfg()), { sub: 'email:alice@example.com', iat: now }, 'control');
  assert.equal(verifyAccessToken(inner({ iss: 'https://evil.example' }), cfg()), null, 'another issuer');
  assert.equal(verifyAccessToken(inner({ aud: 'other-app' }), cfg()), null, 'another audience');
  const rogue = ec();
  const forged = jwt(rogue.privateKey, { iss: ISS, aud: AUD, email: 'alice@example.com', iat: now, exp: now + 3600 }, 'idp');
  assert.equal(verifyAccessToken(forged, cfg()), null, 'right claims, wrong signing key');
  assert.equal(verifyAccessToken(inner(), cfg({ keys: new Map() })), null, 'no issuer keys yet: nothing verifies');
});

test('oidcIdentity: email claim → email:<addr>', () => {
  assert.equal(oidcIdentity({ email: 'Alice@example.com' }), 'email:alice@example.com');
  assert.equal(oidcIdentity({ email: '' }), null);
  assert.equal(oidcIdentity({ sub: 'x' }, 'sub'), 'sub:x');
});

test('self-host (no bind): a raw OIDC JWT with matching iss/aud is accepted', () => {
  const r = verifyAccessToken(inner(), cfg());
  assert.deepEqual(r, { sub: 'email:alice@example.com', iat: now });
});

test('bind OFF: typ=tt-hdn with a valid inner is accepted (unwrap, no bindKey/hdn)', () => {
  const at = inner();
  const tok = wrap('alice', at);
  const r = verifyAccessToken(tok, cfg());
  assert.deepEqual(r, { sub: 'email:alice@example.com', iat: now });
  const other = wrap('bob', at);
  assert.deepEqual(verifyAccessToken(other, cfg()), { sub: 'email:alice@example.com', iat: now });
  assert.equal(verifyAccessToken(wrap('alice', inner({ aud: 'other-app' })), cfg()), null);
  const [h, p, s] = tok.split('.');
  const pl = JSON.parse(Buffer.from(p, 'base64url').toString());
  delete pl.at;
  const noAt = h + '.' + Buffer.from(JSON.stringify(pl)).toString('base64url') + '.' + s;
  assert.equal(verifyAccessToken(noAt, cfg()), null);
});

test('claim: with the bind off, a wrapper minted for another box verifies here; with it pinned, it does not', () => {
  const forB = wrap('bob', inner());
  const boxA = { handle: 'alice' };
  assert.deepEqual(verifyAccessToken(forB, cfg(boxA)), { sub: 'email:alice@example.com', iat: now },
    'bind off: accepted at alice\'s own box on the inner token alone (the replay)');
  assert.equal(verifyAccessToken(forB, cfg({ ...boxA, bindRequired: true, bindKey: bind.publicKey })), null,
    'bind pinned: refused, hdn is not this box');
  const { at } = JSON.parse(Buffer.from(forB.split('.')[1], 'base64url').toString());
  assert.ok(verifyAccessToken(at, cfg(boxA)), 'bind off: the raw inner token lifted out of the wrapper verifies too');
  assert.equal(verifyAccessToken(at, cfg({ ...boxA, bindRequired: true, bindKey: bind.publicKey })), null, 'bind pinned: refused');
});

test('SaaS bind pin: a raw (unbound) Access JWT is rejected', () => {
  const r = verifyAccessToken(inner(), cfg({ bindRequired: true, bindKey: bind.publicKey, handle: 'alice' }));
  assert.equal(r, null);
});

test('a wrapper minted for alice is accepted on alice and rejected on bob', () => {
  const at = inner();
  const tok = wrap('alice', at);
  const alice = verifyAccessToken(tok, cfg({ bindRequired: true, bindKey: bind.publicKey, handle: 'alice' }));
  assert.deepEqual(alice, { sub: 'email:alice@example.com', iat: now });
  const bob = verifyAccessToken(tok, cfg({ bindRequired: true, bindKey: bind.publicKey, handle: 'bob' }));
  assert.equal(bob, null, 'same allowlisted email, wrong hdn → reject');
});

test('rewriting hdn to bob without the bind key fails the wrapper signature', () => {
  const tok = wrap('alice', inner());
  const [h, p, s] = tok.split('.');
  const pl = JSON.parse(Buffer.from(p, 'base64url').toString());
  pl.hdn = 'bob';
  const forged = h + '.' + Buffer.from(JSON.stringify(pl)).toString('base64url') + '.' + s;
  assert.equal(verifyAccessToken(forged, cfg({ bindRequired: true, bindKey: bind.publicKey, handle: 'bob' })), null);
});

test('a wrapper whose inner JWT has the wrong aud is rejected (identity still CF-gated)', () => {
  const at = inner({ aud: 'other-app' });
  const tok = wrap('alice', at);
  assert.equal(verifyAccessToken(tok, cfg({ bindRequired: true, bindKey: bind.publicKey, handle: 'alice' })), null);
});

test('parseBindJwk: empty is unset; garbage fails closed as unusable', () => {
  assert.equal(parseBindJwk(''), null);
  assert.equal(parseBindJwk('not-json'), null);
  const k = parseBindJwk(JSON.stringify(bind.jwk));
  assert.ok(k);
  assert.equal(k.asymmetricKeyType, 'ec');
});

test('bindRequired with a missing bindKey or handle fails closed', () => {
  const tok = wrap('alice', inner());
  assert.equal(verifyAccessToken(tok, cfg({ bindRequired: true, bindKey: bind.publicKey, handle: '' })), null);
  assert.equal(verifyAccessToken(tok, cfg({ bindRequired: true, bindKey: null, handle: 'alice' })), null);
});

test('migration matrix: bind off accepts raw + tt-hdn; bind on rejects raw and wrong hdn', () => {
  const at = inner();
  const good = wrap('alice', at);
  assert.ok(verifyAccessToken(at, cfg()));
  assert.ok(verifyAccessToken(good, cfg()));
  assert.equal(verifyAccessToken(at, cfg({ bindRequired: true, bindKey: bind.publicKey, handle: 'alice' })), null);
  assert.equal(verifyAccessToken(good, cfg({ bindRequired: true, bindKey: bind.publicKey, handle: 'bob' })), null);
  assert.deepEqual(
    verifyAccessToken(good, cfg({ bindRequired: true, bindKey: bind.publicKey, handle: 'alice' })),
    { sub: 'email:alice@example.com', iat: now },
  );
});

test('the same wrapper verifies to an identical {sub, iat} with the bind on and off', () => {
  const tok = wrap('alice', inner());
  const on = verifyAccessToken(tok, cfg({ bindRequired: true, bindKey: bind.publicKey, handle: 'alice' }));
  const off = verifyAccessToken(tok, cfg({ bindRequired: false, bindKey: bind.publicKey, handle: 'alice' }));
  assert.deepEqual(on, { sub: 'email:alice@example.com', iat: now });
  assert.deepEqual(off, on);
});

test('two wrappers minted for one handle at different times both verify: the mint is stateless', () => {
  const first = wrap('alice', inner({ iat: now - 600 }), { iat: now - 600 });
  const second = wrap('alice', inner({ iat: now - 5 }), { iat: now - 5 });
  for (const bindRequired of [true, false]) {
    const o = cfg({ bindRequired, bindKey: bind.publicKey, handle: 'alice' });
    assert.deepEqual(verifyAccessToken(first, o), { sub: 'email:alice@example.com', iat: now - 600 }, `first, bind ${bindRequired}`);
    assert.deepEqual(verifyAccessToken(second, o), { sub: 'email:alice@example.com', iat: now - 5 }, `second, bind ${bindRequired}`);
    assert.deepEqual(verifyAccessToken(first, o), { sub: 'email:alice@example.com', iat: now - 600 }, 'and the first still does after the second');
  }
});


test('a token with no exp, or a non-numeric exp, is refused', () => {
  const noExp = (() => { const t = jwt(idp.privateKey, { iss: ISS, aud: AUD, email: 'alice@example.com', iat: now }, 'idp'); return t; })();
  assert.equal(verifyAccessToken(noExp, cfg()), null, 'absent exp');
  assert.equal(verifyAccessToken(inner({ exp: 'later' }), cfg()), null, 'non-numeric exp (ts > NaN is false)');
  assert.equal(verifyAccessToken(inner({ exp: null }), cfg()), null, 'null exp');
  assert.equal(verifyAccessToken(inner({ exp: now - 1 }), cfg()), null, 'expired');
  assert.ok(verifyAccessToken(inner({ exp: now + 1 }), cfg()), 'a finite future exp is fine');
  for (const exp of [String(now + 60), '1e12', [now + 60], true]) assert.equal(verifyAccessToken(inner({ exp }), cfg()), null, 'exp must be a JSON number: ' + JSON.stringify(exp));
});

test('email_verified:false refuses the identity; absent or true is accepted (CF Access omits it)', () => {
  assert.equal(verifyAccessToken(inner({ email_verified: false }), cfg()), null);
  assert.equal(oidcIdentity({ email: 'a@b.c', email_verified: false }), null);
  assert.equal(oidcIdentity({ email: 'a@b.c', email_verified: true }), 'email:a@b.c');
  assert.equal(oidcIdentity({ email: 'a@b.c' }), 'email:a@b.c');
  assert.equal(oidcIdentity({ email: 'a@b.c', email_verified: 'false' }), 'email:a@b.c', 'only an explicit boolean false refuses');
  assert.equal(oidcIdentity({ sub: 'u1', email_verified: false }, 'sub'), 'sub:u1', 'the flag is about the email claim only');
});

test('an identity claim carrying control characters or inner whitespace is refused', () => {
  for (const v of ['alice@example.com\n[termtether/authz] forged', 'a\u0000b@c', 'a\u009bb@c', 'a\u007fb@c', 'al ex@b.c', 'a\tb@c']) {
    assert.equal(oidcIdentity({ email: v }), null, JSON.stringify(v));
    assert.equal(verifyAccessToken(inner({ email: v }), cfg()), null, JSON.stringify(v));
  }
  assert.equal(oidcIdentity({ email: '  Alice@example.com \n' }), 'email:alice@example.com', 'surrounding whitespace is trimmed, as before');
});

test('bind ON + hdnAud: a wrapper for another origin, or with no aud, is rejected; own origin verifies', () => {
  const mine = 'https://sec-' + 'a'.repeat(32) + '.termtether.dev';
  const other = 'https://sec-' + 'b'.repeat(32) + '.termtether.dev';
  const on = cfg({ bindRequired: true, bindKey: bind.publicKey, handle: 'alice', hdnAud: mine });
  assert.ok(verifyAccessToken(wrap('alice', inner(), { aud: mine }), on), 'own origin verifies');
  assert.equal(verifyAccessToken(wrap('alice', inner(), { aud: other }), on), null, 'another origin is refused');
  assert.equal(verifyAccessToken(wrap('alice', inner()), on), null, 'no aud is not ours once we know our origin');
  const noAud = cfg({ bindRequired: true, bindKey: bind.publicKey, handle: 'alice' });
  assert.ok(verifyAccessToken(wrap('alice', inner(), { aud: other }), noAud), 'without TT_HDN_AUD only hdn is checked');
  assert.ok(verifyAccessToken(wrap('alice', inner()), noAud));
  const off = cfg({ bindRequired: false, hdnAud: mine });
  assert.ok(verifyAccessToken(wrap('alice', inner(), { aud: other }), off), 'bind OFF unwraps best-effort, aud is not consulted');
});

test('the identity fold is ASCII-only — a KELVIN SIGN address is not the `k` owner', () => {
  assert.equal(oidcIdentity({ email: 'Kevin@X.io' }), 'email:kevin@x.io');
  const kelvin = oidcIdentity({ email: 'Kevin@x.io' });
  assert.equal(kelvin, 'email:Kevin@x.io');
  assert.notEqual(kelvin, 'email:kevin@x.io');
  assert.notEqual(oidcIdentity({ email: 'İvan@x.io' }), oidcIdentity({ email: 'ivan@x.io' }));
});

test('bind ON refuses a wrapper with no exp, a null or non-numeric exp, or an expired one', () => {
  const on = cfg({ bindRequired: true, bindKey: bind.publicKey, handle: 'alice' });
  const at = inner();
  assert.equal(verifyAccessToken(wrap('alice', at, { exp: undefined }), on), null, 'absent wrapper exp');
  assert.equal(verifyAccessToken(wrap('alice', at, { exp: null }), on), null, 'null wrapper exp');
  assert.equal(verifyAccessToken(wrap('alice', at, { exp: 'later' }), on), null, 'non-numeric wrapper exp (ts > NaN is false)');
  assert.equal(verifyAccessToken(wrap('alice', at, { exp: 0 }), on), null, 'exp 0 is long expired, not "no exp"');
  assert.equal(verifyAccessToken(wrap('alice', at, { exp: now - 1 }), on), null, 'expired wrapper');
  assert.deepEqual(verifyAccessToken(wrap('alice', at, { exp: now }), on), { sub: 'email:alice@example.com', iat: now }, 'exp is inclusive');
  assert.equal(verifyAccessToken(wrap('alice', at, { exp: String(now + 60) }), on), null, 'a string is not a JSON number');
  assert.ok(verifyAccessToken(wrap('alice', at, { exp: undefined }), cfg()), 'bind OFF: wrapper exp is not consulted');
  assert.equal(verifyAccessToken(wrap('alice', inner({ exp: undefined })), cfg()), null, 'bind OFF: the inner exp still is');
});


test('a token dated more than 5 minutes ahead is refused', () => {
  const year = 365 * 86400;
  assert.equal(verifyAccessToken(inner({ iat: now + year, exp: now + 2 * year }), cfg()), null);
  assert.equal(verifyAccessToken(wrap('alice', inner({ iat: now + year })), cfg({ bindRequired: true, bindKey: bind.publicKey, handle: 'alice' })), null, 'inside a wrapper too');
  assert.equal(verifyAccessToken(inner({ iat: now + 301 }), cfg()), null);
  assert.equal(verifyAccessToken(inner({ iat: now + 300 }), cfg()).iat, now + 300, 'a box clock up to 5 minutes slow still signs in');
});

test('iat and nbf must be JSON numbers when present; a token without them is accepted as before', () => {
  for (const v of [String(now), 'later', true, [now], {}]) {
    assert.equal(verifyAccessToken(inner({ iat: v }), cfg()), null, 'iat ' + JSON.stringify(v));
    assert.equal(verifyAccessToken(inner({ nbf: v }), cfg()), null, 'nbf ' + JSON.stringify(v));
  }
  assert.equal(verifyAccessToken(inner({ iat: undefined }), cfg()).iat, 0, 'no iat reads as 0, which any sign-out-all cutoff refuses');
  assert.ok(verifyAccessToken(inner({ nbf: now + 60 }), cfg()), 'nbf keeps its 60 s of skew');
  assert.equal(verifyAccessToken(inner({ nbf: now + 61 }), cfg()), null);
});

test('a correctly signed token refused for its times says why; a forged one and a good one say nothing', () => {
  const why = (tok) => { const got = []; verifyAccessToken(tok, cfg({ onBadTime: (w) => got.push(w) })); return got.join(); };
  assert.match(why(inner({ iat: now + 600 })), /600 s ahead of this box's clock/);
  assert.match(why(inner({ nbf: now + 120 })), /120 s ahead of this box's clock/);
  for (const c of ['exp', 'iat', 'nbf']) assert.match(why(inner({ [c]: String(now) })), new RegExp(`its ${c} is not a JSON number`));
  assert.match(why(inner({ exp: undefined })), /has no exp/);
  assert.equal(why(inner()), '');
  assert.equal(why(jwt(ec().privateKey, { iss: ISS, aud: AUD, iat: now + 600, exp: now + 900 }, 'idp')), '');
});

test('the times Cloudflare Access documents are accepted: all three for a person, no nbf for a service token', () => {
  assert.ok(verifyAccessToken(inner({ iat: now, nbf: now, exp: now + 3600 }), cfg()));
  assert.ok(verifyAccessToken(inner({ iat: now, nbf: undefined, exp: now + 3600 }), cfg()));
});

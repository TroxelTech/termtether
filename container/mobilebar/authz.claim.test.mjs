import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normSub, buildAllowSet, evalSub, mergeUnsignedAuthz } from './authz.mjs';


const S = (...subs) => new Set(subs);
const AZ = (over = {}) => ({ subs: S('github:alice'), active: true, revokeBefore: 0, revokeSubs: S(), ...over });

test('claim: the box admits only its local allow set, and an empty set denies all — normSub: bare login -> github:, prefixed passes through, trims + lowercases', () => {
  assert.equal(normSub('Alice'), 'github:alice');
  assert.equal(normSub('  BOB '), 'github:bob');
  assert.equal(normSub('github:carol'), 'github:carol');
  assert.equal(normSub('email:x@y.com'), 'email:x@y.com');
  assert.equal(normSub(''), '');
  assert.equal(normSub('   '), '');
});

test('buildAllowSet: owner ∪ csv, normalized + deduped', () => {
  const set = buildAllowSet('Alice', 'bob, github:alice , email:x@y.com');
  assert.deepEqual([...set].sort(), ['email:x@y.com', 'github:alice', 'github:bob']);
});

test('buildAllowSet: no owner + empty csv -> EMPTY set (fail-closed source)', () => {
  assert.equal(buildAllowSet('', '').size, 0);
  assert.equal(buildAllowSet(null, undefined).size, 0);
});

test('evalSub: allowed active sub with no deny signals -> ok', () => {
  assert.equal(evalSub(AZ(), 'github:alice', 1000), 'ok');
});

test('evalSub: sub match is case-insensitive', () => {
  assert.equal(evalSub(AZ(), 'GitHub:Alice', 1000), 'ok');
});

test('evalSub: suspended (active:false) denies even an allowed sub', () => {
  assert.equal(evalSub(AZ({ active: false }), 'github:alice', 1000), 'suspended');
});

test('evalSub: empty allow set denies everyone (fail closed) — the owner-unpinned box', () => {
  assert.equal(evalSub(AZ({ subs: S() }), 'github:alice', 1000), 'empty');
});

test('evalSub: a sub not in the allow set is not-allowed', () => {
  assert.equal(evalSub(AZ(), 'github:mallory', 1000), 'not-allowed');
});

test('evalSub: null/undefined/empty sub -> not-allowed (never allow a missing sub)', () => {
  assert.equal(evalSub(AZ(), null, 1000), 'not-allowed');
  assert.equal(evalSub(AZ(), undefined, 1000), 'not-allowed');
  assert.equal(evalSub(AZ(), '', 1000), 'not-allowed');
});

test('evalSub: per-sub revoke (defense in depth) denies an otherwise-allowed sub', () => {
  assert.equal(evalSub(AZ({ revokeSubs: S('github:alice') }), 'github:alice', 1000), 'revoked-sub');
});

test('evalSub: sign-out-all — session minted before cutoff is revoked-before', () => {
  assert.equal(evalSub(AZ({ revokeBefore: 500 }), 'github:alice', 499), 'revoked-before');
});

test('evalSub: sign-out-all fail-closed — a session with NO iat is revoked while a cutoff is active', () => {
  assert.equal(evalSub(AZ({ revokeBefore: 500 }), 'github:alice', 0), 'revoked-before');
  assert.equal(evalSub(AZ({ revokeBefore: 500 }), 'github:alice', undefined), 'revoked-before');
  assert.equal(evalSub(AZ({ revokeBefore: 500 }), 'github:alice', 'later'), 'revoked-before');
  assert.equal(evalSub(AZ({ revokeBefore: 500 }), 'github:alice', {}), 'revoked-before');
  assert.equal(evalSub(AZ({ revokeBefore: 500 }), 'github:alice', '501'), 'ok', 'a numeric string is a number');
  assert.equal(evalSub(AZ({ revokeBefore: 0 }), 'github:alice', 'later'), 'ok', 'no revocation active: iat is not consulted');
});

test('evalSub: a session minted after the cutoff second survives', () => {
  assert.equal(evalSub(AZ({ revokeBefore: 500 }), 'github:alice', 501), 'ok');
  assert.equal(evalSub(AZ({ revokeBefore: 500 }), 'github:alice', 999), 'ok');
});

test('evalSub: deny order — suspended beats empty beats not-allowed', () => {
  assert.equal(evalSub(AZ({ active: false, subs: S() }), 'github:mallory', 1), 'suspended');
  assert.equal(evalSub(AZ({ subs: S() }), 'github:mallory', 1), 'empty');
});


test('evalSub: superseded denies even the pinned owner (denies EVERYONE, like suspended)', () => {
  assert.equal(evalSub(AZ({ superseded: true }), 'github:alice', 1000), 'superseded');
});

test('evalSub: superseded is its own reason, never not-allowed — a stranger and the owner get the SAME verdict', () => {
  assert.equal(evalSub(AZ({ superseded: true }), 'github:mallory', 1000), 'superseded');
  assert.equal(evalSub(AZ({ superseded: true }), null, 1000), 'superseded');
});

test('evalSub: deny order — superseded outranks suspended, empty, and revokes (it is about WHICH BOX, not which plan/user)', () => {
  assert.equal(evalSub(AZ({ superseded: true, active: false }), 'github:alice', 1000), 'superseded');
  assert.equal(evalSub(AZ({ superseded: true, subs: S() }), 'github:alice', 1000), 'superseded');
  assert.equal(evalSub(AZ({ superseded: true, revokeSubs: S('github:alice'), revokeBefore: 5000 }), 'github:alice', 1000), 'superseded');
});

test('evalSub: absent/false superseded changes nothing (additive on the wire — old snapshots keep working)', () => {
  assert.equal(evalSub(AZ(), 'github:alice', 1000), 'ok');
  assert.equal(evalSub(AZ({ superseded: false }), 'github:alice', 1000), 'ok');
});

const HELD = () => ({ active: true, superseded: false, revokeBefore: 1700000000, revokeSubs: new Set(['github:bob']) });

test('mergeUnsignedAuthz: an answer that omits revokeBefore/revokeSubs keeps the held revokes', () => {
  const m = mergeUnsignedAuthz(HELD(), { active: true });
  assert.equal(m.revokeBefore, 1700000000, 'a sign-out-all cutoff must survive an answer that never mentioned it');
  assert.deepEqual([...m.revokeSubs], ['github:bob'], 'a per-sub revoke must survive an answer that never mentioned it');
  assert.equal(m.active, true); assert.equal(m.superseded, false);
});

test('mergeUnsignedAuthz: junk revoke fields keep the held value too (NaN, negative, non-array)', () => {
  for (const j of [{ revokeBefore: 'x' }, { revokeBefore: -1 }, { revokeBefore: null }, { revokeSubs: 'bob' }, { revokeSubs: null }, { revokeSubs: 7 }]) {
    const m = mergeUnsignedAuthz(HELD(), j);
    assert.equal(m.revokeBefore, 1700000000, JSON.stringify(j));
    assert.deepEqual([...m.revokeSubs], ['github:bob'], JSON.stringify(j));
  }
});

test('mergeUnsignedAuthz: EXPLICIT values replace — unrevoke stays possible, subs are normalised', () => {
  const m = mergeUnsignedAuthz(HELD(), { revokeBefore: 0, revokeSubs: [] });
  assert.equal(m.revokeBefore, 0); assert.equal(m.revokeSubs.size, 0);
  const n = mergeUnsignedAuthz(HELD(), { revokeBefore: 1800000000, revokeSubs: ['GitHub:Alice', 'email:X@Y.Z'] });
  assert.equal(n.revokeBefore, 1800000000);
  assert.deepEqual([...n.revokeSubs], ['github:alice', 'email:x@y.z']);
});

test('mergeUnsignedAuthz: active and superseded keep their latch semantics', () => {
  assert.equal(mergeUnsignedAuthz({ active: false }, {}).active, false, 'absent keeps a held suspension');
  assert.equal(mergeUnsignedAuthz({}, {}).active, true, 'fresh box reads as active');
  assert.equal(mergeUnsignedAuthz({ active: false }, { active: true }).active, true, 'explicit true lifts');
  assert.equal(mergeUnsignedAuthz({ superseded: true }, {}).superseded, true, 'absent keeps held');
  assert.equal(mergeUnsignedAuthz({ superseded: true }, { superseded: 'no' }).superseded, true, 'junk keeps held');
  assert.equal(mergeUnsignedAuthz({ superseded: true }, { superseded: false }).superseded, false, 'explicit false clears');
  assert.equal(mergeUnsignedAuthz({}, { superseded: true }).superseded, true);
});

test('mergeUnsignedAuthz: a fresh box with no held state and an empty answer holds no revokes', () => {
  const m = mergeUnsignedAuthz(null, null);
  assert.deepEqual(m, { active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set() });
});

test('evalSub: sign-out-all boundary at the real 10-09 cutoff -- same second and -1s are revoked, +1s passes', () => {
  const rb = 1791566837;
  assert.equal(evalSub(AZ({ revokeBefore: rb }), 'github:alice', rb), 'revoked-before', 'the revoke second: possibly minted before the press');
  assert.equal(evalSub(AZ({ revokeBefore: rb }), 'github:alice', rb + 1), 'ok', 'the second after the revoke');
  assert.equal(evalSub(AZ({ revokeBefore: rb }), 'github:alice', rb - 1), 'revoked-before', 'issued before the revoke');
  assert.equal(evalSub(AZ({ revokeBefore: rb }), 'github:alice', rb + 0.5), 'revoked-before', 'inside the revoke second');
  assert.equal(evalSub(AZ({ revokeBefore: rb }), 'github:alice', rb + 1.25), 'ok', 'inside the next second');
});

test('a KELVIN SIGN sub does not match the `k` owner (normSub + evalSub fold ASCII only)', () => {
  const az = { subs: buildAllowSet('email:Kevin@x.io', ''), active: true, revokeSubs: new Set() };
  assert.equal(evalSub(az, 'email:KEVIN@X.IO', 0), 'ok');
  assert.equal(evalSub(az, 'email:Kevin@x.io', 0), 'not-allowed');
  assert.equal(normSub('email:Kevin@x.io'), 'email:Kevin@x.io');
  assert.equal(normSub(' Alice '), 'github:alice');
  const az2 = { subs: buildAllowSet('', 'email:Kevin@x.io'), active: true, revokeSubs: new Set() };
  assert.equal(evalSub(az2, 'email:Kevin@x.io', 0), 'ok');
  assert.equal(evalSub(az2, 'email:kevin@x.io', 0), 'not-allowed');
  const az3 = { subs: az2.subs, active: true, revokeSubs: new Set(['email:Kevin@x.io'.toLowerCase()]) };
  assert.equal(evalSub(az3, 'email:Kevin@x.io', 0), 'revoked-sub');
});

test('evalSub: the OWNER in revokeSubs is still let in; a guest in revokeSubs is refused', () => {
  const az = (o = {}) => ({ subs: new Set(['email:me@x.io', 'github:guest']), owners: new Set(['email:me@x.io']),
    active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set(['email:me@x.io', 'github:guest']), ...o });
  assert.equal(evalSub(az(), 'email:me@x.io', 10), 'ok');
  assert.equal(evalSub(az(), 'EMAIL:ME@X.IO', 10), 'ok', 'same ASCII fold as the allow check');
  assert.equal(evalSub(az(), 'github:guest', 10), 'revoked-sub');
  assert.equal(evalSub(az({ owners: undefined }), 'email:me@x.io', 10), 'revoked-sub', 'no owner set: no exemption');
});

test('evalSub: the exemption covers revokeSubs ONLY — suspended, superseded, sign-out-all still bind the owner', () => {
  const base = { subs: new Set(['email:me@x.io']), owners: new Set(['email:me@x.io']), active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set() };
  assert.equal(evalSub({ ...base, active: false }, 'email:me@x.io', 10), 'suspended');
  assert.equal(evalSub({ ...base, superseded: true }, 'email:me@x.io', 10), 'superseded');
  assert.equal(evalSub({ ...base, revokeBefore: 100 }, 'email:me@x.io', 10), 'revoked-before');
});

test('evalSub: a look-alike of the owner cannot claim the exemption', () => {
  const az = { subs: new Set(['email:kim@x.io', 'email:Kim@x.io']), owners: new Set(['email:kim@x.io']), active: true,
    superseded: false, revokeBefore: 0, revokeSubs: new Set(['email:kim@x.io']) };
  assert.equal(evalSub(az, 'email:Kim@x.io', 10), 'revoked-sub');
  assert.equal(evalSub(az, 'email:kim@x.io', 10), 'ok');
});

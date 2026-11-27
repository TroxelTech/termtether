import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serializeAuthz, parseAuthzState, restoreAuthz, AUTHZ_STATE_VERSION } from './authz-state.mjs';
import { entitlementActive, MAX_AUTHZ_AGE_MS } from './authz.mjs';

const NOW = 1_000_000_000_000;
const FRESH = { ok: false, active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set(), lastOkAt: NOW };
const live = (o = {}) => ({ ok: true, active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set(), lastOkAt: NOW - 1000, ...o });
const doc = (o = {}) => JSON.stringify({ ...JSON.parse(serializeAuthz(live(), 'h')), ...o });

test('claim: the deny state survives a restart; an unreadable file fails closed — round-trip keeps every deny signal AND lastOkAt, and marks the state as fetched', () => {
  const dyn = live({ active: false, superseded: true, revokeBefore: 1234, revokeSubs: new Set(['github:bob']), lastOkAt: NOW - 5000 });
  const back = parseAuthzState(serializeAuthz(dyn, 'h'), 'h', NOW);
  assert.deepEqual({ ...back, revokeSubs: [...back.revokeSubs] },
    { ok: true, active: false, superseded: true, revokeBefore: 1234, revokeSubs: ['github:bob'], lastOkAt: NOW - 5000 });
});

test('serialized document is versioned and bound to the handle', () => {
  const d = JSON.parse(serializeAuthz(live(), 'myhandle'));
  assert.equal(d.v, AUTHZ_STATE_VERSION);
  assert.equal(d.handle, 'myhandle');
  assert.ok(Array.isArray(d.revokeSubs));
});

test('restoreAuthz: missing file → the fresh default, unchanged from before persistence', () => {
  const r = restoreAuthz({ missing: true }, 'h', NOW, FRESH);
  assert.equal(r.outcome, 'fresh');
  assert.equal(r.dyn, FRESH);
});

test('restoreAuthz: a valid document is restored', () => {
  const r = restoreAuthz({ text: doc({ revokeSubs: ['github:bob'] }) }, 'h', NOW, FRESH);
  assert.equal(r.outcome, 'restored');
  assert.ok(r.dyn.revokeSubs.has('github:bob'));
});

test('restoreAuthz: persisted lastOkAt older than 72h → entitlement denied immediately at load', () => {
  const r = restoreAuthz({ text: doc({ lastOkAt: NOW - MAX_AUTHZ_AGE_MS - 1 }) }, 'h', NOW, FRESH);
  assert.equal(r.outcome, 'restored');
  assert.equal(entitlementActive(r.dyn, NOW), false);
});

test('restoreAuthz: a persisted suspension still denies — ok:true so the wire value counts', () => {
  const r = restoreAuthz({ text: doc({ active: false }) }, 'h', NOW, FRESH);
  assert.equal(entitlementActive(r.dyn, NOW), false);
});

const BAD = {
  'not JSON': '{nope',
  'empty file': '',
  'JSON null': 'null',
  'array': '[]',
  'wrong version': doc({ v: 99 }),
  'other handle': doc({ handle: 'someone-else' }),
  'missing active': doc({ active: undefined }),
  'string active': doc({ active: 'false' }),
  'non-boolean superseded': doc({ superseded: 1 }),
  'negative revokeBefore': doc({ revokeBefore: -1 }),
  'revokeSubs not array': doc({ revokeSubs: 'github:bob' }),
  'revokeSubs non-string': doc({ revokeSubs: [1] }),
  'zero lastOkAt': doc({ lastOkAt: 0 }),
  'string lastOkAt': doc({ lastOkAt: String(NOW) }),
};
for (const [name, text] of Object.entries(BAD)) {
  test(`restoreAuthz: ${name} → STALE (fail closed)`, () => {
    const r = restoreAuthz({ text }, 'h', NOW, FRESH);
    assert.equal(r.outcome, 'stale');
    assert.equal(r.dyn.lastOkAt, 0);
    assert.equal(entitlementActive(r.dyn, NOW), false);
  });
}

test('restoreAuthz: future lastOkAt → restored, denies kept, lastOkAt clamped to now', () => {
  const r = restoreAuthz({ text: doc({ lastOkAt: NOW + 3 * 3_600_000, revokeSubs: ['github:bob'], active: false }) }, 'h', NOW, FRESH);
  assert.equal(r.outcome, 'restored');
  assert.equal(r.dyn.lastOkAt, NOW, 'clamped, never past now');
  assert.ok(r.dyn.revokeSubs.has('github:bob'), 'the deny set survives');
  assert.equal(r.dyn.active, false, 'a persisted suspension still counts');
  assert.equal(entitlementActive({ ...r.dyn, active: true }, NOW + MAX_AUTHZ_AGE_MS), true, 'inside the bound from this boot');
  assert.equal(entitlementActive({ ...r.dyn, active: true }, NOW + MAX_AUTHZ_AGE_MS + 1), false, 'and not one ms more');
});

test('restoreAuthz: an unreadable file (EACCES etc.) → STALE, not the fresh default', () => {
  const r = restoreAuthz({ error: new Error('EACCES') }, 'h', NOW, FRESH);
  assert.equal(r.outcome, 'stale');
  assert.equal(entitlementActive(r.dyn, NOW), false);
});

test('restoreAuthz: stale seed never mutates the fallback object', () => {
  restoreAuthz({ text: '{' }, 'h', NOW, FRESH);
  assert.equal(FRESH.lastOkAt, NOW);
});

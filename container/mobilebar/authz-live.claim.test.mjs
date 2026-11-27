import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { verifyLiveAuthz, liveLastOkAt, describeLiveRejection, resolveAuthzUrl, clockAheadMs, describeClockAhead, staleRemedy, logSafeUrl, raiseRevokeBefore } from './authz-live.mjs';
import { trustFor, credHash, AUTHZ_MAX_FUTURE_MS } from './authz-sig.mjs';
import { authzStale, MAX_AUTHZ_AGE_MS } from './authz.mjs';

const TIER = 'termtether.test';
const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const K = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const TRUST = trustFor({
  keysText: JSON.stringify({ v: 1, tiers: { [TIER]: { keys: [{ ...K.publicKey.export({ format: 'jwk' }), kid: 'k1' }] } } }),
  tier: TIER, handle: 'box', cred: 'the-cred',
});
function signed(fields = {}) {
  const raw = JSON.stringify({ v: 1, typ: 'tt-authz', tier: TIER, handle: 'box', dev: credHash('the-cred'), active: true, superseded: false, revokeBefore: 0, revokeSubs: [], issuedAt: NOW - 1000, kid: 'k1', ...fields });
  return { raw, sig: cryptoSign('sha256', Buffer.from(raw), { key: K.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') };
}
const live = (s, held, now = NOW) => verifyLiveAuthz({ raw: s.raw, sig: s.sig, trust: TRUST, held, now });

test('claim: a live deny document must be strictly newer to count as a refresh — an equal-issuedAt live doc is not a refresh', () => {
  const s = signed({ issuedAt: NOW - 1000 });
  const first = live(s, { issuedAt: 0 });
  assert.equal(first.ok, true, first.reason);
  const held = first.dyn;
  const again = live(s, held, NOW + 71 * HOUR);
  assert.equal(again.ok, false);
  assert.equal(again.reason, 'replayed-same');
  assert.equal(again.dyn, null, 'nothing to apply');
  assert.equal(authzStale(held, NOW + MAX_AUTHZ_AGE_MS + 1), true);
});

test('strictly newer is a refresh; older is still replayed-older; no held floor accepts', () => {
  const held = { issuedAt: NOW - 60_000 };
  assert.equal(live(signed({ issuedAt: NOW - 59_999 }), held).ok, true);
  assert.equal(live(signed({ issuedAt: NOW - 60_001 }), held).reason, 'replayed-older');
  assert.equal(live(signed({ issuedAt: NOW - 60_000 }), held).reason, 'replayed-same');
  assert.equal(live(signed({ issuedAt: NOW - 60_000 }), { issuedAt: 0 }).ok, true, 'a box holding no document has no floor');
  assert.equal(live(signed({ issuedAt: NOW - 60_000 }), null).ok, true);
});

test('every authz-sig refusal still comes through unchanged (forged, future-dated)', () => {
  const s = signed({ active: false });
  assert.equal(live({ raw: s.raw.replace('"active":false', '"active":true'), sig: s.sig }, null).reason, 'bad-signature');
  assert.equal(live(signed({ issuedAt: NOW + AUTHZ_MAX_FUTURE_MS + 1 }), null).reason, 'future-issued');
});

test('the live clock: now, unless infra signed it more than 1h before now', () => {
  assert.equal(liveLastOkAt(NOW - 500, NOW), NOW, 'a normal poll: the full 72h from now');
  assert.equal(liveLastOkAt(NOW - AUTHZ_MAX_FUTURE_MS, NOW), NOW, 'a box clock up to 1h ahead of infra loses nothing');
  assert.equal(liveLastOkAt(NOW + 30 * 60_000, NOW), NOW, 'a box clock behind infra cannot stretch past now');
  assert.equal(liveLastOkAt(NOW - 10 * HOUR, NOW), NOW - 9 * HOUR, 'an old document buys 72h + 1h from when it was signed');
  const r = live(signed({ issuedAt: NOW - 10 * HOUR }), null);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.dyn.lastOkAt, NOW - 9 * HOUR);
  assert.equal(r.dyn.issuedAt, NOW - 10 * HOUR);
});

test('a stockpile of pre-deny documents, each newer than the last, cannot keep a box fresh past deny + 73h', () => {
  const denyAt = NOW;
  const pile = [];
  for (let i = 200; i > 0; i--) pile.push(signed({ issuedAt: denyAt - i * 60_000 }));
  const run = (clockRule) => {
    let held = { ok: true, active: true, issuedAt: 0, lastOkAt: denyAt };
    let clock = denyAt, freshUntil = denyAt;
    for (const s of pile) {
      clock += HOUR;
      const r = live(s, held, clock);
      assert.equal(r.ok, true, r.reason);
      held = clockRule(r.dyn, clock);
      if (!authzStale(held, clock)) freshUntil = clock;
    }
    return freshUntil;
  };
  assert.equal(run((dyn, clock) => ({ ...dyn, lastOkAt: clock })), denyAt + 200 * HOUR);
  assert.ok(run((dyn) => dyn) <= denyAt + MAX_AUTHZ_AGE_MS + AUTHZ_MAX_FUTURE_MS);
});

test('describeLiveRejection: replayed-same is named and greppable; the rest is authz-sig\'s line', () => {
  const s = signed();
  const same = live(s, { issuedAt: NOW - 1000 });
  assert.match(describeLiveRejection(same, 'from x'), /REFUSED a deny document from x: .*played back.*\[replayed-same\]/);
  assert.match(describeLiveRejection(live(s, { issuedAt: NOW }), 'from x'), /OLDER .*\[replayed-older\]/);
});

test('resolveAuthzUrl, pinned tier: an http or unparseable override is refused for the default https URL', () => {
  const dflt = 'https://auth.termtether.io/__authz';
  const pick = (override) => resolveAuthzUrl({ override, relayBase: 'termtether.io', pinned: true });
  assert.deepEqual(pick(undefined), { url: dflt, refused: '' });
  assert.deepEqual(pick(''), { url: dflt, refused: '' });
  const http = pick('http://127.0.0.1:8123/__authz');
  assert.equal(http.url, dflt);
  assert.match(http.refused, /TT_AUTHZ_URL is http, not https/);
  assert.equal(pick('HTTP://auth.termtether.io/__authz').url, dflt, 'the scheme check is not case-fooled');
  assert.equal(pick('file:///tmp/authz.json').url, dflt);
  assert.match(pick('not a url').refused, /not a URL/);
  assert.equal(pick('   ').url, dflt);
  assert.deepEqual(pick(' https://auth.example.test/__authz '), { url: 'https://auth.example.test/__authz', refused: '' });
  assert.doesNotMatch(pick('http://user:s3cret@127.0.0.1/__authz').refused, /s3cret/, 'never echo the value: a URL can carry credentials');
});

test('resolveAuthzUrl, unpinned tier: exactly the old rule (self-host and the transition)', () => {
  const pick = (override, relayBase = 'termtether.test') => resolveAuthzUrl({ override, relayBase, pinned: false });
  assert.deepEqual(pick(undefined), { url: 'https://auth.termtether.test/__authz', refused: '' });
  assert.deepEqual(pick(' http://127.0.0.1:9/__authz '), { url: 'http://127.0.0.1:9/__authz', refused: '' });
  assert.equal(pick('   ').url, '', 'unchanged: whitespace disables polling on an unpinned tier, as before');
  assert.equal(pick(undefined, '').url, '');
});

test('proxy.mjs wires it: the URL is resolved against AUTHZ_TRUST, and refreshAuthz verifies through verifyLiveAuthz', () => {
  const src = readFileSync(fileURLToPath(new URL('./session-auth.mjs', import.meta.url)), 'utf8');
  assert.match(src, /authzLive\.resolveAuthzUrl\(\{ override: process\.env\.TT_AUTHZ_URL, relayBase: RELAY_BASE, pinned: AUTHZ_TRUST\.required \}\)/);
  assert.ok(src.indexOf('const AUTHZ_TRUST =') < src.indexOf('authzLive.resolveAuthzUrl('), 'AUTHZ_TRUST exists before the URL is resolved');
  assert.doesNotMatch(src, /authzSig\.verifyAuthzDoc\(\{ raw: j\.authz/, 'the live path must not bypass the live rule');
  assert.match(src, /authzLive\.verifyLiveAuthz\(\{ raw: j\.authz, sig: j\.authzSig, trust: AUTHZ_TRUST, held: dynAuthz, now: Date\.now\(\) \}\)/);
});

test('clockAheadMs: 0 within the 1h allowance (and for a box behind infra), the full skew past it', () => {
  assert.equal(clockAheadMs(NOW, NOW), 0);
  assert.equal(clockAheadMs(NOW - AUTHZ_MAX_FUTURE_MS, NOW), 0, 'exactly 1h ahead: liveLastOkAt is still now');
  assert.equal(clockAheadMs(NOW + HOUR, NOW), 0, 'a box BEHIND infra is a different case, not this');
  assert.equal(clockAheadMs(NOW - 2 * HOUR, NOW), 2 * HOUR);
  assert.equal(clockAheadMs(NaN, NOW), 0);
  for (const ahead of [0, HOUR, HOUR + 1, 5 * HOUR]) {
    assert.equal(clockAheadMs(NOW - ahead, NOW) > 0, liveLastOkAt(NOW - ahead, NOW) < NOW, `${ahead}ms ahead`);
  }
});

test('describeClockAhead: names the skew, the shortened grace, and STALE only past the whole grace', () => {
  const two = describeClockAhead(2 * HOUR);
  assert.match(two, /^\[termtether\/authz\] !!! this box's clock is 120 min ahead of infra's \(allowance 60 min\)/);
  assert.match(two, /72h offline grace is 60 min shorter/);
  assert.match(two, /Fix the box clock \(NTP\), or this box is being served old signed answers; network reach is not the cause/);
  assert.doesNotMatch(two, /STALE/);
  assert.doesNotMatch(describeClockAhead(73 * HOUR), /STALE/, '73h ahead leaves lastOkAt exactly 72h back: not yet stale');
  assert.match(describeClockAhead(73 * HOUR + 1), /STALE and DENIES ALL connections even while it reaches auth/);
  assert.equal(authzStale({ lastOkAt: liveLastOkAt(NOW - 73 * HOUR - 1, NOW) }, NOW), true, 'and that is where authz.mjs agrees');
  assert.equal(authzStale({ lastOkAt: liveLastOkAt(NOW - 73 * HOUR, NOW) }, NOW), false);
  assert.equal(MAX_AUTHZ_AGE_MS, 72 * HOUR);
});

test('logSafeUrl: scheme, host and path only; userinfo, query and fragment never reach a log line', () => {
  assert.equal(logSafeUrl('https://ops:hunter2@auth.example.test:8443/__authz?token=s3cret#x'), 'https://auth.example.test:8443/__authz');
  assert.equal(logSafeUrl('https://auth.termtether.test/__authz'), 'https://auth.termtether.test/__authz');
  assert.equal(logSafeUrl('http://127.0.0.1:9/__authz?k=v'), 'http://127.0.0.1:9/__authz');
  assert.equal(logSafeUrl('not a url with a secret'), '(unparseable URL)');
  assert.equal(logSafeUrl(''), '(unparseable URL)');
});

test('raiseRevokeBefore: raises the cutoff only, touches nothing else, and returns the same object otherwise', () => {
  const held = { ok: true, active: true, revokeBefore: 500, lastOkAt: 7, issuedAt: 6, revokeSubs: new Set(['github:x']) };
  const up = raiseRevokeBefore(held, 900);
  assert.deepEqual(up, { ...held, revokeBefore: 900 });
  assert.equal(up.revokeSubs, held.revokeSubs);
  assert.equal(held.revokeBefore, 500, 'the held object is not mutated');
  for (const v of [500, 499, 0, -1, '900', null, undefined, NaN, Infinity, {}]) {
    assert.equal(raiseRevokeBefore(held, v), held, `revokeBefore=${String(v)}`);
  }
  assert.deepEqual(raiseRevokeBefore({ ok: false }, 900), { ok: false, revokeBefore: 900 }, 'no cutoff held yet');
});

test('staleRemedy: the network when in step; the clock alone only when the skew exceeds the whole grace; both otherwise', () => {
  const url = 'https://ops:pw@auth.termtether.test/__authz?t=1';
  const inStep = staleRemedy({ aheadMs: 0, url });
  assert.match(inStep, /^Restore this box's network reach to https:\/\/auth\.termtether\.test\/__authz — /);
  assert.doesNotMatch(inStep, /pw|t=1|clock/);
  assert.match(staleRemedy({}), /network reach to auth\.<base>/);
  const both = staleRemedy({ aheadMs: 2 * HOUR, url });
  assert.match(both, /^Restore this box's network reach/, 'a 2h skew cannot explain STALE on its own: the network is still named');
  assert.match(both, /also 120 min ahead of infra's, which cut the grace by 60 min: fix the clock too/);
  const clock = staleRemedy({ aheadMs: 80 * HOUR, url });
  assert.match(clock, /^This box's clock is 4800 min ahead of infra's.*network reach is not the cause/);
  assert.doesNotMatch(clock, /Restore this box's network reach/);
  assert.match(staleRemedy({ aheadMs: 73 * HOUR, url }), /^Restore/, 'exactly at the grace: not on its own');
});

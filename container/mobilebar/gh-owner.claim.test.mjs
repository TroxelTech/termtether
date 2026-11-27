import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emailSub, normalizeEmails, verifiedSubs, ownerSubs, applyRefresh, linkRecord, publicView, ownerReport, REFRESH_INTERVAL_MS, EARLY_REFRESH_MIN_MS } from './gh-owner.mjs';
import { evalSub } from './authz.mjs';

const base = () => ({
  v: 1, github_id: 42, login: 'alice', token: 'gho_SECRET', scope: 'read:user,user:email',
  emails: [{ email: 'a@x.io', verified: true }, { email: 'b@y.io', verified: true }],
  etag: 'W/"e1"', userEtag: 'W/"u1"', refreshedAt: 1, tokenStatus: 'ok', lastError: null, frozen: null,
});
const ok = (body, etag) => ({ kind: 'ok', status: 200, body, etag });

test('claim: only verified GitHub emails join the owner set, and an id change freezes it — unverified emails never count — and only a literal true is verified', () => {
  const r = { ...base(), emails: [{ email: 'a@x.io', verified: true }, { email: 'evil@x.io', verified: false }, { email: 'str@x.io', verified: 'true' }, { email: 'none@x.io' }] };
  assert.deepEqual([...verifiedSubs(r)], ['email:a@x.io']);
  const next = applyRefresh(base(), { user: ok({ id: 42, login: 'alice' }), emails: ok([{ email: 'new@x.io', verified: false, primary: true }]) }, 9).record;
  assert.equal(verifiedSubs(next).size, 0);
});

test('owner set = pinned ∪ verified; malformed rows dropped', () => {
  assert.deepEqual([...ownerSubs('email:pin@z.io', base())].sort(), ['email:a@x.io', 'email:b@y.io', 'email:pin@z.io']);
  assert.deepEqual([...ownerSubs('', null)], []);
  assert.deepEqual(normalizeEmails([{ email: 'no-at' }, null, { email: 3 }, { email: ' c@z.io ', verified: true }]), [{ email: 'c@z.io', verified: true }]);
  assert.equal(normalizeEmails({}), null);
});

test('email case: whole address case-insensitive (matches the JWT sub, which oidc.mjs lowercases)', () => {
  assert.equal(emailSub('Alice.Smith@Example.COM'), 'email:alice.smith@example.com');
  assert.equal(emailSub('a b@x.io'), null);
  assert.equal(emailSub('@x.io'), null);
  assert.equal(emailSub('a@'), null);
  const r = { ...base(), emails: [{ email: 'Alice@X.io', verified: true }] };
  assert.ok(verifiedSubs(r).has('email:alice@x.io'));
});

test('a /user id change FREEZES the cached set and it stays frozen', () => {
  const { record, event } = applyRefresh(base(), { user: ok({ id: 666, login: 'mallory' }), emails: ok([{ email: 'm@evil.io', verified: true }]) }, 10);
  assert.equal(event, 'id-mismatch');
  assert.deepEqual(record.frozen, { at: 10, seenId: '666' });
  assert.equal(record.login, 'alice');
  assert.deepEqual([...verifiedSubs(record)].sort(), ['email:a@x.io', 'email:b@y.io']);
  const again = applyRefresh(record, { user: ok({ id: 42 }), emails: ok([{ email: 'm@evil.io', verified: true }]) }, 20);
  assert.equal(again.event, 'frozen');
  assert.equal(again.record, record);
});

test('401 keeps the cache and flags the token (decision B: no lockout)', () => {
  for (const ans of [{ user: { kind: 'unauthorized' } }, { user: { kind: 'not-modified' }, emails: { kind: 'unauthorized' } }]) {
    const { record, event } = applyRefresh(base(), ans, 5);
    assert.equal(event, 'revoked');
    assert.equal(record.tokenStatus, 'revoked');
    assert.equal(verifiedSubs(record).size, 2);
  }
});

test('network / 5xx / rate limit / malformed keep the cached set', () => {
  for (const ans of [
    {}, { user: { kind: 'transient' } }, { user: { kind: 'rate-limited' } },
    { user: ok({ id: 42 }), emails: { kind: 'transient', status: 502 } },
    { user: ok({ id: 42 }), emails: { kind: 'rate-limited' } },
    { user: ok({ id: 42 }), emails: ok({ not: 'a list' }) },
    { user: ok({ id: 42 }) },
  ]) {
    const { record, event } = applyRefresh(base(), ans, 7);
    assert.equal(event, 'kept');
    assert.deepEqual(record.emails, base().emails);
    assert.equal(record.refreshedAt, 1);
    assert.equal(record.lastError.at, 7);
  }
});

test('304 on emails keeps the list and stamps the refresh; 200 replaces it and the ETag', () => {
  const a = applyRefresh(base(), { user: { kind: 'not-modified' }, emails: { kind: 'not-modified' } }, 50);
  assert.equal(a.event, 'not-modified');
  assert.equal(a.record.refreshedAt, 50);
  assert.deepEqual(a.record.emails, base().emails);
  const b = applyRefresh({ ...base(), tokenStatus: 'revoked' }, { user: ok({ id: 42, login: 'alice2' }, 'W/"u2"'), emails: ok([{ email: 'c@z.io', verified: true }], 'W/"e2"') }, 60);
  assert.equal(b.event, 'updated');
  assert.deepEqual([...verifiedSubs(b.record)], ['email:c@z.io']);
  assert.equal(b.record.etag, 'W/"e2"');
  assert.equal(b.record.userEtag, 'W/"u2"');
  assert.equal(b.record.login, 'alice2');
  assert.equal(b.record.tokenStatus, 'ok');
});

test('linkRecord requires a numeric id and an email list', () => {
  const r = linkRecord({ token: 't', scope: 's', user: ok({ id: 7, login: 'a' }, 'W/"u"'), emails: ok([{ email: 'a@x.io', verified: true }], 'W/"e"') }, 3);
  assert.equal(r.github_id, 7);
  assert.equal(r.frozen, null);
  assert.throws(() => linkRecord({ token: 't', user: ok({ login: 'a' }), emails: ok([]) }));
  assert.throws(() => linkRecord({ token: 't', user: ok({ id: 7 }), emails: ok(null) }));
});

test('publicView and doctor lines never carry the token or any address', () => {
  const r = base();
  const shown = JSON.stringify(publicView(r)) + ownerReport(r, { now: 2 }).lines.join('\n')
    + ownerReport({ ...r, tokenStatus: 'revoked' }, { now: 2 }).lines.join('\n')
    + ownerReport({ ...r, frozen: { at: 1, seenId: '9' } }, { now: 2 }).lines.join('\n');
  assert.ok(!shown.includes('gho_SECRET'));
  assert.ok(!shown.includes('a@x.io') && !shown.includes('b@y.io'));
  assert.match(shown, /alice \(id 42\)/);
});

test('doctor: green when ok, red when revoked / frozen / file not 600, info when unlinked', () => {
  assert.equal(ownerReport(base(), { now: 2, mode: 0o600 }).degraded, false);
  assert.equal(ownerReport({ ...base(), tokenStatus: 'revoked' }, { now: 2 }).degraded, true);
  assert.equal(ownerReport({ ...base(), frozen: { at: 1, seenId: '9' } }, { now: 2 }).degraded, true);
  assert.equal(ownerReport(base(), { now: 2, mode: 0o644 }).degraded, true);
  const un = ownerReport(null, { cliName: 'termtether-dev' });
  assert.equal(un.degraded, false);
  assert.match(un.lines.join('\n'), /termtether-dev owner link/);
  assert.match(ownerReport(base(), { now: 1 + 3 * 3600_000 }).lines.join('\n'), /no successful refresh/);
});

test('the infra deny overlay still wins over a GitHub-verified owner email', () => {
  const subs = ownerSubs('email:pin@z.io', base());
  const az = { subs, active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set() };
  assert.equal(evalSub(az, 'email:a@x.io', 100), 'ok');
  assert.equal(evalSub({ ...az, revokeSubs: new Set(['email:a@x.io']) }, 'email:a@x.io', 100), 'revoked-sub');
  assert.equal(evalSub({ ...az, active: false }, 'email:a@x.io', 100), 'suspended');
  assert.equal(evalSub({ ...az, superseded: true }, 'email:a@x.io', 100), 'superseded');
  assert.equal(evalSub({ ...az, revokeBefore: 200 }, 'email:a@x.io', 100), 'revoked-before');
  assert.equal(evalSub(az, 'email:stranger@x.io', 100), 'not-allowed');
});

test('a GitHub-verified KELVIN SIGN address never enters the set as the `k` address', () => {
  assert.equal(emailSub('Kevin@X.io'), 'email:kevin@x.io');
  assert.equal(emailSub('Kevin@x.io'), 'email:Kevin@x.io');
  const rec = { emails: [{ email: 'Kevin@x.io', verified: true }] };
  assert.equal(verifiedSubs(rec).has('email:kevin@x.io'), false);
  const az = { subs: ownerSubs('', rec), active: true, revokeSubs: new Set() };
  assert.equal(evalSub(az, 'email:kevin@x.io', 0), 'not-allowed');
  assert.ok(ownerSubs('email:Kevin@x.io', null).has('email:kevin@x.io'));
  assert.ok(!ownerSubs('email:Kevin@x.io', null).has('email:kevin@x.io'));
});

test('the owner set is re-read every 15 minutes, and early at most once a minute', () => {
  assert.equal(REFRESH_INTERVAL_MS, 15 * 60 * 1000);
  assert.equal(EARLY_REFRESH_MIN_MS, 60 * 1000);
});

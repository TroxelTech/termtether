import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'termtether.mjs');
const root = mkdtempSync(join(tmpdir(), 'tt-login-enroll-'));
test.after(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* empty */ } });

const FAKEBIN = join(root, 'bin');
mkdirSync(FAKEBIN);
for (const b of ['systemctl', 'sudo', 'launchctl']) writeFileSync(join(FAKEBIN, b), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const PRELOAD = join(root, 'mock-fetch.mjs');
writeFileSync(PRELOAD, `
import { appendFileSync } from 'node:fs';
if (process.env.MOCK_TTY === '1') for (const s of [process.stdin, process.stdout]) Object.defineProperty(s, 'isTTY', { value: true, configurable: true });
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  const method = init.method || 'GET';
  const headers = init.headers || {};
  appendFileSync(process.env.MOCK_LOG, JSON.stringify({ method, u, body: init.body || null, cred: headers['X-TT-Cred'] || headers['x-tt-cred'] || null }) + '\\n');
  const json = (o, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(o), json: async () => o });
  const legacy = process.env.MOCK_ENROLL === 'legacy';
  if (u.endsWith('/__enroll/start')) {
    if (legacy) return { ok: false, status: 404, text: async () => 'Not Found' };
    if (method === 'GET') return json({ status: 'error', reason: 'method_not_allowed' }, 405);
    if (process.env.MOCK_START_STATUS) return json({ status: 'error', reason: 'too many pending sign-ins for box1 from this network; wait 10 minutes or approve one' }, Number(process.env.MOCK_START_STATUS));
    return json({ request_id: 'RID-SECRET-0123456789', user_code: 'ABCD-EFGH', verification_uri: 'https://app.termtether.io/approve',
      verification_uri_complete: 'https://app.termtether.io/approve?code=ABCD-EFGH', expires_in: 600, interval: 0.01 });
  }
  if (u.endsWith('/__enroll/poll')) {
    if (legacy) return { ok: false, status: 404, text: async () => 'Not Found' };
    return json(process.env.MOCK_POLL ? JSON.parse(process.env.MOCK_POLL)
      : { status: 'authorized', handle: 'h', credential: 'NEWCRED', approver: process.env.MOCK_APPROVER || 'email:owner@x.io' });
  }
  if (u.includes('/__device/start')) return json({ poll_id: 'p1', verification_uri: 'https://github.com/login/device', user_code: 'WDJB-MJHT', expires_in: 899, interval: 0.01 });
  if (u.includes('/__device/poll')) return json({ status: 'authorized', handle: 'h', credential: 'NEWCRED', superseded: 0,
    owner: 'github:someone', owner_email: process.env.MOCK_OWNER_EMAIL || null });
  if (u.endsWith('/__device/self-revoke') && process.env.MOCK_REVOKE_OK) return json({ ok: true, revoked: true });
  return json({ error: 'mocked out' }, 503);
};
`);

let n = 0;
function box(relayEnv = null) {
  const cfg = join(root, 'cfg-' + (++n));
  mkdirSync(cfg, { recursive: true, mode: 0o700 });
  if (relayEnv != null) writeFileSync(join(cfg, 'relay.env'), relayEnv, { mode: 0o600 });
  return cfg;
}
function login(cfg, { flags = [], env = {}, input = '' } = {}) {
  const log = cfg + '.fetch.log';
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, ['--import', PRELOAD, CLI, 'login', 'h', ...flags], {
    encoding: 'utf8', input,
    env: { ...process.env, HOME: root, TT_CONFIG_DIR: cfg, TT_RELAY_ENV: join(cfg, 'relay.env'), TT_INSTALL_ROOT: join(root, 'no-install'),
      NO_COLOR: '1', MOCK_LOG: log, TT_PIN_FROM_AUTHZ: '', TT_OWNER: '', TT_AUTO_UPDATE: '',
      PATH: FAKEBIN + ':' + process.env.PATH, XDG_RUNTIME_DIR: join(root, 'no-bus'), ...env },
    timeout: 30000,
  });
  r.calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  r.paths = r.calls.map((c) => `${c.method} ${new URL(c.u).pathname}`);
  r.start = r.calls.find((c) => c.method === 'POST' && c.u.endsWith('/__enroll/start'));
  r.env = existsSync(join(cfg, 'relay.env')) ? readFileSync(join(cfg, 'relay.env'), 'utf8') : null;
  return r;
}
const FRESH = 'RELAY_BASE_DOMAIN=termtether.io\n';
const PINNED = 'RELAY_BASE_DOMAIN=termtether.io\nTT_HANDLE=h\nTT_CONNECTOR_CRED=OLDCRED\nTT_OWNER=email:owner@x.io\n';
const SAVED = /config after login failed/;

test('claim: --owner on a fresh box claims it before the request, and the approver is pinned', () => {
  const cfg = box(FRESH);
  const r = login(cfg, { flags: ['--owner', 'Owner@x.io'] });
  assert.match(r.stderr, SAVED, r.stdout + r.stderr);
  const body = JSON.parse(r.start.body);
  assert.equal(body.handle, 'h');
  assert.equal(body.pin, 'email:owner@x.io');
  assert.equal(body.change_from, undefined);
  assert.match(body.label, /^[A-Za-z0-9._-]{0,63}$/);
  assert.equal(body.os, process.platform);
  assert.match(r.env, /^TT_OWNER=email:owner@x\.io$/m);
  assert.match(r.env, /^TT_CONNECTOR_CRED=NEWCRED$/m);
  assert.match(r.stdout, /https:\/\/app\.termtether\.io\/approve\?code=ABCD-EFGH/);
  assert.match(r.stdout, /The page must show h\. It will ask you to pick this code out of three, or to type it/);
  assert.doesNotMatch(r.paths.join(' '), /__device/, 'the new infra never sees the device flow');
});

test('claim: the request_id is a secret: it is in the poll body and nowhere in the output', () => {
  const r = login(box(FRESH), { flags: ['--owner', 'owner@x.io'] });
  const poll = r.calls.find((c) => c.u.endsWith('/__enroll/poll'));
  assert.deepEqual(JSON.parse(poll.body), { request_id: 'RID-SECRET-0123456789' });
  assert.ok(!r.calls.some((c) => c.u.includes('RID-SECRET')), 'never in a URL');
  assert.doesNotMatch(r.stdout + r.stderr, /RID-SECRET/);
});

test('claim: an approver other than the claimed owner is refused and nothing is written', () => {
  const cfg = box(PINNED);
  const r = login(cfg, { env: { MOCK_APPROVER: 'email:evil@x.io' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /different account than the owner this box asked for/);
  assert.equal(JSON.parse(r.start.body).pin, 'email:owner@x.io', 'a re-login claims the pinned owner');
  assert.equal(r.env, PINNED, 'relay.env byte-identical');
  assert.ok(!r.paths.some((p) => p.includes('__authz')));
  const revoke = r.calls.filter((c) => c.u.endsWith('/__device/self-revoke'));
  assert.equal(revoke.length, 1);
  assert.equal(revoke[0].method, 'POST');
  assert.equal(new URL(revoke[0].u).origin, 'https://auth.termtether.io');
  assert.deepEqual(JSON.parse(revoke[0].body), { handle: 'h' });
  assert.equal(revoke[0].cred, 'NEWCRED');
  assert.equal(revoke[0].body.includes('NEWCRED'), false);
  assert.equal(revoke[0].u.includes('NEWCRED'), false);
  assert.doesNotMatch(r.stdout + r.stderr, /NEWCRED/);
  assert.match(r.stderr, /Could not confirm the credential this approval issued was retired.*Revoke the newest device for "h" on the dashboard/);
});

test('claim: a self-revoke infra confirms says the previous box is current again', () => {
  const r = login(box(PINNED), { env: { MOCK_APPROVER: 'email:evil@x.io', MOCK_REVOKE_OK: '1' } });
  assert.equal(r.status, 1);
  assert.equal(r.calls.filter((c) => c.u.endsWith('/__device/self-revoke')).length, 1);
  assert.match(r.stderr, /credential this approval issued was retired, so a previous box for "h" \(if any\) is current again/);
  assert.doesNotMatch(r.stderr, /Could not confirm/);
  assert.equal(r.env, PINNED);
});

test('claim: a pin mismatch with no credential still refuses and does not call self-revoke', () => {
  const cfg = box(PINNED);
  const r = login(cfg, { env: { MOCK_POLL: JSON.stringify({ status: 'authorized', handle: 'h', approver: 'email:evil@x.io' }) } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /different account/);
  assert.equal(r.calls.some((c) => c.u.includes('self-revoke')), false);
  assert.doesNotMatch(r.stderr, /credential this approval issued/, 'nothing was minted: nothing to report');
  assert.equal(r.env, PINNED);
});

function assertSelfRevokedOnce(r) {
  const revoke = r.calls.filter((c) => c.u.endsWith('/__device/self-revoke'));
  assert.equal(revoke.length, 1, r.paths.join(' '));
  assert.equal(revoke[0].method, 'POST');
  assert.equal(new URL(revoke[0].u).origin, 'https://auth.termtether.io');
  assert.deepEqual(JSON.parse(revoke[0].body), { handle: 'h' });
  assert.equal(revoke[0].cred, 'NEWCRED');
  assert.doesNotMatch(r.stdout + r.stderr, /NEWCRED/);
  assert.ok(!r.paths.some((p) => p.includes('__authz')));
  assert.match(r.stderr, /Could not confirm the credential this approval issued was retired/, 'the mock answers 503: the human is told');
}

test('claim: an authorized answer with no valid approver is refused and the minted cred is self-revoked', () => {
  for (const approver of ['', 'github:1']) {
    const cfg = box(PINNED);
    const r = login(cfg, { env: { MOCK_POLL: JSON.stringify({ status: 'authorized', handle: 'h', credential: 'NEWCRED', approver }) } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /named no valid approver/);
    assertSelfRevokedOnce(r);
    assert.equal(r.env, PINNED, 'relay.env byte-identical');
  }
});

test('claim: a "n" at the TTY confirm after approval self-revokes the minted cred', () => {
  const cfg = box(FRESH);
  const r = login(cfg, { env: { MOCK_TTY: '1', MOCK_APPROVER: 'email:me@x.io' }, input: 'n\n' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /nothing was saved/);
  assertSelfRevokedOnce(r);
  assert.equal(r.env, FRESH, 'relay.env untouched');
});

test('claim: a different --owner without --accept-new-owner (no TTY) is refused locally — infra is never contacted', () => {
  const cfg = box(PINNED);
  const r = login(cfg, { flags: ['--owner', 'new@x.io'] });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /names a different owner/);
  assert.deepEqual(r.calls, [], 'no request at all');
  assert.equal(r.env, PINNED);
});

test('claim: --owner new --accept-new-owner sends change_from and pins the new owner after its approval', () => {
  const cfg = box(PINNED);
  const r = login(cfg, { flags: ['--owner', 'new@x.io', '--accept-new-owner'], env: { MOCK_APPROVER: 'email:new@x.io' } });
  assert.match(r.stderr, SAVED, r.stdout + r.stderr);
  const body = JSON.parse(r.start.body);
  assert.equal(body.pin, 'email:new@x.io');
  assert.equal(body.change_from, 'email:owner@x.io');
  assert.match(r.env, /^TT_OWNER=email:new@x\.io$/m);
  assert.match(r.stdout, /owner changed: email:owner@x\.io -> email:new@x\.io/);
});

test('claim: a differing --owner on a TTY answered n is refused before any request', () => {
  const cfg = box(PINNED);
  const r = login(cfg, { flags: ['--owner', 'new@x.io'], env: { MOCK_TTY: '1' }, input: 'n\n' });
  assert.equal(r.status, 1);
  assert.deepEqual(r.calls, []);
  assert.equal(r.env, PINNED);
});

test('claim: TT_OWNER in the environment counts as --owner', () => {
  const r = login(box(FRESH), { env: { TT_OWNER: 'owner@x.io' } });
  assert.equal(JSON.parse(r.start.body).pin, 'email:owner@x.io');
});

test('claim: a stale TT_OWNER env on a PINNED box is ignored completely (new and legacy infra)', () => {
  const cfg = box(PINNED);
  const r = login(cfg, { env: { TT_OWNER: 'stale@x.io' } });
  assert.equal(JSON.parse(r.start.body).pin, 'email:owner@x.io', 'the claim is the relay.env pin, not the env');
  assert.equal(JSON.parse(r.start.body).change_from, undefined);
  assert.doesNotMatch(r.stderr, /different owner/);
  const strip = (x) => x.replace(/cfg-\d+/g, 'cfg').replace(/SHA256:[A-Za-z0-9_-]+/g, 'SHA256:<fp>');
  const withEnv = login(box(PINNED), { env: { TT_OWNER: 'stale@x.io', MOCK_ENROLL: 'legacy', MOCK_OWNER_EMAIL: 'owner@x.io' } });
  const without = login(box(PINNED), { env: { MOCK_ENROLL: 'legacy', MOCK_OWNER_EMAIL: 'owner@x.io' } });
  assert.deepEqual(withEnv.paths, without.paths);
  assert.equal(strip(withEnv.stdout), strip(without.stdout));
  assert.equal(strip(withEnv.stderr), strip(without.stderr));
  assert.equal(withEnv.env, without.env);
});

test('claim: an ENROLLED box with no pin ignores a TT_OWNER env too: it is never the on-box confirmation (new and legacy infra)', () => {
  const UNPINNED = 'RELAY_BASE_DOMAIN=termtether.io\nTT_HANDLE=h\nTT_CONNECTOR_CRED=OLDCRED\n';
  const r = login(box(UNPINNED), { env: { TT_OWNER: 'owner@x.io' } });
  assert.equal(r.status, 1);
  assert.deepEqual(r.paths, ['GET /__enroll/start']);
  assert.equal(r.env, UNPINNED);
  const strip = (x) => x.replace(/cfg-\d+/g, 'cfg');
  const withEnv = login(box(UNPINNED), { env: { TT_OWNER: 'owner@x.io', MOCK_ENROLL: 'legacy', MOCK_OWNER_EMAIL: 'owner@x.io' } });
  const without = login(box(UNPINNED), { env: { MOCK_ENROLL: 'legacy', MOCK_OWNER_EMAIL: 'owner@x.io' } });
  assert.match(withEnv.stderr, /already enrolled but has no pinned owner/);
  assert.deepEqual(withEnv.paths, without.paths);
  assert.equal(strip(withEnv.stdout), strip(without.stdout));
  assert.equal(strip(withEnv.stderr), strip(without.stderr));
  assert.equal(withEnv.env, UNPINNED);
});

test('claim: INERT — with no --owner and no TT_OWNER, legacy output and relay.env match a run that never saw /__enroll', () => {
  const r = login(box(PINNED), { env: { MOCK_ENROLL: 'legacy', MOCK_OWNER_EMAIL: 'evil@x.io' } });
  assert.deepEqual(r.paths, ['POST /__enroll/start', 'POST /__device/start', 'POST /__device/poll']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TermTether's answer names a different owner/);
  assert.match(r.stderr, /pinned owner: +email:owner@x\.io/);
  assert.equal(r.env, PINNED);
});

test('claim: no owner, no pin, no TTY on the new infra: refused with the command, no request created', () => {
  const cfg = box(FRESH);
  const r = login(cfg);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /login h --owner you@example\.com/);
  assert.deepEqual(r.paths, ['GET /__enroll/start'], 'only the probe, which creates nothing');
  assert.equal(r.env, FRESH);
});

test('claim: no owner, no pin, TTY: the approver is pinned only after a y on the box', () => {
  const yes = login(box(FRESH), { env: { MOCK_TTY: '1', MOCK_APPROVER: 'email:me@x.io' }, input: 'y\n' });
  assert.equal(JSON.parse(yes.start.body).pin, '');
  assert.match(yes.stdout, /Approved by email:me@x\.io — make this the owner of h\? \[y\/N\]/);
  assert.match(yes.env, /^TT_OWNER=email:me@x\.io$/m, yes.stdout + yes.stderr);
  const cfg = box(FRESH);
  const no = login(cfg, { env: { MOCK_TTY: '1', MOCK_APPROVER: 'email:me@x.io' }, input: 'n\n' });
  assert.equal(no.status, 1);
  assert.match(no.stderr, /nothing was saved/);
  assert.equal(no.env, FRESH, 'relay.env untouched');
});

test('denied, expired and error answers stop the login with nothing written', () => {
  for (const [poll, re] of [[{ status: 'denied' }, /approval refused in the browser/], [{ status: 'expired' }, /code expired/],
    [{ status: 'error', reason: 'terms not accepted', code: 'terms', terms_url: 'https://app.termtether.io/terms' }, /terms not accepted[\s\S]*\/terms/]]) {
    const cfg = box(PINNED);
    const r = login(cfg, { env: { MOCK_POLL: JSON.stringify(poll) } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, re);
    assert.equal(r.env, PINNED);
  }
});

test('a 429 start is reported and nothing is written', () => {
  const cfg = box(PINNED);
  const r = login(cfg, { env: { MOCK_START_STATUS: '429' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /too many pending sign-ins for box1 from this network/, 'the server\'s reason, not a fixed prefix');
  assert.equal(r.env, PINNED);
});

test('claim: INERT — infra without /__enroll/* gets exactly the device flow', () => {
  const r = login(box(FRESH), { env: { MOCK_ENROLL: 'legacy', MOCK_OWNER_EMAIL: 'owner@x.io' } });
  assert.deepEqual(r.paths.slice(0, 3), ['GET /__enroll/start', 'POST /__device/start', 'POST /__device/poll'], r.stdout + r.stderr);
  assert.match(r.stdout, /Then enter this code: +WDJB-MJHT/);
  assert.match(r.env, /^TT_OWNER=email:owner@x\.io$/m, 'the first-use pin, as before');
  const re = login(box(PINNED), { env: { MOCK_ENROLL: 'legacy', MOCK_OWNER_EMAIL: 'owner@x.io' } });
  assert.deepEqual(re.paths.slice(0, 2), ['POST /__enroll/start', 'POST /__device/start']);
});

test('claim: legacy with --owner refuses an approver other than the named owner', () => {
  const cfg = box(FRESH);
  const r = login(cfg, { flags: ['--owner', 'owner@x.io'], env: { MOCK_ENROLL: 'legacy', MOCK_OWNER_EMAIL: 'evil@x.io' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not the owner named on this box/);
  assert.equal(r.env, FRESH);
  const ok = login(box(FRESH), { flags: ['--owner', 'owner@x.io'], env: { MOCK_ENROLL: 'legacy', MOCK_OWNER_EMAIL: 'Owner@x.io' } });
  assert.match(ok.env, /^TT_OWNER=email:owner@x\.io$/m, ok.stdout + ok.stderr);
});

test('a github: --owner and a malformed --owner are refused before any request', () => {
  for (const v of ['github:alice', 'not-an-email']) {
    const r = login(box(FRESH), { flags: ['--owner', v] });
    assert.equal(r.status, 1);
    assert.deepEqual(r.calls, []);
  }
});

test('a fresh box (no identity file) creates one before the start and sends box_key/box_sig/box_sig_at', () => {
  const cfg = box(PINNED);
  const r = login(cfg);
  const b = JSON.parse(r.start.body);
  assert.deepEqual(Object.keys(b.box_key).sort(), ['crv', 'kty', 'x', 'y']);
  assert.equal(typeof b.box_sig, 'string');
  assert.ok(Number.isSafeInteger(b.box_sig_at));
  const id = JSON.parse(readFileSync(join(cfg, 'box-identity.json'), 'utf8'));
  assert.equal(b.box_key.x, id.pub.x);
});

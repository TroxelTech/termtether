import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync, createHash, verify, createPublicKey } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'termtether.mjs');
const root = mkdtempSync(join(tmpdir(), 'tt-login-reenroll-'));
test.after(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* empty */ } });

const FAKEBIN = join(root, 'bin');
mkdirSync(FAKEBIN);
for (const b of ['systemctl', 'sudo', 'launchctl']) writeFileSync(join(FAKEBIN, b), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const RID = '0123456789abcdef'.repeat(4);
const PRELOAD = join(root, 'mock-fetch.mjs');
writeFileSync(PRELOAD, `
import { appendFileSync } from 'node:fs';
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  const method = init.method || 'GET';
  const headers = init.headers || {};
  appendFileSync(process.env.MOCK_LOG, JSON.stringify({ method, u, body: init.body || null, cred: headers['X-TT-Cred'] || headers['x-tt-cred'] || null }) + '\\n');
  const json = (o, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(o), json: async () => o });
  if (u.endsWith('/__enroll/start')) {
    if (method === 'GET') return json({ status: 'error', reason: 'method_not_allowed' }, 405);
    return json({ request_id: '${RID}', user_code: 'ABCD-EFGH', verification_uri: 'https://app.termtether.io/approve',
      verification_uri_complete: 'https://app.termtether.io/approve?code=ABCD-EFGH', expires_in: 600, interval: 0.01 });
  }
  if (u.endsWith('/__enroll/poll')) {
    return json({ status: 'authorized', handle: 'h', credential: 'NEWCRED', approver: 'email:owner@x.io', ...JSON.parse(process.env.MOCK_SUP || '{}') });
  }
  if (u.endsWith('/__device/retire-previous') && process.env.MOCK_RETIRE) return json(JSON.parse(process.env.MOCK_RETIRE));
  return json({ error: 'mocked out' }, 503);
};
`);

const PINNED = 'RELAY_BASE_DOMAIN=termtether.io\nTT_HANDLE=h\nTT_CONNECTOR_CRED=OLDCRED\nTT_OWNER=email:owner@x.io\n';
let n = 0;
function box({ identity = true } = {}) {
  const cfg = join(root, 'cfg-' + (++n));
  mkdirSync(cfg, { recursive: true, mode: 0o700 });
  writeFileSync(join(cfg, 'relay.env'), PINNED, { mode: 0o600 });
  let fp = null, pub = null;
  if (identity) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    fp = 'SHA256:' + createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('base64url');
    pub = publicKey.export({ format: 'jwk' });
    writeFileSync(join(cfg, 'box-identity.json'), JSON.stringify({ v: 1, priv: privateKey.export({ format: 'jwk' }), pub, fp }), { mode: 0o600 });
  }
  return { cfg, fp, pub };
}
function login(cfg, env = {}) {
  const log = cfg + '.fetch.log';
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, ['--import', PRELOAD, CLI, 'login', 'h'], {
    encoding: 'utf8', input: '',
    env: { ...process.env, HOME: root, TT_CONFIG_DIR: cfg, TT_RELAY_ENV: join(cfg, 'relay.env'), TT_INSTALL_ROOT: join(root, 'no-install'),
      NO_COLOR: '1', MOCK_LOG: log, TT_PIN_FROM_AUTHZ: '', TT_OWNER: '', TT_AUTO_UPDATE: '', TT_IDENTITY_FILE: '',
      PATH: FAKEBIN + ':' + process.env.PATH, XDG_RUNTIME_DIR: join(root, 'no-bus'), ...env },
    timeout: 30000,
  });
  r.calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  r.poll = r.calls.find((c) => c.u.endsWith('/__enroll/poll'));
  r.start = r.calls.find((c) => c.method === 'POST' && c.u.endsWith('/__enroll/start'));
  r.retire = r.calls.filter((c) => c.u.endsWith('/__device/retire-previous'));
  r.env = readFileSync(join(cfg, 'relay.env'), 'utf8');
  r.out = r.stdout.split('\n').filter((l) => / on "h"/.test(l));
  return r;
}
const SAVED = /config after login failed/;

test('the poll carries a proof that verifies under this box\'s key, over tt-enroll-v1 + the request id', () => {
  const { cfg, pub } = box();
  const r = login(cfg);
  assert.match(r.stderr, SAVED, r.stdout + r.stderr);
  const body = JSON.parse(r.poll.body);
  assert.equal(body.request_id, RID);
  assert.deepEqual(body.box_key, { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y }, 'the public key only');
  const ok = verify('sha256', Buffer.from(`tt-enroll-v1\n${RID}`), { key: createPublicKey({ key: body.box_key, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
    Buffer.from(body.box_sig, 'base64url'));
  assert.equal(ok, true);
  assert.doesNotMatch(r.poll.body, /"d"/, 'the private key never leaves the box');
});

test('the start carries box_key, box_sig and box_sig_at that verify under the poll key', () => {
  const { cfg, pub } = box();
  const before = Math.floor(Date.now() / 1000);
  const r = login(cfg);
  assert.match(r.stderr, SAVED, r.stdout + r.stderr);
  const b = JSON.parse(r.start.body);
  assert.deepEqual(b.box_key, { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y });
  assert.ok(Number.isSafeInteger(b.box_sig_at) && b.box_sig_at >= before - 5 && b.box_sig_at <= before + 60);
  const ok = verify('sha256', Buffer.from(`tt-enroll-start-v1\nh\n${b.box_sig_at}`), { key: createPublicKey({ key: b.box_key, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
    Buffer.from(b.box_sig, 'base64url'));
  assert.equal(ok, true);
  assert.deepEqual(b.box_key, JSON.parse(r.poll.body).box_key, 'start and poll prove the same key');
  assert.doesNotMatch(r.start.body, /"d"|SHA256:/, 'no private key, and no fingerprint on the wire');
  assert.doesNotMatch(r.start.u, /SHA256|fp=/, 'never in the URL');
});

test('a garbage identity file: the start has no proof fields and login still starts', () => {
  const { cfg } = box({ identity: false });
  writeFileSync(join(cfg, 'box-identity.json'), 'not-json', { mode: 0o600 });
  const r = login(cfg);
  assert.match(r.stderr, SAVED, r.stdout + r.stderr);
  const b = JSON.parse(r.start.body);
  assert.equal(b.handle, 'h');
  for (const k of ['box_key', 'box_sig', 'box_sig_at']) assert.equal(k in b, false);
});

test('no identity file: login creates one and the poll proves it', () => {
  const { cfg } = box({ identity: false });
  const r = login(cfg);
  assert.match(r.stderr, SAVED, r.stdout + r.stderr);
  const idPath = join(cfg, 'box-identity.json');
  assert.equal(existsSync(idPath), true);
  assert.equal(statSync(idPath).mode & 0o777, 0o600);
  const id = JSON.parse(readFileSync(idPath, 'utf8'));
  const body = JSON.parse(r.poll.body);
  assert.equal(body.request_id, RID);
  assert.deepEqual(body.box_key, { kty: 'EC', crv: 'P-256', x: id.pub.x, y: id.pub.y }, 'the public key only');
  const ok = verify('sha256', Buffer.from(`tt-enroll-v1\n${RID}`), { key: createPublicKey({ key: body.box_key, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
    Buffer.from(body.box_sig, 'base64url'));
  assert.equal(ok, true);
  assert.doesNotMatch(r.poll.body, /"d"/, 'the private key never leaves the box');
});

test('a present garbage identity file is not replaced, and the poll has no proof', () => {
  const { cfg } = box({ identity: false });
  const idPath = join(cfg, 'box-identity.json');
  writeFileSync(idPath, 'not-json', { mode: 0o600 });
  const r = login(cfg);
  assert.match(r.stderr, SAVED, r.stdout + r.stderr);
  assert.equal(readFileSync(idPath, 'utf8'), 'not-json');
  assert.deepEqual(JSON.parse(r.poll.body), { request_id: RID });
});

test('same box re-enrolls: after the save, it retires its previous session with the NEW credential and says so', () => {
  const { cfg } = box();
  const r = login(cfg, { MOCK_SUP: JSON.stringify({ superseded: 1, supersededSameBox: 1, supersededOtherBox: 0, supersededUnknown: 0, supersededRevokeAt: '2026-12-06T10:00:00.000Z' }),
    MOCK_RETIRE: JSON.stringify({ ok: true, revoked: 1 }) });
  assert.match(r.stderr, SAVED, r.stdout + r.stderr);
  assert.match(r.env, /^TT_CONNECTOR_CRED=NEWCRED$/m, 'saved first');
  assert.equal(r.retire.length, 1);
  assert.equal(r.retire[0].cred, 'NEWCRED');
  assert.equal(new URL(r.retire[0].u).origin, 'https://auth.termtether.io');
  assert.deepEqual(JSON.parse(r.retire[0].body), { handle: 'h' });
  const pollAt = r.calls.indexOf(r.poll), retireAt = r.calls.indexOf(r.retire[0]);
  assert.ok(retireAt > pollAt);
  assert.ok(!r.calls.slice(retireAt).some((c) => c.u.includes('/__enroll/')), 'the retire is the last enroll step');
  assert.deepEqual(r.out, ['  revoked the previous session of this box on "h": its old credential no longer works']);
  assert.doesNotMatch(r.stdout, /superseded 1 box\(es\)/);
});

test('the retire fails (older infra or a blip): the previous session is reported as switched off, not revoked', () => {
  const { cfg } = box();
  const r = login(cfg, { MOCK_SUP: JSON.stringify({ superseded: 1, supersededSameBox: 1, supersededOtherBox: 0, supersededUnknown: 0 }) });
  assert.equal(r.retire.length, 1);
  assert.deepEqual(r.out, ['  the previous session of this box on "h": no longer serving, revoked automatically 30 days after it was replaced']);
});

test('another box: no retire call, and the line says it may still be running and how to bring it back', () => {
  const { cfg } = box();
  const r = login(cfg, { MOCK_SUP: JSON.stringify({ superseded: 1, supersededSameBox: 0, supersededOtherBox: 1, supersededUnknown: 0, supersededRevokeAt: '2026-12-06T10:00:00.000Z' }) });
  assert.equal(r.retire.length, 0);
  assert.deepEqual(r.out, ['  another box on "h" is switched off but may still be running: the relay refuses it; revoked automatically on or after 2026-12-06'
    + ' (to bring one back before then, revoke this box at app.termtether.io)']);
});

test('a refused approval never retires the previous session: the box keeps its old credential', () => {
  const { cfg } = box();
  const r = login(cfg, { MOCK_SUP: JSON.stringify({ approver: 'email:intruder@x.io', superseded: 1, supersededSameBox: 1, supersededOtherBox: 0, supersededUnknown: 0 }),
    MOCK_RETIRE: JSON.stringify({ ok: true, revoked: 1 }) });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stderr, SAVED);
  assert.equal(r.retire.length, 0);
  assert.match(r.env, /^TT_CONNECTOR_CRED=OLDCRED$/m);
});

test('an unknown box (legacy row) keeps today\'s line, labelled unknown; an older infra gets the old line', () => {
  const { cfg } = box();
  const r = login(cfg, { MOCK_SUP: JSON.stringify({ superseded: 1, supersededSameBox: 0, supersededOtherBox: 0, supersededUnknown: 1, supersededRevokeAt: '2026-12-06T10:00:00.000Z' }) });
  assert.equal(r.retire.length, 0);
  assert.deepEqual(r.out, ['  superseded 1 unknown box(es) on "h": no longer serving; revoked automatically on or after 2026-12-06 (to bring one back before then, revoke this box at app.termtether.io)']);
  const old = login(box().cfg, { MOCK_SUP: JSON.stringify({ superseded: 1, supersededRevokeAt: '2026-12-06T10:00:00.000Z' }) });
  assert.equal(old.retire.length, 0);
  assert.deepEqual(old.out, ['  superseded 1 box(es) on "h": no longer serving; revoked automatically on or after 2026-12-06 (to bring one back before then, revoke this box at app.termtether.io)']);
});

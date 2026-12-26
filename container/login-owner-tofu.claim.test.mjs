import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync, readdirSync, symlinkSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import './scratch-home.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'termtether.mjs');
const root = mkdtempSync(join(tmpdir(), 'tt-login-tofu-'));
test.after(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* empty */ } });

const FAKEBIN = join(root, 'bin');
mkdirSync(FAKEBIN);
for (const b of ['systemctl', 'sudo', 'launchctl']) writeFileSync(join(FAKEBIN, b), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const PRELOAD = join(root, 'mock-fetch.mjs');
writeFileSync(PRELOAD, `
import { appendFileSync } from 'node:fs';
globalThis.fetch = async (url) => {
  const u = String(url);
  appendFileSync(process.env.MOCK_LOG, u + '\\n');
  const json = (o, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(o), json: async () => o });
  // MOCK_START / MOCK_POLL (JSON) replace the device-flow answers outright (hostile fields).
  if (u.includes('/__device/start')) return json(process.env.MOCK_START ? JSON.parse(process.env.MOCK_START)
    : { poll_id: 'p1', verification_uri: 'https://github.com/login/device', user_code: 'WDJB-MJHT', expires_in: 899, interval: 0.01 });
  if (u.includes('/__device/poll')) return json(process.env.MOCK_POLL ? JSON.parse(process.env.MOCK_POLL)
    : { status: 'authorized', handle: 'h', credential: 'NEWCRED', superseded: 1,
      owner: process.env.MOCK_OWNER || null, owner_email: process.env.MOCK_OWNER_EMAIL || null });
  // /__authz answers an infra-chosen owner when the test asks for one (no oidc, so ensureConfig stops with
  // "refusing to boot without a trust root" before any restart); otherwise it fails.
  if (u.includes('/__authz') && process.env.MOCK_AUTHZ_OWNER) return json({ owner: process.env.MOCK_AUTHZ_OWNER, active: true, subs: [] });
  return json({ error: 'mocked out' }, 503);
};
`);

let n = 0;
function box({ relayEnv = null, link = null } = {}) {
  const cfg = join(root, 'cfg-' + (++n));
  mkdirSync(cfg, { recursive: true, mode: 0o700 });
  if (relayEnv != null) writeFileSync(join(cfg, 'relay.env'), relayEnv, { mode: 0o600 });
  if (link) writeFileSync(join(cfg, 'github-owner.json'), JSON.stringify(link), { mode: 0o600 });
  return cfg;
}
function login(cfg, { ownerEmail = '', owner = 'github:someone', flags = [], authzOwner = '', handle = 'h', relayEnvPath = join(cfg, 'relay.env'), env = {} } = {}) {
  const log = cfg + '.fetch.log';
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, ['--import', PRELOAD, CLI, 'login', handle, ...flags], {
    encoding: 'utf8', input: '',
    env: { ...process.env, HOME: root, TT_CONFIG_DIR: cfg, TT_RELAY_ENV: relayEnvPath, TT_INSTALL_ROOT: join(root, 'no-install'),
      NO_COLOR: '1', MOCK_LOG: log, MOCK_OWNER: owner, MOCK_OWNER_EMAIL: ownerEmail, MOCK_AUTHZ_OWNER: authzOwner, TT_PIN_FROM_AUTHZ: '',
      PATH: FAKEBIN + ':' + process.env.PATH, XDG_RUNTIME_DIR: join(root, 'no-bus'), ...env },
    timeout: 30000,
  });
  r.fetched = readFileSync(log, 'utf8');
  r.env = existsSync(relayEnvPath) ? readFileSync(relayEnvPath, 'utf8') : null;
  return r;
}
const PINNED = 'RELAY_BASE_DOMAIN=termtether.io\nTT_HANDLE=h\nTT_CONNECTOR_CRED=OLDCRED\nTT_OWNER=email:owner@x.io\n';
const LINK = { v: 1, github_id: 42, login: 'alice', token: 'gho_T', scope: 'read:user,user:email',
  emails: [{ email: 'second@x.io', verified: true }, { email: 'unverified@x.io', verified: false }] };

test('claim: a different owner from infra is refused unless confirmed on the box — a different owner from infra is refused BEFORE anything is written; relay.env byte-identical', () => {
  const cfg = box({ relayEnv: PINNED });
  const r = login(cfg, { ownerEmail: 'evil@x.io' });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /pinned to email:owner@x\.io/, 'the preflight note appears before the code');
  assert.match(r.stderr, /login REFUSED/);
  assert.match(r.stderr, /pinned owner: +email:owner@x\.io/);
  assert.match(r.stderr, /new owner: +email:evil@x\.io/);
  assert.match(r.stderr, /--accept-new-owner/);
  assert.equal(r.env, PINNED, 'credential, handle and pin untouched');
  assert.doesNotMatch(r.fetched, /__authz|__acme/, 'the box did not act on the new authorization');
  assert.doesNotMatch(r.stdout, /enrolled/);
});

test('same-owner re-login needs no extra step and keeps the pin', () => {
  const cfg = box({ relayEnv: PINNED });
  const r = login(cfg, { ownerEmail: 'OWNER@x.io' });
  assert.doesNotMatch(r.stderr, /REFUSED/);
  assert.match(r.stdout, /enrolled "h" \(owner: email:owner@x\.io\)/);
  assert.match(r.env, /^TT_CONNECTOR_CRED=NEWCRED$/m);
  assert.match(r.env, /^TT_OWNER=email:owner@x\.io$/m);
  assert.match(r.fetched, /__authz/, 'went on to config (mock fails it, so no restart)');
});

test('--accept-new-owner is the local confirmation and replaces the pin', () => {
  const cfg = box({ relayEnv: PINNED });
  const r = login(cfg, { ownerEmail: 'new@x.io', flags: ['--accept-new-owner'] });
  assert.doesNotMatch(r.stderr, /REFUSED/);
  assert.match(r.stdout, /owner changed: email:owner@x\.io -> email:new@x\.io \(confirmed on this box\)/);
  assert.match(r.env, /^TT_OWNER=email:new@x\.io$/m);
});

test('the flag before the handle works too', () => {
  const cfg = box({ relayEnv: PINNED });
  const log = join(cfg, 'fetch.log'); writeFileSync(log, '');
  const r = spawnSync(process.execPath, ['--import', PRELOAD, CLI, 'login', '--accept-new-owner', 'h'], {
    encoding: 'utf8', input: '',
    env: { ...process.env, HOME: root, TT_CONFIG_DIR: cfg, TT_RELAY_ENV: join(cfg, 'relay.env'), TT_INSTALL_ROOT: join(root, 'no-install'), NO_COLOR: '1', MOCK_LOG: log, MOCK_OWNER_EMAIL: 'new@x.io',
      PATH: FAKEBIN + ':' + process.env.PATH, XDG_RUNTIME_DIR: join(root, 'no-bus') },
    timeout: 30000,
  });
  assert.match(readFileSync(log, 'utf8'), /__device\/start\?handle=h\b/);
  assert.match(readFileSync(join(cfg, 'relay.env'), 'utf8'), /^TT_OWNER=email:new@x\.io$/m, r.stderr);
});

test('first login on an un-owned box pins what infra says (trust on first use)', () => {
  const cfg = box();
  const r = login(cfg, { ownerEmail: 'First@x.io' });
  assert.doesNotMatch(r.stderr, /REFUSED/);
  assert.doesNotMatch(r.stdout, /pinned to/, 'no preflight note on a fresh box');
  assert.match(r.env, /^TT_OWNER=email:first@x\.io$/m);
});

test('linked box: a verified email of the linked account is the same owner; others still refused', () => {
  const ok = box({ relayEnv: PINNED, link: LINK });
  const r = login(ok, { ownerEmail: 'second@x.io' });
  assert.doesNotMatch(r.stderr, /REFUSED/);
  assert.match(r.env, /^TT_OWNER=email:owner@x\.io$/m, 'an alias of the same owner does not rewrite the pin');
  assert.ok(existsSync(join(ok, 'github-owner.json')));

  const bad = box({ relayEnv: PINNED, link: LINK });
  const r2 = login(bad, { ownerEmail: 'unverified@x.io' });
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /login REFUSED/);
  assert.match(r2.stderr, /GitHub identities of linked alice/);
  assert.ok(!r2.stderr.includes('second@x.io'), 'never prints an address from the GitHub list');
  assert.equal(r2.env, PINNED);
});

test('accepting a new owner on a linked box removes the previous owner\'s link', () => {
  const cfg = box({ relayEnv: PINNED, link: LINK });
  const r = login(cfg, { ownerEmail: 'new@x.io', flags: ['--accept-new-owner'] });
  assert.match(r.stdout, /unlinked GitHub alice: it belonged to the previous owner/);
  assert.ok(!existsSync(join(cfg, 'github-owner.json')));
  assert.match(r.env, /^TT_OWNER=email:new@x\.io$/m);
});

test('an answer with no owner at all keeps the existing pin', () => {
  const cfg = box({ relayEnv: PINNED });
  const r = login(cfg, { ownerEmail: '', owner: '' });
  assert.doesNotMatch(r.stderr, /REFUSED/);
  assert.match(r.env, /^TT_OWNER=email:owner@x\.io$/m);
});

const ENROLLED_NO_PIN = 'RELAY_BASE_DOMAIN=termtether.io\nTT_HANDLE=h\nTT_CONNECTOR_CRED=OLDCRED\n';
test('linked box, no TT_OWNER, infra names a linked email: pinned from the link side, never /__authz', () => {
  const cfg = box({ relayEnv: ENROLLED_NO_PIN, link: LINK });
  const r = login(cfg, { ownerEmail: 'second@x.io', authzOwner: 'github:evil' });
  assert.doesNotMatch(r.env, /github:evil/, r.stdout + r.stderr);
  assert.match(r.env, /^TT_OWNER=email:second@x\.io$/m);
});

test('linked box, no TT_OWNER, infra names nobody: pins the linked github id, never /__authz', () => {
  const cfg = box({ relayEnv: ENROLLED_NO_PIN, link: LINK });
  const r = login(cfg, { ownerEmail: '', owner: '', authzOwner: 'github:evil' });
  assert.doesNotMatch(r.env, /github:evil/, r.stdout + r.stderr);
  assert.match(r.env, /^TT_OWNER=github:42$/m);
});

test('enrolled box with no pin: refused without a local confirm, relay.env byte-identical', () => {
  const cfg = box({ relayEnv: ENROLLED_NO_PIN });
  const r = login(cfg, { ownerEmail: 'evil@x.io', authzOwner: 'github:evil' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /already enrolled but has NO pinned owner/, 'warned before the code');
  assert.match(r.stderr, /login REFUSED: this box is already enrolled but has no pinned owner/);
  assert.equal(r.env, ENROLLED_NO_PIN);
  assert.doesNotMatch(r.fetched, /__authz/);
});

test('enrolled box with no pin: --accept-new-owner pins the named owner, still never /__authz\'s', () => {
  const cfg = box({ relayEnv: ENROLLED_NO_PIN });
  const r = login(cfg, { ownerEmail: 'me@x.io', authzOwner: 'github:evil', flags: ['--accept-new-owner'] });
  assert.match(r.stdout, /owner pinned: email:me@x\.io \(this enrolled box had none; confirmed on this box\)/);
  assert.match(r.env, /^TT_OWNER=email:me@x\.io$/m);
});

test('accept-new-owner on a linked box fails closed when the old link cannot be removed', () => {
  const cfg = box({ link: LINK });
  const envDir = join(root, 'env-' + n);
  mkdirSync(envDir, { mode: 0o700 });
  const relayEnvPath = join(envDir, 'relay.env');
  writeFileSync(relayEnvPath, PINNED, { mode: 0o600 });
  chmodSync(cfg, 0o500);
  try {
    const r = login(cfg, { ownerEmail: 'new@x.io', flags: ['--accept-new-owner'], relayEnvPath });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /could not save the new enrollment: EACCES.*nothing was changed/);
    assert.equal(r.env, PINNED, 'the new pin was NOT written');
    assert.ok(existsSync(join(cfg, 'github-owner.json')));
  } finally { chmodSync(cfg, 0o700); }
});

test('linked box, no TT_OWNER, infra names github:<login>: pins github:<id>, never the login', () => {
  const cfg = box({ relayEnv: ENROLLED_NO_PIN, link: LINK });
  const r = login(cfg, { ownerEmail: '', owner: 'github:Alice', authzOwner: 'github:evil' });
  assert.doesNotMatch(r.stderr, /REFUSED/, r.stderr);
  assert.match(r.env, /^TT_OWNER=github:42$/m);
  assert.doesNotMatch(r.env, /github:alice|github:evil/i);
});

test('an unparseable relay.env is refused before infra is contacted at all; nothing written', () => {
  const BAD = PINNED + 'this line is not KEY=value\n';
  const cfg = box({ relayEnv: BAD });
  const r = login(cfg, { ownerEmail: 'evil@x.io' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /login REFUSED: .*relay\.env cannot be read unambiguously \(line 5 is not KEY=value\)/);
  assert.match(r.stderr, /Nothing was started and nothing was changed/);
  assert.doesNotMatch(r.stderr, /^\s+at /m, 'a readable refusal, not a stack trace');
  assert.ok(!r.stderr.includes('OLDCRED'), 'never prints a value from the file');
  assert.equal(r.fetched, '', 'no /__device/start: the live enrolment was not superseded');
  assert.equal(r.env, BAD, 'relay.env byte-identical');
});

function doctor(cfg, { authzOwner = 'github:evil', pinFromAuthz = '1' } = {}) {
  const log = cfg + '.fetch.log';
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, ['--import', PRELOAD, CLI, 'doctor'], {
    encoding: 'utf8', input: '',
    env: { ...process.env, HOME: root, TT_CONFIG_DIR: cfg, TT_RELAY_ENV: join(cfg, 'relay.env'), TT_INSTALL_ROOT: join(root, 'no-install'),
      NO_COLOR: '1', MOCK_LOG: log, MOCK_AUTHZ_OWNER: authzOwner, TT_PIN_FROM_AUTHZ: pinFromAuthz,
      PATH: FAKEBIN + ':' + process.env.PATH, XDG_RUNTIME_DIR: join(root, 'no-bus') },
    timeout: 30000,
  });
  r.fetched = readFileSync(log, 'utf8');
  r.env = readFileSync(join(cfg, 'relay.env'), 'utf8');
  return r;
}

test('TT_PIN_FROM_AUTHZ=1 doctor on a linked box with no TT_OWNER never pins /__authz\'s owner', () => {
  const cfg = box({ relayEnv: ENROLLED_NO_PIN, link: LINK });
  const r = doctor(cfg);
  assert.match(r.fetched, /__authz/, 'the check ran against the mock');
  assert.match(r.stdout, /config OK \(owner pinned by the GitHub link, github:42;/, r.stdout + r.stderr);
  assert.doesNotMatch(r.env, /TT_OWNER/, 'nothing written by a background run');
});

test('TT_PIN_FROM_AUTHZ=1 doctor on a truly un-owned box still pins /__authz\'s owner (the opt-in)', () => {
  const cfg = box({ relayEnv: ENROLLED_NO_PIN });
  const r = doctor(cfg);
  assert.match(r.stdout, /pinned owner: github:evil +← trust root, from TT_PIN_FROM_AUTHZ/, r.stdout + r.stderr);
  assert.match(r.env, /^TT_OWNER=github:evil$/m);
});

test('a handle relay.env would refuse is refused before infra is contacted; nothing written', () => {
  const cfg = box({ relayEnv: PINNED });
  const r = login(cfg, { ownerEmail: 'owner@x.io', handle: 'h;x' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /login REFUSED: the handle "?h;x"? cannot be saved in .*relay\.env \(value contains a shell metacharacter\)/);
  assert.doesNotMatch(r.stderr, /^\s+at /m, 'a readable refusal, not a stack trace');
  assert.equal(r.fetched, '', 'no /__device/start: the live enrolment was not superseded');
  assert.equal(r.env, PINNED);
});

test('a config directory this user cannot write is refused before infra is contacted', () => {
  const cfg = box({ relayEnv: PINNED });
  chmodSync(cfg, 0o500);
  try {
    const r = login(cfg, { ownerEmail: 'owner@x.io' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /login REFUSED: cannot write to .*cfg-\d+ \(EACCES\)/);
    assert.equal(r.fetched, '', 'no /__device/start');
    assert.equal(r.env, PINNED);
  } finally { chmodSync(cfg, 0o700); }
});

test('un-pinned box whose owner-tofu.mjs will not load: doctor fails closed, /__authz never pins the owner', () => {
  const stage = join(root, 'broken-install');
  mkdirSync(join(stage, 'mobilebar'), { recursive: true });
  for (const f of readdirSync(HERE)) {
    if (f.endsWith('.mjs') && f !== 'termtether.mjs') symlinkSync(join(HERE, f), join(stage, f));
  }
  for (const f of readdirSync(join(HERE, 'mobilebar'))) {
    if (f !== 'owner-tofu.mjs') symlinkSync(join(HERE, 'mobilebar', f), join(stage, 'mobilebar', f));
  }
  writeFileSync(join(stage, 'mobilebar', 'owner-tofu.mjs'), "throw new Error('broken install');\n");
  copyFileSync(CLI, join(stage, 'termtether.mjs'));
  const cfg = box({ relayEnv: ENROLLED_NO_PIN });
  const log = cfg + '.fetch.log';
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, ['--import', PRELOAD, join(stage, 'termtether.mjs'), 'doctor'], {
    encoding: 'utf8', input: '',
    env: { ...process.env, HOME: root, TT_CONFIG_DIR: cfg, TT_RELAY_ENV: join(cfg, 'relay.env'), TT_INSTALL_ROOT: stage,
      NO_COLOR: '1', MOCK_LOG: log, MOCK_AUTHZ_OWNER: 'github:evil', TT_PIN_FROM_AUTHZ: '1',
      PATH: FAKEBIN + ':' + process.env.PATH, XDG_RUNTIME_DIR: join(root, 'no-bus') },
    timeout: 30000,
  });
  assert.match(readFileSync(log, 'utf8'), /__authz/, 'the check ran against the mock');
  assert.match(r.stdout + r.stderr, /owner is NOT pinned, and mobilebar\/owner-tofu\.mjs did not load/, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /pinned owner: github:evil/);
  assert.equal(readFileSync(join(cfg, 'relay.env'), 'utf8'), ENROLLED_NO_PIN, 'nothing written');
});

const RAW = /[\x1b\u009b‮]/;
const clean = (r) => assert.doesNotMatch(r.stdout + r.stderr, RAW, JSON.stringify(r.stdout + r.stderr));

test('the device-code URL and code are shown escaped, and so is the failure reason and status', () => {
  const cfg = box({ relayEnv: PINNED });
  const r = login(cfg, { env: {
    MOCK_START: JSON.stringify({ poll_id: 'p1', verification_uri: 'https://github.com/login/device\x1b[2K‮', user_code: 'WDJB\u009b2K-MJHT', expires_in: 899, interval: 0.01 }),
    MOCK_POLL: JSON.stringify({ status: 'denied‮', reason: 'nope\x1b]0;x\x07\u009b' }) } });
  assert.equal(r.status, 1);
  clean(r);
  assert.ok(r.stdout.includes('  "https://github.com/login/device\\u001b[2K\\u202e"\n'), r.stdout);
  assert.ok(r.stdout.includes('Then enter this code:  "WDJB\\u009b2K-MJHT"'), r.stdout);
  assert.ok(r.stderr.includes('login "denied\\u202e": "nope\\u001b]0;x\\u0007\\u009b"'), r.stderr);
  assert.equal(r.env, PINNED);
});

test('a device start failure reason is shown escaped', () => {
  const cfg = box({ relayEnv: PINNED });
  const r = login(cfg, { env: { MOCK_START: JSON.stringify({ reason: 'rate\x1b[2K\u009b‮limited' }) } });
  assert.equal(r.status, 1);
  clean(r);
  assert.ok(r.stderr.includes('device start failed: "rate\\u001b[2K\\u009b\\u202elimited"'), r.stderr);
});

test('a confirmed owner change shows the new owner escaped', () => {
  const cfg = box({ relayEnv: PINNED });
  const r = login(cfg, { ownerEmail: 'new\u009b@x‮.io', flags: ['--accept-new-owner'] });
  clean(r);
  assert.ok(r.stdout.includes('owner changed: email:owner@x.io -> "email:new\\u009b@x\\u202e.io" (confirmed on this box)'), r.stdout);
});

test('an owner adopted on an enrolled box with none is shown escaped', () => {
  const cfg = box({ relayEnv: ENROLLED_NO_PIN });
  const r = login(cfg, { ownerEmail: 'me\u009b@x‮.io', flags: ['--accept-new-owner'] });
  clean(r);
  assert.ok(r.stdout.includes('owner pinned: "email:me\\u009b@x\\u202e.io" (this enrolled box had none'), r.stdout);
});

test('the TT_PIN_FROM_AUTHZ owner backfill shows /__authz\'s owner escaped', () => {
  const cfg = box({ relayEnv: ENROLLED_NO_PIN });
  const r = doctor(cfg, { authzOwner: 'github:evil\u009b‮' });
  clean(r);
  assert.ok(r.stdout.includes('pinned owner: "github:evil\\u009b\\u202e"   ← trust root, from TT_PIN_FROM_AUTHZ'), r.stdout + r.stderr);
});

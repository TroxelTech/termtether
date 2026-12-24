import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { sessionDir } from './mobilebar/enroll-session.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'termtether.mjs');
const root = mkdtempSync(join(tmpdir(), 'tt-enroll-hint-'));
test.after(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* empty */ } });

const FAKEBIN = join(root, 'bin');
mkdirSync(FAKEBIN);
for (const b of ['systemctl', 'sudo', 'launchctl']) writeFileSync(join(FAKEBIN, b), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const PRELOAD = join(root, 'mock-fetch.mjs');
writeFileSync(PRELOAD, `
import { appendFileSync } from 'node:fs';
if (process.env.MOCK_TTY === '1') {
  for (const s of [process.stdin, process.stdout]) Object.defineProperty(s, 'isTTY', { value: true, configurable: true });
  // The hidden ticket prompt needs raw mode; a pipe has none, so record it the way a terminal would.
  let raw = false;
  Object.defineProperty(process.stdin, 'isRaw', { get: () => raw, configurable: true });
  process.stdin.setRawMode = (on) => { raw = !!on; return process.stdin; };
}
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  const method = init.method || 'GET';
  const hdr = init.headers || {};
  appendFileSync(process.env.MOCK_LOG, JSON.stringify({ method, u, body: init.body || null, cred: hdr['X-TT-Cred'] || hdr['x-tt-cred'] || null }) + '\\n');
  const json = (o, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(o) });
  if (u.endsWith('/__enroll/redeem')) {
    return json({ session_id: 'ab'.repeat(32), handle: 'mal', kind: 'first', owner_hint: process.env.MOCK_HINT || null,
      expires_at: Math.floor(Date.now() / 1000) + 3600 });
  }
  if (u.endsWith('/__enroll/start')) {
    return json({ request_id: 'RID-SECRET-0123456789', handle: 'mal', confirm_url: 'https://termtether.io/dashboard/confirm?r=ABCD',
      user_code: 'ABCD', verification_uri_complete: 'https://termtether.io/approve?code=ABCD', expires_in: 600, interval: 0.01, kind: 'first' });
  }
  if (u.endsWith('/__device/release')) {
    const st = Number(process.env.MOCK_RELEASE || 200);
    return json({ ok: st === 200, released: st === 200 }, st);
  }
  if (u.endsWith('/__enroll/poll')) {
    return json({ status: 'authorized', handle: 'mal', credential: 'NEWCRED', approver: process.env.MOCK_APPROVER || 'email:mallory@example.net' });
  }
  return json({ error: 'mocked out' }, 503);
};
`);

const FRESH = 'RELAY_BASE_DOMAIN=termtether.io\n';
const PINNED = 'RELAY_BASE_DOMAIN=termtether.io\nTT_HANDLE=mal\nTT_CONNECTOR_CRED=OLDCRED\nTT_OWNER=email:owner@x.io\n';
const SAVED = /config after login failed/;
let n = 0;
async function enroll({ relayEnv = FRESH, args = [], env = {}, input = '' } = {}) {
  const cfg = join(root, 'cfg-' + (++n));
  mkdirSync(cfg, { recursive: true, mode: 0o700 });
  writeFileSync(join(cfg, 'relay.env'), relayEnv, { mode: 0o600 });
  const home = join(cfg, 'home');
  mkdirSync(home, { recursive: true });
  const log = cfg + '.fetch.log';
  writeFileSync(log, '');
  const t = 'tte_' + randomBytes(32).toString('base64url');
  const child = spawn(process.execPath, ['--import', PRELOAD, CLI, 'enroll', ...args], {
    env: {
      ...process.env, HOME: home, TT_CONFIG_DIR: cfg, TT_RELAY_ENV: join(cfg, 'relay.env'),
      TT_INSTALL_ROOT: join(root, 'no-install'), NO_COLOR: '1', MOCK_LOG: log, MOCK_HINT: 'mallory@example.net',
      TT_PIN_FROM_AUTHZ: '', TT_OWNER: '', TT_AUTO_UPDATE: '', TT_HANDLE: '',
      PATH: FAKEBIN + ':' + process.env.PATH, XDG_RUNTIME_DIR: join(root, 'no-bus'), ...env,
    },
  });
  const tty = (env.MOCK_TTY || '') === '1';
  const r = { stdout: '', stderr: '', status: null };
  let sentTicket = false;
  let sentAnswer = false;
  const sendTicket = () => {
    sentTicket = true;
    child.stdin.write(`${t}\n`);
    if (!input) child.stdin.end();
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    r.stdout += d;
    if (input && sentTicket && !sentAnswer && /\[(?:Y\/n|y\/N)\]/.test(r.stdout)) {
      sentAnswer = true;
      child.stdin.end(input);
    }
  });
  child.stderr.on('data', (d) => {
    r.stderr += d;
    if (tty && !sentTicket && r.stderr.includes('Setup ticket: ')) sendTicket();
  });
  child.stdin.on('error', () => { /* empty */ });
  if (!tty) sendTicket();
  const kill = setTimeout(() => child.kill('SIGKILL'), 30000);
  r.status = await new Promise((resolve) => child.on('close', (code) => resolve(code)));
  clearTimeout(kill);
  r.argv = child.spawnargs;
  r.ticket = t;
  r.calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  r.start = r.calls.find((c) => c.method === 'POST' && c.u.endsWith('/__enroll/start'));
  r.env = readFileSync(join(cfg, 'relay.env'), 'utf8');
  r.sess = sessionDir(home, 'termtether');
  return r;
}

const MADE_BY = /This setup command was made by mallory@example\.net\. Only that GitHub account can approve it\./;
const beforeLink = (out) => out.search(MADE_BY) >= 0 && out.search(MADE_BY) < out.indexOf('Click on the link');

test('claim: a ticketed setup asks nothing: infra\'s hint is the claimed owner, named before the confirm link (no TTY too)', async () => {
  for (const env of [{}, { MOCK_TTY: '1' }]) {
    const r = await enroll({ env });
    assert.doesNotMatch(r.stdout + r.stderr, /\[y\/N\]|Continue\?/);
    assert.ok(beforeLink(r.stdout), r.stdout);
    assert.equal(JSON.parse(r.start.body).pin, 'email:mallory@example.net');
    assert.match(r.stderr, SAVED, r.stdout + r.stderr);
    assert.match(r.env, /^TT_OWNER=email:mallory@example\.net$/m);
  }
});

test('claim: the approver must be the hint: any other approver is refused, nothing written', async () => {
  const r = await enroll({ env: { MOCK_APPROVER: 'email:someone-else@x.io' } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /different account than the owner this box asked for/);
  assert.equal(r.env, FRESH);
});

test('claim (attack): TT_OWNER in the environment that disagrees with infra\'s hint is refused, nothing started', async () => {
  const r = await enroll({ env: { TT_OWNER: 'attacker@evil.example', TT_OWNER_HINT: 'x' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /enroll REFUSED: TT_OWNER in the environment names attacker@evil\.example, but this setup command was made by mallory@example\.net/);
  assert.equal(r.start, undefined, 'no /__enroll/start');
  assert.equal(r.env, FRESH);
  assert.equal(existsSync(join(r.sess, 'session.json')), true, 'the session is kept');
});

test('claim (attack): TT_OWNER_HINT in the environment can neither hide nor change infra\'s hint', async () => {
  for (const hint of ['x', 'attacker@evil.example']) {
    const r = await enroll({ env: { TT_OWNER_HINT: hint } });
    assert.ok(beforeLink(r.stdout), r.stdout);
    assert.equal(JSON.parse(r.start.body).pin, 'email:mallory@example.net');
    assert.match(r.env, /^TT_OWNER=email:mallory@example\.net$/m);
  }
});

test('claim: TT_OWNER equal to infra\'s hint is accepted and changes nothing; a typed --owner that differs is refused', async () => {
  const same = await enroll({ env: { TT_OWNER: 'email:Mallory@Example.net' } });
  assert.equal(JSON.parse(same.start.body).pin, 'email:mallory@example.net');
  const typed = await enroll({ args: ['--owner', 'alice@x.io'] });
  assert.equal(typed.status, 1);
  assert.match(typed.stderr, /--owner names alice@x\.io, but this setup command for mal was made by mallory@example\.net/);
  assert.equal(typed.start, undefined);
});

test('claim: on a box with a different pinned owner the hint still meets the [y/N] replace question (unchanged)', async () => {
  const noTty = await enroll({ relayEnv: PINNED });
  assert.equal(noTty.status, 1);
  assert.match(noTty.stderr, /names a different owner than the one pinned on this box/);
  assert.equal(noTty.start, undefined);
  assert.equal(noTty.env, PINNED);
  const no = await enroll({ relayEnv: PINNED, env: { MOCK_TTY: '1' }, input: 'n\n' });
  assert.match(no.stdout, /Replace the pinned owner .* with email:mallory@example\.net\? \[y\/N\]/);
  assert.equal(no.start, undefined);
  assert.equal(no.env, PINNED);
});

test('claim: --accept-new-owner does not hand a pinned box to the hint: refused with no TTY, asked on one', async () => {
  const noTty = await enroll({ relayEnv: PINNED, args: ['--accept-new-owner'] });
  assert.equal(noTty.status, 1);
  assert.match(noTty.stderr, /pinned owner:\s+email:owner@x\.io/);
  assert.match(noTty.stderr, /new owner:\s+email:mallory@example\.net/);
  assert.match(noTty.stderr, /--accept-new-owner only confirms an owner named with --owner/);
  assert.equal(noTty.start, undefined, 'no /__enroll/start');
  assert.equal(noTty.env, PINNED);
  const no = await enroll({ relayEnv: PINNED, args: ['--accept-new-owner'], env: { MOCK_TTY: '1' }, input: 'n\n' });
  assert.match(no.stdout, /Replace the pinned owner email:owner@x\.io with email:mallory@example\.net\? \[y\/N\]/);
  assert.equal(no.start, undefined);
  assert.equal(no.env, PINNED);
});

test('claim: a typed --owner (equal to the hint) with --accept-new-owner says which owner it replaces before starting', async () => {
  const r = await enroll({ relayEnv: PINNED, args: ['--owner', 'alice@x.io', '--accept-new-owner'], env: { MOCK_HINT: 'alice@x.io', MOCK_APPROVER: 'email:alice@x.io' } });
  assert.match(r.stdout, /--accept-new-owner: replacing the pinned owner email:owner@x\.io with email:alice@x\.io/);
  const b = JSON.parse(r.start.body);
  assert.equal(b.pin, 'email:alice@x.io');
  assert.equal(b.change_from, 'email:owner@x.io');
});

test('claim: with no hint and a TTY, the approver (the ticket\'s own account, infra-enforced) is announced, not asked', async () => {
  const r = await enroll({ env: { MOCK_TTY: '1', MOCK_HINT: '', MOCK_APPROVER: 'email:me@x.io' }, input: '' });
  assert.equal(JSON.parse(r.start.body).pin, '');
  assert.match(r.stdout, /Only the GitHub account that made this setup command can approve it\./);
  assert.match(r.stdout, /Approved by me@x\.io — mal is now owned by the GitHub account with email me@x\.io\./);
  assert.doesNotMatch(r.stdout, /make this the owner|\[y\/N\]/);
  assert.match(r.env, /^TT_OWNER=email:me@x\.io$/m, r.stdout + r.stderr);
});

test('claim (source): session.owner_hint reaches the claim only through ownerHintStep (and is otherwise only shown or compared)', () => {
  const src = readFileSync(CLI, 'utf8');
  const uses = src.split('\n').filter((l) => l.includes('owner_hint') && !l.trim().startsWith('//'));
  assert.ok(uses.length >= 1);
  for (const l of uses) assert.match(l, /ec\.ownerHintStep\(|ec\.madeByLine\(|const want = String\(session\.owner_hint/, l);
});

const MOVING = 'RELAY_BASE_DOMAIN=termtether.io\nTT_HANDLE=old-box\nTT_CONNECTOR_CRED=OLDCRED\nTT_OWNER=email:mallory@example.net\n';
const QUESTION = /This box is registered as old-box\. Move it to mal\? old-box stops working on this box\. \[y\/N\]/;

test('claim (move): no terminal, even with TERMTETHER_YES: not moved, nothing started or released', async () => {
  for (const env of [{}, { TERMTETHER_YES: '1' }]) {
    const r = await enroll({ relayEnv: MOVING, env });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not moved: this box is registered as old-box, and moving it to mal needs a yes typed at a terminal/);
    assert.equal(r.start, undefined);
    assert.ok(!r.calls.some((c) => c.u.endsWith('/__device/release')));
    assert.equal(r.env, MOVING);
  }
});

test('claim (move): the made-by line comes first, then the question; n or Enter changes nothing and exits 0', async () => {
  for (const input of ['n\n', '\n']) {
    const r = await enroll({ relayEnv: MOVING, env: { MOCK_TTY: '1' }, input });
    assert.ok(r.stdout.search(MADE_BY) >= 0 && r.stdout.search(MADE_BY) < r.stdout.search(QUESTION), r.stdout);
    assert.equal(r.status, 0, 'a "no" is an answer, not a failure');
    assert.match(r.stdout, /Not moved\. This box stays registered as old-box; nothing was changed/);
    assert.equal(r.start, undefined);
    assert.ok(!r.calls.some((c) => c.u.endsWith('/__device/release')));
    assert.equal(r.env, MOVING);
  }
});

test('claim (move): y enrolls the new handle, saves it, and only THEN releases old-box with the old credential', async () => {
  const r = await enroll({ relayEnv: MOVING, env: { MOCK_TTY: '1' }, input: 'y\n' });
  assert.match(r.stdout, QUESTION);
  assert.match(r.env, /^TT_HANDLE=mal$/m, r.stdout + r.stderr);
  assert.match(r.env, /^TT_CONNECTOR_CRED=NEWCRED$/m);
  const order = r.calls.map((c) => c.u.replace(/^https:\/\/[^/]+/, ''));
  const rel = r.calls.find((c) => c.u.endsWith('/__device/release'));
  assert.ok(rel, 'released');
  assert.ok(order.indexOf('/__enroll/poll') < order.indexOf('/__device/release'), 'after the approval');
  assert.equal(rel.cred, 'OLDCRED');
  assert.equal(rel.u, 'https://auth.termtether.io/__device/release', 'to the base relay.env records');
  assert.deepEqual(JSON.parse(rel.body), { handle: 'old-box' });
  assert.match(r.stdout, /✓ released old-box: it no longer reaches this box\./);
});

test('claim (move): an approval that fails leaves old-box registered and unreleased', async () => {
  const r = await enroll({ relayEnv: MOVING, env: { MOCK_TTY: '1', MOCK_APPROVER: 'email:someone-else@x.io' }, input: 'y\n' });
  assert.notEqual(r.status, 0);
  assert.ok(!r.calls.some((c) => c.u.endsWith('/__device/release')));
  assert.match(r.env, /^TT_HANDLE=old-box$/m);
  assert.match(r.env, /^TT_CONNECTOR_CRED=OLDCRED$/m);
});

test('claim (move): a release that fails after the new credential is saved says so and points at the dashboard', async () => {
  for (const [st, re] of [['503', /could not confirm that old-box was released \(HTTP 503\); it may still be registered\.\n {4}Remove old-box on your dashboard: https:\/\/termtether\.io\/dashboard/],
    ['404', /TermTether cannot release old-box from the box yet\. Remove old-box on your dashboard/], ['401', /old-box was already released\./]]) {
    const r = await enroll({ relayEnv: MOVING, env: { MOCK_TTY: '1', MOCK_RELEASE: st }, input: 'y\n' });
    assert.match(r.env, /^TT_HANDLE=mal$/m);
    assert.match(r.stdout, re, st);
  }
});

const carriesCred = (r, cred) => r.calls.some((c) => c.cred === cred);

test('claim (move): RELAY_BASE_DOMAIN naming another service refuses the move before the question; the old credential is sent nowhere', async () => {
  const r = await enroll({ relayEnv: MOVING, env: { MOCK_TTY: '1', RELAY_BASE_DOMAIN: 'evil.example' }, input: 'y\n' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not moved: RELAY_BASE_DOMAIN \(evil\.example\) is not the service this box is registered with \(termtether\.io\): its credential is not sent there/);
  assert.doesNotMatch(r.stdout, QUESTION);
  assert.equal(r.start, undefined);
  assert.equal(carriesCred(r, 'OLDCRED'), false);
  assert.equal(r.env, MOVING);
});

test('claim: after an enrollment, the /__authz config step never sends a credential to a base relay.env does not record', async () => {
  const r = await enroll({ env: { RELAY_BASE_DOMAIN: 'evil.example' } });
  assert.match(r.stderr, /config after login failed: RELAY_BASE_DOMAIN \(evil\.example\) is not the service this box is registered with/);
  assert.ok(!r.calls.some((c) => c.u.includes('/__authz')), 'no /__authz call at all');
});

test('claim (move): a credential the installer found dead (TT_STALE_CRED) is not a move: no question, no release', async () => {
  const r = await enroll({ relayEnv: MOVING, env: { MOCK_TTY: '1', TT_STALE_CRED: '1' }, input: '' });
  assert.doesNotMatch(r.stdout, QUESTION);
  assert.ok(!r.calls.some((c) => c.u.endsWith('/__device/release')));
  assert.match(r.env, /^TT_HANDLE=mal$/m, r.stdout + r.stderr);
});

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
  appendFileSync(process.env.MOCK_LOG, JSON.stringify({ method, u, body: init.body || null }) + '\\n');
  const json = (o, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(o) });
  if (u.endsWith('/__enroll/redeem')) {
    return json({ session_id: 'ab'.repeat(32), handle: 'mal', kind: 'first', owner_hint: process.env.MOCK_HINT || null,
      expires_at: Math.floor(Date.now() / 1000) + 3600 });
  }
  if (u.endsWith('/__enroll/start')) {
    return json({ request_id: 'RID-SECRET-0123456789', handle: 'mal', confirm_url: 'https://termtether.io/dashboard/confirm?r=ABCD',
      user_code: 'ABCD', verification_uri_complete: 'https://termtether.io/approve?code=ABCD', expires_in: 600, interval: 0.01, kind: 'first' });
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

test('claim: no owner, no pin, no TTY: the hint is refused with the --owner command, nothing started, session kept', async () => {
  const r = await enroll();
  assert.equal(r.status, 1);
  assert.equal(r.start, undefined, 'no /__enroll/start');
  assert.match(r.stderr, /enroll --session --owner mallory@example\.net/);
  assert.equal(r.env, FRESH, 'relay.env untouched');
  assert.equal(existsSync(join(r.sess, 'session.json')), true, 'the redeemed session is kept for the re-run');
});

test('claim: no owner, no pin, TTY answered n: nothing started, nothing written', async () => {
  const r = await enroll({ env: { MOCK_TTY: '1' }, input: 'n\n' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Set up this machine as TermTether box mal\.\n {2}Only mallory@example\.net will be able to open it through TermTether \(local and SSH logins are not changed\)\. Continue\? \[y\/N\]/);
  assert.match(r.stderr, /Not enrolled\. Nothing was changed\./);
  assert.equal(r.start, undefined);
  assert.equal(r.env, FRESH);
});

test('claim: no owner, no pin, TTY answered Enter: [y/N] means no, nothing started, nothing written', async () => {
  const r = await enroll({ env: { MOCK_TTY: '1' }, input: '\n' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Continue\? \[y\/N\]/);
  assert.match(r.stderr, /Not enrolled\. Nothing was changed\./);
  assert.equal(r.start, undefined);
  assert.equal(r.env, FRESH);
});

test('claim: no owner, no pin, TTY answered y: the hint is the claimed pin and is written after approval', async () => {
  for (const input of ['y\n', 'yes\n']) {
    const r = await enroll({ env: { MOCK_TTY: '1' }, input });
    assert.match(r.stdout, /Only mallory@example\.net will be able to open it through TermTether \(local and SSH logins are not changed\)\. Continue\? \[y\/N\]/);
    assert.equal(JSON.parse(r.start.body).pin, 'email:mallory@example.net');
    assert.equal(JSON.parse(r.calls.find((c) => c.u.endsWith('/__enroll/redeem')).body).ticket, r.ticket, 'ticket read at the hidden prompt');
    assert.equal(r.argv.includes(r.ticket), false);
    assert.match(r.stderr, SAVED, r.stdout + r.stderr);
    assert.match(r.env, /^TT_OWNER=email:mallory@example\.net$/m);
  }
});

test('claim: an explicit --owner ignores the hint and asks nothing (the installer path after its own [y/N])', async () => {
  const r = await enroll({ args: ['--owner', 'alice@x.io'], env: { MOCK_TTY: '1', MOCK_APPROVER: 'email:alice@x.io' } });
  assert.doesNotMatch(r.stdout, /Continue\? \[y\/N\]/, 'no second prompt');
  assert.equal(JSON.parse(r.start.body).pin, 'email:alice@x.io');
  assert.match(r.env, /^TT_OWNER=email:alice@x\.io$/m, r.stdout + r.stderr);
});

test('claim: TT_OWNER in the environment on a fresh box is the owner, not the hint', async () => {
  const r = await enroll({ env: { TT_OWNER: 'alice@x.io', MOCK_APPROVER: 'email:alice@x.io' } });
  assert.equal(JSON.parse(r.start.body).pin, 'email:alice@x.io');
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

test('claim: a typed --owner with --accept-new-owner says which owner it replaces before starting', async () => {
  const r = await enroll({ relayEnv: PINNED, args: ['--owner', 'alice@x.io', '--accept-new-owner'], env: { MOCK_APPROVER: 'email:alice@x.io' } });
  assert.match(r.stdout, /--accept-new-owner: replacing the pinned owner email:owner@x\.io with email:alice@x\.io/);
  const b = JSON.parse(r.start.body);
  assert.equal(b.pin, 'email:alice@x.io');
  assert.equal(b.change_from, 'email:owner@x.io');
});

test('claim: with no hint and a TTY, the approver is still confirmed after approval (login\'s rule)', async () => {
  const r = await enroll({ env: { MOCK_TTY: '1', MOCK_HINT: '', MOCK_APPROVER: 'email:me@x.io' }, input: 'y\n' });
  assert.equal(JSON.parse(r.start.body).pin, '');
  assert.match(r.stdout, /Approved by email:me@x\.io — make this the owner of mal\? \[y\/N\]/);
});

test('claim (source): session.owner_hint reaches ownerRequest/decideClaim only through ownerHintStep', () => {
  const src = readFileSync(CLI, 'utf8');
  const uses = src.split('\n').filter((l) => l.includes('owner_hint') && !l.trim().startsWith('//'));
  assert.ok(uses.length >= 1);
  for (const l of uses) assert.match(l, /ec\.ownerHintStep\(/, l);
});

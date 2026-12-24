import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../scratch-home.mjs';

const dir = mkdtempSync(join(tmpdir(), 'tt-local-paid-'));
process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
Object.assign(process.env, { HOME: dir, TT_CONFIG_DIR: dir });
for (const k of ['TT_HANDLE', 'TT_CRED', 'RELAY_BASE_DOMAIN', 'TT_OWNER', 'TT_ALLOWED_SUBS']) delete process.env[k];
const sa = await import('./session-auth.mjs');
const { evalSub } = await import('./authz.mjs');
const { LOCAL_OWNER_SUB } = await import('./local-mode.mjs');
const HERE = dirname(fileURLToPath(import.meta.url));

test('claim 1: a `local:` subject is never in the allow set, from any source, in any case', () => {
  assert.match(LOCAL_OWNER_SUB, /^local:/, 'the local subject is in the namespace the allow set drops');
  sa.bindSessionAuth({
    TT_OWNER: 'local:owner',
    ALLOWED_SUBS: new Set(['LOCAL:owner', 'Local:anything', ' local:padded', 'email:guest@example.test', 'github:local:owner']),
    shares: { subs: () => new Set(['local:shared', 'email:shared@example.test']) },
    ghOwner: { ownerEmailSubs: () => new Set(['local:gh', 'email:owner@example.test']), noteMiss() {}, githubId: () => 0 },
  });
  const az = sa.authzSnapshot();
  assert.deepEqual([...az.subs].sort(), ['email:guest@example.test', 'email:owner@example.test', 'email:shared@example.test', 'github:local:owner']);
  for (const sub of ['local:owner', 'LOCAL:owner', 'Local:anything', 'local:shared', 'local:gh']) {
    assert.notEqual(evalSub(az, sub, 1), 'ok', sub);
    assert.equal(sa.authorizeSub(sub, 1), false, sub);
  }
  assert.equal(evalSub(az, 'email:guest@example.test', Math.floor(Date.now() / 1000)), 'ok', 'everyone else is unaffected');
  sa.bindSessionAuth({ TT_OWNER: '', ALLOWED_SUBS: new Set(), shares: { subs: () => new Set() }, ghOwner: { ownerEmailSubs: () => new Set(), noteMiss() {}, githubId: () => 0 } });
});

function revokeAll(req) {
  return new Promise((resolve) => {
    const out = { status: 0, body: null };
    sa.serveRevokeAll(req, { writeHead(s) { out.status = s; }, end(b) { out.body = JSON.parse(b); resolve(out); } });
  });
}
const OWNER_REQ = { method: 'POST', _ttOwner: '0123456789abcdef', headers: {}, socket: {} };

test('claim 2 + 3: on a box with no hosted account, sign-out-all is the local sign-out when local mode is on, and 503 when it is off', async () => {
  const calls = [];
  let on = false;
  sa.setLocalSignOutHook((graceMs) => { calls.push(graceMs); return on; });
  try {
    const off = await revokeAll(OWNER_REQ);
    assert.deepEqual(off, { status: 503, body: { ok: false, error: 'not configured' } });
    on = true;
    const done = await revokeAll(OWNER_REQ);
    assert.deepEqual(done, { status: 200, body: { ok: true, local: true } });
    assert.equal(calls.length, 2, 'the hook runs on every sign-out-all');
    assert.ok(calls[1] >= 1000, 'with a grace, so the answer reaches a caller whose own terminal is closing');
    assert.equal((await revokeAll({ method: 'POST', headers: {}, socket: {} })).status, 403);
    assert.equal((await revokeAll({ ...OWNER_REQ, method: 'GET' })).status, 405);
    assert.equal(calls.length, 2);
    sa.setLocalSignOutHook(() => { throw new Error('boom'); });
    assert.equal((await revokeAll(OWNER_REQ)).status, 503, 'a hook that throws is not a sign-out');
  } finally { sa.setLocalSignOutHook(null); }
});

test('claim 2: the local sign-out runs before the hosted call, and proxy.mjs wires it to the sessions, the codes and the live peers', () => {
  const src = readFileSync(join(HERE, 'session-auth.mjs'), 'utf8');
  const fn = src.slice(src.indexOf('export function serveRevokeAll'));
  assert.ok(fn.indexOf('localSignOut(REVOKE_SELF_GRACE_MS)') > 0);
  assert.ok(fn.indexOf('localSignOut(REVOKE_SELF_GRACE_MS)') < fn.indexOf('__revoke-all?handle='), 'before the hosted service is asked, so its refusal cannot stop it');
  const proxy = readFileSync(join(HERE, 'proxy.mjs'), 'utf8');
  const hook = /setLocalSignOutHook\(\(graceMs\) => \{[\s\S]*?\n\}\);/.exec(proxy)[0];
  assert.match(hook, /if \(!readLocalState\(CONFIG_DIR\)\.enabled\) return false;/);
  assert.match(hook, /revokeLocalSessions\(CONFIG_DIR\);/);
  assert.match(hook, /revokeLocalCodes\(CONFIG_DIR\);/);
  assert.match(hook, /localPeers\.closeAll\(\)/);
});

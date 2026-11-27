import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownerLink, ownerUnlink, ownerCommand, ownerDoctorReport, pinMatch } from './gh-owner-cli.mjs';
import { readOwnerRecord, ownerFile } from './gh-owner-store.mjs';

const TOKEN = 'gho_LINKSECRET_9';
const ok = (body, etag) => ({ kind: 'ok', status: 200, body, etag });
function out() { const lines = []; return { lines, log: (...a) => lines.push(a.join(' ')), error: (...a) => lines.push(a.join(' ')) }; }
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'ghcli-')); return { file: ownerFile(d), done: () => rmSync(d, { recursive: true, force: true }) }; };
function api({ scope = 'read:user,user:email', id = 42 } = {}) {
  return {
    deviceCode: async () => ok({ device_code: 'dc', user_code: 'WXYZ-0000', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 }),
    deviceToken: async () => ok({ access_token: TOKEN, scope, token_type: 'bearer' }),
    user: async () => ok({ id, login: 'alice' }, 'W/"u"'),
    emails: async () => ok([{ email: 'a@x.io', verified: true, primary: true }, { email: 'u@x.io', verified: false }], 'W/"e"'),
  };
}

test('claim: owner link refuses a GitHub account that does not match the pin — link REFUSES an account that does not match the pin and saves nothing; --force overrides', async () => {
  for (const pinned of ['email:old@x.io', 'github:99', '', 'weird']) {
    const t = tmp();
    try {
      const o = out();
      assert.equal(await ownerLink({ file: t.file, cliName: 'tt', pinned, api: api(), sleep: async () => {}, out: o }), 1, `pin ${pinned}`);
      assert.equal(existsSync(t.file), false, `nothing saved for pin ${pinned}`);
      const printed = o.lines.join('\n');
      assert.match(printed, /REFUSED/);
      assert.match(printed, /owner link --force/);
      assert.ok(!printed.includes(TOKEN));
      const f = out();
      assert.equal(await ownerLink({ file: t.file, cliName: 'tt', pinned, force: true, api: api(), sleep: async () => {}, out: f }), 0);
      assert.equal(readOwnerRecord(t.file).github_id, 42);
      assert.match(f.lines.join('\n'), /--force: .*linked anyway/);
    } finally { t.done(); }
  }
});

test('link: device flow → /user id + emails → 0600 file; token and addresses never printed', async () => {
  const t = tmp();
  try {
    const o = out();
    const code = await ownerLink({ file: t.file, cliName: 'termtether', pinned: 'email:a@x.io', api: api(), sleep: async () => {}, out: o });
    assert.equal(code, 0);
    const r = readOwnerRecord(t.file);
    assert.equal(r.github_id, 42);
    assert.equal(r.token, TOKEN);
    assert.equal(statSync(t.file).mode & 0o777, 0o600);
    const printed = o.lines.join('\n');
    assert.match(printed, /WXYZ-0000/);
    assert.match(printed, /1 verified email/);
    assert.ok(!printed.includes(TOKEN));
    assert.ok(!printed.includes('u@x.io'));
  } finally { t.done(); }
});

test('link refuses a token without user:email and writes nothing', async () => {
  const t = tmp();
  try {
    const o = out();
    assert.equal(await ownerLink({ file: t.file, cliName: 'tt', api: api({ scope: 'read:user' }), sleep: async () => {}, out: o }), 1);
    assert.equal(readOwnerRecord(t.file), null);
    assert.ok(!o.lines.join('\n').includes(TOKEN));
  } finally { t.done(); }
});

test('re-link to another account is announced; unlink removes the token from the box', async () => {
  const t = tmp();
  try {
    await ownerLink({ file: t.file, cliName: 'tt', pinned: 'email:a@x.io', api: api(), sleep: async () => {}, out: out() });
    const o = out();
    await ownerLink({ file: t.file, cliName: 'tt', pinned: 'email:a@x.io', api: api({ id: 77 }), sleep: async () => {}, out: o });
    assert.match(o.lines.join('\n'), /replacing the link to alice \(id 42\)/);
    assert.equal(readOwnerRecord(t.file).github_id, 77);
    const u = out();
    assert.equal(ownerUnlink({ file: t.file, cliName: 'tt', out: u }), 0);
    assert.equal(readOwnerRecord(t.file), null);
    assert.match(u.lines.join('\n'), /settings\/applications/);
    assert.match(u.lines.join('\n'), /drops the GitHub-verified emails within seconds/);
  } finally { t.done(); }
});

test('status / doctor report and the dispatcher', async () => {
  const t = tmp();
  try {
    assert.equal(ownerDoctorReport({ file: t.file }).degraded, false);
    await ownerLink({ file: t.file, cliName: 'tt', pinned: 'github:42', api: api(), sleep: async () => {}, out: out() });
    const r = ownerDoctorReport({ file: t.file, cliName: 'tt' });
    assert.equal(r.degraded, false);
    assert.match(r.lines.join('\n'), /alice \(id 42\) — 1 verified/);
    const o = out();
    assert.equal(await ownerCommand('bogus', { file: t.file, cliName: 'tt', out: o }), 2);
    assert.equal(await ownerCommand('status', { file: t.file, cliName: 'tt', out: out() }), 0);
  } finally { t.done(); }
});

test('the login-time offer never forces: on mismatch it explains and stops', async () => {
  const t = tmp();
  try {
    const o = out();
    assert.equal(await ownerLink({ file: t.file, cliName: 'tt', pinned: 'email:old@x.io', force: true, fromLogin: true, api: api(), sleep: async () => {}, out: o }), 1);
    assert.equal(existsSync(t.file), false);
    const printed = o.lines.join('\n');
    assert.match(printed, /REFUSED: the pinned owner email:old@x.io is not a verified email on alice/);
    assert.match(printed, /approve as the right one/);
    assert.doesNotMatch(printed, /--force/);
  } finally { t.done(); }
});

test('pinMatch: github id pin, email pin (verified only), case-insensitive', () => {
  const r = { github_id: 42, login: 'alice', emails: [{ email: 'A@X.io', verified: true }, { email: 'u@x.io', verified: false }] };
  assert.equal(pinMatch('github:42', r).ok, true);
  assert.equal(pinMatch('GITHUB:42', r).ok, true);
  assert.equal(pinMatch('github:420', r).ok, false);
  assert.equal(pinMatch('email:a@x.io', r).ok, true);
  assert.equal(pinMatch('email:u@x.io', r).ok, false);
  assert.equal(pinMatch('', r).ok, false);
});

test('doctor: a revoked token tells the owner that unlink — not revoking on GitHub — is the remedy', async () => {
  const t = tmp();
  try {
    await ownerLink({ file: t.file, cliName: 'tt', pinned: 'github:42', api: api(), sleep: async () => {}, out: out() });
    const { writeOwnerRecord } = await import('./gh-owner-store.mjs');
    writeOwnerRecord(t.file, { ...readOwnerRecord(t.file), tokenStatus: 'revoked' });
    const r = ownerDoctorReport({ file: t.file, cliName: 'tt' });
    assert.equal(r.degraded, true);
    assert.match(r.lines.join('\n'), /`tt owner unlink` NOW/);
  } finally { t.done(); }
});

test('doctor: a group/world-writable owner file is reported IGNORED (red), not shown as linked', async () => {
  const t = tmp();
  try {
    await ownerLink({ file: t.file, cliName: 'tt', pinned: 'github:42', api: api(), sleep: async () => {}, out: out() });
    chmodSync(t.file, 0o666);
    const r = ownerDoctorReport({ file: t.file, cliName: 'tt' });
    assert.equal(r.degraded, true);
    assert.match(r.lines.join('\n'), /group\/world-writable .* IGNORED/);
    assert.doesNotMatch(r.lines.join('\n'), /alice/);
  } finally { t.done(); }
});

test('pinMatch folds ASCII only — a KELVIN SIGN pin does not match the `k` address', () => {
  const rec = { github_id: 7, login: 'kev', emails: [{ email: 'kevin@x.io', verified: true }] };
  assert.equal(pinMatch('email:Kevin@x.io', rec).ok, true);
  assert.equal(pinMatch('email:Kevin@x.io', rec).ok, false);
});

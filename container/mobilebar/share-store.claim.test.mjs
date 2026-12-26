import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, readFileSync, statSync, rmSync, utimesSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  parseShareTarget, readShares, writeShares, addShare, removeShare, createShareSync, shareFile,
  MAX_SHARES, SHARE_EMAIL_NOTE, SHARE_FILE_NAME,
} from './share-store.mjs';
import { shareCommand } from './share-cli.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'tt-share-'));
const quiet = { log() {}, error() {} };

test('parseShareTarget: the two forms, bare shorthands, and the canonical fold', () => {
  assert.deepEqual(parseShareTarget('email:Alice@Example.io'), { ok: true, sub: 'email:alice@example.io', kind: 'email' });
  assert.deepEqual(parseShareTarget('  bob.smith+tt@mail.example.co.uk '), { ok: true, sub: 'email:bob.smith+tt@mail.example.co.uk', kind: 'email' });
  assert.deepEqual(parseShareTarget('github:OctoCat'), { ok: true, sub: 'github:octocat', kind: 'github' });
  assert.deepEqual(parseShareTarget('@octo-cat'), { ok: true, sub: 'github:octo-cat', kind: 'github' });
  assert.deepEqual(parseShareTarget('octocat'), { ok: true, sub: 'github:octocat', kind: 'github' });
});

test('parseShareTarget: refuses what would break an allow entry, a log line or a label', () => {
  for (const bad of ['', '   ', 'github:', 'github:-bad', 'github:bad-', 'github:a--b', 'github:' + 'a'.repeat(40),
    'email:nope', 'email:a@b', 'a b@c.io', 'a,b@c.io', 'alice@exa mple.io', 'oidc:alice', 'github:al\u212Aice',
    'email:a@b.io\nX-Forged: 1', 'email:\u202ea@b.io', 'x'.repeat(301)]) {
    const r = parseShareTarget(bad);
    assert.equal(r.ok, false, `accepted ${JSON.stringify(bad)}`);
    assert.equal(typeof r.why, 'string');
    assert.ok(!r.why.includes('\n'), 'why is a single safe line');
  }
});

test('parseShareTarget: the local-mode `local:` namespace is refused by name, in any case', () => {
  for (const bad of ['local:owner', 'LOCAL:owner', 'Local:anything', ' local:owner ', 'local:']) {
    const r = parseShareTarget(bad);
    assert.equal(r.ok, false, `accepted ${JSON.stringify(bad)}`);
    assert.match(r.why, /local: is this box's own local-mode subject/);
  }
  assert.deepEqual(parseShareTarget('local'), { ok: true, sub: 'github:local', kind: 'github' });
  assert.deepEqual(parseShareTarget('local@example.io'), { ok: true, sub: 'email:local@example.io', kind: 'email' });
});

test('a `local:` entry in shares.json grants nobody, and share add refuses it', () => {
  const d = tmp(); const f = shareFile(d);
  writeFileSync(f, JSON.stringify({ v: 1, shares: [{ sub: 'local:owner', added: '' }, { sub: 'github:alice', added: '' }] }), { mode: 0o600 });
  chmodSync(f, 0o600);
  assert.deepEqual(readShares(f).shares.map((e) => e.sub), ['github:alice']);
  const r = addShare(f, 'local:owner');
  assert.equal(r.ok, false);
  assert.deepEqual(readShares(f).shares.map((e) => e.sub), ['github:alice']);
  rmSync(d, { recursive: true });
});

test('add / rm / read round-trip, stored 0600 and canonical, idempotent', () => {
  const d = tmp(); const f = shareFile(d);
  assert.equal(f, join(d, SHARE_FILE_NAME));
  const now = () => new Date('2026-10-16T12:00:00Z');
  let r = addShare(f, 'github:Alice', { now });
  assert.deepEqual([r.ok, r.sub, r.added], [true, 'github:alice', true]);
  assert.equal(statSync(f).mode & 0o777, 0o600);
  r = addShare(f, 'alice', { now });
  assert.deepEqual([r.ok, r.added], [true, false], 'adding twice is a no-op, not a duplicate');
  addShare(f, 'carol@example.io', { now });
  assert.deepEqual(readShares(f).shares.map((e) => e.sub), ['github:alice', 'email:carol@example.io']);
  assert.equal(readShares(f).shares[0].added, '2026-10-16T12:00:00.000Z');
  const doc = JSON.parse(readFileSync(f, 'utf8'));
  assert.equal(doc.v, 1);
  r = removeShare(f, 'GITHUB:alice');
  assert.deepEqual([r.ok, r.removed], [true, true]);
  r = removeShare(f, 'github:alice');
  assert.deepEqual([r.ok, r.removed], [true, false]);
  assert.deepEqual(readShares(f).shares.map((e) => e.sub), ['email:carol@example.io']);
  rmSync(d, { recursive: true });
});

test('sharing with the owner is refused; the cap holds', () => {
  const d = tmp(); const f = shareFile(d);
  const r = addShare(f, 'email:me@example.io', { owners: new Set(['email:me@example.io']) });
  assert.equal(r.ok, false);
  assert.match(r.why, /already this box's owner/);
  writeShares(f, Array.from({ length: MAX_SHARES }, (_, i) => ({ sub: `github:u${i}` })));
  const over = addShare(f, 'github:one-more');
  assert.equal(over.ok, false);
  assert.match(over.why, new RegExp(`at most ${MAX_SHARES}`));
  rmSync(d, { recursive: true });
});

test('FAIL CLOSED: a missing, malformed, symlinked or group-writable file grants nobody', () => {
  const d = tmp(); const f = shareFile(d);
  assert.deepEqual(readShares(f), { shares: [], refused: null, key: null }, 'absent = no guests, nothing to report');
  writeFileSync(f, '{not json', { mode: 0o600 });
  assert.deepEqual(readShares(f).shares, []);
  assert.match(readShares(f).refused, /not valid JSON/);
  writeFileSync(f, JSON.stringify({ v: 1, shares: [{ sub: 'github:alice' }] }), { mode: 0o600 });
  chmodSync(f, 0o620);
  assert.deepEqual(readShares(f).shares, [], 'group-writable: whoever can write it picks who gets a shell');
  assert.match(readShares(f).refused, /group\/world-writable/);
  assert.equal(addShare(f, 'github:bob').ok, false, 'an untrusted file is not silently overwritten');
  chmodSync(f, 0o600);
  const real = join(d, 'real.json'); writeFileSync(real, readFileSync(f), { mode: 0o600 });
  const link = join(d, 'link.json'); symlinkSync(real, link);
  assert.deepEqual([readShares(link).shares, readShares(link).refused], [[], 'is a symlink']);
  writeFileSync(f, JSON.stringify({ shares: [{ sub: 'github:ok' }, { sub: 'GitHub:Upper' }, { sub: 'alice' }, { sub: 'oidc:x' }, { sub: 'github:ok' }, null] }), { mode: 0o600 });
  assert.deepEqual(readShares(f).shares.map((e) => e.sub), ['github:ok']);
  rmSync(d, { recursive: true });
});

test('createShareSync: re-reads on mtime change and fires onChange only when the SET moves', () => {
  let mtime = 1; let doc = { shares: [], refused: null };
  const seen = [];
  const sync = createShareSync({ file: 'x', log: quiet, stat: () => mtime, read: () => doc, onChange: (s) => seen.push([...s]) });
  assert.equal(sync.subs().size, 0);
  assert.equal(seen.length, 0, 'empty -> empty is not a change');
  doc = { shares: [{ sub: 'github:alice' }], refused: null }; mtime = 2;
  assert.deepEqual([...sync.subs()], ['github:alice']);
  assert.deepEqual(seen, [['github:alice']]);
  mtime = 3;
  sync.subs();
  assert.equal(seen.length, 1);
  doc = { shares: [], refused: null };
  assert.equal(sync.subs().size, 1, 'same mtime: no re-read (one lstat per call is the whole cost)');
  sync.reload();
  assert.equal(sync.subs().size, 0, 'reload() forces the read the route needs after its own write');
  assert.deepEqual(seen, [['github:alice'], []]);
  mtime = null;
  assert.equal(sync.subs().size, 0);
});

test('createShareSync: a refused file is logged once and yields no guests', () => {
  const errs = [];
  const sync = createShareSync({ file: 'x', log: { log() {}, error: (m) => errs.push(m) }, stat: () => 1, read: () => ({ shares: [], refused: 'is a symlink' }) });
  assert.equal(sync.subs().size, 0);
  assert.equal(sync.failed(), true, 'an existing file that was not trusted is a failure');
  sync.reload();
  assert.equal(errs.length, 1);
  assert.match(errs[0], /no guests are allowed/);
});

test('createShareSync.failed is false when the file is missing or readable', () => {
  let doc = { shares: [], refused: null };
  const sync = createShareSync({ file: 'x', log: quiet, stat: () => 1, read: () => doc });
  assert.equal(sync.failed(), false, 'a readable empty list is not a failure');
  doc = { shares: [{ sub: 'github:carol', caps: { notifications: true } }], refused: null };
  sync.reload();
  assert.equal(sync.failed(), false);
  assert.equal(sync.hasCap('github:carol', 'notifications'), true);
  doc = { shares: [], refused: 'is not valid JSON' };
  sync.reload();
  assert.equal(sync.failed(), true);
  assert.equal(sync.hasCap('github:carol', 'notifications'), false);
});

test('the email warning says PRIMARY verified GitHub email', () => {
  assert.match(SHARE_EMAIL_NOTE, /PRIMARY verified GitHub email/);
});

test('review L4: an unopenable file (not ENOENT) grants nobody and is not overwritten', () => {
  const d = tmp(); const f = shareFile(d);
  writeShares(f, [{ sub: 'github:alice' }]);
  chmodSync(f, 0o000);
  const r = readShares(f);
  if (process.getuid && process.getuid() === 0) { rmSync(d, { recursive: true }); return; }
  assert.deepEqual(r.shares, []);
  assert.match(r.refused, /could not be opened \(EACCES\)/);
  assert.equal(addShare(f, 'github:bob').ok, false);
  chmodSync(f, 0o600);
  assert.deepEqual(readShares(f).shares.map((e) => e.sub), ['github:alice'], 'untouched');
  rmSync(d, { recursive: true });
});

test('review L3: a replacement that keeps the mtime is still noticed', () => {
  const d = tmp(); const f = shareFile(d);
  writeShares(f, [{ sub: 'github:alice' }]);
  const { mtime } = statSync(f);
  const sync = createShareSync({ file: f, log: quiet });
  assert.deepEqual([...sync.subs()], ['github:alice']);
  const other = join(d, 'other.json');
  writeShares(other, []);
  utimesSync(other, mtime, mtime);
  renameSync(other, f);
  assert.ok(Math.abs(statSync(f).mtimeMs - mtime.getTime()) < 1, 'same mtime');
  assert.deepEqual([...sync.subs()], [], 'the guest is gone without a forced reload');
  rmSync(d, { recursive: true });
});

test('review L5: a change computed from a stale read is refused, not merged over', () => {
  const d = tmp(); const f = shareFile(d);
  writeShares(f, [{ sub: 'github:alice' }]);
  const stale = readShares(f);
  removeShare(f, 'github:alice');
  assert.equal(writeShares(f, stale.shares.concat([{ sub: 'github:bob' }]), { expectKey: stale.key }), null);
  assert.deepEqual(readShares(f).shares, [], 'alice stays removed');
  rmSync(d, { recursive: true });
});

test('share rm under a held lock names the holder', async (t) => {
  const d = tmp(); const f = shareFile(d);
  t.after(() => rmSync(d, { recursive: true, force: true }));
  writeShares(f, [{ sub: 'github:alice' }]);
  const mod = new URL('./config-lock.mjs', import.meta.url).href;
  const kid = spawn(process.execPath, ['--input-type=module', '-e', `import { withConfigLock } from ${JSON.stringify(mod)};
    withConfigLock(${JSON.stringify(d)}, () => { process.stdout.write('held'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000); });`], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => kid.kill('SIGKILL'));
  await once(kid.stdout, 'data');
  for (const r of [removeShare(f, 'github:alice'), addShare(f, 'github:bob')]) {
    assert.equal(r.ok, false);
    assert.match(r.why, new RegExp(`another command \\(process ${kid.pid}\\)[\\s\\S]*kill ${kid.pid}`));
    assert.doesNotMatch(r.why, /changed while saving/);
  }
  const said = [];
  assert.equal(shareCommand('rm', 'github:alice', { file: f, out: { log: (l) => said.push(l), error: (l) => said.push(l) } }), 1);
  assert.match(said.join('\n'), new RegExp(`kill ${kid.pid}`));
  assert.equal(writeShares(f, []), null, 'writeShares itself still answers null');
  assert.deepEqual(readShares(f).shares.map((e) => e.sub), ['github:alice'], 'nothing was written');
  kid.kill('SIGKILL'); await once(kid, 'exit');
  assert.equal(removeShare(f, 'github:alice').removed, true);
});

test('review L6: every accepted share is one infra can revoke (no apostrophe); @login is github:', () => {
  assert.equal(parseShareTarget("o'brien@example.io").ok, false);
  assert.equal(parseShareTarget('@octocat').sub, 'github:octocat');
});

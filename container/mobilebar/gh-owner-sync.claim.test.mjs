import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync, writeFileSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOwnerSync } from './gh-owner-sync.mjs';
import { readOwnerRecord, readOwnerRecordWithId, writeOwnerRecord, removeOwnerRecord, ownerFile } from './gh-owner-store.mjs';

const TOKEN = 'gho_TOPSECRET_123';
const rec = (over = {}) => ({
  v: 1, github_id: 42, login: 'alice', token: TOKEN, scope: 'user:email',
  emails: [{ email: 'a@x.io', verified: true }], etag: 'W/"e1"', userEtag: 'W/"u1"',
  refreshedAt: 1, tokenStatus: 'ok', lastError: null, frozen: null, ...over,
});
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'ghown-')); return { d, file: ownerFile(d), done: () => rmSync(d, { recursive: true, force: true }) }; };
function logger() { const lines = []; const f = (...a) => lines.push(a.join(' ')); return { lines, log: f, error: f, warn: f }; }
function mockApi(script) {
  const calls = [];
  return {
    calls,
    user: async (token, etag) => { calls.push({ ep: 'user', token, etag }); return script.user(); },
    emails: async (token, etag) => { calls.push({ ep: 'emails', token, etag }); return script.emails(); },
  };
}
const ok = (body, etag) => ({ kind: 'ok', status: 200, body, etag });

test('claim: the GitHub owner set comes only from the on-box file and GitHub — the set comes ONLY from the on-box file + GitHub: nothing else is consulted', async () => {
  const t = tmp();
  try {
    const s = createOwnerSync({ file: t.file, api: mockApi({ user: () => assert.fail(), emails: () => assert.fail() }), log: logger() });
    assert.equal(s.ownerEmailSubs().size, 0);
    assert.equal(s.githubId(), 0, 'unlinked: no id, and not the token');
    assert.equal((await s.refresh()).event, 'unlinked');
    writeOwnerRecord(t.file, rec());
    assert.equal(s.ownerEmailSubs().size, 1);
    assert.equal(s.githubId(), 42);
  } finally { t.done(); }
});

test('the token file is written 0600 (even over a wider pre-existing file) and validated on read', () => {
  const t = tmp();
  try {
    writeFileSync(t.file, '{}'); chmodSync(t.file, 0o644);
    assert.equal(readOwnerRecord(t.file), null);
    writeOwnerRecord(t.file, rec());
    assert.equal(statSync(t.file).mode & 0o777, 0o600);
    assert.equal(readOwnerRecord(t.file).github_id, 42);
    assert.throws(() => writeOwnerRecord(t.file, { github_id: 'x' }));
    assert.equal(removeOwnerRecord(t.file), true);
    assert.equal(removeOwnerRecord(t.file), false);
  } finally { t.done(); }
});

test('refresh sends both ETags, applies a 200, persists 0600, and reports the new set', async () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec());
    const api = mockApi({ user: () => ({ kind: 'not-modified' }), emails: () => ok([{ email: 'a@x.io', verified: true }, { email: 'new@x.io', verified: true }], 'W/"e2"') });
    const changes = [];
    const L = logger();
    const s = createOwnerSync({ file: t.file, api, log: L, now: () => 100, onChange: (set) => changes.push(set.size) });
    assert.equal(s.ownerEmailSubs().size, 1);
    assert.equal((await s.refresh()).event, 'updated');
    assert.deepEqual(api.calls.map((c) => [c.ep, c.etag]), [['user', 'W/"u1"'], ['emails', 'W/"e1"']]);
    assert.ok(s.ownerEmailSubs().has('email:new@x.io'));
    assert.equal(readOwnerRecord(t.file).etag, 'W/"e2"');
    assert.equal(statSync(t.file).mode & 0o777, 0o600);
    assert.deepEqual(changes, [1, 2]);
    const logged = L.lines.join('\n');
    assert.ok(!logged.includes(TOKEN) && !logged.includes('a@x.io') && !logged.includes('new@x.io'), logged);
  } finally { t.done(); }
});

test('id change freezes: alarm logged, set kept, polling stops', async () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec());
    const api = mockApi({ user: () => ok({ id: 999, login: 'mallory' }), emails: () => ok([{ email: 'm@evil.io', verified: true }]) });
    const L = logger();
    const s = createOwnerSync({ file: t.file, api, log: L, now: () => 5 });
    assert.equal((await s.refresh()).event, 'id-mismatch');
    assert.deepEqual([...s.ownerEmailSubs()], ['email:a@x.io']);
    assert.match(L.lines.join('\n'), /!!!.*FROZEN/);
    assert.ok(!L.lines.join('\n').includes(TOKEN));
    const n = api.calls.length;
    assert.equal((await s.refresh()).event, 'frozen');
    assert.equal(api.calls.length, n);
    assert.equal(s.noteMiss('email:m@evil.io'), false);
  } finally { t.done(); }
});

test('401 keeps the cache, flags it once, and stops polling until a forced refresh', async () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec());
    const api = mockApi({ user: () => ({ kind: 'unauthorized' }), emails: () => assert.fail('no emails after 401') });
    const L = logger();
    const s = createOwnerSync({ file: t.file, api, log: L });
    assert.equal((await s.refresh()).event, 'revoked');
    assert.deepEqual([...s.ownerEmailSubs()], ['email:a@x.io']);
    assert.equal(readOwnerRecord(t.file).tokenStatus, 'revoked');
    assert.equal((await s.refresh()).event, 'revoked');
    assert.equal(api.calls.length, 1);
    assert.equal((await s.refresh({ force: true })).event, 'revoked');
    assert.equal(api.calls.length, 2);
    assert.equal(L.lines.filter((l) => /revoked/.test(l)).length, 1);
  } finally { t.done(); }
});

test('our own write is re-read even when the stat cannot tell (same timestamp tick): a 401 polls and flags once', async () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec());
    const stat = (f) => (existsSync(f) ? { mtimeMs: 1, ino: 1, mode: 0o600 } : null);
    const api = mockApi({ user: () => ({ kind: 'unauthorized' }), emails: () => assert.fail('no emails after 401') });
    const L = logger();
    const s = createOwnerSync({ file: t.file, api, log: L, stat });
    assert.equal((await s.refresh()).event, 'revoked');
    assert.equal((await s.refresh()).event, 'revoked');
    assert.equal(api.calls.length, 1);
    assert.equal(s.noteMiss('email:b@x.io'), false, 'a revoked token is not polled early either');
    assert.equal(L.lines.filter((l) => /revoked/.test(l)).length, 1);
  } finally { t.done(); }
});

test('network failure keeps the cached set', async () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec());
    const s = createOwnerSync({ file: t.file, api: mockApi({ user: () => ({ kind: 'transient' }), emails: () => assert.fail() }), log: logger() });
    assert.equal((await s.refresh()).event, 'kept');
    assert.deepEqual([...s.ownerEmailSubs()], ['email:a@x.io']);
  } finally { t.done(); }
});

test('early refresh on an owner-match miss: email subs only, at most once a minute', async () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec());
    let now = 1_000_000;
    const api = mockApi({ user: () => ({ kind: 'not-modified' }), emails: () => ({ kind: 'not-modified' }) });
    const s = createOwnerSync({ file: t.file, api, log: logger(), now: () => now });
    assert.equal(s.noteMiss('github:bob'), false);
    assert.equal(s.noteMiss('email:bob@x.io'), true);
    assert.equal(s.noteMiss('email:bob@x.io'), false);
    now += 59_000; assert.equal(s.noteMiss('email:carol@x.io'), false);
    now += 2_000; assert.equal(s.noteMiss('email:carol@x.io'), true);
    await s.refresh();
  } finally { t.done(); }
});

test('an unlink during a refresh is never resurrected; a re-link is never overwritten', async () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec());
    let release;
    const gate = new Promise((r) => { release = r; });
    const s = createOwnerSync({ file: t.file, log: logger(), api: { user: async () => { await gate; return { kind: 'not-modified' }; }, emails: async () => ok([{ email: 'z@x.io', verified: true }]) } });
    s.ownerEmailSubs();
    const p = s.refresh();
    removeOwnerRecord(t.file);
    release();
    assert.equal((await p).event, 'superseded');
    assert.equal(readOwnerRecord(t.file), null);
    assert.equal(s.ownerEmailSubs().size, 0);
  } finally { t.done(); }
});

test('start() watches the file: an unlink drops the set and fires onChange within one watch tick', async () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec());
    const seen = [];
    const api = mockApi({ user: () => ({ kind: 'transient' }), emails: () => ({ kind: 'transient' }) });
    const s = createOwnerSync({ file: t.file, api, log: logger(), watchMs: 20, intervalMs: 60_000, onChange: (subs) => seen.push(subs.size) });
    assert.equal(s.ownerEmailSubs().size, 1);
    s.start({ firstDelayMs: 60_000 });
    try {
      removeOwnerRecord(t.file);
      for (let i = 0; i < 50 && !seen.includes(0); i++) await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(seen, [1, 0]);
    } finally { s.stop(); }
  } finally { t.done(); }
});

test('an unlink landing AFTER the re-read (before the write) is refused, not undone', async () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec());
    const readWithId = (f) => { const got = readOwnerRecordWithId(f); removeOwnerRecord(f); return got; };
    const api = mockApi({ user: () => ({ kind: 'not-modified' }), emails: () => ok([{ email: 'a@x.io', verified: true }, { email: 'b@x.io', verified: true }], 'W/"e2"') });
    const s = createOwnerSync({ file: t.file, api, log: logger(), readWithId });
    assert.equal(s.ownerEmailSubs().size, 1);
    assert.equal((await s.refresh()).event, 'superseded');
    assert.equal(existsSync(t.file), false, 'the token record was not resurrected');
    assert.equal(s.ownerEmailSubs().size, 0);
  } finally { t.done(); }
});

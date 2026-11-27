import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, chmodSync, symlinkSync, statSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readOwnerRecord, writeOwnerRecord, inspectOwnerFile, untrustedReason, ownerFile, ownerFileStat, readOwnerRecordWithId, replaceOwnerRecord, removeOwnerRecord } from './gh-owner-store.mjs';

const TOKEN = 'gho_STORESECRET_1';
const rec = { v: 1, github_id: 42, login: 'alice', token: TOKEN, emails: [{ email: 'a@x.io', verified: true }] };
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'ghstore-')); return { d, file: ownerFile(d), done: () => rmSync(d, { recursive: true, force: true }) }; };
function logger() { const lines = []; const f = (...a) => lines.push(a.join(' ')); return { lines, log: f, error: f }; }

test('claim: the GitHub owner file is refused unless it is a 0600 regular file owned by this uid — a 0600 file owned by this uid is read', () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec);
    assert.equal(readOwnerRecord(t.file).github_id, 42);
    assert.equal(inspectOwnerFile(t.file).refused, null);
  } finally { t.done(); }
});

test('group- or world-WRITABLE is refused and logged (without the content); readable-only is not refused here', () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec);
    for (const m of [0o620, 0o602, 0o666]) {
      chmodSync(t.file, m);
      const L = logger();
      assert.equal(readOwnerRecord(t.file, { log: L }), null, `mode ${m.toString(8)}`);
      assert.match(L.lines.join('\n'), /group\/world-writable/);
      assert.ok(!L.lines.join('\n').includes(TOKEN) && !L.lines.join('\n').includes('a@x.io'));
    }
    chmodSync(t.file, 0o644);
    assert.equal(readOwnerRecord(t.file).github_id, 42);
  } finally { t.done(); }
});

test('a symlink is refused, never followed — even to a well-formed 0600 record', () => {
  const t = tmp();
  try {
    const real = join(t.d, 'elsewhere.json');
    writeOwnerRecord(real, rec);
    symlinkSync(real, t.file);
    const L = logger();
    assert.equal(readOwnerRecord(t.file, { log: L }), null);
    assert.match(L.lines.join('\n'), /symlink/);
    assert.ok(ownerFileStat(t.file), 'lstat sees the link itself');
  } finally { t.done(); }
});

test('a file owned by another uid is refused', () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec);
    const other = process.getuid() + 1;
    assert.match(inspectOwnerFile(t.file, { uid: other }).refused, /owned by uid/);
    assert.equal(readOwnerRecord(t.file, { uid: other, log: logger() }), null);
  } finally { t.done(); }
});

test('untrustedReason: pure checks', () => {
  const st = (o) => ({ isSymbolicLink: () => false, isFile: () => true, uid: 1000, mode: 0o100600, ...o });
  assert.equal(untrustedReason(st({}), 1000), null);
  assert.match(untrustedReason(st({ isFile: () => false }), 1000), /not a regular file/);
  assert.match(untrustedReason(st({ isSymbolicLink: () => true }), 1000), /symlink/);
  assert.match(untrustedReason(st({ uid: 0 }), 1000), /owned by uid 0/);
  assert.match(untrustedReason(st({ mode: 0o100660 }), 1000), /writable/);
  assert.equal(untrustedReason(null, 1000), null);
});

test('absent and malformed files are "not linked" and not reported as refused', () => {
  const t = tmp();
  try {
    assert.deepEqual(inspectOwnerFile(t.file), { record: null, refused: null });
    writeFileSync(t.file, '{nope', { mode: 0o600 });
    assert.deepEqual(inspectOwnerFile(t.file), { record: null, refused: null });
  } finally { t.done(); }
});

test('replaceOwnerRecord rewrites only the file that was read — never after an unlink or a re-link', () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec);
    const { record, id } = readOwnerRecordWithId(t.file);
    assert.equal(record.github_id, 42);
    assert.ok(id && id.ino);
    assert.equal(replaceOwnerRecord(t.file, { ...rec, login: 'alice2' }, id), true);
    assert.equal(readOwnerRecord(t.file).login, 'alice2');
    assert.equal(statSync(t.file).mode & 0o777, 0o600);
    const fresh = readOwnerRecordWithId(t.file);
    assert.notEqual(fresh.id.ino, id.ino);
    assert.equal(replaceOwnerRecord(t.file, rec, id), false);
    assert.equal(readOwnerRecord(t.file).login, 'alice2');
    removeOwnerRecord(t.file);
    assert.equal(replaceOwnerRecord(t.file, rec, fresh.id), false);
    assert.equal(existsSync(t.file), false);
    assert.deepEqual(readdirSync(t.d), []);
    writeOwnerRecord(t.file, { ...rec, github_id: 7, token: 'gho_NEW' });
    assert.equal(replaceOwnerRecord(t.file, rec, fresh.id), false);
    assert.equal(readOwnerRecord(t.file).github_id, 7);
    assert.deepEqual(readOwnerRecordWithId(join(t.d, 'absent.json')), { record: null, id: null });
    assert.throws(() => replaceOwnerRecord(t.file, { github_id: 'x' }, fresh.id), /malformed/);
  } finally { t.done(); }
});

test('a record with the same dev/ino but a different ctime is refused', () => {
  const t = tmp();
  try {
    writeOwnerRecord(t.file, rec);
    const { id } = readOwnerRecordWithId(t.file);
    assert.equal(typeof id.dev, 'number');
    assert.equal(typeof id.ino, 'number');
    assert.equal(typeof id.ctimeNs, 'bigint');
    assert.equal(replaceOwnerRecord(t.file, { ...rec, login: 'reused' }, { dev: id.dev, ino: id.ino, ctimeNs: id.ctimeNs + 1n }), false);
    assert.equal(readOwnerRecord(t.file).login, 'alice');
    assert.deepEqual(readdirSync(t.d), ['github-owner.json']);
    assert.equal(replaceOwnerRecord(t.file, { ...rec, login: 'kept' }, id), true);
    assert.equal(readOwnerRecord(t.file).login, 'kept');
  } finally { t.done(); }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { set, parse, write, KEY_OK } from './relayenv.mjs';

const ATTACK = '{"kty":"EC","crv":"P-256","x":"a","y":"b"}\nTT_BOOTSTRAP_PIN=0\nTT_ALLOWED_SUBS=github:mallory\nTT_PIN_FROM_AUTHZ=1';
const BASE_TEXT = '# box config\nRELAY_BASE_DOMAIN=termtether.io\nTT_HANDLE=alice\n';

test('claim: relay.env with a duplicate key, or a value with a line break, is refused — the bindJwk newline payload is refused before it can touch the text', () => {
  assert.throws(() => set(BASE_TEXT, 'TT_OIDC_BIND_JWK', ATTACK), /line break/);
  assert.throws(() => set(BASE_TEXT, 'TT_OWNER', 'email:a@b\r\nTT_ALLOWED_SUBS=github:mallory'), /line break/, 'CR too');
  const poisoned = BASE_TEXT + 'TT_BOOTSTRAP_PIN=1\nTT_OIDC_BIND_JWK=' + ATTACK + '\n';
  assert.throws(() => parse(poisoned), /duplicate key TT_BOOTSTRAP_PIN/);
});

test('set: keys must be plain env identifiers', () => {
  for (const k of ['TT_X=1', 'tt_lower', '9START', 'A B', 'A\nB', '']) assert.throws(() => set('', k, 'v'), /refusing key/, k);
  assert.ok(KEY_OK.test('TT_OIDC_BIND_JWK'));
});

test('set: upserts in place, preserves comments and order, ends with exactly one newline', () => {
  const t = set(BASE_TEXT, 'TT_HANDLE', 'bob');
  assert.equal(t, '# box config\nRELAY_BASE_DOMAIN=termtether.io\nTT_HANDLE=bob\n');
  assert.equal(set(t, 'TT_OWNER', 'email:x@y'), t + 'TT_OWNER=email:x@y\n');
  assert.equal(set('', 'A', '1'), 'A=1\n');
  assert.equal(set('A=1', 'B', '2'), 'A=1\nB=2\n', 'a file with no trailing newline gets one, not a glued line');
  assert.equal(set('A=1\nB=2\nA=3\n', 'A', '9'), 'A=9\nB=2\n');
  assert.equal(set(BASE_TEXT, 'TT_X', 'a=b=c').match(/^TT_X=(.*)$/m)[1], 'a=b=c', 'values may contain =');
});

test('parse: duplicate keys throw instead of one reader silently picking a side', () => {
  assert.throws(() => parse('A=1\nB=2\nA=1\n'), /duplicate key A \(line 3\)/, 'even an identical repeat');
  assert.throws(() => parse('TT_OWNER=email:a@b\nTT_HANDLE=x\nTT_OWNER=github:mallory\n'), /duplicate key TT_OWNER/);
});

test('parse: blank lines and comments are skipped; anything else is an error', () => {
  assert.deepEqual(parse('\n# c\nA=1\n\nB=x y \n'), { A: '1', B: 'x y' });
  assert.deepEqual(parse('A=1\r\nB=2\r\n'), { A: '1', B: '2' }, 'CRLF tolerated');
  assert.throws(() => parse('A=1\nexport B=2\n'), /line 2 is not KEY=value/);
  assert.throws(() => parse('A=1\ngarbage\n'), /line 2 is not KEY=value/);
  assert.deepEqual(parse(''), {});
});

test('write: atomic, 0600, and never writes text that would not parse back', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tt-relayenv-'));
  try {
    const p = join(dir, 'relay.env');
    writeFileSync(p, 'OLD=1\n', { mode: 0o644 });
    write(p, set(BASE_TEXT, 'TT_CONNECTOR_CRED', 'secret'));
    assert.equal(statSync(p).mode & 0o777, 0o600, 'a fresh temp file carries the mode, then the rename replaces the 0644 original');
    assert.equal(readFileSync(p, 'utf8'), BASE_TEXT + 'TT_CONNECTOR_CRED=secret\n');
    assert.deepEqual(readdirSync(dir), ['relay.env'], 'no temp file left behind');
    assert.throws(() => write(p, 'A=1\nA=2\n'), /duplicate key/);
    assert.equal(readFileSync(p, 'utf8'), BASE_TEXT + 'TT_CONNECTOR_CRED=secret\n');
    assert.deepEqual(readdirSync(dir), ['relay.env'], 'the failed write cleaned up its temp file');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

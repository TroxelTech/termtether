import { test } from 'node:test';
import assert from 'node:assert/strict';
import { showUntrusted, MAX } from './untrusted-text.mjs';

const inert = (s) => /^[\x20-\x7e]*$/.test(s);

test('claim: values from infra are printed escaped, never raw — ordinary issuers, auds, owners and handles print exactly as they are', () => {
  for (const v of ['https://team.cloudflareaccess.com', 'aud-0123abcd', 'email:owner@x.io', 'github:42', 'h',
    'https://id-test.termtether.dev/oidc?x=1&y=2']) {
    assert.equal(showUntrusted(v), v);
  }
});

test('a terminal escape is shown escaped, never emitted', () => {
  const evil = 'https://evil.example\x1b[2K\rhttps://a.cloudflareaccess.com';
  const s = showUntrusted(evil);
  assert.ok(inert(s), s);
  assert.equal(s, '"https://evil.example\\u001b[2K\\u000dhttps://a.cloudflareaccess.com"');
  assert.equal(showUntrusted('\x07\x7f'), '"\\u0007\\u007f"');
});

test('C1 controls, bidi overrides and look-alike letters are visible as code points', () => {
  assert.equal(showUntrusted('https://a\u009b2K'), '"https://a\\u009b2K"', 'U+009B is a one-byte CSI');
  assert.equal(showUntrusted('email:‮moc.x@a'), '"email:\\u202emoc.x@a"', 'RIGHT-TO-LEFT OVERRIDE');
  assert.equal(showUntrusted('email:Kevin@x.io'), '"email:\\u212aevin@x.io"', 'KELVIN SIGN is not k');
  assert.equal(showUntrusted('a\u{1F600}'), '"a\\ud83d\\ude00"', 'astral: one escape per UTF-16 unit');
  assert.equal(showUntrusted('a\ud800'), '"a\\ud800"', 'a lone surrogate too');
});

test('space, quote and backslash force the quoted form, so padding and quoting cannot imitate a value', () => {
  assert.equal(showUntrusted('https://a.example  (pinned)'), '"https://a.example  (pinned)"');
  assert.equal(showUntrusted('a"b'), '"a\\"b"');
  assert.equal(showUntrusted('a\\b'), '"a\\\\b"');
  assert.equal(showUntrusted(''), '""');
  assert.equal(showUntrusted(null), '""');
  assert.equal(showUntrusted(undefined), '""');
});

test('a long value is cut and says how much was left out', () => {
  const s = showUntrusted('x'.repeat(MAX + 10));
  assert.equal(s, `"${'x'.repeat(MAX)}"…(+10 more)`);
  assert.equal(showUntrusted('x'.repeat(MAX)), 'x'.repeat(MAX));
});

test('a caller may raise the cut (collab show); the escaping rule does not change', () => {
  const long = 'a b'.repeat(400);
  assert.equal(showUntrusted(long, 2000), `"${long}"`);
  assert.equal(showUntrusted('x'.repeat(30) + '\x1b', 20), `"${'x'.repeat(20)}"…(+11 more)`);
  for (const bad of [0, -1, 1.5, 'big', null]) assert.equal(showUntrusted('x'.repeat(MAX + 1), bad), `"${'x'.repeat(MAX)}"…(+1 more)`);
  assert.ok(inert(showUntrusted('ok\x1b]0;title\x07‮', 10_000)));
});

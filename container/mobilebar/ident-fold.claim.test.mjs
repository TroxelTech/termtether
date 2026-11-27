import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldIdentity } from './ident-fold.mjs';

const KELVIN = 'K';
const I_DOT = 'İ';
const LONG_S = 'ſ';
const ANGSTROM = 'Å';

test('claim: identities fold case for ASCII A–Z only — ASCII letters fold exactly as toLowerCase did', () => {
  assert.equal(foldIdentity('Email:Kevin@Example.COM'), 'email:kevin@example.com');
  assert.equal(foldIdentity('github:Alice-Bob_9'), 'github:alice-bob_9');
  assert.equal(foldIdentity('already lower'), 'already lower');
});

test('no non-ASCII code point is folded — none can become (or merge with) another letter', () => {
  for (const ch of [KELVIN, I_DOT, LONG_S, ANGSTROM, 'Å', 'Ü', 'İ']) {
    assert.equal(foldIdentity(`email:${ch}evin@x.io`), `email:${ch}evin@x.io`, ch.codePointAt(0).toString(16));
  }
  assert.equal(`email:${KELVIN}evin@x.io`.toLowerCase(), 'email:kevin@x.io');
  assert.notEqual(foldIdentity(`email:${KELVIN}evin@x.io`), foldIdentity('email:Kevin@x.io'));
  assert.notEqual(foldIdentity(`${ANGSTROM}sa@x.io`), foldIdentity('Åsa@x.io'));
});

test('null / undefined / non-strings fold to a string', () => {
  assert.equal(foldIdentity(null), '');
  assert.equal(foldIdentity(undefined), '');
  assert.equal(foldIdentity(42), '42');
});

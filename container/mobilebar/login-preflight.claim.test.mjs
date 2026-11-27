import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relayEnvRefusal, dirWriteError } from './login-preflight.mjs';
import { parse, set } from './relayenv.mjs';
import * as tofu from './owner-tofu.mjs';

const PATH = '/home/u/.config/termtether/relay.env';
const reader = (text) => () => text;
const enoent = () => { throw Object.assign(new Error('no such file'), { code: 'ENOENT' }); };

test('claim: login refuses before asking for a code when it could not save the result — a relay.env relayenv.parse accepts, or none at all, lets login go on', () => {
  assert.deepEqual(relayEnvRefusal({ path: PATH, read: reader('# c\n\nTT_HANDLE=h\nTT_CONNECTOR_CRED=x\n'), parse }), []);
  assert.deepEqual(relayEnvRefusal({ path: PATH, read: reader(''), parse }), []);
  assert.deepEqual(relayEnvRefusal({ path: PATH, read: enoent, parse }), [], 'a first login writes a fresh file');
});

test('an unparseable relay.env is refused with a readable reason that never prints a value', () => {
  const r = relayEnvRefusal({ path: PATH, read: reader('TT_HANDLE=h\nTT_CONNECTOR_CRED=SECRETCRED\nnot a kv line\n'), parse, cliName: 'termtether-dev', handle: 'h' });
  const out = r.join('\n');
  assert.match(out, /login REFUSED: \/home\/u\/\.config\/termtether\/relay\.env cannot be read unambiguously \(line 3 is not KEY=value\)/);
  assert.match(out, /Nothing was started and nothing was changed/);
  assert.match(out, /`termtether-dev login h`/);
  assert.ok(!out.includes('SECRETCRED') && !out.includes('not a kv line'), 'no file content in the message');
  const dup = relayEnvRefusal({ path: PATH, read: reader('TT_OWNER=email:a@x.io\nTT_OWNER=email:b@x.io\n'), parse }).join('\n');
  assert.match(dup, /duplicate key TT_OWNER \(line 2\)/);
  assert.ok(!dup.includes('a@x.io') && !dup.includes('b@x.io'));
});

test('cannot validate means cannot write: no relayenv parse, or an unreadable file, is refused', () => {
  for (const read of [reader('TT_HANDLE=h\n'), enoent]) {
    assert.match(relayEnvRefusal({ path: PATH, read, parse: null }).join('\n'), /cannot load mobilebar\/relayenv\.mjs[\s\S]*update/);
  }
  const eacces = () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }); };
  assert.match(relayEnvRefusal({ path: PATH, read: eacces, parse }).join('\n'), /cannot read .*relay\.env \(EACCES\)/);
});

test('owner-tofu.mjs (the module login loads by installed path) carries it', () => {
  assert.equal(tofu.relayEnvRefusal, relayEnvRefusal);
});

const writable = () => {};

test('a handle saveCred could not write is refused before infra is asked, shown escaped', () => {
  for (const handle of ['h x', 'h;rm', 'h$(id)', '"h', 'h\x1b[2K']) {
    const out = relayEnvRefusal({ path: PATH, read: reader('TT_HANDLE=old\n'), parse, set, access: writable, handle }).join('\n');
    assert.match(out, /login REFUSED: the handle .* cannot be saved in .*relay\.env \(value (contains a shell metacharacter|starts with a quote)/, handle);
    assert.match(out, /Nothing was started and nothing was changed/);
    assert.ok(!out.includes('\x1b'), 'the handle is printed escaped');
  }
  assert.deepEqual(relayEnvRefusal({ path: PATH, read: reader('TT_HANDLE=old\n'), parse, set, access: writable, handle: 'my-box' }), []);
  assert.deepEqual(relayEnvRefusal({ path: PATH, read: enoent, parse, set, access: writable, handle: 'h' }), [], 'dry-run on a fresh file');
});

test('a config directory this user cannot write is refused before infra is asked', () => {
  const denied = (d) => { throw Object.assign(new Error('denied ' + d), { code: 'EACCES' }); };
  const out = relayEnvRefusal({ path: PATH, read: reader('TT_HANDLE=h\n'), parse, set, access: denied, handle: 'h' }).join('\n');
  assert.match(out, /login REFUSED: cannot write to \/home\/u\/\.config\/termtether \(EACCES\)/);
  assert.match(out, /Nothing was started/);
  assert.match(out, /`termtether login h` again/);
});

test('a directory that does not exist yet is judged by the nearest ancestor saveCred would create it in', () => {
  const seen = [];
  const fs = (ok) => (d) => {
    seen.push(d);
    if (d !== ok) throw Object.assign(new Error('x'), { code: 'ENOENT' });
  };
  assert.equal(dirWriteError('/home/u/.config/termtether', fs('/home/u')), null);
  assert.deepEqual(seen, ['/home/u/.config/termtether', '/home/u/.config', '/home/u']);
  assert.equal(dirWriteError('/home/u/.config/termtether', fs('/nowhere')).code, 'ENOENT', 'walks to / and gives up');
  const ro = (d) => { throw Object.assign(new Error('x'), { code: d === '/ro/a' ? 'ENOENT' : 'EROFS' }); };
  assert.equal(dirWriteError('/ro/a', ro).code, 'EROFS');
});

test('an old caller that passes neither set nor access gets the original checks only', () => {
  assert.deepEqual(relayEnvRefusal({ path: PATH, read: reader('TT_HANDLE=h\n'), parse, handle: 'h x' }), []);
});

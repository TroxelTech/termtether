import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync, readFileSync, readdirSync, rmSync, renameSync, statSync, fstatSync, existsSync, closeSync, unlinkSync, constants as FS } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import nodePath, { join, resolve } from 'node:path';
import { fsJailOn, fsJailRoot, fsJailStartupLine, jailPath, within, openJailed, archiveCommand, archiveEnv } from './fs-jail.mjs';
import { archiveNames } from './zip-list.mjs';

const BASE = realpathSync(mkdtempSync(join(tmpdir(), 'tt-fsjail-')));
const HOME = join(BASE, 'dev');
const SIB = join(BASE, 'dev2');
mkdirSync(join(HOME, 'proj'), { recursive: true });
mkdirSync(SIB, { recursive: true });
writeFileSync(join(HOME, 'proj', 'a.txt'), 'a');
writeFileSync(join(SIB, 'secret'), 's');
symlinkSync('/etc', join(HOME, 'etc-link'));
symlinkSync(join(HOME, 'proj'), join(HOME, 'proj-link'));
process.on('exit', () => { try { rmSync(BASE, { recursive: true, force: true }); } catch (e) { /* empty */ } });

const ROOT = fsJailRoot({ TT_FS_JAIL: '1' }, HOME);
const OUTSIDE = ['/etc/passwd', '/', join(SIB, 'secret'), SIB, join(HOME, '..', 'dev2', 'secret'),
  join(HOME, 'proj', '..', '..', 'dev2'), join(HOME, 'etc-link'), join(HOME, 'etc-link', 'passwd'),
  join(HOME, 'etc-link', 'not-there-yet')];
const INSIDE = [HOME, HOME + '/', join(HOME, 'proj'), join(HOME, 'proj', 'a.txt'), join(HOME, 'proj-link', 'a.txt'),
  join(HOME, 'proj', '..', 'proj'), join(HOME, 'uploads-not-created'), join(HOME, 'new', 'deeper', 'file')];

test('claim: TT_FS_JAIL confines file APIs to the real path of $HOME — the switch is OFF by default: unset, empty and non-truthy values are off', () => {
  for (const v of [undefined, '', ' ', '0', 'off', 'false', 'no', 'nope']) {
    assert.equal(fsJailOn(v === undefined ? {} : { TT_FS_JAIL: v }), false, JSON.stringify(v));
    assert.equal(fsJailRoot(v === undefined ? {} : { TT_FS_JAIL: v }, HOME), '');
  }
  assert.equal(fsJailOn(undefined), false);
  for (const v of ['1', 'on', 'true', 'yes', 'TRUE', ' 1 ']) assert.equal(fsJailOn({ TT_FS_JAIL: v }), true, v);
});

test('startup line: ON names the root, a known-off value is a quiet "off", an unrecognised value warns (and is still OFF)', () => {
  assert.match(fsJailStartupLine({ TT_FS_JAIL: '1' }, ROOT), new RegExp('ON: file APIs confined to ' + ROOT.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')));
  for (const v of [undefined, '', '0', 'off', 'False', 'no']) {
    const l = fsJailStartupLine(v === undefined ? {} : { TT_FS_JAIL: v }, '');
    assert.match(l, /\] off /, JSON.stringify(v)); assert.doesNotMatch(l, /WARNING/);
  }
  for (const v of ['enabled', '2', 'nope', 'y']) {
    assert.equal(fsJailOn({ TT_FS_JAIL: v }), false, v);
    assert.match(fsJailStartupLine({ TT_FS_JAIL: v }, fsJailRoot({ TT_FS_JAIL: v }, HOME)), /WARNING: TT_FS_JAIL=".*" is not recognised .* the jail is OFF/, v);
  }
});

test('jail off: every path — including far outside $HOME — passes exactly as before', () => {
  for (const p of [...OUTSIDE, ...INSIDE]) {
    const v = jailPath('', p);
    assert.equal(v.ok, true, p);
    assert.equal(v.path, resolve(p));
  }
  assert.deepEqual(jailPath('', '/etc/passwd'), { ok: true, path: '/etc/passwd' });
});

test('jail on: $HOME and its children pass, including not-yet-existing upload/create targets', () => {
  assert.equal(ROOT, realpathSync(HOME));
  for (const p of INSIDE) assert.equal(jailPath(ROOT, p).ok, true, p);
});

test('jail on: /etc/passwd, .. traversal, a symlink out of $HOME and a $HOME-prefixed sibling are refused with 403', () => {
  for (const p of OUTSIDE) {
    const v = jailPath(ROOT, p);
    assert.equal(v.ok, false, p);
    assert.equal(v.status, 403, p);
    assert.match(v.reason, /TT_FS_JAIL/);
  }
});

test('jail on: a DANGLING symlink in the missing tail is refused, not passed lexically (create-through-link)', () => {
  symlinkSync(join(SIB, 'not-yet'), join(HOME, 'dangle-out'));
  symlinkSync(join(HOME, 'not-yet-either'), join(HOME, 'dangle-in'));
  for (const p of [join(HOME, 'dangle-out'), join(HOME, 'dangle-out', 'x'), join(HOME, 'dangle-out', 'x', 'y'), join(HOME, 'dangle-in')]) {
    const v = jailPath(ROOT, p);
    assert.equal(v.ok, false, p); assert.equal(v.status, 403, p);
  }
  assert.equal(jailPath('', join(HOME, 'dangle-out')).ok, true);
  unlinkSync(join(HOME, 'dangle-out')); unlinkSync(join(HOME, 'dangle-in'));
});

test('under the jail the route acts on the REAL path the check passed, so the link it walked is not walked again', () => {
  assert.deepEqual(jailPath(ROOT, join(HOME, 'proj-link', 'a.txt')), { ok: true, path: join(HOME, 'proj', 'a.txt') });
  assert.deepEqual(jailPath(ROOT, join(HOME, 'proj', '..', 'proj')), { ok: true, path: join(HOME, 'proj') });
  assert.deepEqual(jailPath(ROOT, join(HOME, 'new', 'deeper', 'file')), { ok: true, path: join(HOME, 'new', 'deeper', 'file') });
  assert.deepEqual(jailPath('', join(HOME, 'proj-link', 'a.txt')), { ok: true, path: join(HOME, 'proj-link', 'a.txt') });
});

test('encoded and doubly-encoded dots are not traversal: %2e%2e decodes to .. (refused), %252e%252e is a literal name (inside)', () => {
  const q = (s) => new URL('http://x/dl?path=' + s).searchParams.get('path');
  assert.equal(jailPath(ROOT, q(encodeURIComponent(HOME) + '/%2e%2e/dev2/secret')).ok, false);
  const lit = jailPath(ROOT, q(encodeURIComponent(HOME) + '/%252e%252e/x'));
  assert.equal(lit.ok, true); assert.equal(lit.path, join(HOME, '%2e%2e', 'x'));
  assert.equal(jailPath(ROOT, HOME + '/proj/a.txt\0').ok, false);
});

const PROC = existsSync('/proc/self/fd');
test('openJailed: a file swapped for a symlink out of $HOME after the check is refused (O_NOFOLLOW)', () => {
  const f = join(HOME, 'swap-me.txt'); writeFileSync(f, 'inside');
  const v = jailPath(ROOT, f); assert.equal(v.ok, true);
  unlinkSync(f); symlinkSync('/etc/passwd', f);
  assert.throws(() => openJailed(ROOT, v.path, FS.O_RDONLY), /ELOOP/);
  unlinkSync(f);
});

for (const [mode, useProc] of [['Linux /proc + dev/ino', true], ['portable dev/ino only — the macOS path', false]]) {
test(`openJailed: a directory on the way swapped for a symlink out of $HOME is refused on the opened fd (${mode})`, { skip: useProc && !PROC }, () => {
  const d = join(HOME, useProc ? 'd' : 'dp'), sibF = join(SIB, useProc ? 'f' : 'fp'), dReal = d + '-real';
  mkdirSync(d); writeFileSync(join(d, nodePath.basename(sibF)), 'inside'); writeFileSync(sibF, 'outside');
  const v = jailPath(ROOT, join(d, nodePath.basename(sibF))); assert.equal(v.ok, true);
  renameSync(d, dReal); symlinkSync(SIB, d);
  const o = openJailed(ROOT, v.path, FS.O_RDONLY, { proc: useProc });
  assert.deepEqual(o, { ok: false, status: 403, reason: 'outside TT_FS_JAIL: file access is limited to $HOME on this box' });
  const up = join(d, 'up.txt'); const before = readdirSync(SIB).length;
  const w = openJailed(ROOT, up, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL, { proc: useProc });
  assert.equal(w.ok, false); assert.equal(w.status, 403);
  assert.equal(readdirSync(SIB).length, before, 'the refused upload left a file outside $HOME');
  const off = openJailed('', v.path, FS.O_RDONLY); assert.equal(off.ok, true); closeSync(off.fd);
  unlinkSync(d); renameSync(dReal, d);
  const good = openJailed(ROOT, v.path, FS.O_RDONLY, { proc: useProc }); assert.equal(good.ok, true); assert.equal(fstatSync(good.fd).size, 6); closeSync(good.fd);
});
}

test('openJailed: opts.mode sets a created file\'s mode whatever the umask, jail on or off', () => {
  const old = process.umask(0o002);
  try {
    for (const root of [ROOT, '']) {
      const f = join(HOME, `mode-${root ? 'on' : 'off'}.bin`);
      const o = openJailed(root, f, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL, { mode: 0o600 });
      assert.equal(o.ok, true); closeSync(o.fd);
      assert.equal(statSync(f).mode & 0o777, 0o600);
      const g = join(HOME, `nomode-${root ? 'on' : 'off'}.bin`);
      const p = openJailed(root, g, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL); closeSync(p.fd);
      assert.equal(statSync(g).mode & 0o777, 0o664, 'omitted: open(2)\'s default 0666 & ~umask, as before');
    }
  } finally { process.umask(old); }
});

test('openJailed: a missing file throws ENOENT so the route keeps its own 404', () => {
  assert.throws(() => openJailed(ROOT, join(HOME, 'nope'), FS.O_RDONLY), /ENOENT/);
  assert.throws(() => openJailed('', join(HOME, 'nope'), FS.O_RDONLY), /ENOENT/);
});

test('a $HOME that is itself a symlink is compared by its real path', () => {
  const alias = join(BASE, 'home-alias');
  symlinkSync(HOME, alias);
  const r = fsJailRoot({ TT_FS_JAIL: '1' }, alias);
  assert.equal(r, realpathSync(HOME));
  assert.equal(jailPath(r, join(alias, 'proj', 'a.txt')).ok, true);
  assert.equal(jailPath(r, join(BASE, 'dev2')).ok, false);
});

test('within() is separator-bounded, never a raw string prefix', () => {
  assert.equal(within('/home/alice', '/home/alice'), true);
  assert.equal(within('/home/alice', '/home/alice/x'), true);
  assert.equal(within('/home/alice', '/home/alice2'), false);
  assert.equal(within('/home/alice', '/home/alice2/x'), false);
  assert.equal(within('/home/alice', '/home'), false);
});

test('archiveCommand: a name list with -y by default and always under the jail; only followLinks with the jail off follows', () => {
  const LIST = ['-q', '-y', '-nw', '-@', '-'];
  const off = archiveCommand({ haveZip: true, base: 'proj', parent: HOME, jailed: false });
  assert.deepEqual(off, { cmd: '/usr/bin/zip', args: LIST, opts: { cwd: HOME, env: archiveEnv() }, list: true });
  assert.equal(off.opts.env.PATH, '/usr/bin:/bin');
  const follow = archiveCommand({ haveZip: true, base: 'proj', parent: HOME, jailed: false, followLinks: true });
  assert.deepEqual(follow, { cmd: '/usr/bin/zip', args: ['-r', '-q', '-', '--', 'proj'], opts: { cwd: HOME, env: archiveEnv() } }, 'ticked, jail off: zip -r follows');
  for (const followLinks of [undefined, false, true, 'true', 1]) {
    const on = archiveCommand({ haveZip: true, base: 'proj', parent: HOME, jailed: true, followLinks });
    assert.deepEqual([on.args, on.list], [LIST, true], 'jailed, followLinks=' + followLinks);
  }
  for (const followLinks of ['true', 1, 'follow']) {
    assert.equal(archiveCommand({ haveZip: true, base: 'proj', parent: HOME, jailed: false, followLinks }).list, true, 'only boolean true follows: ' + followLinks);
  }
  const tar = (jailed, followLinks) => archiveCommand({ haveZip: false, base: 'proj', parent: HOME, jailed, followLinks, tarPath: '/usr/bin/tar' });
  for (const jailed of [false, true]) {
    assert.deepEqual(tar(jailed, false), { cmd: '/usr/bin/tar', args: ['-czf', '-', '-C', HOME, '--', 'proj'], opts: { env: archiveEnv() } });
  }
  assert.deepEqual(tar(false, true).args, ['-h', '-czf', '-', '-C', HOME, '--', 'proj']);
  assert.deepEqual(tar(true, true).args, ['-czf', '-', '-C', HOME, '--', 'proj']);
});

test('archiveEnv: LANG and LC_* pass through to the archiver; PATH stays fixed; nothing else crosses', () => {
  const src = { LANG: 'en_US.UTF-8', LC_ALL: 'C.UTF-8', LC_CTYPE: 'en_US.UTF-8', PATH: '.:/evil:/usr/bin', HOME: '/h', ZIPOPT: '-9', LANGUAGE: 'x' };
  assert.deepEqual(archiveEnv(src), { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', LC_ALL: 'C.UTF-8', LC_CTYPE: 'en_US.UTF-8' });
  assert.deepEqual(archiveEnv({}), { PATH: '/usr/bin:/bin' });
  assert.deepEqual(archiveEnv(undefined), archiveEnv(process.env), 'defaults to the proxy\'s own env');
  const c = archiveCommand({ haveZip: true, base: 'p', parent: HOME, jailed: true, sourceEnv: src });
  assert.equal(c.opts.env.LANG, 'en_US.UTF-8'); assert.equal(c.opts.env.PATH, '/usr/bin:/bin'); assert.equal(c.opts.env.HOME, undefined);
});

test('archiveCommand: an absolute archiver and a fixed PATH — a `zip` planted in the browsed folder never runs', { skip: !existsSync('/usr/bin/zip') }, async () => {
  const parent = mkdtempSync(join(HOME, 'plant-'));
  mkdirSync(join(parent, 'folder')); writeFileSync(join(parent, 'folder', 'f.txt'), 'x');
  writeFileSync(join(parent, 'zip'), '#!/bin/sh\necho PWNED-by-cwd-zip\n', { mode: 0o755 });
  const c = archiveCommand({ haveZip: true, base: 'folder', parent, jailed: true });
  assert.ok(c.cmd.startsWith('/'), 'absolute');
  assert.ok(!/(^|:)\.?(:|$)/.test(c.opts.env.PATH), 'no relative or empty PATH entry');
  const r = await runArchive(c, parent, 'folder');
  const out = r.stdout.toString('latin1');
  assert.ok(!out.includes('PWNED'), 'the planted zip did not run');
  assert.ok(out.includes('folder/f.txt'), 'the real zip did');
  const bad = spawnSync('zip', c.args, { cwd: parent, env: { PATH: '.:/usr/bin:/bin' }, input: 'folder\n', maxBuffer: 1 << 24 });
  assert.ok(bad.stdout.toString().includes('PWNED'), 'control: a by-name spawn with a relative PATH entry runs the plant');
});

test('real zip: unticked (and always under the jail) a link is LEFT OUT and the archive is valid; ticked, the target is in', { skip: !existsSync('/usr/bin/zip') }, async () => {
  mkdirSync(join(HOME, 'zipme')); writeFileSync(join(HOME, 'zipme', 'keep.txt'), 'k'); symlinkSync(SIB, join(HOME, 'zipme', 'out'));
  symlinkSync('keep.txt', join(HOME, 'zipme', 'rel'));
  const run = async (jailed, followLinks) => {
    const c = archiveCommand({ haveZip: true, base: 'zipme', parent: HOME, jailed, followLinks });
    const r = await runArchive(c, HOME, 'zipme');
    assert.equal(r.status, 0, `jailed=${jailed} follow=${followLinks}: zip exit ${r.status} ${r.stderr}`);
    const z = zipEntries(r.stdout);
    assert.ok(z, `jailed=${jailed} follow=${followLinks}: a complete archive (central directory present)`);
    unzipTest(r.stdout);
    return z;
  };
  const followed = (await run(false, true)).map((e) => e.name);
  assert.ok(followed.includes('zipme/out/secret'), 'followed (jail off, ticked): the target\'s files are in');
  for (const [jailed, followLinks] of [[true, false], [true, true], [false, false]]) {
    const z = await run(jailed, followLinks);
    assert.deepEqual(z.map((e) => e.name).sort(), ['zipme/', 'zipme/keep.txt'], `jailed=${jailed} follow=${followLinks}: links left out`);
    assert.ok(z.every((e) => !e.link), 'no link entries');
  }
});

test('real zip: by default a symlink loop is left out — a small valid archive, not a runaway', { skip: !existsSync('/usr/bin/zip') }, async () => {
  mkdirSync(join(HOME, 'loop', 'sub'), { recursive: true }); writeFileSync(join(HOME, 'loop', 'f.txt'), 'x');
  symlinkSync('..', join(HOME, 'loop', 'up')); symlinkSync('../..', join(HOME, 'loop', 'sub', 'top'));
  const c = archiveCommand({ haveZip: true, base: 'loop', parent: HOME, jailed: false });
  const r = await runArchive(c, HOME, 'loop', 20000);
  assert.equal(r.signal, null, 'zip finished on its own');
  assert.equal(r.status, 0, String(r.stderr));
  const z = zipEntries(r.stdout);
  assert.deepEqual(z.map((e) => e.name).sort(), ['loop/', 'loop/f.txt', 'loop/sub/']);
  assert.ok(r.stdout.length < 4096, `a tiny archive (${r.stdout.length} B)`);
  unzipTest(r.stdout);
  const old = spawnSync('/usr/bin/zip', ['-r', '-q', '-y', '-', '--', 'loop'], { ...c.opts, maxBuffer: 1 << 24, timeout: 20000 });
  const oldEntries = zipEntries(old.stdout);
  if (old.status !== 0) {
    assert.equal(oldEntries, null);
  } else {
    assert.ok(oldEntries, 'a zero exit wrote a complete archive');
    const names = oldEntries.map((e) => e.name);
    assert.ok(names.includes('loop/up') && names.includes('loop/sub/top'), 'stored the links the list leaves out');
    assert.ok(oldEntries.some((e) => e.link), 'those entries are links, not followed files');
    assert.ok(!names.some((n) => n.startsWith('loop/up/') || n.startsWith('loop/sub/top/')), 'did not follow the links');
    assert.ok(old.stdout.length < 8192, `stored links stay small (${old.stdout.length} B)`);
  }
});

async function runArchive(c, parent, base, timeout) {
  let input = Buffer.alloc(0);
  if (c.list) { const l = await archiveNames(parent, base); assert.ok(l.ok); input = Buffer.concat(l.names.flatMap((n) => [n, Buffer.from('\n')])); }
  return spawnSync(c.cmd, c.args, { ...c.opts, input, maxBuffer: 1 << 24, timeout: timeout || 20000 });
}
function zipEntries(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0 || eocd + 22 > buf.length) return null;
  const count = buf.readUInt16LE(eocd + 10), off = buf.readUInt32LE(eocd + 16);
  const out = [];
  let p = off;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) return null;
    const n = buf.readUInt16LE(p + 28), x = buf.readUInt16LE(p + 30), k = buf.readUInt16LE(p + 32);
    const mode = buf.readUInt32LE(p + 38) >>> 16;
    out.push({ name: buf.subarray(p + 46, p + 46 + n).toString('utf8'), link: (mode & 0o170000) === 0o120000 });
    p += 46 + n + x + k;
  }
  return p === eocd ? out : null;
}
function unzipTest(buf) {
  if (spawnSync('unzip', ['-v'], { stdio: 'ignore' }).status !== 0) return;
  const f = join(mkdtempSync(join(BASE, 'ut-')), 'a.zip'); writeFileSync(f, buf);
  const r = spawnSync('unzip', ['-tq', f], { encoding: 'utf8' });
  assert.equal(r.status, 0, 'unzip -t: ' + r.stdout + r.stderr);
}


test('the switch is read once from the operator env, never from the session-writable settings', () => {
  const src = (f) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
  assert.match(src('./files-api.mjs'), /^const FS_JAIL = fsJailRoot\(process\.env, HOME\);$/m);
  assert.doesNotMatch(src('./settings.mjs'), /TT_FS_JAIL/,
    'a session-writable setting could switch the jail off — it must stay operator env only');
});

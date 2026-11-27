import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const ROOT = join(import.meta.dirname, '..');
const INSTALL_SH = readFileSync(join(ROOT, 'install.sh'), 'utf8');

const START = '\n_vkey() {';
const END = '\nfetch_source() {';
const a = INSTALL_SH.indexOf(START), b = INSTALL_SH.indexOf(END);
assert.ok(a > 0 && b > a, 'install.sh no longer contains the release-manifest verifier block');
const VERIFIER = INSTALL_SH.slice(a, b);

const sh = (script, env = {}) =>
  execFileSync('bash', ['-c', script], { env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function harness() {
  const dir = mkdtempSync(join(tmpdir(), 'tt-relman-'));
  execFileSync('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', join(dir, 'k.pem')]);
  execFileSync('openssl', ['ec', '-in', join(dir, 'k.pem'), '-pubout', '-out', join(dir, 'pub.pem')], { stdio: 'ignore' });
  const pub = readFileSync(join(dir, 'pub.pem'), 'utf8').trim();
  writeFileSync(join(dir, 'source.tgz'), 'pretend-this-is-a-tarball');
  const sha = execFileSync('openssl', ['dgst', '-sha256', '-r', join(dir, 'source.tgz')], { encoding: 'utf8' }).split(' ')[0];

  const manifest = (over = {}) => JSON.stringify({
    v: 1, purpose: 'agent-release', tier: 'termtether.io',
    version: '2026.09.1901', sha256: sha, size: 24, issued: '2026-09-19T00:00:00Z', ...over,
  });
  const put = (doc, { signKey = join(dir, 'k.pem') } = {}) => {
    writeFileSync(join(dir, 'source.manifest.json'), doc);
    execFileSync('openssl', ['dgst', '-sha256', '-sign', signKey, '-out', join(dir, 'source.manifest.json.sig'), join(dir, 'source.manifest.json')]);
  };
  const box = join(dir, 'box');
  const mk = (...p) => { execFileSync('mkdir', ['-p', join(box, ...p)]); return join(box, ...p); };
  const setFloorFile = (version) =>
    writeFileSync(join(mk('config'), 'release-floor.json'), JSON.stringify({ version, at: '2026-09-19T00:00:00Z' }));
  const setInstalled = (version) => writeFileSync(join(mk('root', 'connector'), 'VERSION'), `${version}\n`);
  const run = (tier = 'termtether.io', env = {}) => {
    env = { TT_CONFIG_DIR: join(box, 'config'), TT_INSTALL_ROOT: join(box, 'root'), ...env };
    const script = [
      'exec 2>&1',
      `SOURCE_SIGNING_PUB='${pub}'`,
      VERIFIER,
      `verify_release_manifest '${dir}' '${tier}'; echo "RC=$?"`,
    ].join('\n');
    let out = '';
    try { out = sh(script, env); } catch (e) { out = String(e.stdout || '') + String(e.stderr || ''); }
    const m = /RC=(\d+)/.exec(out);
    return { code: m ? Number(m[1]) : -1, out };
  };
  return { dir, box, pub, sha, manifest, put, run, setFloorFile, setInstalled, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('claim: a bundle signed for another tier, or older than the floor, is refused — a manifest for THIS tier, over THESE bytes, is accepted', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.put(h.manifest());
  const r = h.run();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /release manifest verified — termtether\.io 2026\.09\.1901/);
});

test('a validly-signed bundle carrying the WRONG TIER is refused', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.put(h.manifest({ tier: 'termtether.dev' }));
  const r = h.run('termtether.io');
  assert.equal(r.code, 1);
  assert.match(r.out, /built for tier 'termtether\.dev' but this box is on 'termtether\.io'/);
  assert.match(r.out, /cross-tier bundle is never installed/);
});

test('a validly-signed OLDER version is refused against the floor the CLI passes down', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.put(h.manifest({ version: '2026.09.1801' }));
  const older = h.run('termtether.io', { TT_MIN_VERSION: '2026.09.1901' });
  assert.equal(older.code, 1);
  assert.match(older.out, /is not NEWER than the 2026\.09\.1901/);
  h.put(h.manifest({ version: '2026.09.1901' }));
  assert.equal(h.run('termtether.io', { TT_MIN_VERSION: '2026.09.1901' }).code, 1);
  h.put(h.manifest({ version: '2026.09.1902' }));
  assert.equal(h.run('termtether.io', { TT_MIN_VERSION: '2026.09.1901' }).code, 0);
  h.put(h.manifest({ version: '2026.09.1909' }));
  assert.equal(h.run('termtether.io', { TT_MIN_VERSION: '2026.09.1908' }).code, 0);
});

test('an unreadable version is refused rather than let through as "different"', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.put(h.manifest({ version: 'latest' }));
  assert.equal(h.run('termtether.io', { TT_MIN_VERSION: '2026.09.1901' }).code, 1);
  h.put(h.manifest());
  assert.equal(h.run('termtether.io', { TT_MIN_VERSION: 'junk' }).code, 1);
});

test('a manifest that does not describe source.tgz is refused', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.put(h.manifest({ sha256: 'b'.repeat(64) }));
  const r = h.run();
  assert.equal(r.code, 1);
  assert.match(r.out, /NOT the bundle this manifest describes/);
  h.put(h.manifest({ sha256: '' }));
  assert.match(h.run().out, /commits to no usable bundle hash/);
});

test('a document signed for another purpose cannot be replayed as a release', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.put(h.manifest({ purpose: 'pinset' }));
  const r = h.run();
  assert.equal(r.code, 1);
  assert.match(r.out, /is a 'pinset', not an agent release/);
});

test('a manifest signed by another key, or altered after signing, is refused', (t) => {
  const h = harness(); t.after(h.cleanup);
  const other = join(h.dir, 'other.pem');
  execFileSync('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', other]);
  h.put(h.manifest(), { signKey: other });
  assert.match(h.run().out, /SIGNATURE DID NOT VERIFY/);
  h.put(h.manifest());
  writeFileSync(join(h.dir, 'source.manifest.json'), h.manifest({ tier: 'termtether.dev' }));
  assert.match(h.run('termtether.dev').out, /SIGNATURE DID NOT VERIFY/);
});

test('no manifest at all is refused — and TT_ALLOW_UNSIGNED is the only way past, as it already was', (t) => {
  const h = harness(); t.after(h.cleanup);
  rmSync(join(h.dir, 'source.manifest.json'), { force: true });
  rmSync(join(h.dir, 'source.manifest.json.sig'), { force: true });
  const r = h.run();
  assert.equal(r.code, 1);
  assert.match(r.out, /no signed release manifest/);
  const allowed = h.run('termtether.io', { TT_ALLOW_UNSIGNED: '1' });
  assert.equal(allowed.code, 0);
  assert.match(allowed.out, /WITHOUT version\/tier binding/);
});

test('an empty or truncated manifest is refused, not treated as absent-and-fine', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.put(h.manifest());
  writeFileSync(join(h.dir, 'source.manifest.json'), '');
  assert.equal(h.run().code, 1);
  writeFileSync(join(h.dir, 'source.manifest.json'), '{"v":1,"purpose":"agent-rele');
  assert.match(h.run().out, /SIGNATURE DID NOT VERIFY/);
});

test('fetch_source actually calls the verifier — a gate nothing invokes protects nothing', () => {
  assert.match(INSTALL_SH, /curl --proto '=https' --tlsv1.2 -fsSL "\$urlbase\/source\.manifest\.json" -o "\$tmp\/source\.manifest\.json"/);
  assert.match(INSTALL_SH, /verify_release_manifest "\$tmp" "\$BASE" \|\| vrc=\$\?/);
  assert.match(INSTALL_SH, /\[ "\$vrc" = 0 \] \|\| \{ rm -rf "\$tmp"; exit 1; \}/);
  assert.ok(INSTALL_SH.indexOf('verify_release_manifest "$tmp"') < INSTALL_SH.indexOf('install -d "$dest"'));
});


test('a manual update (no TT_MIN_VERSION) is held to the version this box already runs', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.setInstalled('2026.09.1901');
  h.put(h.manifest({ version: '2026.09.1801' }));
  const r = h.run();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /is not NEWER than the 2026\.09\.1901/);
  assert.match(r.out, /derived from this box's own state/);
  assert.match(r.out, /TT_ALLOW_DOWNGRADE=1/);
  h.put(h.manifest({ version: '2026.09.1901' }));
  assert.equal(h.run().code, 3);
  h.put(h.manifest({ version: '2026.09.1902' }));
  assert.equal(h.run().code, 0);
});

test('the derived floor is the HIGHER of the persisted mark and the installed VERSION', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.setInstalled('2026.09.1801');
  h.setFloorFile('2026.09.1901');
  h.put(h.manifest({ version: '2026.09.1805' }));
  assert.match(h.run().out, /is not NEWER than the 2026\.09\.1901/);
  h.setFloorFile('2026.09.1701');
  h.setInstalled('2026.09.1901');
  assert.match(h.run().out, /is not NEWER than the 2026\.09\.1901/);
});

test('no state at all still installs — a first install has no floor to hold', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.put(h.manifest({ version: '2026.09.1901' }));
  const r = h.run();
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /not NEWER/);
});

test('a first install derives no floor and prints NOTHING to stderr', (t) => {
  const h = harness(); t.after(h.cleanup);
  const r = spawnSync('bash', ['-c', `${VERIFIER}\n_derive_floor termtether.io`], {
    encoding: 'utf8',
    env: { ...process.env, TT_CONFIG_DIR: join(h.box, 'config'), TT_INSTALL_ROOT: join(h.box, 'root') },
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, '');
  h.setInstalled('2026.09.1901');
  const r2 = spawnSync('bash', ['-c', `${VERIFIER}\n_derive_floor termtether.io`], {
    encoding: 'utf8',
    env: { ...process.env, TT_CONFIG_DIR: join(h.box, 'config'), TT_INSTALL_ROOT: join(h.box, 'root') },
  });
  assert.equal(r2.stdout, '2026.09.1901');
  assert.equal(r2.stderr, '');
});

test('an unreadable floor file or VERSION is ignored, not treated as a floor', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.setInstalled('not-a-version');
  h.setFloorFile('latest');
  h.put(h.manifest({ version: '2026.09.1901' }));
  assert.equal(h.run().code, 0);
  h.setInstalled('2026.09.1902');
  assert.equal(h.run().code, 1);
});

test('TT_ALLOW_DOWNGRADE lets a deliberate re-install past the DERIVED floor only', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.setInstalled('2026.09.1901');
  h.put(h.manifest({ version: '2026.09.1801' }));
  const ok = h.run('termtether.io', { TT_ALLOW_DOWNGRADE: '1' });
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /derived update floor \(2026\.09\.1901\) is ignored/);
  const still = h.run('termtether.io', { TT_ALLOW_DOWNGRADE: '1', TT_MIN_VERSION: '2026.09.1901' });
  assert.equal(still.code, 1);
  assert.match(still.out, /is not NEWER than the 2026\.09\.1901/);
});

test('TT_ALLOW_DOWNGRADE turns off the floor and NOTHING else', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.setInstalled('2026.09.1901');
  const env = { TT_ALLOW_DOWNGRADE: '1' };
  h.put(h.manifest({ version: '2026.09.1801', tier: 'termtether.dev' }));
  assert.match(h.run('termtether.io', env).out, /cross-tier bundle is never installed/);
  h.put(h.manifest({ version: '2026.09.1801', sha256: 'c'.repeat(64) }));
  assert.match(h.run('termtether.io', env).out, /NOT the bundle this manifest describes/);
  h.put(h.manifest({ version: '2026.09.1801', purpose: 'pinset' }));
  assert.match(h.run('termtether.io', env).out, /not an agent release/);
  h.put(h.manifest({ version: '2026.09.1801' }));
  writeFileSync(join(h.dir, 'source.manifest.json'), h.manifest({ version: '2026.09.1802' }));
  assert.match(h.run('termtether.io', env).out, /SIGNATURE DID NOT VERIFY/);
});

test('the floor is found from the BASE alone, so the macOS branch gets one too', (t) => {
  const h = harness(); t.after(h.cleanup);
  const home = mkdtempSync(join(tmpdir(), 'tt-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  execFileSync('mkdir', ['-p', join(home, '.local/share/termtether-dev/connector')]);
  writeFileSync(join(home, '.local/share/termtether-dev/connector/VERSION'), '2026.09.1901\n');
  h.put(h.manifest({ version: '2026.09.1801', tier: 'termtether.dev' }));
  const r = h.run('termtether.dev', { HOME: home, TT_CONFIG_DIR: '', TT_INSTALL_ROOT: '' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /is not NEWER than the 2026\.09\.1901/);
});

test('the product mapping the derivation uses matches container/product.sh', () => {
  const bases = ['', 'termtether.io', 'TermTether.IO', 'termtether.dev', 'qa.termtether.io', 'box.example.com'];
  const out = sh([
    `. '${join(ROOT, 'container', 'product.sh')}'`,
    VERIFIER,
    ...bases.map((b) => `echo "$(_product_from_base '${b}') $(tt_product_from_base '${b}')"`),
  ].join('\n'), { SOURCE_SIGNING_PUB: 'x' });
  for (const line of out.trim().split('\n')) {
    const [mine, theirs] = line.split(' ');
    assert.equal(mine, theirs, `install.sh maps to ${mine}, product.sh to ${theirs}`);
  }
});


test('a manual update when the box already runs the published version is "already current", not a downgrade', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.setInstalled('2026.10.0731');
  h.put(h.manifest({ version: '2026.10.0731' }));
  const r = h.run();
  assert.equal(r.code, 3, r.out);
  assert.match(r.out, /already on 2026\.10\.0731 — nothing to update\./);
  assert.doesNotMatch(r.out, /REFUSING|downgrade/);
});

test('older than the derived floor is still refused, and newer still installs', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.setInstalled('2026.10.0731');
  h.put(h.manifest({ version: '2026.10.0730' }));
  const older = h.run();
  assert.equal(older.code, 1, older.out);
  assert.match(older.out, /REFUSING .* is not NEWER than the 2026\.10\.0731 .*\(a downgrade\)/);
  h.put(h.manifest({ version: '2026.10.0801' }));
  assert.equal(h.run().code, 0);
});

test('equal to the persisted mark but NOT the installed VERSION is still refused', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.setFloorFile('2026.10.0731');
  h.setInstalled('2026.10.0701');
  h.put(h.manifest({ version: '2026.10.0731' }));
  const r = h.run();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /is not NEWER than the 2026\.10\.0731/);
});

test('an explicit TT_MIN_VERSION equal to the version is still refused (unattended semantics unchanged)', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.setInstalled('2026.10.0731');
  h.put(h.manifest({ version: '2026.10.0731' }));
  const r = h.run('termtether.io', { TT_MIN_VERSION: '2026.10.0731' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /is not NEWER than the 2026\.10\.0731/);
  assert.doesNotMatch(r.out, /already on/);
});

test('"already current" comes only AFTER every other check — a bad bundle at the same version is refused', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.setInstalled('2026.09.1901');
  h.put(h.manifest({ version: '2026.09.1901', tier: 'termtether.dev' }));
  assert.match(h.run().out, /cross-tier bundle is never installed/);
  h.put(h.manifest({ version: '2026.09.1901', sha256: 'c'.repeat(64) }));
  assert.equal(h.run().code, 1);
  h.put(h.manifest({ version: '2026.09.1901' }));
  writeFileSync(join(h.dir, 'source.manifest.json'), h.manifest({ version: '2026.09.1901', size: 99 }));
  assert.match(h.run().out, /SIGNATURE DID NOT VERIFY/);
});

test('TT_ALLOW_DOWNGRADE re-installs the same version on purpose', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.setInstalled('2026.09.1901');
  h.put(h.manifest({ version: '2026.09.1901' }));
  assert.equal(h.run('termtether.io', { TT_ALLOW_DOWNGRADE: '1' }).code, 0);
});

test('fetch_source exits 0 on an already-current box, extracts nothing and reports `current`', (t) => {
  const h = harness(); t.after(h.cleanup);
  const fa = INSTALL_SH.indexOf('\nfetch_source() {'), fb = INSTALL_SH.indexOf('\nswap_shipped_entries() {');
  assert.ok(fa > 0 && fb > fa, 'install.sh no longer contains fetch_source');
  const FETCH = INSTALL_SH.slice(fa, fb);
  execFileSync('openssl', ['dgst', '-sha256', '-sign', join(h.dir, 'k.pem'), '-out', join(h.dir, 'source.tgz.sig'), join(h.dir, 'source.tgz')]);
  const dest = join(h.dir, 'dest'), result = join(h.dir, 'result');
  const go = (version) => {
    h.put(h.manifest({ version }));
    rmSync(result, { force: true });
    const script = [
      'set -euo pipefail', 'exec 2>&1',
      `SOURCE_SIGNING_PUB='${h.pub}'; BASE=termtether.io; CDN='${h.dir}'`,
      'curl() { local out="" url=""; while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; -*) ;; *) url="$1" ;; esac; shift; done; cp "$CDN/$(basename "$url")" "$out"; }',
      VERIFIER, FETCH,
      `fetch_source 'https://termtether.io/install' '${dest}'; echo EXTRACTED`,
    ].join('\n');
    try { return { code: 0, out: sh(script, { TT_CONFIG_DIR: join(h.box, 'config'), TT_INSTALL_ROOT: join(h.box, 'root'), TT_UPDATE_RESULT_FILE: result }) }; }
    catch (e) { return { code: e.status, out: String(e.stdout || '') + String(e.stderr || '') }; }
  };
  h.setInstalled('2026.10.0731');
  const same = go('2026.10.0731');
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /already on 2026\.10\.0731 — nothing to update\./);
  assert.doesNotMatch(same.out, /EXTRACTED/, 'fetch_source must exit, not return into the install');
  assert.ok(!existsSync(dest), 'nothing may be extracted on an already-current box');
  assert.equal(readFileSync(result, 'utf8').trim(), 'current');
  const older = go('2026.10.0730');
  assert.equal(older.code, 1, older.out);
  assert.ok(!existsSync(dest) && !existsSync(result));
});

test('the verifier is shellcheck-clean on its own', () => {
  if (!existsSync('/usr/bin/shellcheck') && !existsSync('/usr/local/bin/shellcheck')) return;
  const f = join(mkdtempSync(join(tmpdir(), 'tt-sc-')), 'v.sh');
  writeFileSync(f, `#!/usr/bin/env bash\nSOURCE_SIGNING_PUB=x\n${VERIFIER}`);
  execFileSync('shellcheck', ['-S', 'warning', f], { encoding: 'utf8' });
});

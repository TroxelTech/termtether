import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpDirs } from './test-kit.mjs';
const mkTmp = tmpDirs();

const ROOT = join(import.meta.dirname, '..');
const INSTALL_SH = readFileSync(join(ROOT, 'install.sh'), 'utf8');

const START = '\n_vkey() {';
const END = '\nfetch_source() {';
const a = INSTALL_SH.indexOf(START), b = INSTALL_SH.indexOf(END);
assert.ok(a > 0 && b > a, 'install.sh no longer contains the release-manifest verifier block');
const VERIFIER = INSTALL_SH.slice(a, b);

const NO_RUN_KIND = { TT_HANDLE: '', TT_ENROLL: '', TT_ENROLL_MODE: '', TT_UPDATE: '', TT_AUTO_UPDATE: '' };

const sh = (script, env = {}) =>
  execFileSync('bash', ['-c', script], { env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function harness() {
  const dir = mkTmp('tt-relman-');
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
  const setInstalled = (version, { journal = `done ${version}` } = {}) => {
    writeFileSync(join(mk('root', 'connector'), 'VERSION'), `${version}\n`);
    if (journal === null) rmSync(join(box, 'root', 'update-state'), { force: true });
    else writeFileSync(join(box, 'root', 'update-state'), `${journal}\n`);
  };
  const setProxyVersion = (version) => writeFileSync(join(mk('root', 'mobilebar'), 'VERSION'), `${version}\n`);
  const run = (tier = 'termtether.io', env = {}) => {
    env = { HOME: box, TT_CONFIG_DIR: join(box, 'config'), TT_INSTALL_ROOT: join(box, 'root'), ...NO_RUN_KIND, ...env };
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
  return { dir, box, pub, sha, manifest, put, run, setFloorFile, setInstalled, setProxyVersion, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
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

test('a signed manifest whose tier JSON.parse and a grep would read differently is refused (nested or repeated key)', (t) => {
  const h = harness(); t.after(h.cleanup);
  const base = JSON.parse(h.manifest());
  const devTier = (doc) => assert.equal(JSON.parse(doc).tier, 'termtether.dev', 'the fixture really is a dev manifest to JSON.parse');
  const nested = JSON.stringify({ v: 1, purpose: 'agent-release', note: { tier: 'termtether.io' }, ...base, tier: 'termtether.dev' });
  const repeated = JSON.stringify(base).replace(/}$/, ',"tier":"termtether.dev"}');
  for (const doc of [nested, repeated]) {
    devTier(doc);
    h.put(doc);
    const r = h.run('termtether.io');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /not the flat JSON document the release pipeline writes/);
    assert.doesNotMatch(r.out, /release manifest verified/);
  }
});

test('a signed manifest in the signer\'s exact form is read field by field, in any key order', (t) => {
  const h = harness(); t.after(h.cleanup);
  const m = JSON.parse(h.manifest());
  h.put(JSON.stringify({ sha256: m.sha256, issued: m.issued, size: m.size, version: m.version, tier: m.tier, purpose: m.purpose, v: m.v }));
  const r = h.run();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /release manifest verified — termtether\.io 2026\.09\.1901/);
  h.put(JSON.stringify(m, null, 2));
  assert.equal(h.run().code, 1);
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
  assert.equal(h.run('termtether.io', { TT_UPDATE: '1' }).code, 3);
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
  const home = mkTmp('tt-home-');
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
  const r = h.run('termtether.io', { TT_UPDATE: '1' });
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
    try { return { code: 0, out: sh(script, { TT_CONFIG_DIR: join(h.box, 'config'), TT_INSTALL_ROOT: join(h.box, 'root'), TT_UPDATE_RESULT_FILE: result, ...NO_RUN_KIND, TT_UPDATE: '1' }) }; }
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
  h.setInstalled('2026.10.0731', { journal: 'pending 2026.10.0731' });
  const unfinished = go('2026.10.0731');
  assert.match(unfinished.out, /did not finish — installing it again/);
  assert.match(unfinished.out, /source extract failed/);
  assert.ok(!existsSync(result), 'an unfinished box is not reported current');
});


const relayOf = (h) => join(h.box, '.config', 'termtether', 'relay.env');
const enrollBox = (h, handle) => {
  execFileSync('mkdir', ['-p', join(h.box, '.config', 'termtether')]);
  writeFileSync(relayOf(h), `RELAY_BASE_DOMAIN=termtether.io\nTT_HANDLE=${handle}\nTT_CONNECTOR_CRED=placeholder-cred-0123456789\n`);
};
const sameVersion = (h) => { h.setInstalled('2026.11.2303'); h.put(h.manifest({ version: '2026.11.2303' })); };

test('same version + a redeemed TT_ENROLL ticket on a box that is not enrolled: continues with enrollment', (t) => {
  const h = harness(); t.after(h.cleanup);
  sameVersion(h);
  const r = h.run('termtether.io', { TT_ENROLL_MODE: 'session', TT_HANDLE: 'example-box' });
  assert.equal(r.code, 4, r.out);
  assert.match(r.out, /termtether 2026\.11\.2303 is already installed — continuing with enrollment for example-box\./);
  assert.doesNotMatch(r.out, /nothing to update|REFUSING/);
});

test('same version + a ticketless TT_HANDLE setup, and a bare re-run on an unenrolled box, both continue', (t) => {
  const h = harness(); t.after(h.cleanup);
  sameVersion(h);
  const legacy = h.run('termtether.io', { TT_HANDLE: 'example-box' });
  assert.equal(legacy.code, 4, legacy.out);
  assert.match(legacy.out, /continuing with enrollment for example-box/);
  const bare = h.run();
  assert.equal(bare.code, 4, bare.out);
  assert.match(bare.out, /already installed, but this box is not enrolled yet — continuing with setup\./);
});

test('same version without an enrollment still says nothing to update (`update`, and a plain re-run on an enrolled box)', (t) => {
  const h = harness(); t.after(h.cleanup);
  sameVersion(h);
  for (const env of [{ TT_UPDATE: '1' }, { TT_UPDATE: '1', TT_HANDLE: 'example-box' }, { TT_AUTO_UPDATE: '1', TT_HANDLE: 'x' }]) {
    const r = h.run('termtether.io', env);
    assert.equal(r.code, 3, r.out);
    assert.match(r.out, /already on 2026\.11\.2303 — nothing to update\./);
  }
  enrollBox(h, 'example-box');
  const plain = h.run();
  assert.equal(plain.code, 3, plain.out);
  assert.match(plain.out, /already on 2026\.11\.2303 — nothing to update\./);
});

test('same version whose last install did not finish: update and a plain re-run install it again', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.put(h.manifest({ version: '2026.11.2303' }));
  enrollBox(h, 'example-box');
  const again = /the last install of 2026\.11\.2303 on this box did not finish — installing it again from the verified bundle\./;
  for (const journal of ['pending 2026.11.2303', 'done 2026.11.2302', '', 'done 2026.11.2303 extra']) {
    h.setInstalled('2026.11.2303', { journal });
    for (const env of [{ TT_UPDATE: '1' }, { TT_AUTO_UPDATE: '1', TT_HANDLE: 'x' }, {}]) {
      const r = h.run('termtether.io', env);
      assert.equal(r.code, 4, `${journal} ${JSON.stringify(env)}: ${r.out}`);
      assert.match(r.out, again);
      assert.doesNotMatch(r.out, /nothing to update|REFUSING/);
    }
  }
  h.setInstalled('2026.11.2303', { journal: null });
  const none = h.run('termtether.io', { TT_UPDATE: '1' });
  assert.equal(none.code, 4, none.out);
  assert.match(none.out, again);
  h.setProxyVersion('2026.11.2302');
  assert.equal(h.run('termtether.io', { TT_UPDATE: '1' }).code, 4);
  h.setProxyVersion('2026.11.2303');
  const legacy = h.run('termtether.io', { TT_UPDATE: '1' });
  assert.equal(legacy.code, 3, legacy.out);
  assert.match(legacy.out, /already on 2026\.11\.2303 — nothing to update\./);
  h.setInstalled('2026.11.2303', { journal: 'pending 2026.11.2303' });
  assert.equal(h.run('termtether.io', { TT_UPDATE: '1' }).code, 4);
});

test('an unfinished box changes nothing else: a setup command for a registered box, a passed floor, an older bundle', (t) => {
  const h = harness(); t.after(h.cleanup);
  h.put(h.manifest({ version: '2026.11.2303' }));
  h.setInstalled('2026.11.2303', { journal: 'pending 2026.11.2303' });
  enrollBox(h, 'example-box');
  const reg = h.run('termtether.io', { TT_ENROLL_MODE: 'session', TT_HANDLE: 'example-box' });
  assert.equal(reg.code, 3, reg.out);
  assert.match(reg.out, /This box is already registered as example-box\./);
  const passed = h.run('termtether.io', { TT_AUTO_UPDATE: '1', TT_MIN_VERSION: '2026.11.2303' });
  assert.equal(passed.code, 1, passed.out);
  assert.match(passed.out, /REFUSING/);
  h.put(h.manifest({ version: '2026.11.2302' }));
  const older = h.run('termtether.io', { TT_UPDATE: '1' });
  assert.equal(older.code, 1, older.out);
  assert.match(older.out, /downgrade/);
});

test('same version, ticket-only run (handle from the redeemed ticket) on a registered box: says so, exit 0', (t) => {
  const h = harness(); t.after(h.cleanup);
  sameVersion(h);
  enrollBox(h, 'example-box');
  const r = h.run('termtether.io', { TT_ENROLL_MODE: 'session', TT_HANDLE: 'example-box' });
  assert.equal(r.code, 3, r.out);
  assert.match(r.out, /This box is already registered as example-box\./);
  assert.match(r.out, /Open: {2}https:\/\/sh\.termtether\.io\/example-box/);
  const other = h.run('termtether.io', { TT_ENROLL_MODE: 'session', TT_HANDLE: 'new-name' });
  assert.equal(other.code, 3, other.out);
  assert.match(other.out, /This box is registered as example-box\. This command is for new-name, so nothing was changed\./);
});

const GATE = INSTALL_SH.slice(INSTALL_SH.indexOf('\n_vkey() {'), INSTALL_SH.indexOf('\nfetch_source() {'));
const CURL_STUB = [
  'curl() {',
  '  local out="" url=""',
  '  while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; -*) ;; *) url="$1" ;; esac; shift; done',
  '  local cfg; cfg="$(cat)"',
  "  { printf 'URL %s\\n' \"$url\"; printf '%s\\n' \"$cfg\" | sed 's/^/CFG /'; } >> \"$CALLS\"",
  '  local spec',
  '  case "$url" in */__authz*) spec="$MOCK_AUTHZ" ;; */__device/release) spec="$MOCK_RELEASE" ;; *) spec="000" ;; esac',
  "  printf '%s' \"${spec#* }\" > \"$out\"",
  "  printf '%s' \"${spec%% *}\"",
  '}',
].join('\n');
const LIVE = '200 {"subs":["github:1"],"owner":"email:a@x.io","superseded":false}';
const gate = (h, env, base = 'termtether.io') => {
  const calls = join(h.dir, 'calls');
  rmSync(calls, { force: true });
  const script = ['exec 2>&1', GATE, CURL_STUB, `tt_registered_gate ${base}; rc=$?;` + ' echo "STALE=${TT_STALE_CRED:-}"; echo "MOVE=${TT_MOVE_FROM:-}"; echo "RC=$rc"'].join('\n');
  let out = '';
  try { out = execFileSync('setsid', ['bash', '-c', script], { encoding: 'utf8', env: { ...process.env, HOME: h.box, TT_CONFIG_DIR: '', CALLS: calls, MOCK_AUTHZ: LIVE, MOCK_RELEASE: '200 {"ok":true,"released":true}', ...NO_RUN_KIND, TERMTETHER_YES: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { out = String(e.stdout || '') + String(e.stderr || ''); }
  return { code: Number(/RC=(\d+)/.exec(out)[1]), out, stale: /STALE=1/.test(out), calls: existsSync(calls) ? readFileSync(calls, 'utf8') : '' };
};

test('gate: a LIVE registration as the same handle stops before the redeem (10) and says so', (t) => {
  const h = harness(); t.after(h.cleanup);
  enrollBox(h, 'example-box');
  const r = gate(h, { TT_ENROLL: 'tte_x', TT_HANDLE: 'example-box' });
  assert.equal(r.code, 10, r.out);
  assert.equal(r.out.split('\n')[0], 'This box is already registered as example-box.');
  assert.match(r.calls, /URL https:\/\/auth\.termtether\.io\/__authz\?handle=example-box/);
  assert.match(r.calls, /CFG header = "X-TT-Cred: placeholder-cred-0123456789"/, 'the credential goes in on stdin');
  assert.doesNotMatch(r.calls.split('\n').filter((l) => l.startsWith('URL')).join('\n'), /placeholder-cred/, 'never in the URL');
  assert.equal(gate(h, { TT_ENROLL: 'tte_x' }).code, 10, 'a ticket with no TT_HANDLE: no ticket spent either');
});

test('gate (liveness): a revoked, unknown or superseded registration is NOT registered: it goes on to enroll, marked stale', (t) => {
  const h = harness(); t.after(h.cleanup);
  enrollBox(h, 'example-box');
  for (const authz of ['401 invalid device credential', '404 unknown handle', '200 {"subs":[],"superseded":true}']) {
    const r = gate(h, { TT_HANDLE: 'example-box', MOCK_AUTHZ: authz });
    assert.equal(r.code, 0, r.out);
    assert.ok(r.stale, 'TT_STALE_CRED=1 so the enroll step does not skip');
    assert.match(r.out, /This box was registered as example-box, but that registration is no longer active \(revoked, or replaced by another box\) — continuing with enrollment for example-box\./);
  }
});

test('gate (liveness): when it cannot check, it says so and stops (11); it never claims "registered"', (t) => {
  const h = harness(); t.after(h.cleanup);
  enrollBox(h, 'example-box');
  for (const [authz, why] of [['000 ', /no answer from auth\.termtether\.io/], ['503 down', /answered HTTP 503/], ['200 <html>', /could not read/]]) {
    const r = gate(h, { TT_HANDLE: 'example-box', MOCK_AUTHZ: authz });
    assert.equal(r.code, 11, r.out);
    assert.match(r.out, /could not check whether this box's registration as example-box is still active/);
    assert.match(r.out, why);
    assert.doesNotMatch(r.out, /already registered/);
    assert.equal(r.stale, false);
  }
});

test('gate (move): the gate itself never releases or asks: with a ticket it marks the move for enroll, without one it stops', (t) => {
  const h = harness(); t.after(h.cleanup);
  enrollBox(h, 'old-name');
  for (const yes of ['', '1']) {
    const r = gate(h, { TT_ENROLL: 'tte_x', TT_HANDLE: 'example-box', TERMTETHER_YES: yes });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /This box is registered as old-name\. This setup command is for example-box: once the command is checked you will be asked whether to move the box\. It stays registered as old-name unless you answer y\./);
    assert.match(r.out, /MOVE=old-name/);
    assert.equal(r.stale, false);
    assert.doesNotMatch(r.calls, /__device\/release/, 'never released before the new credential is saved');
    assert.doesNotMatch(r.out, /\[y\/N\]/, 'the question is enroll\'s, after the made-by line');
  }
  const ticketless = gate(h, { TT_HANDLE: 'example-box', TERMTETHER_YES: '1' });
  assert.equal(ticketless.code, 10, ticketless.out);
  assert.match(ticketless.out, /This box is registered as old-name\. This command is for example-box, so nothing was changed\./);
  assert.doesNotMatch(ticketless.out, /MOVE=old-name/);
  assert.match(readFileSync(relayOf(h), 'utf8'), /TT_HANDLE=old-name/);
});

test('gate: TT_STALE_CRED / TT_MOVE_FROM from the environment are ignored: liveness still runs, the live box is still registered', (t) => {
  const h = harness(); t.after(h.cleanup);
  enrollBox(h, 'example-box');
  const r = gate(h, { TT_ENROLL: 'tte_x', TT_HANDLE: 'example-box', TT_STALE_CRED: '1', TT_MOVE_FROM: 'x' });
  assert.equal(r.code, 10, r.out);
  assert.match(r.out, /This box is already registered as example-box\./);
  assert.match(r.calls, /__authz/);
  assert.equal(r.stale, false);
  assert.doesNotMatch(r.out, /MOVE=x/);
  const other = gate(h, { TT_ENROLL: 'tte_x', TT_HANDLE: 'other-box', TT_STALE_CRED: '1' });
  assert.equal(other.stale, false, 'a handed TT_STALE_CRED cannot skip the move question');
  assert.match(other.out, /MOVE=example-box/);
  assert.match(INSTALL_SH, /^main\(\) \{\nset -euo pipefail\n(?:#[^\n]*\n)*unset TT_STALE_CRED TT_MOVE_FROM$/m, 'and main() drops them before anything runs');
});

const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
test('gate, run through install.sh main(): TT_STALE_CRED / TT_MOVE_FROM handed in are ignored, the live box is still registered', { skip: isRoot && 'install.sh refuses to run as root before the gate' }, (t) => {
  const h = harness(); t.after(h.cleanup);
  enrollBox(h, 'example-box');
  const bin = join(h.dir, 'bin');
  execFileSync('mkdir', ['-p', bin]);
  writeFileSync(join(bin, 'curl'), ['#!/usr/bin/env bash', CURL_STUB, 'curl "$@"', ''].join('\n'), { mode: 0o755 });
  writeFileSync(join(bin, 'sudo'), '#!/bin/sh\necho "SUDO $*" >> "$CALLS"; exit 1\n', { mode: 0o755 });
  const calls = join(h.dir, 'calls');
  const run = (env) => {
    rmSync(calls, { force: true });
    const r = spawnSync('setsid', ['bash', join(ROOT, 'install.sh')], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000,
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: h.box, USER: 'tt-test', CALLS: calls, MOCK_AUTHZ: LIVE, MOCK_RELEASE: '200 {"ok":true,"released":true}', RELAY_BASE_DOMAIN: 'termtether.io', TT_INSTALL_LOG: '/dev/null', TT_ENROLL: 'tte_x', ...env },
    });
    return { code: r.status, out: r.stdout + r.stderr, calls: existsSync(calls) ? readFileSync(calls, 'utf8') : '' };
  };
  const same = run({ TT_HANDLE: 'example-box', TT_STALE_CRED: '1', TT_MOVE_FROM: 'x' });
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /^This box is already registered as example-box\.$/m);
  assert.doesNotMatch(same.out, /no longer active/);
  assert.equal(same.calls, 'URL https://auth.termtether.io/__authz?handle=example-box\nCFG header = "X-TT-Cred: placeholder-cred-0123456789"\n', 'liveness ran, and nothing else was called');
  const other = run({ TT_HANDLE: 'other-box', TT_STALE_CRED: '1' });
  assert.match(other.out, /This box is registered as example-box\. This setup command is for other-box: once the command is checked you will be asked whether to move the box\./, 'a handed TT_STALE_CRED cannot skip the move question');
  assert.doesNotMatch(other.out, /no longer active/);
  assert.match(other.calls, /__authz\?handle=example-box/);
  assert.doesNotMatch(other.calls, /__device\/release|SUDO/);
});

test('gate: a TT_HANDLE that is not a handle is refused before anything is printed from it; handles compare without case', (t) => {
  const h = harness(); t.after(h.cleanup);
  enrollBox(h, 'example-box');
  const bad = gate(h, { TT_ENROLL: 'tte_x', TT_HANDLE: 'x\u001b[2Kspoof' });
  assert.equal(bad.code, 11, bad.out);
  assert.match(bad.out, /its TT_HANDLE is not a TermTether handle\. Nothing was changed\./);
  assert.doesNotMatch(bad.out, /spoof|\u001b/);
  assert.equal(bad.calls, '');
  const cased = gate(h, { TT_ENROLL: 'tte_x', TT_HANDLE: 'Example-Box' });
  assert.equal(cased.code, 10, cased.out);
  assert.match(cased.out, /This box is already registered as example-box\./);
});

test('gate: a command naming another RELAY_BASE_DOMAIN is refused and sends NOTHING (TT_CONFIG_DIR is not honoured either)', (t) => {
  const h = harness(); t.after(h.cleanup);
  enrollBox(h, 'example-box');
  const foreign = join(h.box, '.config', 'termtether-evil-example');
  execFileSync('mkdir', ['-p', foreign]);
  writeFileSync(join(foreign, 'relay.env'), readFileSync(relayOf(h), 'utf8'));
  for (const env of [{ TT_ENROLL: 'tte_x', TT_HANDLE: 'other-box', TT_CONFIG_DIR: join(h.box, '.config', 'termtether') }, { TT_ENROLL: 'tte_x', TT_HANDLE: 'example-box' }]) {
    const r = gate(h, env, 'evil.example');
    assert.equal(r.code, 11, r.out);
    assert.match(r.out, /REFUSING this setup command: it names a different TermTether service \(RELAY_BASE_DOMAIN\) than the one this box is registered with\. Nothing was sent or changed\./);
    assert.equal(r.calls, '', 'no request at all, so no credential left the box');
  }
});

test('tt_box_call sends the credential only to the base relay.env records, and to nothing else', (t) => {
  const h = harness(); t.after(h.cleanup);
  enrollBox(h, 'example-box');
  const calls = join(h.dir, 'calls');
  const call = (base) => {
    rmSync(calls, { force: true });
    const out = execFileSync('bash', ['-c', ['exec 2>&1', GATE, CURL_STUB, `tt_box_call ${base} '${join(h.dir, 'o')}' '/__authz?handle=example-box'`].join('\n')],
      { encoding: 'utf8', env: { ...process.env, HOME: h.box, TT_CONFIG_DIR: '', CALLS: calls, MOCK_AUTHZ: LIVE } });
    return { code: out.trim(), calls: existsSync(calls) ? readFileSync(calls, 'utf8') : '' };
  };
  const ok = call('termtether.io');
  assert.equal(ok.code, '200');
  assert.match(ok.calls, /^URL https:\/\/auth\.termtether\.io\/__authz/m);
  for (const b of ['evil.example', 'termtether.dev', 'auth.termtether.io']) {
    const r = call(b);
    assert.equal(r.code, '000', b);
    assert.equal(r.calls, '', `${b}: nothing sent`);
  }
  writeFileSync(relayOf(h), 'TT_HANDLE=example-box\nTT_CONNECTOR_CRED=placeholder-cred-0123456789\n');
  assert.equal(call('termtether.io').code, '200');
  assert.equal(call('evil.example').calls, '');
});

test('gate: goes on (0) for a box that is not enrolled, a run with no handle or ticket, and every update (no network)', (t) => {
  const h = harness(); t.after(h.cleanup);
  assert.equal(gate(h, { TT_HANDLE: 'example-box' }).code, 0);
  execFileSync('mkdir', ['-p', join(h.box, '.config', 'termtether')]);
  writeFileSync(relayOf(h), 'TT_HANDLE=example-box\n');
  assert.equal(gate(h, { TT_HANDLE: 'example-box' }).code, 0);
  enrollBox(h, 'example-box');
  for (const env of [{}, { TT_HANDLE: 'example-box', TT_UPDATE: '1' }, { TT_HANDLE: 'example-box', TT_AUTO_UPDATE: '1' }]) {
    const r = gate(h, env);
    assert.equal(r.code, 0);
    assert.equal(r.calls, '', 'no call to infra');
  }
});

test('both installer branches run the gate before the redeem', () => {
  for (const [from, to] of [['if [ "$(uname -s)" = "Darwin" ]; then', 'tt_enroll_prepare "$BASE"'], ['if tt_uninstall_wanted; then tt_uninstall "$PRODUCT"', 'tt_enroll_prepare "$BASE"']]) {
    const i = INSTALL_SH.indexOf(from), j = INSTALL_SH.indexOf(to, i);
    assert.ok(i > 0 && j > i, from);
    assert.match(INSTALL_SH.slice(i, j), /tt_registered_gate "\$BASE" \|\| \{ \[ \$\? = 10 \] && exit 0; exit 1; \}/);
  }
});

test('an enrollment run does not loosen any check: a downgrade or a bad bundle is still refused', (t) => {
  const h = harness(); t.after(h.cleanup);
  const env = { TT_ENROLL_MODE: 'session', TT_HANDLE: 'example-box' };
  h.setInstalled('2026.11.2303');
  h.put(h.manifest({ version: '2026.11.2302' }));
  const older = h.run('termtether.io', env);
  assert.equal(older.code, 1, older.out);
  assert.match(older.out, /\(a downgrade\)/);
  h.put(h.manifest({ version: '2026.11.2303', tier: 'termtether.dev' }));
  assert.match(h.run('termtether.io', env).out, /cross-tier bundle is never installed/);
  h.put(h.manifest({ version: '2026.11.2303', sha256: 'c'.repeat(64) }));
  assert.equal(h.run('termtether.io', env).code, 1);
});

test('fetch_source continues into setup on a same-version enrollment, with the verified bundle swapped in', (t) => {
  const h = harness(); t.after(h.cleanup);
  const fa = INSTALL_SH.indexOf('\nfetch_source() {'), fb = INSTALL_SH.indexOf('\nswap_shipped_entries() {');
  const FETCH = INSTALL_SH.slice(fa, fb);
  const pkg = join(h.dir, 'pkg');
  execFileSync('mkdir', ['-p', join(pkg, 'container')]);
  writeFileSync(join(pkg, 'install.sh'), '#!/bin/bash\n');
  writeFileSync(join(pkg, 'container', 'setup.sh'), '#!/bin/bash\n');
  writeFileSync(join(pkg, 'container', 'VERSION'), '2026.11.2303\n');
  execFileSync('tar', ['czf', join(h.dir, 'source.tgz'), '-C', pkg, '.']);
  const sha = execFileSync('openssl', ['dgst', '-sha256', '-r', join(h.dir, 'source.tgz')], { encoding: 'utf8' }).split(' ')[0];
  execFileSync('openssl', ['dgst', '-sha256', '-sign', join(h.dir, 'k.pem'), '-out', join(h.dir, 'source.tgz.sig'), join(h.dir, 'source.tgz')]);
  h.put(h.manifest({ version: '2026.11.2303', sha256: sha }));
  h.setInstalled('2026.11.2303');
  const go = (dest) => {
    const script = [
      'set -euo pipefail', 'exec 2>&1',
      `SOURCE_SIGNING_PUB='${h.pub}'; BASE=termtether.io; CDN='${h.dir}'`,
      'curl() { local out="" url=""; while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; -*) ;; *) url="$1" ;; esac; shift; done; cp "$CDN/$(basename "$url")" "$out"; }',
      'swap_shipped_entries() { echo "SWAPPED"; }',
      VERIFIER, FETCH,
      `fetch_source 'https://termtether.io/install' '${dest}'; echo RETURNED`,
    ].join('\n');
    const env = { HOME: h.box, TT_CONFIG_DIR: join(h.box, 'config'), TT_INSTALL_ROOT: join(h.box, 'root'), ...NO_RUN_KIND, TT_ENROLL_MODE: 'session', TT_HANDLE: 'example-box' };
    try { return { code: 0, out: sh(script, env) }; } catch (e) { return { code: e.status, out: String(e.stdout || '') + String(e.stderr || '') }; }
  };
  const installed = join(h.dir, 'src');
  execFileSync('cp', ['-r', pkg, installed]);
  writeFileSync(join(installed, 'container', 'MARK'), 'local edit');
  const kept = go(installed);
  assert.equal(kept.code, 0, kept.out);
  assert.match(kept.out, /already installed — continuing with enrollment for example-box\./);
  assert.match(kept.out, /SWAPPED[\s\S]*RETURNED/);
  assert.doesNotMatch(kept.out, /nothing to update/);
  const fresh = join(h.dir, 'fresh');
  const ext = go(fresh);
  assert.equal(ext.code, 0, ext.out);
  assert.match(ext.out, /SWAPPED[\s\S]*RETURNED/);
});

test('tt_owner_line (ui.sh) names the pinned email owner and the real removal command; both installers print it, never on update', (t) => {
  const h = harness(); t.after(h.cleanup);
  const f = join(h.dir, 'relay.env');
  const UI = join(ROOT, 'container', 'ui.sh');
  const say = (text) => { writeFileSync(f, text); return sh(`. '${UI}'\ntt_owner_line '${f}' termtether`); };
  assert.equal(say('TT_HANDLE=example-box\nTT_OWNER=email:user@example.com\nTT_CONNECTOR_CRED=placeholder\n'),
    'TermTether is installed. example-box is owned by the GitHub account with email user@example.com: anyone who can sign in to that account can reach this box.\n' +
    '  If that is not what you intended, run `termtether uninstall` to remove it.\n');
  assert.match(say('TT_OWNER=email:a@x.io\n'), /^TermTether is installed\. This box is owned by/);
  assert.equal(say('TT_OWNER=github:123\n'), '', 'no email pin: nothing to name');
  assert.equal(say('TT_OWNER=email:a b@x.io\n'), '', 'not an address: not printed');
  assert.equal(say('TT_OWNER=email:\u001b[2Ja@x.io\n'), '', 'a control character is never printed');
  assert.equal(say(''), '');
  assert.match(say('TT_HANDLE=old-box\nTT_OWNER=email:old@x.io\nexport TT_HANDLE="new-box"\nTT_OWNER=\'email:new@x.io\'\n'),
    /^TermTether is installed\. new-box is owned by the GitHub account with email new@x\.io:/);
  assert.equal(say('TT_OWNER=email:old@x.io\nTT_OWNER=github:123\n'), '', 'the last owner pin is not an email');
  const MAC = readFileSync(join(ROOT, 'container', 'setup-macos.sh'), 'utf8');
  for (const [name, src, call] of [['install.sh', INSTALL_SH, 'tt_owner_line "$RELAY_ENV" "$CLI_NAME"'], ['setup-macos.sh', MAC, 'tt_owner_line "$RELAY_ENV" "$CLI_NAME"']]) {
    const i = src.indexOf(call);
    assert.ok(i > 0, name);
    assert.match(src.slice(i - 500, i), /if \[ -z "\$\{TT_UPDATE:-\}\$\{TT_AUTO_UPDATE:-\}" \]/, `${name}: not on an update`);
  }
});

test('the verifier is shellcheck-clean on its own', () => {
  if (!existsSync('/usr/bin/shellcheck') && !existsSync('/usr/local/bin/shellcheck')) return;
  const f = join(mkTmp('tt-sc-'), 'v.sh');
  writeFileSync(f, `#!/usr/bin/env bash\nSOURCE_SIGNING_PUB=x\n${VERIFIER}`);
  execFileSync('shellcheck', ['-S', 'warning', f], { encoding: 'utf8' });
});

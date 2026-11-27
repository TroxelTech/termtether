import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync, mkdirSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { updateEnvPrefix } from './mobilebar/autoupdate.mjs';

const ROOT = join(import.meta.dirname, '..');
const INSTALL_SH = readFileSync(join(ROOT, 'install.sh'), 'utf8');

const START = '\nfetch_source() {';
const END = '\nswap_shipped_entries() {';
const a = INSTALL_SH.indexOf(START), b = INSTALL_SH.indexOf(END);
assert.ok(a > 0 && b > a, 'install.sh no longer contains the fetch_source block between its markers');
const FETCH = INSTALL_SH.slice(a, b);

const which = (bin) => execFileSync('bash', ['-c', `command -v ${bin}`], { encoding: 'utf8' }).trim();
const BASH = which('bash');

function harness({ openssl }) {
  const dir = mkdtempSync(join(tmpdir(), 'tt-insig-'));
  const bin = join(dir, 'bin'), cdn = join(dir, 'cdn');
  mkdirSync(bin); mkdirSync(cdn);
  for (const t of ['mktemp', 'rm', 'cp', 'cat', ...(openssl ? ['openssl'] : [])]) symlinkSync(which(t), join(bin, t));
  writeFileSync(join(bin, 'curl'), [
    '#!/bin/sh',
    'out=""; url=""',
    'while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -*) shift;; *) url="$1"; shift;; esac; done',
    'f="$TT_FAKE_CDN/${url##*/}"',
    '[ -f "$f" ] || exit 22',
    'cp "$f" "$out"',
  ].join('\n') + '\n');
  chmodSync(join(bin, 'curl'), 0o755);
  writeFileSync(join(cdn, 'source.tgz'), 'pretend-this-is-a-tarball');
  const run = (env = {}, pre = '') => {
    const script = [
      'exec 2>&1',
      pre,
      "SOURCE_SIGNING_PUB='not-a-key'; BASE='termtether.io'",
      FETCH,
      'verify_release_manifest() { echo REACHED_MANIFEST_GATE; return 1; }',
      `fetch_source 'https://get.termtether.io/agent' '${join(dir, 'dest')}'`,
      'echo FELL_THROUGH',
    ].join('\n');
    const base = { ...process.env };
    delete base.TT_ALLOW_UNSIGNED;
    try {
      return { code: 0, out: execFileSync(BASH, ['-c', script], { env: { ...base, PATH: bin, TT_FAKE_CDN: cdn, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
    } catch (e) { return { code: e.status, out: String(e.stdout || '') + String(e.stderr || '') }; }
  };
  return { dir, cdn, run, dest: join(dir, 'dest'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('claim: source.tgz must verify against the pinned key; a missing or bad signature is refused — unset: a bundle with no source.tgz.sig is refused before anything else runs', (t) => {
  const h = harness({ openssl: true }); t.after(h.cleanup);
  const r = h.run();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /no source\.tgz\.sig published — refusing to install unverified source/);
  assert.doesNotMatch(r.out, /REACHED_MANIFEST_GATE|FELL_THROUGH/);
  assert.equal(existsSync(h.dest), false, 'the refusal must land before anything is written to the install dir');
});

test('auto-update: TT_ALLOW_UNSIGNED=1 in the inherited env does not let the unattended update take an unsigned bundle', (t) => {
  const h = harness({ openssl: true }); t.after(h.cleanup);
  const control = h.run({ TT_ALLOW_UNSIGNED: '1' });
  assert.match(control.out, /source\.tgz is unsigned — proceeding WITHOUT verification/, 'not vacuous: the inherited value DOES waive it without the prefix');
  const r = h.run({ TT_ALLOW_UNSIGNED: '1' }, updateEnvPrefix({ RELAY_BASE_DOMAIN: 'termtether.io' }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /no source\.tgz\.sig published — refusing to install unverified source/);
  assert.doesNotMatch(r.out, /REACHED_MANIFEST_GATE|FELL_THROUGH|WITHOUT verification/);
  assert.equal(existsSync(h.dest), false);
});

test('unset: a host with no openssl is refused even though a .sig is published', (t) => {
  const h = harness({ openssl: false }); t.after(h.cleanup);
  writeFileSync(join(h.cdn, 'source.tgz.sig'), 'some-signature-bytes');
  const r = h.run();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /openssl not found — cannot verify source\.tgz/);
  assert.doesNotMatch(r.out, /REACHED_MANIFEST_GATE|FELL_THROUGH|skipping source\.tgz signature check/);
  assert.equal(existsSync(h.dest), false, 'the refusal must land before anything is written to the install dir');
});

test('control: TT_ALLOW_UNSIGNED=1 is what gets past both — so the refusals above are the gate, not an accident', (t) => {
  const h = harness({ openssl: false }); t.after(h.cleanup);
  const noSig = h.run({ TT_ALLOW_UNSIGNED: '1' });
  assert.match(noSig.out, /source\.tgz is unsigned — proceeding WITHOUT verification/);
  assert.match(noSig.out, /REACHED_MANIFEST_GATE/);
  writeFileSync(join(h.cdn, 'source.tgz.sig'), 'some-signature-bytes');
  const noOpenssl = h.run({ TT_ALLOW_UNSIGNED: '1' });
  assert.match(noOpenssl.out, /openssl not found — skipping source\.tgz signature check/);
  assert.match(noOpenssl.out, /REACHED_MANIFEST_GATE/);
});

test('an INVALID signature is refused even with TT_ALLOW_UNSIGNED=1 (the hatch waives absence, never forgery)', (t) => {
  const h = harness({ openssl: true }); t.after(h.cleanup);
  writeFileSync(join(h.cdn, 'source.tgz.sig'), 'not-a-real-signature');
  const r = h.run({ TT_ALLOW_UNSIGNED: '1' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /SOURCE SIGNATURE VERIFICATION FAILED/);
  assert.doesNotMatch(r.out, /REACHED_MANIFEST_GATE/);
});


const ASSIGN = [
  /\b(export|setenv)\s+TT_ALLOW_UNSIGNED\b/,
  /\bTT_ALLOW_UNSIGNED["']?\]?\s*(?:\|\||\?\?)?=(?!=)\s*(?!["']{2}|\s|$)\S/,
  /\bTT_ALLOW_UNSIGNED["']?\s*:(?![-+?])\s*(?!["']{2})[^\s,}]/,
  /\$\{TT_ALLOW_UNSIGNED:?-[^}]/,
  /^\s*(ENV|set\s+-\S+)\s+TT_ALLOW_UNSIGNED\s+\S/,
  /\benvironment\.TT_ALLOW_UNSIGNED\s+\S/,
];
const WRITES_SOMEWHERE = />\s*(?!&2\b|\/dev\/null)\S|\|\s*(sudo\s+)?tee\b/;
function assignsUnsigned(line) {
  const t = line.trim();
  if (/^(#|\/\/|\*|\/\*)/.test(t)) return false;
  if (/^(echo|printf)\b/.test(t) && !WRITES_SOMEWHERE.test(t)) return false;
  const s = line.replace(/\$\{TT_ALLOW_UNSIGNED:\+TT_ALLOW_UNSIGNED="\$TT_ALLOW_UNSIGNED"\}/g, '');
  return ASSIGN.some((re) => re.test(s));
}

test('the detector flags every way of setting the variable and none of the ways of reading it', () => {
  for (const l of ['export TT_ALLOW_UNSIGNED=1', 'export TT_ALLOW_UNSIGNED', 'TT_ALLOW_UNSIGNED=1 bash install.sh',
    'curl -fsSL https://get.termtether.io | TT_ALLOW_UNSIGNED=yes bash', '      TT_ALLOW_UNSIGNED: "1"',
    '  env: { TT_ALLOW_UNSIGNED: \'1\' },', "process.env.TT_ALLOW_UNSIGNED = '1';", ': "${TT_ALLOW_UNSIGNED:=1}"',
    'sudo env TT_ALLOW_UNSIGNED=1 ./install.sh',
    '      "TT_ALLOW_UNSIGNED": "1",', "process.env['TT_ALLOW_UNSIGNED'] = '1';", "process.env.TT_ALLOW_UNSIGNED ||= '1';",
    "process.env.TT_ALLOW_UNSIGNED ??= '1';", 'ENV TT_ALLOW_UNSIGNED 1', 'ENV TT_ALLOW_UNSIGNED=1', '      - TT_ALLOW_UNSIGNED=1',
    'Environment="TT_ALLOW_UNSIGNED=1"', 'echo "TT_ALLOW_UNSIGNED=1" >> $GITHUB_ENV', "printf 'TT_ALLOW_UNSIGNED=1\\n' >> \"$GITHUB_ENV\"",
    'echo "TT_ALLOW_UNSIGNED=1" | sudo tee -a /etc/environment', 'echo "TT_ALLOW_UNSIGNED=1" > .env',
    'if [ -n "${TT_ALLOW_UNSIGNED:-1}" ]; then', 'if [ -n "${TT_ALLOW_UNSIGNED-1}" ]; then', 'declare -x TT_ALLOW_UNSIGNED=1',
    'set -x TT_ALLOW_UNSIGNED 1', 'setenv TT_ALLOW_UNSIGNED 1', 'lxc config set box environment.TT_ALLOW_UNSIGNED 1',
    'lxc exec box --env TT_ALLOW_UNSIGNED=1 -- sh', 'TT_ALLOW_UNSIGNED = "1"', 'TT_ALLOW_UNSIGNED=$FOO',
  ]) {
    assert.equal(assignsUnsigned(l), true, l);
  }
  for (const l of ['if [ -n "${TT_ALLOW_UNSIGNED:-}" ]; then', '  elif [ -n "${TT_ALLOW_UNSIGNED:-}" ]; then',
    '      ${TT_ALLOW_UNSIGNED:+TT_ALLOW_UNSIGNED="$TT_ALLOW_UNSIGNED"} ${TT_CHANNEL:+TT_CHANNEL="$TT_CHANNEL"} \\',
    '# Set TT_ALLOW_UNSIGNED=1 ONLY for a dev build', '    echo "Set TT_ALLOW_UNSIGNED=1 for a dev/self-host build." >&2',
    "if (process.env.TT_ALLOW_UNSIGNED === '1') {", 'TT_ALLOW_UNSIGNED=""', "  // TT_ALLOW_UNSIGNED: '1' would be bad",
    'printf "TT_ALLOW_UNSIGNED=%s\\n" "$x" >&2', 'echo "TT_ALLOW_UNSIGNED=1 would skip it" >/dev/null', '${{ env.TT_ALLOW_UNSIGNED }}',
    'unset TT_ALLOW_UNSIGNED', "TT_ALLOW_UNSIGNED=''", 'TT_ALLOW_UNSIGNED=',
  ]) {
    assert.equal(assignsUnsigned(l), false, l);
  }
});

const SKIP = (f) => f.startsWith('docs/') || f.endsWith('.md') || f.endsWith('.test.mjs') || f.startsWith('test/');

test('no committed release, CDN, site or deploy code path sets TT_ALLOW_UNSIGNED', () => {
  const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  const scanned = [], hits = [];
  for (const f of files) {
    if (SKIP(f)) continue;
    const p = join(ROOT, f);
    if (!existsSync(p)) continue;
    let text; try { text = readFileSync(p, 'utf8'); } catch (e) { continue; }
    if (text.includes('\0')) continue;
    scanned.push(f);
    text.split('\n').forEach((l, i) => { if (/TT_ALLOW_UNSIGNED/.test(l) && assignsUnsigned(l)) hits.push(`${f}:${i + 1}: ${l.trim()}`); });
  }
  for (const must of ['install.sh', 'container/termtether.mjs']) assert.ok(scanned.includes(must), `did not scan ${must}`);
  assert.ok(scanned.some((f) => f.startsWith('.github/workflows/')), 'did not scan any workflow');
  assert.ok(scanned.some((f) => /^container\/setup.*\.sh$/.test(f)), 'did not scan container/setup*.sh');
  assert.ok(scanned.some((f) => f.startsWith('web/')), 'did not scan web/');
  assert.deepEqual(hits, [], 'a shipped/deploy path sets TT_ALLOW_UNSIGNED — every box it reaches would install unverified code');
});

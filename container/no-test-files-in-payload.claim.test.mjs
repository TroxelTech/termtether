import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, basename, relative, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);

const entries = (() => {
  const out = mkdtempSync(join(tmpdir(), 'tt-payload-'));
  const tgz = join(out, 'source.tgz');
  try {
    execFileSync('bash', [join(ROOT, 'scripts', 'build-agent-source.sh'), tgz], { cwd: ROOT, stdio: 'pipe', env: { ...process.env, TT_BUILD_KEEP_TREE: '1' } });
    return execFileSync('tar', ['tzf', tgz], { encoding: 'utf8' }).split('\n').filter(Boolean);
  } finally { rmSync(out, { recursive: true, force: true }); }
})();

test('claim: the shipped payload contains no tests — the built payload contains no unit tests', () => {
  const shipped = entries.filter((e) => /\.test\.mjs$/.test(e));
  assert.deepEqual(shipped, [], `these ship to every box and should not:\n  ${shipped.join('\n  ')}`);
});

test('the payload contains no helper that only tests import', () => {
  const all = [];
  (function walk(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else all.push(p);
    }
  })(HERE);

  const isTest = (f) => /\.test\.mjs$/.test(f);
  const nonTest = all.filter((f) => !isTest(f));
  const code = (f, text) => (/\.(mjs|js|sh)$/.test(f) ? text.split('\n').filter((l) => !/^\s*(#(?!!)|\/\/|\/\*|\*)/.test(l)).join('\n') : text);
  const src = new Map(nonTest.map((f) => [f, code(f, readFileSync(f, 'utf8'))]));

  for (const f of nonTest) {
    if (!/\.(mjs|js)$/.test(f)) continue;
    const name = basename(f);
    const cli = /process\.argv\[1\][^\n]*endsWith\(/.test(src.get(f));
    const shipped = (o) => entries.includes('container/' + relative(HERE, o).split(sep).join('/'));
    const used = cli || nonTest.some((o) => o !== f && shipped(o) && src.get(o).includes(name));
    if (used) continue;
    assert.ok(!entries.some((e) => basename(e) === name),
      `${name} is referenced only by tests but still ships — add it to TT_TEST_ONLY in scripts/build-agent-source.sh`);
  }
});

test('the exclude did not swallow anything the box actually runs', () => {
  for (const need of [
    'container/mobilebar/proxy.mjs', 'container/mobilebar/oidc.mjs', 'container/mobilebar/toolbar.js', 'container/mobilebar/conn-card.js',
    'container/mobilebar/handle-keys.js', 'container/mobilebar/bootstrap.js', 'container/mobilebar/bootstrap-pin.json',
    'container/mobilebar/bootstrap-pin.mjs', 'container/mobilebar/pane-target.mjs', 'container/mobilebar/bundle-cache.mjs',
    'container/termtether.mjs', 'container/product.sh', 'install.sh',
  ]) {
    assert.ok(entries.includes(need), `${need} must ship — the exclude list is too broad`);
  }
});

test('TT_TEST_ONLY keeps one --exclude per line, sorted', () => {
  const script = readFileSync(join(ROOT, 'scripts', 'build-agent-source.sh'), 'utf8');
  const block = /^TT_TEST_ONLY=\(\n([\s\S]*?)^\)$/m.exec(script);
  assert.ok(block, 'TT_TEST_ONLY must be a multi-line array: `TT_TEST_ONLY=(` and `)` alone on their own lines');

  const paths = [];
  for (const line of block[1].split('\n').filter((l) => l.trim())) {
    const m = /^\s*--exclude='([^']+)'\s*$/.exec(line);
    assert.ok(m, `each TT_TEST_ONLY line must hold exactly one --exclude='…' and nothing else, got: ${line}`);
    paths.push(m[1]);
  }

  assert.ok(paths.length > 1, 'TT_TEST_ONLY parsed as near-empty — the block regex has stopped matching the script');
  assert.deepEqual(paths, [...paths].sort(), 'TT_TEST_ONLY must be sorted by path, so the insertion point is derivable');
});

test('node_modules ships only as the vendored tree beside the proxy, and .git never', () => {
  const nm = entries.filter((e) => /(^|\/)node_modules(\/|$)/.test(e));
  assert.ok(nm.length > 0, 'the vendored container/mobilebar/node_modules is missing');
  assert.deepEqual(nm.filter((e) => !e.startsWith('container/mobilebar/node_modules/')), [], 'another node_modules ships');
  assert.ok(entries.includes('container/mobilebar/node_modules/.tt-vendor.sha256'), 'the vendored tree has no manifest');
  assert.ok(!entries.some((e) => e.includes('/.git/')), '.git must not ship');
});

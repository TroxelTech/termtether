#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { ESBUILD_VERSION } from '../container/mobilebar/toolbar-prebuilt.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'scripts', 'term-vendor-entry.mjs');
const require = createRequire(join(ROOT, 'package.json'));

export const TERM_VENDOR_VERSIONS = Object.freeze({
  '@xterm/xterm': '5.4.0',
  '@xterm/addon-fit': '0.9.0',
  '@xterm/addon-web-links': '0.10.0',
  '@xterm/addon-canvas': '0.6.0',
  '@xterm/addon-unicode11': '0.7.0',
});

const BUILD_OPTS = Object.freeze({
  bundle: true,
  format: 'iife',
  minify: true,
  target: 'es2020',
  platform: 'browser',
  charset: 'utf8',
  legalComments: 'eof',
  loader: { '.css': 'text' },
  write: false,
});

const h12 = (b) => createHash('sha256').update(b).digest('hex').slice(0, 12);

export function checkInstalled(versions = TERM_VENDOR_VERSIONS, req = require) {
  const bad = [];
  for (const [name, want] of Object.entries(versions)) {
    let got = null;
    try { got = JSON.parse(readFileSync(req.resolve(name + '/package.json'), 'utf8')).version; } catch { got = null; }
    if (got !== want) bad.push(`${name} ${got || 'missing'} (want ${want})`);
  }
  if (bad.length) throw new Error('build-term-vendor: ' + bad.join(', ') + '. Run npm ci; a bump edits TERM_VENDOR_VERSIONS too');
  return { ...versions };
}

async function compiler() {
  const esbuild = (await import('esbuild-wasm')).default;
  if (esbuild.version !== ESBUILD_VERSION) throw new Error(`build-term-vendor: esbuild-wasm ${esbuild.version}, want ${ESBUILD_VERSION}`);
  const path = process.env.PATH || '';
  process.env.PATH = dirname(process.execPath) + delimiter + path;
  try { await esbuild.initialize({}); } finally { process.env.PATH = path; }
  return esbuild;
}

export async function buildTermVendor() {
  const versions = checkInstalled();
  const esbuild = await compiler();
  try {
    const out = await esbuild.build({ ...BUILD_OPTS, entryPoints: [ENTRY], absWorkingDir: ROOT });
    if (out.errors.length) throw new Error('build-term-vendor: ' + out.errors.map((e) => e.text).join('; '));
    const body = Buffer.from(out.outputFiles[0].contents);
    const file = `term-vendor.${h12(body)}.js`;
    const meta = { file, sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length, esbuild: ESBUILD_VERSION, versions };
    return { body, file, meta };
  } finally {
    await esbuild.stop();
  }
}

export function licenceText(versions = TERM_VENDOR_VERSIONS, req = require) {
  return Object.entries(versions).map(([name, v]) => {
    const dir = dirname(req.resolve(name + '/package.json'));
    const lic = readdirSync(dir).find((f) => /^LICEN[CS]E/i.test(f));
    if (!lic) throw new Error(`build-term-vendor: ${name} ships no LICENSE file`);
    return `${name} ${v}\n\n${readFileSync(join(dir, lic), 'utf8').trim()}\n`;
  }).join('\n----------------------------------------------------------------------\n\n');
}

async function main(argv) {
  const check = argv[0] === '--check';
  const out = resolve(argv[check ? 1 : 0] || '');
  if (!argv[check ? 1 : 0]) { console.error('usage: build-term-vendor.mjs [--check] <out-dir>'); return 2; }
  const { body, file, meta } = await buildTermVendor();
  const json = JSON.stringify(meta, null, 2) + '\n';
  const lic = licenceText();
  if (check) {
    const diff = [];
    const same = (f, want) => { let got = null; try { got = readFileSync(join(out, f)); } catch { got = null; } if (!got || !got.equals(Buffer.from(want))) diff.push(f); };
    same(file, body); same('term-vendor.json', json); same('LICENSE-xterm.txt', lic);
    if (diff.length) { console.error('build-term-vendor --check: differs: ' + diff.join(', ')); return 1; }
    console.log(`build-term-vendor --check: ${file} reproduced`);
    return 0;
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, file), body);
  writeFileSync(join(out, 'term-vendor.json'), json);
  writeFileSync(join(out, 'LICENSE-xterm.txt'), lic);
  console.log(`build-term-vendor: wrote ${file} (${body.length} B)`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { console.error(err.message); process.exitCode = 1; });
}

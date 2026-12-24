import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { TOOLBAR_PARTS, LAZY_ASSETS } from './toolbar-parts.mjs';

export const ESBUILD_VERSION = '0.28.2';

export const MINIFY_OPTS = Object.freeze({
  loader: 'js',
  minifyWhitespace: true,
  minifySyntax: true,
  minifyIdentifiers: false,
  legalComments: 'none',
  charset: 'utf8',
  platform: 'browser',
  sourcemap: false,
  treeShaking: false,
  target: 'esnext',
  sourcefile: 'toolbar.js',
});

export const BUNDLE_OPTS = Object.freeze({
  bundle: true,
  format: 'iife',
  minifyWhitespace: MINIFY_OPTS.minifyWhitespace,
  minifySyntax: MINIFY_OPTS.minifySyntax,
  minifyIdentifiers: MINIFY_OPTS.minifyIdentifiers,
  legalComments: MINIFY_OPTS.legalComments,
  charset: MINIFY_OPTS.charset,
  platform: MINIFY_OPTS.platform,
  sourcemap: MINIFY_OPTS.sourcemap,
  treeShaking: MINIFY_OPTS.treeShaking,
  target: MINIFY_OPTS.target,
});

export const PREBUILT_FILE = 'toolbar.min.js';
export const PREBUILT_META = 'toolbar.min.json';

const sha256 = (b) => createHash('sha256').update(b).digest('hex');

const joinFiles = (dir, files) => {
  const parts = [];
  for (const f of files) {
    try { parts.push(readFileSync(join(dir, f))); }
    catch { return null; }
  }
  return Buffer.concat(parts.flatMap((p, i) => (i ? [Buffer.from('\n'), p] : [p])));
};

export function joinLazyAsset(dir, name) {
  const files = Object.prototype.hasOwnProperty.call(LAZY_ASSETS, name) ? LAZY_ASSETS[name] : null;
  return files ? joinFiles(dir, files) : null;
}

export const lazyMinFile = (name) => name.replace(/\.js$/, '.min.js');

export function joinLazyAssets(dir) {
  const out = {};
  for (const name of Object.keys(LAZY_ASSETS)) {
    const body = joinLazyAsset(dir, name);
    if (!body) return null;
    out[name] = body;
  }
  return out;
}

export function lazyManifest(dir, lazy = joinLazyAssets(dir)) {
  if (!lazy) return null;
  const sri = {};
  for (const name of Object.keys(LAZY_ASSETS)) {
    if (!Buffer.isBuffer(lazy[name])) return null;
    sri[name] = 'sha256-' + createHash('sha256').update(lazy[name]).digest('base64');
  }
  return Buffer.from(`Object.defineProperty(window, '__ttLazySri', { value: Object.freeze(${JSON.stringify(sri)}) });`, 'utf8');
}

export function joinToolbarParts(dir, lazy) {
  const joined = joinFiles(dir, TOOLBAR_PARTS);
  const manifest = joined && lazyManifest(dir, lazy);
  return manifest ? Buffer.concat([joined, Buffer.from('\n'), manifest]) : null;
}

export function minifyKey(source) {
  const text = Buffer.isBuffer(source) ? source : Buffer.from(String(source), 'utf8');
  return createHash('sha256').update(ESBUILD_VERSION).update('\0').update(JSON.stringify(MINIFY_OPTS))
    .update('\0').update(JSON.stringify(BUNDLE_OPTS)).update('\0').update(text).digest('hex');
}

export function prebuiltMeta(source, minified, lazy) {
  const meta = { esbuild: ESBUILD_VERSION, input: minifyKey(source), sha256: sha256(minified) };
  if (lazy) {
    meta.lazy = {};
    for (const name of Object.keys(LAZY_ASSETS)) {
      meta.lazy[name] = { input: minifyKey(lazy[name].source), sha256: sha256(lazy[name].body) };
    }
  }
  return Buffer.from(JSON.stringify(meta) + '\n', 'utf8');
}

function readMeta(dir) {
  let raw;
  try { raw = readFileSync(join(dir, PREBUILT_META), 'utf8'); } catch { return { absent: true }; }
  let meta;
  try { meta = JSON.parse(raw); } catch { return { why: PREBUILT_META + ' is not JSON' }; }
  if (!meta || meta.esbuild !== ESBUILD_VERSION) return { why: `built with esbuild ${meta && meta.esbuild}, want ${ESBUILD_VERSION}` };
  return { meta };
}

export function servedLazyAssets(dir, meta) {
  const joined = joinLazyAssets(dir);
  if (!joined) return null;
  const rec = meta && meta.lazy && typeof meta.lazy === 'object' ? meta.lazy : {};
  const out = {};
  for (const name of Object.keys(joined)) {
    out[name] = joined[name];
    const r = Object.prototype.hasOwnProperty.call(rec, name) ? rec[name] : null;
    if (!r || r.input !== minifyKey(joined[name])) continue;
    let min;
    try { min = readFileSync(join(dir, lazyMinFile(name))); } catch { continue; }
    if (sha256(min) === r.sha256) out[name] = min;
  }
  return out;
}

function prebuiltMismatch(dir, m, joined) {
  if (m.absent || m.why) return m;
  let body;
  try { body = readFileSync(join(dir, PREBUILT_FILE)); } catch { return { why: PREBUILT_FILE + ' missing beside its sidecar' }; }
  if (m.meta.input !== minifyKey(joined)) return { why: 'built from different toolbar parts' };
  if (m.meta.sha256 !== sha256(body)) return { why: PREBUILT_FILE + ' does not match its recorded sha256' };
  return { body };
}

export function requireBuiltUi(env = process.env) {
  const v = env.TT_UI_REQUIRE_BUILT;
  if (v === undefined || v === '' || v === '0') return false;
  if (v === '1') return true;
  throw new Error(`TT_UI_REQUIRE_BUILT must be 1 or 0, not ${JSON.stringify(v)}`);
}

export function servedToolbarBody(dir, { warn = console.warn, requireBuilt = requireBuiltUi() } = {}) {
  const m = readMeta(dir);
  const lazy = servedLazyAssets(dir, m.meta);
  const joined = lazy && joinToolbarParts(dir, lazy);
  if (!joined) return { body: null, minified: false, why: 'a toolbar part is missing', lazy: null };
  const r = prebuiltMismatch(dir, m, joined);
  if (r.body) return { body: r.body, minified: true, why: null, lazy };
  const why = r.absent ? PREBUILT_META + ' absent' : r.why;
  if (requireBuilt) throw new Error(`the compiled browser UI is required (TT_UI_REQUIRE_BUILT=1) but cannot be served: ${why}. Build it with: node scripts/build-toolbar-min.mjs container/mobilebar`);
  if (!r.absent) warn('[termtether] prebuilt toolbar ignored (' + r.why + '); serving the joined toolbar source');
  return { body: joined, minified: false, why, lazy };
}

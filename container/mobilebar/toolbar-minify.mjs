import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, isAbsolute } from 'node:path';
import {
  ESBUILD_VERSION, MINIFY_OPTS as OPTS, BUNDLE_OPTS, joinToolbarParts, joinLazyAssets, minifyKey, lazyManifest,
} from './toolbar-prebuilt.mjs';
import { TOOLBAR_PARTS, LAZY_ASSETS } from './toolbar-parts.mjs';

export { ESBUILD_VERSION };

let compiler = null;
let started = null;
let loading = null;
let missingErr = null;
let warned = false;

function nodeOnPath() {
  const saved = process.env.PATH;
  const bin = dirname(process.execPath);
  const parts = (saved || '').split(':').filter(Boolean);
  if (parts[0] !== bin) process.env.PATH = [bin, ...parts].join(':');
  return saved;
}

function restorePath(saved) {
  if (saved === undefined) delete process.env.PATH;
  else process.env.PATH = saved;
}

function warnMissing() {
  if (warned) return;
  warned = true;
  const detail = (missingErr && missingErr.message) || 'import failed';
  console.warn('[termtether] esbuild-wasm missing; serving the joined toolbar source (' + detail + ')');
}

async function loadCompiler() {
  if (compiler) return compiler;
  if (missingErr) return null;
  if (loading) return loading;
  loading = (async () => {
    let mod;
    try {
      mod = await import('esbuild-wasm');
    } catch (err) {
      missingErr = err;
      return null;
    }
    const esbuild = mod.default;
    if (!esbuild || esbuild.version !== ESBUILD_VERSION) {
      throw new Error(`toolbar minify: esbuild-wasm ${esbuild && esbuild.version}, want ${ESBUILD_VERSION} (served bytes are version-locked)`);
    }
    compiler = esbuild;
    return esbuild;
  })();
  try {
    return await loading;
  } finally {
    loading = null;
  }
}

async function ensure(esbuild) {
  if (started) return started;
  const pending = esbuild.initialize().then(() => {}, (err) => {
    if (started === pending) started = null;
    throw err;
  });
  started = pending;
  await pending;
}

async function buildBundle(dir, build) {
  const sources = joinLazyAssets(dir);
  if (!sources) return null;
  const lazy = {};
  for (const [name, source] of Object.entries(sources)) {
    lazy[name] = { source, body: await build(LAZY_ASSETS[name], '', source) };
  }
  const bodies = Object.fromEntries(Object.entries(lazy).map(([n, l]) => [n, l.body]));
  const joined = joinToolbarParts(dir, bodies);
  if (!joined) return null;
  const manifest = lazyManifest(dir, bodies).toString('utf8');
  return { joined, body: await build(TOOLBAR_PARTS, manifest, joined), lazy };
}

export async function minifyToolbarBundle(dir) {
  const esbuild = await requireCompiler();
  return buildBundle(dir, (files, tail, joined) => bundleWith(esbuild, dir, files, tail, joined));
}

export async function servedToolbarBundle(dir) {
  if (!joinLazyAssets(dir) || !joinToolbarParts(dir)) return null;
  const esbuild = await loadCompiler();
  if (!esbuild) warnMissing();
  return buildBundle(dir, esbuild
    ? (files, tail, joined) => bundleWith(esbuild, dir, files, tail, joined)
    : async (files, tail, joined) => joined);
}

export async function servedToolbar(dir) {
  const b = await servedToolbarBundle(dir);
  return b ? b.body : null;
}

async function requireCompiler() {
  const esbuild = await loadCompiler();
  if (!esbuild) {
    const err = new Error('toolbar minify: esbuild-wasm missing');
    err.missing = true;
    throw err;
  }
  return esbuild;
}

export async function minifyToolbar(source) {
  return minifyWith(await requireCompiler(), source);
}

function cachePath(text, kind) {
  const dir = process.env.TT_TOOLBAR_MINIFY_CACHE;
  if (!dir || !isAbsolute(dir)) return null;
  return join(dir, `${kind}-${minifyKey(text)}.js`);
}

function cacheRead(file) {
  if (!file) return null;
  try { return readFileSync(file); } catch { return null; }
}

function cacheWrite(file, bytes) {
  if (!file) return;
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, bytes, { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    try { rmSync(tmp, { force: true }); } catch { /* empty */ }
  }
}

async function minifyWith(esbuild, source) {
  const text = Buffer.isBuffer(source) ? source.toString('utf8') : String(source);
  const file = cachePath(text, 'min');
  const hit = cacheRead(file);
  if (hit && hit.length) return hit;
  const saved = nodeOnPath();
  try {
    await ensure(esbuild);
    const result = await esbuild.transform(text, OPTS);
    if (result.warnings.length) {
      throw new Error('toolbar minify: ' + result.warnings.map((w) => w.text).join('; '));
    }
    const out = Buffer.from(result.code);
    cacheWrite(file, out);
    return out;
  } finally {
    restorePath(saved);
  }
}

const ENTRY = '<entry>';

async function bundleWith(esbuild, dir, files, tail, joined) {
  const file = cachePath(joined, 'bundle');
  const hit = cacheRead(file);
  if (hit && hit.length) return hit;
  const contents = files.map((f) => `import ${JSON.stringify('./' + f)};`).join('\n') + '\n' + (tail ? tail + '\n' : '');
  const saved = nodeOnPath();
  try {
    await ensure(esbuild);
    const result = await esbuild.build({
      ...BUNDLE_OPTS,
      stdin: { contents, resolveDir: dir, sourcefile: ENTRY, loader: 'js' },
      absWorkingDir: dir,
      write: false,
      metafile: true,
      logLevel: 'silent',
    });
    if (result.warnings.length) {
      throw new Error('toolbar bundle: ' + result.warnings.map((w) => w.text).join('; '));
    }
    const inputs = Object.keys(result.metafile.inputs).filter((k) => k !== ENTRY).sort();
    const want = [...files].sort();
    if (JSON.stringify(inputs) !== JSON.stringify(want)) {
      throw new Error(`toolbar bundle: read ${inputs.join(', ')}; want exactly ${want.join(', ')}`);
    }
    const out = Buffer.from(result.outputFiles[0].contents);
    cacheWrite(file, out);
    return out;
  } finally {
    restorePath(saved);
  }
}

export async function stopToolbarMinify() {
  started = null;
  if (!compiler) return;
  await compiler.stop();
}

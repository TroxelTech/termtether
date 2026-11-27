#!/usr/bin/env node
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { minifyToolbarBundle, stopToolbarMinify } from '../container/mobilebar/toolbar-minify.mjs';
import {
  joinToolbarParts, joinLazyAssets, lazyMinFile, prebuiltMeta, PREBUILT_FILE, PREBUILT_META,
} from '../container/mobilebar/toolbar-prebuilt.mjs';

function writeAtomic(file, bytes) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, bytes, { mode: 0o644 });
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function writeAll(dir, body, meta, lazy) {
  rmSync(join(dir, PREBUILT_META), { force: true });
  for (const [name, l] of Object.entries(lazy)) writeAtomic(join(dir, lazyMinFile(name)), l.body);
  writeAtomic(join(dir, PREBUILT_FILE), body);
  writeAtomic(join(dir, PREBUILT_META), meta);
}

export async function buildToolbarMin(dir) {
  const saved = process.env.TT_TOOLBAR_MINIFY_CACHE;
  delete process.env.TT_TOOLBAR_MINIFY_CACHE;
  let built;
  try {
    built = await minifyToolbarBundle(dir);
  } finally {
    if (saved !== undefined) process.env.TT_TOOLBAR_MINIFY_CACHE = saved;
  }
  if (!built) throw new Error(`build-toolbar-min: a toolbar part is missing under ${dir}`);
  const meta = prebuiltMeta(built.joined, built.body, built.lazy);
  writeAll(dir, built.body, meta, built.lazy);
  return { body: built.body, meta, lazy: built.lazy };
}

export function adoptToolbarMin(from, dir) {
  const sources = joinLazyAssets(dir);
  if (!sources) throw new Error(`build-toolbar-min: a toolbar part is missing under ${dir}`);
  const names = Object.keys(sources);
  let body, meta;
  const lazy = {};
  try {
    body = readFileSync(join(from, PREBUILT_FILE));
    meta = readFileSync(join(from, PREBUILT_META));
    for (const name of names) lazy[name] = { source: sources[name], body: readFileSync(join(from, lazyMinFile(name))) };
  } catch {
    throw new Error(`build-toolbar-min: ${from} must hold ${[PREBUILT_FILE, PREBUILT_META, ...names.map(lazyMinFile)].join(', ')}`);
  }
  const joined = joinToolbarParts(dir, Object.fromEntries(names.map((n) => [n, lazy[n].body])));
  if (!joined) throw new Error(`build-toolbar-min: a toolbar part is missing under ${dir}`);
  if (!meta.equals(prebuiltMeta(joined, body, lazy))) {
    throw new Error(`build-toolbar-min: the pair in ${from} does not belong to the toolbar parts in ${dir} ` +
      `(other parts, another esbuild version, or a body or lazy file that is not the one it records)`);
  }
  writeAll(dir, body, meta, lazy);
  return { body, meta, lazy };
}

if (process.argv[1] && resolve(process.argv[1]).endsWith('build-toolbar-min.mjs')) {
  const args = process.argv.slice(2);
  const from = args[0] === '--from' ? args[1] : null;
  const dir = from ? args[2] : args[0];
  if (!dir || (args[0] === '--from' && !from) || args.length > (from ? 3 : 1)) {
    console.error('usage: node scripts/build-toolbar-min.mjs [--from <pair-dir>] <mobilebar-dir>');
    process.exit(2);
  }
  try {
    const { body, lazy } = from ? adoptToolbarMin(resolve(from), resolve(dir)) : await buildToolbarMin(resolve(dir));
    const extra = Object.entries(lazy).map(([n, l]) => `, ${lazyMinFile(n)} (${l.body.length} B)`).join('');
    console.log(`${from ? 'adopted' : 'built'} ${join(dir, PREBUILT_FILE)} (${body.length} B)${extra} and ${PREBUILT_META}`);
  } catch (err) {
    console.error(err && err.message ? err.message : String(err));
    process.exitCode = 1;
  } finally {
    await stopToolbarMinify();
  }
}

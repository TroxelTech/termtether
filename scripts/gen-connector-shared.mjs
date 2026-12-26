#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const SHARED = Object.freeze(['atomic-write.mjs', 'body-reader.mjs', 'envfile.mjs']);

export const header = (name) =>
  `// GENERATED from container/mobilebar/${name} by scripts/gen-connector-shared.mjs. Do not edit: edit that file and rerun.\n`;

export function copyOf(name, src) {
  const rel = [...src.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => m[1]);
  if (rel.length) throw new Error(`container/mobilebar/${name} imports ${rel.join(', ')}: a shared connector module may import node built-ins only`);
  return header(name) + src;
}

export function sync(root = ROOT, { write = false } = {}) {
  return SHARED.map((name) => {
    const want = copyOf(name, readFileSync(join(root, 'container', 'mobilebar', name), 'utf8'));
    const at = join(root, 'container', name);
    let have = null;
    try { have = readFileSync(at, 'utf8'); } catch { /* empty */ }
    if (have !== want && write) writeFileSync(at, want);
    return { name, ok: have === want };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const stale = sync(ROOT, { write: !check }).filter((r) => !r.ok);
  for (const r of stale) {
    process.stderr.write(check
      ? `container/${r.name} differs from container/mobilebar/${r.name}; run node scripts/gen-connector-shared.mjs\n`
      : `rewrote container/${r.name}\n`);
  }
  if (check && stale.length) process.exit(1);
}

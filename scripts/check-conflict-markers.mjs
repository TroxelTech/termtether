#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOW = [];

const MARKER = /^(?:(?:<{7}|>{7}|\|{7})(?: |$)|={7}$)/;
const SNIFF = 8000;

export function findMarkers(text) {
  const hits = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (MARKER.test(line)) hits.push({ line: i + 1, text: line });
  });
  return hits;
}

export const isBinary = (buf) => buf.subarray(0, SNIFF).includes(0);

export function scanRepo({ cwd = process.cwd(), allow = ALLOW } = {}) {
  const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).trim();
  const paths = execFileSync('git', ['ls-files', '-z'], { cwd: top, encoding: 'utf8', maxBuffer: 64 << 20 })
    .split('\0').filter(Boolean);
  const skip = new Set(allow);
  const found = [];
  for (const p of paths) {
    if (skip.has(p)) continue;
    const abs = join(top, p);
    let buf;
    try {
      if (!lstatSync(abs).isFile()) continue;
      buf = readFileSync(abs);
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      throw e;
    }
    if (isBinary(buf)) continue;
    for (const h of findMarkers(buf.toString('utf8'))) found.push(`${p}:${h.line}: ${h.text}`);
  }
  return found;
}

export function main({ cwd, allow, log = console.error } = {}) {
  const found = scanRepo({ cwd, allow });
  if (!found.length) return 0;
  for (const f of found) log(`${f}  <- conflict marker`);
  log(`check-conflict-markers: ${found.length} conflict marker line(s). Resolve the merge, or, for a file that`
    + ' must keep such a line (a fixture), add its path to ALLOW in scripts/check-conflict-markers.mjs.'
    + ' A Markdown heading underlined with exactly seven = counts as a marker: use another length.');
  return 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}

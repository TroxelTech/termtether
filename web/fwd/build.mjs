#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rotate } from '../gen-pin.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, 'src', 'boot');
const DIST = join(HERE, 'dist');
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export function buildFiles(signalHost) {
  if (!HOST_RE.test(String(signalHost || ''))) throw new Error('TT_SIGNAL_HOST must be a bare hostname (got ' + JSON.stringify(signalHost) + ')');
  const fwd = readFileSync(join(SRC, 'fwd.js'), 'utf8');
  if (!fwd.includes("'__TT_SIGNAL_HOST__'")) throw new Error('fwd.js lost its __TT_SIGNAL_HOST__ placeholder');
  const sw = readFileSync(join(SRC, 'sw.js'), 'utf8');
  if (!fwd.includes("'__TT_SW_SHA256__'")) throw new Error('fwd.js lost its __TT_SW_SHA256__ placeholder');
  const fwdOut = fwd.replace("'__TT_SIGNAL_HOST__'", JSON.stringify(signalHost).replace(/"/g, "'"))
    .replace("'__TT_SW_SHA256__'", "'" + createHash('sha256').update(sw).digest('hex') + "'");
  const sri = 'sha256-' + createHash('sha256').update(fwdOut).digest('base64');
  const html = readFileSync(join(SRC, 'index.html'), 'utf8');
  if (!html.includes('__FWD_SRI__')) throw new Error('index.html lost its __FWD_SRI__ placeholder');
  return {
    '/__ttfwd/index.html': html.replace('__FWD_SRI__', sri),
    '/__ttfwd/fwd.js': fwdOut,
    '/__ttfwd/sw.js': sw,
    '/__ttfwd/ws.js': readFileSync(join(SRC, 'ws.js'), 'utf8'),
  };
}

const hex = (s) => createHash('sha256').update(s).digest('hex');
export function pinEntry(files) {
  return { files: [
    { path: '/__ttfwd/', sha256: [hex(files['/__ttfwd/index.html'])] },
    { path: '/__ttfwd/fwd.js', sha256: [hex(files['/__ttfwd/fwd.js'])] },
    { path: '/__ttfwd/sw.js', sha256: [hex(files['/__ttfwd/sw.js'])] },
    { path: '/__ttfwd/ws.js', sha256: [hex(files['/__ttfwd/ws.js'])] },
  ] };
}

export function unpinned(entry, pinned) {
  return entry.files.filter((f) => !(pinned && Array.isArray(pinned.files) && pinned.files.some((t) => t && t.path === f.path && [].concat(t.sha256).includes(f.sha256[0])))).map((f) => f.path);
}

export function checkPinOrSet(entry, { floorDoc, setDoc, base }) {
  const floorMissing = unpinned(entry, floorDoc && floorDoc.tiers && floorDoc.tiers[base]);
  if (!floorMissing.length) return { ok: true, by: 'floor', floorMissing, setMissing: [] };
  const setOk = setDoc && setDoc.kind === 'fwd' && String(setDoc.tier || '').toLowerCase() === base;
  const setMissing = setOk ? unpinned(entry, setDoc) : entry.files.map((f) => f.path);
  return { ok: setMissing.length === 0, by: setMissing.length ? '' : 'set', floorMissing, setMissing };
}

export function nextTierEntry(existing, entry, keepPrevious) {
  if (!keepPrevious) return entry;
  return rotate(existing, Object.fromEntries(entry.files.map((f) => [f.path, f.sha256[0]])));
}

function main(argv) {
  const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const files = buildFiles(process.env.TT_SIGNAL_HOST || '');
  rmSync(DIST, { recursive: true, force: true });
  for (const [p, body] of Object.entries(files)) { mkdirSync(dirname(join(DIST, p)), { recursive: true }); writeFileSync(join(DIST, p), body); }
  const entry = pinEntry(files);
  console.log(entry.files.map((f) => f.sha256[0] + '  ' + f.path).join('\n'));
  const base = arg('--base');
  const check = arg('--check-pin'), write = arg('--write-pin'), either = arg('--check-pin-or-set');
  if ((check || write || either) && !base) throw new Error('--base is required with --check-pin / --write-pin / --check-pin-or-set');
  if (write) {
    let doc = { tiers: {} }; try { doc = JSON.parse(readFileSync(write, 'utf8')); } catch { /* empty */ }
    doc.tiers = { ...(doc.tiers || {}), [base]: nextTierEntry((doc.tiers || {})[base], entry, argv.includes('--keep-previous')) };
    writeFileSync(write, JSON.stringify(doc, null, 2) + '\n');
    console.log(`[fwd/build] wrote pin for ${base} -> ${write}`);
  }
  if (check) {
    const doc = JSON.parse(readFileSync(check, 'utf8'));
    const tier = doc.tiers && doc.tiers[base];
    const bad = entry.files.filter((f) => !(tier && tier.files.some((t) => t.path === f.path && [].concat(t.sha256).includes(f.sha256[0]))));
    if (bad.length) { console.error(`[fwd/build] ${check} does not pin this build for ${base}: ${bad.map((f) => f.path).join(', ')} — run: TT_SIGNAL_HOST=${process.env.TT_SIGNAL_HOST} node web/fwd/build.mjs --write-pin ${check} --base ${base}`); process.exit(1); }
    console.log(`[fwd/build] ${check} pins this build for ${base}`);
  }
  if (either) {
    const setPath = arg('--set');
    if (!setPath) throw new Error('--check-pin-or-set needs --set <minted fwd pin set>');
    const r = checkPinOrSet(entry, { floorDoc: JSON.parse(readFileSync(either, 'utf8')), setDoc: JSON.parse(readFileSync(setPath, 'utf8')), base });
    if (!r.ok) { console.error(`[fwd/build] neither ${either} nor the fwd set ${setPath} pins this build for ${base}: floor misses ${r.floorMissing.join(', ')}; set misses ${r.setMissing.join(', ')}`); process.exit(1); }
    console.log(r.by === 'floor' ? `[fwd/build] ${either} pins this build for ${base}` : `[fwd/build] the signed fwd set pins this build for ${base} (the agent floor does not: ${r.floorMissing.join(', ')} — boxes on agents without the signed forwarding pin refuse forwards until they update)`);
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));

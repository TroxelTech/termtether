#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { arg } from './cli-args.mjs';

export const PIN_PATHS = { '/': 'index.html', '/assets/bootstrap.js': 'assets/bootstrap.js', '/assets/sw.js': 'assets/sw.js' };
export const MAX = 2;

export function rotate(existing, built) {
  const files = [];
  for (const [path, hash] of Object.entries(built)) {
    const prev = ((existing && existing.files) || []).find((f) => f.path === path);
    const had = (prev && prev.sha256) || [];
    if (had[0] === hash) { files.push({ path, sha256: had.slice(0, MAX) }); continue; }
    files.push({ path, sha256: had.length ? [hash, had[0]] : [hash] });
  }
  return { files };
}

export function bridgeWindow(built, live) {
  const files = [];
  for (const [path, hash] of Object.entries(built)) {
    const liveHash = live && live[path] ? String(live[path]).toLowerCase() : '';
    if (liveHash && /^[0-9a-f]{64}$/.test(liveHash) && liveHash !== hash) {
      files.push({ path, sha256: [hash, liveHash].slice(0, MAX) });
    } else {
      files.push({ path, sha256: [hash] });
    }
  }
  return { files };
}

export async function fetchLiveHashes(origin, fetchImpl = fetch, { timeoutMs = 20e3 } = {}) {
  const live = {};
  const base = String(origin || '').replace(/\/+$/, '');
  if (!base) throw new Error('gen-pin: --also-live needs an origin (e.g. https://sh.termtether.io)');
  for (const path of Object.keys(PIN_PATHS)) {
    const u = new URL(base + path);
    u.searchParams.set('ttpin', String(Date.now()));
    const opts = { cache: 'no-store', redirect: 'follow', headers: { 'cache-control': 'no-cache' } };
    if (timeoutMs > 0 && typeof AbortSignal !== 'undefined' && AbortSignal.timeout) opts.signal = AbortSignal.timeout(timeoutMs);
    const r = await fetchImpl(u.toString(), opts);
    if (!r.ok) throw new Error(`gen-pin: live fetch ${path} → http ${r.status}`);
    live[path] = createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex');
  }
  return live;
}


export const RELEASED_TIERS = { 'termtether.io': 'release-' };
const HEX = /^[0-9a-f]{64}$/;

const windowOf = (entry, path) => (((entry && entry.files) || []).find((f) => f.path === path) || {}).sha256 || [];
const short = (h) => String(h).slice(0, 12);

export function liveSlotProblems(cur, { prev = null, released = null, releasedName = 'the release' } = {}) {
  const problems = [];
  for (const f of (cur && cur.files) || []) {
    const w = Array.isArray(f.sha256) ? f.sha256 : [];
    if (!w.length || w.length > MAX) problems.push(`${f.path}: the window holds ${w.length} hashes, want 1..${MAX}`);
    if (w.some((h) => !HEX.test(String(h)))) problems.push(`${f.path}: the window holds a value that is not a lowercase sha256`);
    if (new Set(w).size !== w.length) problems.push(`${f.path}: the window repeats a hash`);
  }
  for (const rf of (released && released.files) || []) {
    const live = (rf.sha256 || [])[0];
    if (!live) continue;
    const w = windowOf(cur, rf.path);
    if (!w.includes(live)) problems.push(`${rf.path}: ${releasedName} serves ${short(live)}, which the window [${w.map(short).join(', ')}] does not include`);
  }
  if (prev) {
    for (const f of (cur && cur.files) || []) {
      const w = f.sha256 || [];
      const had = windowOf(prev, f.path);
      if (!had.length) continue;
      const live = windowOf(released, f.path)[0];
      for (const h of w.slice(1)) {
        if (!had.includes(h) && h !== live) problems.push(`${f.path}: ${short(h)} in the second slot was not pinned one commit back${live ? ` and is not ${releasedName}'s` : ''}`);
      }
      if (w[0] !== had[0] && !w.some((h) => had.includes(h)) && !(live && w.includes(live))) {
        problems.push(`${f.path}: the head moved to ${short(w[0])} and the window keeps nothing from the previous one [${had.map(short).join(', ')}]`);
      }
    }
  }
  return problems;
}

export function newestTag(names, prefix) {
  const ver = (n) => n.slice(prefix.length).split(/[^0-9]+/).filter(Boolean).map(Number);
  const cmp = (a, b) => { const x = ver(a), y = ver(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return a < b ? -1 : a > b ? 1 : 0; };
  return names.filter((n) => n.startsWith(prefix) && ver(n).length).sort(cmp).pop() || null;
}

const gitIn = (cwd) => (args) => {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
};

export function historyPins({ pinPath, base, prevRef = '', liveRef = '', run = gitIn(dirname(pinPath)) }) {
  const rel = './' + basename(pinPath);
  if (run(['ls-files', '--error-unmatch', '--', rel]) === null) return { skip: `${pinPath} is not tracked by a git checkout` };
  const shallow = (run(['rev-parse', '--is-shallow-repository']) || '').trim() === 'true';
  const pinAt = (ref) => {
    const text = run(['show', `${ref}:${rel}`]);
    if (text === null) return undefined;
    try { return (JSON.parse(text).tiers || {})[base] || null; } catch { return undefined; }
  };

  let prevName = prevRef;
  if (!prevName) {
    const head = run(['show', `HEAD:${rel}`]);
    let onDisk = null;
    try { onDisk = readFileSync(pinPath, 'utf8'); } catch {}
    prevName = head !== null && head !== onDisk ? 'HEAD' : 'HEAD^1';
  }
  if (run(['rev-parse', '--verify', '-q', `${prevName}^{commit}`]) === null && shallow && prevName === 'HEAD^1') {
    const sha = (run(['rev-parse', 'HEAD']) || '').trim();
    if (sha) run(['fetch', '-q', '--no-tags', '--depth=2', 'origin', sha]);
  }
  let prev = null;
  if (run(['rev-parse', '--verify', '-q', `${prevName}^{commit}`]) === null) {
    if (prevRef) return { error: `--prev-ref ${prevRef} does not name a commit` };
    if (run(['rev-parse', '--verify', '-q', 'HEAD^{commit}']) === null || shallow) return { error: `cannot read ${prevName} (a shallow checkout that could not be deepened from origin)` };
  } else {
    prev = pinAt(prevName);
    if (prev === undefined) prev = null;
  }

  const prefix = RELEASED_TIERS[base];
  let releasedName = liveRef;
  if (!releasedName && prefix) {
    const local = (run(['tag', '-l', `${prefix}*`]) || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const hasOrigin = run(['remote', 'get-url', 'origin']) !== null;
    const remoteOut = hasOrigin ? run(['ls-remote', '--tags', '--refs', 'origin', `refs/tags/${prefix}*`]) : '';
    if (remoteOut === null) return { error: `cannot list ${prefix}* tags on origin; pass --live-ref <ref> to name the tier's release` };
    const remote = remoteOut.split('\n').map((l) => l.split('\t')[1] || '').filter(Boolean).map((r) => r.replace(/^refs\/tags\//, ''));
    releasedName = newestTag([...new Set([...local, ...remote])], prefix) || '';
    if (releasedName && !local.includes(releasedName)) {
      run(['fetch', '-q', '--no-tags', ...(shallow ? ['--depth=1'] : []), 'origin', `refs/tags/${releasedName}:refs/tags/${releasedName}`]);
    }
  }
  let released = null;
  if (releasedName) {
    released = pinAt(releasedName);
    if (released === undefined) return { error: `cannot read ${rel} at ${releasedName}` };
  }
  return { prev, prevName, released, releasedName };
}

if (process.argv[1] && process.argv[1].endsWith('gen-pin.mjs')) {
  const base = String(arg('base', '')).toLowerCase();
  const dist = arg('dist', 'web/dist');
  const pinPath = arg('pin', 'container/mobilebar/bootstrap-pin.json');
  const alsoLive = arg('also-live', '');
  const liveRef = arg('live-ref', '');
  const prevRef = arg('prev-ref', '');
  const checkOnly = process.argv.includes('--check');
  if (!base) { console.error('gen-pin: --base <tier base, e.g. termtether.dev> is required'); process.exit(2); }

  const built = {};
  for (const [p, rel] of Object.entries(PIN_PATHS)) {
    const f = join(dist, rel);
    if (!existsSync(f)) { console.error(`gen-pin: ${f} not found — build the tier's dist first`); process.exit(2); }
    built[p] = createHash('sha256').update(readFileSync(f)).digest('hex');
  }

  const doc = JSON.parse(readFileSync(pinPath, 'utf8'));
  doc.tiers = doc.tiers || {};

  const run = async () => {
    let next;
    if (alsoLive) {
      if (checkOnly) {
        console.error('gen-pin: --check and --also-live are mutually exclusive');
        process.exit(2);
      }
      const live = await fetchLiveHashes(alsoLive);
      next = bridgeWindow(built, live);
      console.log(`gen-pin: bridged ${base} against live ${alsoLive}`);
      for (const [p, h] of Object.entries(live)) console.log(`  live ${p}  ${h}`);
    } else {
      next = rotate(doc.tiers[base], built);
    }

    if (checkOnly) {
      const cur = JSON.stringify(doc.tiers[base] || null);
      if (cur !== JSON.stringify(next)) {
        console.error(`::error::gen-pin --check: ${pinPath} does not match the built dist for ${base}.`);
        console.error('  Run: node web/gen-pin.mjs --base ' + base + ' --dist ' + dist + '  and commit the result.');
        process.exit(1);
      }
      const hist = historyPins({ pinPath, base, prevRef, liveRef });
      if (hist.error) {
        console.error(`::error::gen-pin --check: ${base}: ${hist.error}.`);
        process.exit(1);
      }
      if (hist.skip) {
        console.log(`gen-pin --check: ${base} live slot not checked: ${hist.skip}.`);
      } else {
        const problems = liveSlotProblems(doc.tiers[base], { prev: hist.prev, released: hist.released, releasedName: hist.releasedName });
        if (problems.length) {
          console.error(`::error::gen-pin --check: ${pinPath} would strand browsers on ${base} (the second slot must keep what the tier serves now).`);
          for (const p of problems) console.error('  ' + p);
          console.error(`  Compared against ${hist.prevName}${hist.releasedName ? ` and ${hist.releasedName}` : ''}. Pin {built, live} with:`);
          console.error(`  node web/gen-pin.mjs --base ${base} --dist ${dist} --also-live https://sh.${base}  and commit the result.`);
          process.exit(1);
        }
        console.log(`gen-pin --check: ${base} keeps the live slot (against ${hist.prevName}${hist.releasedName ? `, ${hist.releasedName}` : ''}).`);
      }
      console.log(`gen-pin --check: ${base} is up to date (${next.files.map((f) => f.sha256.length).join('/')} hashes).`);
      process.exit(0);
    }

    doc.tiers[base] = next;
    writeFileSync(pinPath, JSON.stringify(doc, null, 2) + '\n');
    for (const f of next.files) console.log(`  ${f.path}  ${f.sha256.join('\n              ')}`);
    console.log(`gen-pin: wrote ${base} into ${pinPath}. Release the agent BEFORE deploying Pages.`);
  };

  run().catch((e) => { console.error(String(e && e.message || e)); process.exit(1); });
}

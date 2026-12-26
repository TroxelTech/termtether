#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const ZIG_VERSION = '0.17.1';
export const ZIG_SHA256 = Object.freeze({
  x86_64: '3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a',
  aarch64: 'a1546d5646eb184437918d6635ca6b762a0e889eac09cef720ee7a1ed3fe7795',
});
export const TARGETS = Object.freeze({
  'linux-x64': 'x86_64-linux-musl',
  'linux-arm64': 'aarch64-linux-musl',
});
export const HELPER = 'box-mcp-peercred';
export const META = 'peercred.json';
export const NOTICE = 'LICENSES.txt';
const NOTICE_SOURCE = fileURLToPath(new URL('./peercred-LICENSES.txt', import.meta.url));
const CFLAGS = ['-std=c99', '-O2', '-static', '-s', '-Wall', '-Wextra', '-Werror'];
const SOURCE = fileURLToPath(new URL('../container/box-mcp-peercred.c', import.meta.url));

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function peercredNotice() {
  return readFileSync(NOTICE_SOURCE);
}

export function peercredMeta(sourceBytes, binaries, noticeBytes) {
  const targets = {};
  for (const arch of Object.keys(TARGETS)) targets[arch] = { sha256: sha256(binaries[arch]) };
  const meta = { source_sha256: sha256(sourceBytes), zig: ZIG_VERSION, licenses_sha256: sha256(noticeBytes), targets };
  return `${JSON.stringify(meta, null, 2)}\n`;
}

function run(bin, args, opt = {}) {
  const r = spawnSync(bin, args, { encoding: 'utf8', ...opt });
  if (r.status !== 0) {
    throw new Error(`build-peercred: ${bin} ${args.join(' ')} failed: ${r.stderr || r.stdout || (r.error && r.error.message) || r.status}`);
  }
  return r;
}

function zigPin() {
  const host = run('uname', ['-m']).stdout.trim();
  const want = ZIG_SHA256[host];
  if (!want) throw new Error(`build-peercred: no pinned zig for a ${host} build host`);
  return { name: `zig-${host}-linux-${ZIG_VERSION}`, want };
}

function checkZig(bytes, { name, want }) {
  const got = sha256(bytes);
  if (got !== want) throw new Error(`build-peercred: zig ${name}.tar.xz is ${got}, pinned ${want}`);
}

export const RETRY_WAITS_MS = Object.freeze([10_000, 30_000]);
export const STALL_MS = 60_000;
export const DOWNLOAD_LIMIT_MS = 15 * 60_000;

function fetchCause(e) {
  const parts = [];
  for (let c = e; c && parts.length < 4; c = c.cause) {
    parts.push([c.code, c.message].filter(Boolean).join(' '), ...(c.errors || []).map((x) => x.message));
  }
  return parts.filter(Boolean).join(': ');
}

async function get(url, left) {
  const cut = new AbortController();
  let got = 0;
  const stall = setTimeout(() => cut.abort(new Error(`no data for ${STALL_MS / 1000}s, after ${got} bytes`)), STALL_MS);
  const limit = setTimeout(() => cut.abort(new Error(`not finished after ${DOWNLOAD_LIMIT_MS / 1000}s, with ${got} bytes of this attempt`)), left);
  try {
    const res = await fetch(url, { signal: cut.signal });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { why: `HTTP ${res.status}`, retry: res.status >= 500 };
    }
    const chunks = [];
    for await (const chunk of res.body ?? []) {
      got += chunk.length;
      chunks.push(chunk);
      stall.refresh();
    }
    return { bytes: Buffer.concat(chunks) };
  } catch (e) {
    return { why: cut.signal.aborted ? cut.signal.reason.message : fetchCause(e), retry: true };
  } finally {
    clearTimeout(stall);
    clearTimeout(limit);
  }
}

export async function download(url, { name, wait = sleep }) {
  const t0 = Date.now();
  for (let i = 0; ; i++) {
    const { bytes, why, retry } = await get(url, DOWNLOAD_LIMIT_MS - (Date.now() - t0));
    if (bytes) return bytes;
    if (!retry || i >= RETRY_WAITS_MS.length || Date.now() - t0 + RETRY_WAITS_MS[i] >= DOWNLOAD_LIMIT_MS) {
      throw new Error(`${name}: downloading ${url} failed (attempt ${i + 1}): ${why}`);
    }
    console.error(`${name}: downloading ${url}: ${why}; retrying in ${RETRY_WAITS_MS[i] / 1000}s`);
    await wait(RETRY_WAITS_MS[i]);
  }
}

export function zigCacheKey(pin = zigPin()) {
  return `zig-${ZIG_VERSION}-${pin.want}`;
}

export function zigCacheDir(env = process.env) {
  return env.TT_ZIG_CACHE || join(env.RUNNER_TOOL_CACHE || join(homedir(), '.cache'), 'tt-zig', zigCacheKey());
}

function readKept(file) {
  try {
    return readFileSync(file);
  } catch {
    return null;
  }
}

function keepZig(dir, file, bytes) {
  const part = join(dir, `${file}.${process.pid}.part`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(part, bytes);
    renameSync(part, join(dir, file));
    return `, and copied to ${dir}`;
  } catch (e) {
    try { rmSync(part, { force: true }); } catch { /* empty */ }
    return `, but not kept in ${dir}: ${e.message}`;
  }
}

export async function fetchZig(tarball, { wait, cache = process.env.TT_ZIG_CACHE || '', pin = zigPin() } = {}) {
  const t0 = Date.now();
  const file = `${pin.name}.tar.xz`;
  const kept = cache && readKept(join(cache, file));
  if (kept) {
    try {
      checkZig(kept, pin);
    } catch (e) {
      rmSync(join(cache, file), { force: true });
      throw new Error(`${e.message}: the cached copy in ${cache} is refused and deleted. No download was tried: run `
        + `this again to download it (if an Actions cache filled that folder, delete its entry ${zigCacheKey(pin)} first)`, { cause: e });
    }
    writeFileSync(tarball, kept);
    console.log(`zig ${ZIG_VERSION}: taken from ${cache} and checked in ${secs(t0)}`);
    return;
  }
  const bytes = await download(`https://ziglang.org/download/${ZIG_VERSION}/${file}`, { name: 'build-peercred', wait });
  checkZig(bytes, pin);
  writeFileSync(tarball, bytes);
  const took = secs(t0);
  console.log(`zig ${ZIG_VERSION}: downloaded and checked in ${took}${cache ? keepZig(cache, file, bytes) : ''}`);
}

function unpackZig(tarball, work) {
  const pin = zigPin();
  checkZig(readFileSync(tarball), pin);
  run('tar', ['-xJf', tarball, '-C', work]);
  return join(work, pin.name, 'zig');
}

const secs = (t0) => `${((Date.now() - t0) / 1000).toFixed(1)}s`;

export async function buildPeercred(out, { zigTarball } = {}) {
  const work = mkdtempSync(join(tmpdir(), 'tt-peercred-build-'));
  try {
    let tarball = zigTarball;
    if (!tarball) {
      tarball = join(work, 'zig.tar.xz');
      await fetchZig(tarball, { cache: zigCacheDir() });
    }
    const zig = unpackZig(tarball, work);
    const source = readFileSync(SOURCE);
    const env = { ...process.env, ZIG_GLOBAL_CACHE_DIR: join(work, 'gcache'), ZIG_LOCAL_CACHE_DIR: join(work, 'lcache') };
    const binaries = {};
    rmSync(join(out, META), { force: true });
    rmSync(join(out, NOTICE), { force: true });
    for (const [arch, target] of Object.entries(TARGETS)) {
      const dir = join(out, arch);
      mkdirSync(dir, { recursive: true });
      const tmp = join(dir, `${HELPER}.tmp`);
      const t0 = Date.now();
      run(zig, ['cc', '-target', target, ...CFLAGS, '-o', tmp, SOURCE], { env });
      console.log(`${arch}: compiled in ${secs(t0)}`);
      chmodSync(tmp, 0o755);
      renameSync(tmp, join(dir, HELPER));
      binaries[arch] = readFileSync(join(dir, HELPER));
    }
    const notice = peercredNotice();
    writeFileSync(join(out, NOTICE), notice);
    writeFileSync(join(out, META), peercredMeta(source, binaries, notice));
    return binaries;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function adoptPeercred(from, containerDir) {
  let meta;
  let notice;
  const binaries = {};
  try {
    meta = readFileSync(join(from, META), 'utf8');
    notice = readFileSync(join(from, NOTICE));
    for (const arch of Object.keys(TARGETS)) binaries[arch] = readFileSync(join(from, arch, HELPER));
  } catch {
    throw new Error(`build-peercred: ${from} must hold ${META}, ${NOTICE} and ${Object.keys(TARGETS).map((a) => `${a}/${HELPER}`).join(', ')}`);
  }
  const want = peercredNotice();
  if (!notice.equals(want)) {
    throw new Error(`build-peercred: ${join(from, NOTICE)} is not scripts/peercred-LICENSES.txt, the licence notice these binaries must ship with`);
  }
  const source = readFileSync(join(containerDir, `${HELPER}.c`));
  if (meta !== peercredMeta(source, binaries, want)) {
    throw new Error(`build-peercred: the binaries in ${from} were not built by zig ${ZIG_VERSION} from the ${HELPER}.c in ${containerDir}, or do not match their ${META}`);
  }
  for (const [arch, bytes] of Object.entries(binaries)) {
    const dir = join(containerDir, 'peercred', arch);
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `${HELPER}.${process.pid}.tmp`);
    writeFileSync(tmp, bytes, { mode: 0o755 });
    chmodSync(tmp, 0o755);
    renameSync(tmp, join(dir, HELPER));
  }
  writeFileSync(join(containerDir, 'peercred', NOTICE), want);
  copyFileSync(join(from, META), join(containerDir, 'peercred', META));
  return binaries;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const arity = { '--from': 3, '--fetch-zig': 2, '--zig-tarball': 3 };
  const mode = args[0] in arity ? args[0] : 'build';
  if (args.length !== (arity[mode] || 1)) {
    console.error('usage: node scripts/build-peercred.mjs <out-dir> | --fetch-zig <zig.tar.xz> | '
      + '--zig-tarball <zig.tar.xz> <out-dir> | --from <out-dir> <container-dir>');
    process.exit(2);
  }
  try {
    if (mode === '--from') {
      adoptPeercred(resolve(args[1]), resolve(args[2]));
      console.log(`adopted ${HELPER} for ${Object.keys(TARGETS).join(', ')} into ${join(args[2], 'peercred')}`);
    } else if (mode === '--fetch-zig') {
      await fetchZig(resolve(args[1]), { cache: zigCacheDir() });
    } else {
      const [zigTarball, out] = mode === '--zig-tarball' ? [resolve(args[1]), args[2]] : [undefined, args[0]];
      const t0 = Date.now();
      await buildPeercred(resolve(out), { zigTarball });
      console.log(`built ${HELPER} for ${Object.keys(TARGETS).join(', ')} into ${out} with zig ${ZIG_VERSION} in ${secs(t0)}`);
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

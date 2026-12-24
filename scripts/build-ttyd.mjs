#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const PIN_SH = join(HERE, '..', 'container', 'ttyd-pin.sh');
const LICENCES = join(HERE, '..', 'container', 'ttyd-LICENSES.txt');
const TTYD_DIR = join(HERE, 'ttyd');

export const TTYD_VERSION = '1.7.7';
export const PATCH = `ttyd-${TTYD_VERSION}-pause.patch`;
export const TARGETS = Object.freeze({ 'linux-x64': 'x86_64', 'linux-arm64': 'aarch64' });

export const BASE_IMAGE = 'ubuntu:22.04@sha256:b000e69a50ff940390233025e7a337fb8469b509e2334fa4d018ac30f3e18cdb';
export const APT_SNAPSHOT = '20261201T000000Z';
export const PACKAGES = Object.freeze(['autoconf', 'automake', 'build-essential', 'cmake', 'file', 'libtool', 'patch', 'pkg-config']);

export const COMPONENTS = Object.freeze([
  { licence: `ttyd ${TTYD_VERSION}` },
  { env: 'LIBWEBSOCKETS_VERSION', version: '4.3.3', licence: 'libwebsockets 4.3.3' },
  { env: 'LIBUV_VERSION', version: '1.44.2', licence: 'libuv 1.44.2' },
  { env: 'JSON_C_VERSION', version: '0.17', licence: 'json-c 0.17' },
  { env: 'ZLIB_VERSION', version: '1.3.1', licence: 'zlib 1.3.1' },
  { env: 'MBEDTLS_VERSION', version: '2.28.5', licence: 'Mbed TLS 2.28.5' },
  { licence: 'musl libc (git b76f37f)' },
]);

const MUSL = 'https://github.com/tsl0922/musl-toolchains/releases/download/2021-11-23';
export const SOURCES = Object.freeze([
  { file: `ttyd-${TTYD_VERSION}.tar.gz`, fetch: `https://github.com/tsl0922/ttyd/archive/refs/tags/${TTYD_VERSION}.tar.gz`,
    sha256: '039dd995229377caee919898b7bd54484accec3bba49c118e2d5cd6ec51e3650' },
  { file: 'zlib-1.3.1.tar.gz', url: 'https://zlib.net/zlib-1.3.1.tar.gz', fetch: 'https://zlib.net/fossils/zlib-1.3.1.tar.gz',
    sha256: '9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23' },
  { file: 'json-c-0.17.tar.gz', url: 'https://s3.amazonaws.com/json-c_releases/releases/json-c-0.17.tar.gz',
    sha256: '7550914d58fb63b2c3546f3ccfbe11f1c094147bd31a69dcd23714d7956159e6' },
  { file: 'mbedtls-2.28.5.tar.gz', url: 'https://github.com/ARMmbed/mbedtls/archive/v2.28.5.tar.gz',
    sha256: '849e86b626e42ded6bf67197b64aa771daa54e2a7e2868dc67e1e4711959e5e3' },
  { file: 'libuv-v1.44.2.tar.gz', url: 'https://dist.libuv.org/dist/v1.44.2/libuv-v1.44.2.tar.gz',
    sha256: 'ccfcdc968c55673c6526d8270a9c8655a806ea92468afcbcabc2b16040f03cb4' },
  { file: 'libwebsockets-4.3.3.tar.gz', url: 'https://github.com/warmcat/libwebsockets/archive/v4.3.3.tar.gz',
    sha256: '6fd33527b410a37ebc91bb64ca51bdabab12b076bc99d153d7c5dd405e4bdf90' },
  { file: 'x86_64-linux-musl-cross.tgz', url: `${MUSL}/x86_64-linux-musl-cross.tgz`,
    sha256: 'c5d410d9f82a4f24c549fe5d24f988f85b2679b452413a9f7e5f7b956f2fe7ea' },
  { file: 'aarch64-linux-musl-cross.tgz', url: `${MUSL}/aarch64-linux-musl-cross.tgz`,
    sha256: 'c909817856d6ceda86aa510894fa3527eac7989f0ef6e87b5721c58737a06c38' },
]);

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function readPin(text = readFileSync(PIN_SH, 'utf8')) {
  const version = (text.match(/^TTYD_PIN_VERSION=(\d+\.\d+\.\d+)$/m) || [])[1];
  if (!version) throw new Error('build-ttyd: no TTYD_PIN_VERSION=<x.y.z> in container/ttyd-pin.sh');
  const patch = (text.match(/^TTYD_PIN_PATCH_SHA256=([0-9a-f]{64})$/m) || [])[1];
  if (!patch) throw new Error('build-ttyd: no TTYD_PIN_PATCH_SHA256=<sha256> in container/ttyd-pin.sh');
  const sha = {};
  for (const [dir, arch] of Object.entries(TARGETS)) {
    const m = text.match(new RegExp(`^\\s+${arch}\\)\\s+echo ([0-9a-f]{64}) ;;$`, 'm'));
    if (!m) throw new Error(`build-ttyd: no pinned SHA256 for ${arch} in container/ttyd-pin.sh`);
    sha[dir] = m[1];
  }
  return { version, patch, sha256: sha };
}

function place(file, bytes, mode = 0o644) {
  mkdirSync(resolve(file, '..'), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, bytes, { mode });
    chmodSync(tmp, mode);
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
}

export function checkLicences(file = LICENCES, components = COMPONENTS) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { throw new Error(`build-ttyd: ${file} is missing; the shipped ttyd needs its licences`); }
  const missing = components.filter((c) => !text.includes(`==================== ${c.licence} ====================`));
  if (missing.length) {
    throw new Error(`build-ttyd: ${file} has no licence for ${missing.map((c) => c.licence).join(', ')}; add each one, verbatim from that release`);
  }
}

export function readPatch(pin = readPin(), file = join(TTYD_DIR, PATCH)) {
  const bytes = readFileSync(file);
  const got = sha256(bytes);
  if (got !== pin.patch) throw new Error(`build-ttyd: ${file} is ${got}, but container/ttyd-pin.sh pins ${pin.patch}; re-pin it with the binaries it builds`);
  return bytes;
}

export async function fetchSources(dir, sources = SOURCES) {
  for (const s of sources) {
    const url = s.fetch || s.url;
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`build-ttyd: ${url}: HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const got = sha256(bytes);
    if (got !== s.sha256) throw new Error(`build-ttyd: ${url}: SHA256 ${got}, pinned ${s.sha256}; refusing it`);
    place(join(dir, s.file), bytes);
    console.error(`build-ttyd: ${s.file} (${bytes.length} bytes) verified`);
  }
}

export function dockerfile() {
  const env = COMPONENTS.filter((c) => c.env).map((c) => `${c.env}=${c.version}`).join(' ');
  const apt = `http://snapshot.ubuntu.com/ubuntu/${APT_SNAPSHOT}`;
  const lines = [
    `FROM ${BASE_IMAGE} AS base`,
    'RUN set -eu; ' +
      "printf 'Acquire::Retries \"10\";\\n' > /etc/apt/apt.conf.d/80-tt-retries; " +
      "printf 'deb http://archive.ubuntu.com/ubuntu jammy main\\n' > /etc/apt/sources.list; rm -rf /etc/apt/sources.list.d/*; " +
      'apt-get update -q; DEBIAN_FRONTEND=noninteractive apt-get install -q -y --no-install-recommends ca-certificates=20211016 openssl=3.0.2-0ubuntu1; ' +
      `printf 'deb [check-valid-until=no] ${apt} jammy main universe\\ndeb [check-valid-until=no] ${apt} jammy-updates main universe\\ndeb [check-valid-until=no] ${apt} jammy-security main universe\\n' > /etc/apt/sources.list; ` +
      'rm -rf /var/lib/apt/lists/*; apt-get update -q; ' +
      `DEBIAN_FRONTEND=noninteractive apt-get install -q -y --no-install-recommends ${PACKAGES.join(' ')}; ` +
      "dpkg-query -W -f '${Package} ${Version} ${Architecture}\\n' | LC_ALL=C sort > /build-packages.txt; rm -rf /var/lib/apt/lists/*",
    `ENV SOURCE_DATE_EPOCH=0 TZ=UTC LC_ALL=C TTYD_VERSION=${TTYD_VERSION} ${env}`,
    'COPY . /src/',
  ];
  for (const t of Object.values(TARGETS)) {
    lines.push(`FROM base AS build-${t}`, `RUN --network=none sh /src/build-target.sh ${t}`);
  }
  lines.push('FROM scratch', 'COPY --from=base /build-packages.txt /build-packages.txt');
  for (const [dir, t] of Object.entries(TARGETS)) lines.push(`COPY --from=build-${t} /out/ttyd /${dir}/ttyd`);
  return `${lines.join('\n')}\n`;
}

function run(bin, args, opt = {}) {
  const r = spawnSync(bin, args, { stdio: ['pipe', 'inherit', 'inherit'], ...opt });
  if (r.status !== 0) throw new Error(`build-ttyd: ${bin} ${args.slice(0, 2).join(' ')} … failed (${r.error ? r.error.message : `exit ${r.status}`})`);
  return r;
}

export function buildMeta(patchBytes, binaries, packages) {
  const targets = {};
  for (const dir of Object.keys(TARGETS)) targets[dir] = { sha256: sha256(binaries[dir]) };
  return `${JSON.stringify({
    ttyd: TTYD_VERSION, patch_sha256: sha256(patchBytes), base_image: BASE_IMAGE, apt_snapshot: APT_SNAPSHOT,
    build_packages_sha256: sha256(packages), sources: SOURCES.map((s) => ({ file: s.file, sha256: s.sha256 })), targets,
  }, null, 2)}\n`;
}

export function dockerBuildArgs(ctx, res) {
  return ['build', '--no-cache', '--progress=plain', '-f', '-', '--output', `type=local,dest=${res}`, ctx];
}

export function buildTtyd(srcDir, out, { pin = readPin(), docker = process.env.TT_DOCKER || 'docker' } = {}) {
  checkLicences();
  const patch = readPatch(pin);
  if (pin.version !== TTYD_VERSION) throw new Error(`build-ttyd: container/ttyd-pin.sh pins ttyd ${pin.version}, this script builds ${TTYD_VERSION}`);
  const ctx = mkdtempSync(join(tmpdir(), 'tt-ttyd-build-'));
  try {
    const lst = [];
    for (const s of SOURCES) {
      const bytes = readFileSync(join(srcDir, s.file));
      const got = sha256(bytes);
      if (got !== s.sha256) throw new Error(`build-ttyd: ${join(srcDir, s.file)}: SHA256 ${got}, pinned ${s.sha256}`);
      writeFileSync(join(ctx, s.file), bytes);
      if (s.url) lst.push(`${s.url} ${s.file} ${s.sha256}`);
    }
    writeFileSync(join(ctx, 'sources.lst'), `${lst.join('\n')}\n`);
    writeFileSync(join(ctx, PATCH), patch);
    mkdirSync(join(ctx, 'shim'));
    copyFileSync(join(TTYD_DIR, 'curl'), join(ctx, 'shim', 'curl'));
    chmodSync(join(ctx, 'shim', 'curl'), 0o755);
    copyFileSync(join(TTYD_DIR, 'build-target.sh'), join(ctx, 'build-target.sh'));
    const res = join(ctx, '.out');
    run(docker, dockerBuildArgs(ctx, res), { input: dockerfile() });
    const binaries = {};
    for (const dir of Object.keys(TARGETS)) {
      binaries[dir] = readFileSync(join(res, dir, 'ttyd'));
      place(join(out, dir, 'ttyd'), binaries[dir], 0o755);
    }
    const packages = readFileSync(join(res, 'build-packages.txt'));
    place(join(out, 'build-packages.txt'), packages);
    place(join(out, 'ttyd.json'), buildMeta(patch, binaries, packages));
    for (const dir of Object.keys(TARGETS)) console.error(`build-ttyd: ${dir}/ttyd ${sha256(binaries[dir])}`);
  } finally { rmSync(ctx, { recursive: true, force: true }); }
}

export function adoptTtyd(from, containerDir, pin = readPin(), licences = join(containerDir, 'ttyd-LICENSES.txt')) {
  checkLicences(licences);
  for (const dir of Object.keys(TARGETS)) {
    const src = join(from, dir, 'ttyd');
    let bytes;
    try { bytes = readFileSync(src); } catch { throw new Error(`build-ttyd: ${src} is missing`); }
    const got = sha256(bytes);
    if (got !== pin.sha256[dir]) throw new Error(`build-ttyd: ${src}: SHA256 ${got}, pinned ${pin.sha256[dir]}; refusing it`);
    const dest = join(containerDir, 'ttyd', dir, 'ttyd');
    mkdirSync(resolve(dest, '..'), { recursive: true });
    copyFileSync(src, dest);
    chmodSync(dest, 0o755);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, ...rest] = process.argv.slice(2);
  const usage = 'usage: node scripts/build-ttyd.mjs --fetch <src-dir> | --sources <src-dir> <out-dir> | --from <out-dir> <container-dir>';
  const want = { '--fetch': 1, '--sources': 2, '--from': 2 }[mode];
  if (want === undefined || rest.length !== want) { console.error(usage); process.exit(2); }
  try {
    if (mode === '--fetch') await fetchSources(rest[0]);
    else if (mode === '--sources') buildTtyd(rest[0], rest[1]);
    else adoptTtyd(rest[0], rest[1]);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

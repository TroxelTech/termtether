import { createHash } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HELPER = 'box-mcp-peercred';
export const NOTICE = 'box-mcp-peercred-LICENSES.txt';
const ARCHES = Object.freeze({ x64: 'linux-x64', arm64: 'linux-arm64' });
const SHA_RE = /^[0-9a-f]{64}$/;

export function installPeercred({ src, dest, arch = process.arch, fs = nodeFs } = {}) {
  const target = join(dest, HELPER);
  const none = (status, message) => {
    fs.rmSync(target, { force: true });
    fs.rmSync(join(dest, NOTICE), { force: true });
    return { status, message };
  };
  const box = ARCHES[arch];
  const declared = 'the box MCP needs it to attest socket callers to their panes';
  if (!box) return none('missing', `no ${HELPER} is built for ${arch}; ${declared}`);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(join(src, 'peercred', 'peercred.json'), 'utf8'));
  } catch {
    return none('missing', `this release has no ${HELPER} manifest; ${declared}`);
  }
  const want = manifest && manifest.targets && manifest.targets[box] && manifest.targets[box].sha256;
  if (typeof want !== 'string' || !SHA_RE.test(want)) {
    return none('mismatch', `ERROR: the ${HELPER} manifest names no sha256 for ${box}; ${declared}`);
  }
  let bytes;
  try {
    bytes = fs.readFileSync(join(src, 'peercred', box, HELPER));
  } catch {
    return none('missing', `this release has no ${HELPER} for ${box}; ${declared}`);
  }
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== want) {
    return none('mismatch', `ERROR: ${HELPER} for ${box} is ${got}, but the signed manifest says ${want}, so it was not installed; ${declared}`);
  }
  let notice;
  try {
    notice = fs.readFileSync(join(src, 'peercred', 'LICENSES.txt'));
  } catch {
    return none('missing', `this release has no licence notice for the ${HELPER} binaries, so they were not installed; ${declared}`);
  }
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(join(dest, NOTICE), notice, { mode: 0o644 });
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, bytes, { mode: 0o755 });
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return { status: 'installed', message: '' };
}

if (process.argv[1] && nodeFs.realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  const [src, dest] = process.argv.slice(2);
  if (!src || !dest || process.argv.length !== 4) {
    console.error('usage: node peercred-install.mjs <container-dir> <connector-dir>');
    process.exit(2);
  }
  const r = installPeercred({ src: resolve(src), dest: resolve(dest) });
  if (r.message) console.log(r.message);
}

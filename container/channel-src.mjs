import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export const FETCH_SCRIPT = [
  'set -euo pipefail',
  'umask 077',
  'CACHE=$1; URL=$2',
  'rm -rf "$CACHE"; mkdir -p "$CACHE/dl" "$CACHE/src"',
  'curl --proto-redir =https --tlsv1.2 -fsSL "$URL/source.tgz" -o "$CACHE/dl/source.tgz"',
  'curl --proto-redir =https --tlsv1.2 -fsSL "$URL/source.tgz.sig" -o "$CACHE/dl/source.tgz.sig"',
  'printf \'%s\\n\' "$3" > "$CACHE/dl/pub.pem"',
  'command -v openssl >/dev/null || { echo "termtether: openssl required to verify the channel source" >&2; exit 1; }',
  'openssl dgst -sha256 -verify "$CACHE/dl/pub.pem" -signature "$CACHE/dl/source.tgz.sig" "$CACHE/dl/source.tgz" >/dev/null \\',
  '  || { echo "termtether: channel source SIGNATURE VERIFICATION FAILED — refusing to update from a possibly-tampered source" >&2; exit 1; }',
  'curl --proto-redir =https --tlsv1.2 -fsSL "$URL/source.manifest.json"     -o "$CACHE/dl/m.json" 2>/dev/null || :',
  'curl --proto-redir =https --tlsv1.2 -fsSL "$URL/source.manifest.json.sig" -o "$CACHE/dl/m.sig"  2>/dev/null || :',
  '[ -s "$CACHE/dl/m.json" ] && [ -s "$CACHE/dl/m.sig" ] \\',
  '  || { echo "termtether: this channel publishes no signed release manifest — refusing to install a bundle with no version or tier binding" >&2; exit 1; }',
  'openssl dgst -sha256 -verify "$CACHE/dl/pub.pem" -signature "$CACHE/dl/m.sig" "$CACHE/dl/m.json" >/dev/null \\',
  '  || { echo "termtether: release manifest SIGNATURE VERIFICATION FAILED — refusing this bundle" >&2; exit 1; }',
].join('\n');

export const EXTRACT_SCRIPT = 'set -euo pipefail\ntar xz -C "$1/src" -f "$1/dl/source.tgz"';
export function extractChannelSrc(cache, runBash) { runBash(EXTRACT_SCRIPT, [cache]); }

function refuse(error, msg) {
  error(msg);
  const e = new Error(msg);
  e.status = 1;
  throw e;
}

export function fetchChannelSrc(urlbase, {
  cache, pub, tier, minVersion = '', installed = '', relman, runBash,
  log = (m) => console.log(m), error = (m) => console.error(m), now = Date.now(),
} = {}) {
  log(`  channel: fetching ${urlbase}/source.tgz …`);
  let u; try { u = new URL(urlbase); } catch { u = null; }
  if (!u || !/^https?:$/.test(u.protocol)) refuse(error, 'termtether: TT_CHANNEL is not an http(s) URL — refusing to fetch from it');
  const readVerified = relman && typeof relman.readVerifiedRelease === 'function';
  // SAFETY: Without the release verifier nothing can read the manifest, and an unread manifest binds nothing, so the update is refused rather than run on the tarball signature alone.
  if (!readVerified && !(relman && typeof relman.verifyRelease === 'function')) refuse(error, 'termtether: the release-manifest verifier (mobilebar/relman.mjs) could not be loaded — refusing to install an unverified bundle');
  runBash(FETCH_SCRIPT, [cache, urlbase, pub]);

  const dl = join(cache, 'dl');
  const raw = readFileSync(join(dl, 'm.json'));
  const payloadSha256 = createHash('sha256').update(readFileSync(join(dl, 'source.tgz'))).digest('hex');
  // SAFETY: The signature was checked over these exact bytes (FETCH_SCRIPT) and every field is read by JSON.parse of the same bytes, so this check and the signer cannot read the document two ways.
  const res = readVerified
    ? relman.readVerifiedRelease({ raw, tier, payloadSha256, now })
    : relman.verifyRelease({ raw, sig: readFileSync(join(dl, 'm.sig')), pub, tier, payloadSha256, now });
  if (!res.ok) refuse(error, relman.describeRejection(res, tier));
  const { version } = res.release;

  const floor = String(minVersion || '').trim();
  if (floor) {
    if (installed && installed === version) {
      log(`termtether: already on ${version} — nothing to update.`);
      return null;
    }
    const c = relman.cmpVersion(version, floor);
    if (c === null) refuse(error, `termtether: cannot compare version '${version}' with '${floor}' — refusing rather than guessing`);
    // SAFETY: Strictly newer than the floor this box already accepted; an older validly signed release would re-open bugs newer builds close.
    if (c <= 0) refuse(error, `termtether: ${version} is not NEWER than the ${floor} this box has already accepted (a downgrade) — refusing`);
  }
  extractChannelSrc(cache, runBash);
  log(`  channel: source.tgz + release manifest verified ✓ (${res.release.tier} ${version}) + extracted`);
  return join(cache, 'src');
}

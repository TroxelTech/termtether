
import { verify as cryptoVerify } from 'node:crypto';

export const RELEASE_MANIFEST_VERSION = 1;

export const RELEASE_PURPOSE = 'agent-release';

const HEX64 = /^[0-9a-f]{64}$/;

const VERSION_RE = /^(\d{4})\.(\d{2})\.(\d{2})(\d*)$/;

export function parseVersion(v) {
  const m = VERSION_RE.exec(String(v == null ? '' : v).trim());
  if (!m) return null;
  return { date: Number(`${m[1]}${m[2]}${m[3]}`), seq: Number(m[4] || 0) };
}

// SAFETY: An unreadable version compares as null and the caller refuses; treating it as older or newer would be a guess about which code to run.
export function cmpVersion(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return null;
  if (x.date !== y.date) return x.date < y.date ? -1 : 1;
  if (x.seq !== y.seq) return x.seq < y.seq ? -1 : 1;
  return 0;
}

// SAFETY: The floor is the higher of the persisted high-water mark and the installed version, so rewinding the VERSION file alone cannot lower it.
export function releaseFloor({ stored = '', installed = '' } = {}) {
  const s = parseVersion(stored) ? String(stored).trim() : '';
  const i = parseVersion(installed) ? String(installed).trim() : '';
  if (!s) return i;
  if (!i) return s;
  return cmpVersion(s, i) >= 0 ? s : i;
}

export function updateFloor({ env = {}, storedJson = '', installed = '' } = {}) {
  // SAFETY: A floor passed by the unattended updater always wins; only a floor derived from box state can be waived, so an inherited variable cannot override the updater.
  const passed = parseVersion(env.TT_MIN_VERSION) ? String(env.TT_MIN_VERSION).trim() : '';
  if (passed) return passed;
  if (String(env.TT_ALLOW_DOWNGRADE || '').trim()) return '';
  let stored = '';
  try { stored = String(JSON.parse(String(storedJson || '')).version || ''); } catch { stored = ''; }
  return releaseFloor({ stored, installed: String(installed || '').trim() });
}

function fail(reason, detail) {
  return { ok: false, reason, detail: detail || '', release: null };
}

function docBytes(raw) {
  return Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
}
function sigBytes(sig) {
  return Buffer.isBuffer(sig) ? sig : Buffer.from(String(sig), 'base64');
}

function check({ raw, sig, pub, tier, minVersion = '', payloadSha256 = null, requirePayload = true, now = Date.now() }) {
  if (!raw || !sig) return fail('no-manifest');
  if (!pub) return fail('no-verification-key');
  const base = String(tier || '').toLowerCase();
  if (!base) return fail('no-tier');

  let sigOk = false;
  try {
    sigOk = cryptoVerify('sha256', docBytes(raw), pub, sigBytes(sig));
  } catch (e) {
    return fail('bad-signature', String((e && e.message) || e));
  }
  if (!sigOk) return fail('bad-signature');
  return readFields({ raw, base, minVersion, payloadSha256, requirePayload, now });
}

function readFields({ raw, base, minVersion, payloadSha256, requirePayload, now }) {
  let j;
  try { j = JSON.parse(docBytes(raw).toString('utf8')); } catch (e) { return fail('bad-json', String((e && e.message) || e)); }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return fail('bad-json');

  // SAFETY: An unknown version or another purpose is refused, so a pin set signed by the same key cannot be replayed as a release.
  if (j.v !== RELEASE_MANIFEST_VERSION) return fail('bad-version', `v=${JSON.stringify(j.v)} want ${RELEASE_MANIFEST_VERSION}`);
  if (j.purpose !== RELEASE_PURPOSE) return fail('wrong-purpose', `purpose=${JSON.stringify(j.purpose)} want ${RELEASE_PURPOSE}`);

  // SAFETY: A release for another tier is refused with no fallback, so a dev build can never install on a prod box.
  if (String(j.tier || '').toLowerCase() !== base) return fail('wrong-tier', `manifest=${String(j.tier || '')} box=${base}`);

  const version = String(j.version || '');
  if (!parseVersion(version)) return fail('bad-release-version', String(j.version));

  // SAFETY: Strictly newer than the floor: a validly signed older release would re-open bugs that newer builds close.
  const floor = String(minVersion || '').trim();
  if (floor) {
    const c = cmpVersion(version, floor);
    if (c === null) return fail('bad-release-version', `cannot compare ${version} with ${floor}`);
    if (c <= 0) return fail('not-newer', `${version} <= ${floor}`);
  }

  const sha256 = String(j.sha256 || '').toLowerCase();
  if (!HEX64.test(sha256)) return fail('bad-payload-hash', String(j.sha256));
  // SAFETY: The manifest must commit to the hash of the bundle actually downloaded; otherwise it could be paired with any tarball.
  if (requirePayload) {
    const got = String(payloadSha256 || '').toLowerCase();
    if (!HEX64.test(got)) return fail('no-payload-hash', 'the caller did not hash the bundle it downloaded');
    if (got !== sha256) return fail('payload-mismatch', `bundle ${got.slice(0, 12)}… manifest ${sha256.slice(0, 12)}…`);
  }

  const issued = Date.parse(String(j.issued || ''));
  if (!Number.isFinite(issued)) return fail('bad-issued', String(j.issued || ''));
  // SAFETY: A manifest dated more than a day in the future is a tampering signal and is refused.
  if (issued - now > 24 * 60 * 60 * 1000) return fail('issued-in-future', String(j.issued));

  return {
    ok: true, reason: '', detail: '',
    release: { v: j.v, tier: base, version, sha256, size: Number(j.size) || 0, issued: String(j.issued) },
  };
}

// SAFETY: Only for bytes whose signature the caller verified against the pinned release key; anything else must use verifyRelease.
export function readVerifiedRelease({ raw, tier, minVersion = '', payloadSha256 = null, now = Date.now() } = {}) {
  if (!raw || !raw.length) return fail('no-manifest');
  const base = String(tier || '').toLowerCase();
  if (!base) return fail('no-tier');
  return readFields({ raw, base, minVersion, payloadSha256, requirePayload: true, now });
}

export function verifyRelease(opts) {
  return check({ ...opts, requirePayload: true });
}

// SAFETY: peek skips the payload binding and must never gate an install; only verifyRelease may.
export function peekRelease(opts) {
  return check({ ...opts, payloadSha256: null, requirePayload: false });
}

export function describeRejection(res, tier) {
  const why = {
    'no-manifest': 'infra served no signed release manifest for this channel',
    'no-verification-key': 'this install has no source-signing key — it can verify no release at all',
    'no-tier': 'this box has no RELAY_BASE, so it cannot tell which channel a release is for',
    'bad-signature': 'SIGNATURE DID NOT VERIFY against the pinned release key',
    'bad-json': 'the manifest is not JSON',
    'bad-version': 'unknown manifest version',
    'wrong-purpose': 'the document was signed for something other than an agent release',
    'wrong-tier': 'the release is for ANOTHER TIER',
    'bad-release-version': 'the manifest has no usable agent version',
    'not-newer': 'the release is NOT NEWER than what this box has already accepted (downgrade)',
    'bad-payload-hash': 'the manifest commits to no usable bundle hash',
    'no-payload-hash': 'the bundle was not hashed before checking it against the manifest',
    'payload-mismatch': 'the bundle does NOT match the hash the manifest commits to',
    'bad-issued': 'the manifest has no usable issue time',
    'issued-in-future': 'the manifest is dated in the future',
  }[res && res.reason] || 'rejected';
  const extra = res && res.reason === 'payload-mismatch'
    ? ' (a CDN serving the bundle and its manifest from different releases looks like this; it clears itself)'
    : '';
  return `[termtether/release] REFUSED an agent release for ${tier}: ${why}${res && res.detail ? ` (${res.detail})` : ''}${extra}`
    + ' — keeping the agent this box is already running. Nothing was installed.';
}

// SAFETY: Turning manifests off turns auto-update off; there is no mode that keeps updating unverified.
export function releaseManifestEnabled(override) {
  const v = String(override == null ? '' : override).trim();
  return !/^(0|off|false|no)$/i.test(v);
}

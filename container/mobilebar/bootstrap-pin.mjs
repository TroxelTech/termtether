
import { createHash } from 'node:crypto';
import { tierPolicy, SELF_HOSTED } from './tier-policy.mjs';

// SAFETY: Two hashes per path at most: each extra hash is one more bootstrap that whoever can publish to the static host may serve, including an older, vulnerable one.
export const MAX_HASHES_PER_PATH = 2;

export function parsePin(raw, base) {
  let j;
  try { j = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return null; }
  // SAFETY: Pins are keyed by tier; a base with no entry yields no pin, so a box is never compared against another tier's bytes.
  const tier = j && j.tiers && j.tiers[String(base || '').toLowerCase()];
  if (!tier || !Array.isArray(tier.files)) return null;
  const files = [];
  for (const f of tier.files) {
    const path = String(f && f.path || '');
    if (!path.startsWith('/') || path.length > 200) continue;
    const hashes = [].concat(f.sha256 || []).map((h) => String(h).toLowerCase()).filter((h) => /^[0-9a-f]{64}$/.test(h));
    if (!hashes.length) continue;
    // SAFETY: More hashes than the window refuses the whole pin, so the box fails closed instead of trusting a wider window.
    if (hashes.length > MAX_HASHES_PER_PATH) return null;
    files.push({ path, sha256: hashes, optional: !!f.optional });
  }
  return files.length ? { files } : null;
}

export function tierForUpdateChannel(channel) {
  const ch = String(channel || '').trim();
  if (!ch || ch.startsWith('local:')) return null;
  const u = ch.replace(/\/install(?:\/.*)?$/i, '').replace(/\/+$/, '');
  if (/^https?:\/\/get\.termtether\.io\/dev$/i.test(u)) return 'termtether.dev';
  if (/^https?:\/\/get\.termtether\.dev$/i.test(u)) return 'termtether.dev';
  if (/^https?:\/\/get\.termtether\.io\/qa$/i.test(u)) return 'qa.termtether.io';
  if (/^https?:\/\/get\.termtether\.io$/i.test(u)) return 'termtether.io';
  return null;
}

export function pinDocForBases(raw, bases) {
  let j;
  try { j = typeof raw === 'string' ? JSON.parse(raw) : structuredClone(raw); } catch { return null; }
  if (!j || typeof j !== 'object' || !j.tiers || typeof j.tiers !== 'object') return null;
  const want = new Set([].concat(bases || []).map((b) => String(b || '').toLowerCase()).filter(Boolean));
  if (!want.size) return null;
  const tiers = {};
  for (const [k, v] of Object.entries(j.tiers)) {
    if (want.has(String(k).toLowerCase())) tiers[k] = v;
  }
  if (!Object.keys(tiers).length) return null;
  return { ...j, tiers };
}

export function channelMatchesBase(owned, base) {
  return tierPolicy(owned).id === tierPolicy(base).id;
}

const PIN_ON = /^(1|on|true|yes)$/i;
const PIN_OFF = /^(0|off|false|no)$/i;
const overrideOf = (v) => String(v == null ? '' : v).trim();

export function pinDecision(base, override, channel) {
  const policy = tierPolicy(base);
  const v = overrideOf(override);
  const owned = tierForUpdateChannel(channel);
  if (PIN_ON.test(v)) return { on: true, why: 'forced', tier: policy.id, owned };
  if (PIN_OFF.test(v) && policy.pinOptOut) return { on: false, why: 'opted-out', tier: policy.id, owned };
  if (owned && policy !== SELF_HOSTED && !channelMatchesBase(owned, base)) return { on: false, why: 'channel', tier: policy.id, owned };
  if (!policy.bootstrapPin) return { on: false, why: 'self-hosted', tier: policy.id, owned };
  return { on: true, why: 'default', tier: policy.id, owned };
}
export const pinEnabled = (base, override, channel) => pinDecision(base, override, channel).on;

export function pinOptOutIgnored(base, override) {
  return PIN_OFF.test(overrideOf(override)) && !tierPolicy(base).pinOptOut;
}
export const pinOptOutIgnoredLine = (base) => `TT_BOOTSTRAP_PIN=0 is ignored on ${String(base || '(no base)')} (the ${tierPolicy(base).id} tier is pinned and does not allow turning it off)`;
export const pinOptedOutLine = (base) => `bootstrap pin OFF on ${String(base || '(no base)')}: TT_BOOTSTRAP_PIN=0 is set, so this box does not check the bootstrap it is served`;
export const pinMissingLine = (base) => `no bootstrap pin for ${String(base || '(no base)')} in this agent: every new peer is refused until a pin for this base is published${tierPolicy(base).pinOptOut ? ', or TT_BOOTSTRAP_PIN=0 is set in relay.env to run unpinned' : ''}`;
export function pinStartLines(decision, base, override, hasAgentPin) {
  const out = [];
  if (decision.why === 'opted-out') out.push(pinOptedOutLine(base));
  if (decision.why === 'self-hosted') out.push('⚠ ' + pinSelfHostedLine(base));
  if (decision.on && pinOptOutIgnored(base, override)) out.push(pinOptOutIgnoredLine(base));
  if (decision.on && !hasAgentPin) out.push(pinMissingLine(base));
  return out;
}
export const pinSelfHostedLine = (base) => `bootstrap pinning is off for self-hosted base ${String(base || '(no base)')}: no TermTether release publishes a bootstrap pin for it, so this box does not check the bootstrap page browsers are served (TT_BOOTSTRAP_PIN=1 enforces a pin if one is published)`;

// SAFETY: Once the live bytes mismatch, stale vs unsigned is decided by the published agent alone, so a tampered local pin cannot turn "unsigned" into "stale".
export function pinVerdict({ allLiveMatch, publishedPinsLive }) {
  if (allLiveMatch) return 'pass';
  if (publishedPinsLive === true) return 'stale';
  if (publishedPinsLive === false) return 'unsigned';
  return 'unknown';
}

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function matchPin(pin, path, hex) {
  const f = pin && pin.files.find((x) => x.path === path);
  if (!f) return false;
  return f.sha256.includes(String(hex || '').toLowerCase());
}

export const FETCH_TIMEOUT_MS = 10000;
export async function fetchBytes(url, fetchImpl = fetch, timeoutMs = FETCH_TIMEOUT_MS) {
  const u = new URL(url);
  u.searchParams.set('ttpin', String(Date.now()));
  // SAFETY: The box fetches the bytes itself, uncached and under a deadline; any network error or non-2xx throws and the caller fails closed.
  const r = await fetchImpl(u.toString(), { cache: 'no-store', redirect: 'follow', headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error('http ' + r.status);
  return Buffer.from(await r.arrayBuffer());
}

export async function checkLive(pin, origin, fetchImpl = fetch) {
  if (!pin || !pin.files.length) throw new Error('no-pin');
  const mismatches = [];
  for (const f of pin.files) {
    let buf;
    try { buf = await fetchBytes(origin.replace(/\/+$/, '') + f.path, fetchImpl); }
    catch (e) {
      // SAFETY: Only a 404 on a file marked optional is skipped; every other failure throws.
      if (f.optional && /http 404/.test(String(e && e.message))) continue;
      throw e;
    }
    const hex = sha256Hex(buf);
    if (!matchPin(pin, f.path, hex)) mismatches.push({ path: f.path, got: hex, want: f.sha256 });
  }
  return { ok: mismatches.length === 0, mismatches };
}

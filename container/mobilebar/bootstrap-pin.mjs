
import { createHash } from 'node:crypto';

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
  if (/^https?:\/\/dl\.termtether\.dev$/i.test(u)) return 'termtether.dev';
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
  const b = String(base || '').toLowerCase();
  if (owned === 'termtether.dev') return /(^|\.)termtether\.dev$/.test(b);
  if (owned === 'termtether.io') return /^termtether\.io$/.test(b);
  if (owned === 'qa.termtether.io') return b === 'qa.termtether.io' || b.endsWith('.qa.termtether.io');
  return false;
}

export const PIN_OPTOUT_BASE = 'termtether.test';
export function pinOptOutIgnored(base, override) {
  return /^(0|off|false|no)$/i.test(String(override == null ? '' : override).trim()) && String(base || '').trim().toLowerCase() !== PIN_OPTOUT_BASE;
}
export const pinOptOutIgnoredLine = (base) => `TT_BOOTSTRAP_PIN=0 is ignored on ${String(base || '(no base)')} (it is honoured only on ${PIN_OPTOUT_BASE})`;
export function pinEnabled(base, override, channel) {
  const v = String(override == null ? '' : override).trim();
  if (/^(1|on|true|yes)$/i.test(v)) return true;
  if (/^(0|off|false|no)$/i.test(v) && String(base || '').trim().toLowerCase() === PIN_OPTOUT_BASE) return false;
  const b = String(base || '');
  const owned = tierForUpdateChannel(channel);
  if (owned && !channelMatchesBase(owned, b)) return false;
  if (/(^|\.)termtether\.dev$/i.test(b)) return true;
  if (/^termtether\.io$/i.test(b)) return true;
  return false;
}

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


export const UNKNOWN_KID_MIN_MS = 60_000;
export const FETCH_TIMEOUT_MS = 5_000;
export const JWKS_STALE_MAX_MS = 24 * 60 * 60 * 1000;
const NO_KEYS = new Map();

export function createJwksCache({
  url, parse, fetchImpl = (...a) => fetch(...a), now = Date.now, log = console,
  minGapMs = UNKNOWN_KID_MIN_MS, timeoutMs = FETCH_TIMEOUT_MS, maxStaleMs = JWKS_STALE_MAX_MS,
}) {
  let keys = new Map(), lastAttemptAt = -Infinity, inflight = null;
  let keysAt = 0, loggedExpiredAt = null;

  async function attempt() {
    try {
      const r = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const m = parse(await r.json());
      // SAFETY: A failed or empty fetch never replaces the held keys, so an endpoint outage cannot empty the cache mid-session.
      if (!m || !m.size) throw new Error('empty JWKS');
      keys = m; keysAt = now();
      return true;
    } catch (e) { log.log('[termtether/oidc] JWKS refresh failed:', e && e.message); return false; }
  }

  function refresh() {
    if (!url) return Promise.resolve(false);
    if (!inflight) {
      lastAttemptAt = now();
      inflight = attempt().finally(() => { inflight = null; });
    }
    return inflight;
  }

  // SAFETY: Unknown-kid refetches are gated from the last attempt, so unauthenticated offers carrying junk kids cannot drive a fetch storm.
  function onUnknownKid() {
    if (!url || inflight || now() - lastAttemptAt < minGapMs) return false;
    refresh();
    return true;
  }

  // SAFETY: Held keys expire after maxStaleMs without a successful refresh, so a key the issuer rotated out (perhaps because it leaked) stops verifying.
  function current() {
    if (!keys.size) return keys;
    const age = now() - keysAt;
    if (age < maxStaleMs) return keys;
    if (loggedExpiredAt !== keysAt) {
      loggedExpiredAt = keysAt;
      (log.error || log.log).call(log, `[termtether/oidc] !!! JWKS refresh failing and the held key set is ${Math.round(age / 3_600_000)}h old (cap ${Math.round(maxStaleMs / 3_600_000)}h) -> no keys: identities are refused until a refresh succeeds`);
    }
    return NO_KEYS;
  }

  return { keys: current, refresh, onUnknownKid };
}


export const SHARE_REPORT_MS = 10 * 60_000;
export const SHARE_REPORT_DEBOUNCE_MS = 2_000;
export const SHARE_REPORT_FIRST_MS = 15_000;
export const SHARE_REPORT_RETRY_MS = 60_000;
export const MAX_REPORT_OWNERS = 16;
export const MAX_REPORT_GUESTS = 64;
export const SHARE_REPORT_BODY_MAX = 32 * 1024;
const REPORT_ROLES = Object.freeze(['co-owner', 'standard', 'read-only']);

const emailOnly = (subs, max) => [...new Set([...(subs || [])].map(String).filter((s) => /^email:[^\s@]+@[^\s@]+$/.test(s)))].sort().slice(0, max);

export function shareReportBody({ handle, owners, allow, revoked, githubId, roleOf }) {
  const own = new Set(owners || []);
  const deny = new Set(revoked || []);
  const guests = [...(allow || [])].filter((s) => !own.has(s) && !deny.has(s));
  const body = { handle, owners: emailOnly(own, MAX_REPORT_OWNERS), guests: emailOnly(guests, MAX_REPORT_GUESTS) };
  if (typeof githubId === 'number' && Number.isSafeInteger(githubId) && githubId > 0) body.github_id = githubId;
  if (typeof roleOf === 'function' && body.guests.length) {
    const roles = {};
    for (const g of body.guests) {
      let r; try { r = roleOf(g); } catch { r = null; }
      if (REPORT_ROLES.includes(r)) roles[g] = r;
    }
    if (Object.keys(roles).length) {
      body.guest_roles = roles;
      if (Buffer.byteLength(JSON.stringify(body)) > SHARE_REPORT_BODY_MAX) delete body.guest_roles;
    }
  }
  return body;
}

export function createShareReporter({ url, handle, cred, snapshot, fetchImpl = (...a) => fetch(...a), log = console,
  everyMs = SHARE_REPORT_MS, debounceMs = SHARE_REPORT_DEBOUNCE_MS, firstMs = SHARE_REPORT_FIRST_MS, retryMs = SHARE_REPORT_RETRY_MS,
  setTimer = setTimeout, clearTimer = clearTimeout, setRepeat = setInterval, clearRepeat = clearInterval } = {}) {
  if (!url || !handle || !cred || typeof snapshot !== 'function') return null;
  let pending = null, repeat = null, first = null, retry = null, inflight = false, again = false, lastKey = null, lastStatus = null;
  async function sendNow(viaRetry = false) {
    if (inflight) { again = true; return null; }
    inflight = true;
    let status = null;
    try {
      const body = shareReportBody({ handle, ...snapshot() });
      const r = await fetchImpl(url, { method: 'POST', headers: { 'x-tt-cred': cred, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
      status = r.status;
      const key = `${body.owners.length}/${body.guests.length}`;
      if (status !== lastStatus || key !== lastKey) {
        try { log.log(`[termtether/share] reported ${body.owners.length} owner + ${body.guests.length} guest identit${body.owners.length + body.guests.length === 1 ? 'y' : 'ies'} to the relay: HTTP ${status}`); } catch { /* empty */ }
      }
      lastKey = key; lastStatus = status;
    } catch (e) {
      if (lastStatus !== 'error') { try { log.log(`[termtether/share] share report failed (${(e && e.name) || 'error'}); retrying in ${Math.round(retryMs / 1000)} s`); } catch { /* empty */ } }
      lastStatus = 'error';
    } finally {
      inflight = false;
      if (again) { again = false; kick(); }
      else if (!viaRetry && (status === null || status === 429 || status >= 500) && !retry) {
        retry = setTimer(() => { retry = null; sendNow(true); }, retryMs);
        if (retry && retry.unref) retry.unref();
      }
    }
    return status;
  }
  function kick() {
    if (pending) clearTimer(pending);
    pending = setTimer(() => { pending = null; sendNow(); }, debounceMs);
    if (pending && pending.unref) pending.unref();
  }
  function start() {
    if (repeat) return;
    first = setTimer(() => { first = null; sendNow(); }, firstMs);
    if (first && first.unref) first.unref();
    repeat = setRepeat(() => sendNow(), everyMs);
    if (repeat && repeat.unref) repeat.unref();
  }
  function stop() {
    if (repeat) clearRepeat(repeat);
    for (const t of [pending, first, retry]) if (t) clearTimer(t);
    repeat = pending = first = retry = null;
  }
  return { kick, start, stop, sendNow };
}

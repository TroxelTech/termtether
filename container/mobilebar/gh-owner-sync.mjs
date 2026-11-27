import { applyRefresh, verifiedSubs, REFRESH_INTERVAL_MS, EARLY_REFRESH_MIN_MS } from './gh-owner.mjs';
import { readOwnerRecord, readOwnerRecordWithId, replaceOwnerRecord, ownerFileStat } from './gh-owner-store.mjs';

export const FILE_WATCH_MS = 5_000;

const setsEqual = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

export function createOwnerSync({
  file, api, now = Date.now, log = console,
  intervalMs = REFRESH_INTERVAL_MS, earlyMinMs = EARLY_REFRESH_MIN_MS, onChange = null, watchMs = FILE_WATCH_MS,
  read = readOwnerRecord, readWithId = readOwnerRecordWithId, write = replaceOwnerRecord, stat = ownerFileStat,
}) {
  let record = null, mtime = null, subs = new Set(), inflight = null, lastEarly = -Infinity, timer = null, watch = null;

  function load() {
    const st = stat(file);
    const m = st ? `${st.mtimeMs}/${st.ino}` : null;
    if (m === mtime) return;
    mtime = m;
    record = m === null ? null : read(file);
    const next = verifiedSubs(record);
    const changed = !setsEqual(next, subs);
    subs = next;
    if (changed && onChange) { try { onChange(subs); } catch { /* empty */ } }
  }

  function current() { load(); return record; }

  function githubId() {
    load();
    const id = record && record.github_id;
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : 0;
  }

  function ownerEmailSubs() { load(); return subs; }

  async function pass(force) {
    load();
    const rec = record;
    if (!rec) return { event: 'unlinked' };
    if (rec.frozen) return { event: 'frozen' };
    if (rec.tokenStatus === 'revoked' && !force) return { event: 'revoked' };
    const user = await api.user(rec.token, rec.userEtag);
    const emails = (user.kind === 'ok' || user.kind === 'not-modified') ? await api.emails(rec.token, rec.etag) : undefined;
    const { record: next, event } = applyRefresh(rec, { user, emails }, now());
    const { record: onDisk, id } = readWithId(file);
    if (!onDisk || onDisk.github_id !== rec.github_id || onDisk.token !== rec.token) { load(); return { event: 'superseded' }; }
    if (next !== rec) {
      let wrote = true;
      try { wrote = write(file, next, id); } catch (e) { log.error(`[termtether/gh-owner] could not save the refreshed owner set: ${e && e.code ? e.code : 'error'}`); }
      if (wrote === false) { load(); return { event: 'superseded' }; }
      mtime = undefined;
    }
    const before = verifiedSubs(rec).size;
    const after = verifiedSubs(next).size;
    if (event === 'id-mismatch') {
      log.error(`[termtether/gh-owner] !!! the GitHub token linked to ${rec.login} (id ${rec.github_id}) now answers as id ${next.frozen && next.frozen.seenId} — owner set FROZEN at ${before} verified email(s). Run \`owner link\` on this box to re-link deliberately.`);
    } else if (event === 'revoked' && rec.tokenStatus !== 'revoked') {
      log.error(`[termtether/gh-owner] GitHub token for ${rec.login} was revoked (401) — still accepting the last-known ${before} verified email(s). Run \`owner link\` to restore refreshes.`);
    } else if (event === 'updated' && before !== after) {
      log.log(`[termtether/gh-owner] ${rec.login}: verified owner emails ${before} -> ${after}`);
    }
    load();
    return { event };
  }

  function refresh({ force = false } = {}) {
    if (!inflight) inflight = pass(force).catch(() => ({ event: 'kept' })).finally(() => { inflight = null; });
    return inflight;
  }

  function noteMiss(sub) {
    if (!/^email:/.test(String(sub || ''))) return false;
    load();
    if (!record || record.frozen || record.tokenStatus === 'revoked') return false;
    const t = now();
    if (t - lastEarly < earlyMinMs) return false;
    lastEarly = t;
    refresh();
    return true;
  }

  function start({ firstDelayMs = 5_000 } = {}) {
    if (timer) return;
    const first = setTimeout(() => refresh(), firstDelayMs);
    if (first.unref) first.unref();
    timer = setInterval(() => refresh(), intervalMs);
    if (timer.unref) timer.unref();
    watch = setInterval(() => { try { load(); } catch { /* empty */ } }, watchMs);
    if (watch.unref) watch.unref();
  }
  function stop() { if (timer) clearInterval(timer); if (watch) clearInterval(watch); timer = null; watch = null; }

  return { ownerEmailSubs, current, githubId, refresh, noteMiss, start, stop };
}


export const DEV_USAGE_REPORT_MS = 15 * 60_000;
export const DEV_USAGE_FIRST_REPORT_MS = 60_000;
export const DEV_USAGE_FETCH_TIMEOUT_MS = 5_000;
export const FORGET_SETTLE_MS = 60_000;

const ENV_ON = /^(on|1|true|yes)$/i;
const ENV_OFF = /^(off|0|false|no)$/i;

export function devUsageUrl(override, relayBase) {
  const base = String(relayBase || '').trim().toLowerCase();
  if (!base) return '';
  const o = String(override || '').trim();
  if (!o) return `https://auth.${base}/__dev-usage`;
  let u;
  try { u = new URL(o); } catch { return ''; }
  const h = u.hostname.toLowerCase();
  if (u.protocol !== 'https:' || u.username || u.password || !(h === base || h.endsWith('.' + base))) return '';
  return u.href;
}

export function devUsageEnvForced(v) {
  const s = String(v == null ? '' : v).trim();
  if (ENV_ON.test(s)) return 'on';
  if (ENV_OFF.test(s)) return 'off';
  return null;
}

export function createDevUsageReporter({
  available, envForced = null, meter, files, fetch, url, handle, cred, version,
  now = Date.now, log = () => {}, timeoutMs = DEV_USAGE_FETCH_TIMEOUT_MS, settleMs = FORGET_SETTLE_MS,
}) {
  let queue = Promise.resolve();
  let lastReportEndedAt = -Infinity;
  const safe = (f, d) => { try { return f(); } catch { return d; } };

  function enabled() {
    if (!safe(available, false)) return false;
    if (envForced === 'on') return true;
    if (envForced === 'off') return false;
    return safe(() => files.flagExists(), false);
  }
  const forgetPending = () => safe(() => files.forgetExists(), false);

  function enqueue(job) {
    const run = queue.then(job, job);
    queue = run.then(() => {}, () => {});
    return run;
  }

  async function post(body) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tt-cred': cred },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r || !r.ok) throw new Error('HTTP ' + (r ? r.status : '?'));
    return r;
  }

  function sendForget() {
    return enqueue(async () => {
      if (!safe(available, false) || !forgetPending()) return false;
      const sentAt = now();
      try { await post({ handle, forget: true }); }
      catch (e) { log('forget failed (will retry): ' + e.message); return false; }
      if (sentAt - lastReportEndedAt >= settleMs) safe(() => files.removeForget());
      else log('forget sent right behind a report; confirming on the next cycle');
      return true;
    });
  }

  function reportBody() { return { handle, ver: safe(version, null), usage: meter.snapshot() }; }

  function sendReport() {
    return enqueue(async () => {
      if (!enabled() || forgetPending()) return false;
      const body = reportBody();
      try { await post(body); return true; }
      catch (e) { log('report failed (will retry): ' + e.message); return false; }
      finally { lastReportEndedAt = now(); }
    });
  }

  async function cycle() {
    if (forgetPending()) { await sendForget(); return; }
    await sendReport();
  }

  function tick() {
    if (!enabled()) { meter.pause(); return false; }
    meter.resume();
    if (!meter.tick()) return false;
    safe(() => files.writeStore(meter.store()));
    return true;
  }

  async function setOn(on) {
    if (!safe(available, false)) return { ok: false, status: 409, error: 'dev builds only' };
    if (envForced) return { ok: true, view: view() };
    if (on) {
      safe(() => files.writeFlag());
      meter.resume();
      await cycle();
    } else {
      safe(() => files.writeForget());
      safe(() => files.removeFlag());
      meter.pause();
      meter.reset();
      safe(() => files.removeStore());
      await sendForget();
    }
    return { ok: true, view: view() };
  }

  function reconcileEnvOff() {
    if (envForced !== 'off' || !safe(available, false)) return false;
    const had = safe(() => files.flagExists(), false) || safe(() => files.storeExists(), false);
    if (!had) return false;
    safe(() => files.writeForget());
    safe(() => files.removeFlag());
    meter.pause();
    meter.reset();
    safe(() => files.removeStore());
    log('TT_DEV_USAGE=off: deleting what this box shared');
    return true;
  }

  function view() {
    const on = enabled();
    const snap = on ? meter.snapshot() : {};
    const versions = Object.entries(snap)
      .map(([ver, e]) => ({ ver, hours: Math.round(e.activeSec / 36) / 100, since: e.since }))
      .sort((a, b) => String(b.since).localeCompare(String(a.since)));
    return {
      available: safe(available, false), on, envForced, url, forgetPending: forgetPending(),
      idleMinutes: 10, shares: { ver: safe(version, null), versions },
      payload: on ? reportBody() : null, everyMin: DEV_USAGE_REPORT_MS / 60_000,
    };
  }

  return { enabled, forgetPending, tick, cycle, sendReport, sendForget, setOn, reconcileEnvOff, view, idle: () => queue };
}

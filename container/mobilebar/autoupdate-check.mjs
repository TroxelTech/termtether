
import {
  autoUpdateGate, readAttempt, writeAttempt, attemptHold, startDelayMs, startRetryDelay, startLine,
} from './autoupdate.mjs';

export const MANIFEST_TIMEOUT_MS = 4000;
const PERIODIC_MS = 6 * 3600_000;
const QUIET_MS = 24 * 3600_000;

export async function fetchManifest(url, { fetch = globalThis.fetch, timeoutMs = MANIFEST_TIMEOUT_MS } = {}) {
  let d, s;
  try {
    [d, s] = await Promise.all([
      fetch(url, { signal: AbortSignal.timeout(timeoutMs) }),
      fetch(`${url}.sig`, { signal: AbortSignal.timeout(timeoutMs) }),
    ]);
  } catch (e) {
    return { ok: false, detail: String((e && (e.cause?.code || e.name || e.message)) || e) };
  }
  for (const [res, what] of [[d, 'manifest'], [s, 'signature']]) {
    if (!res || !res.ok) {
      const status = Number(res && res.status) || 0;
      return { ok: false, status, detail: `HTTP ${status || '?'} on the ${what}` };
    }
  }
  let raw, sig;
  try { raw = Buffer.from(await d.arrayBuffer()); sig = Buffer.from(await s.arrayBuffer()); }
  catch (e) { return { ok: false, detail: `body read failed (${String((e && (e.name || e.message)) || e)})` }; }
  let shaped = false;
  try { const j = JSON.parse(raw.toString('utf8')); shaped = !!j && typeof j === 'object' && !Array.isArray(j); } catch (e) {}
  if (!shaped) {
    const ct = String((d.headers && d.headers.get && d.headers.get('content-type')) || '').split(';')[0].trim();
    return { ok: false, status: d.status, detail: `HTTP ${d.status} but the body is not a manifest${ct ? ` (${ct})` : ''}` };
  }
  if (!sig.length) return { ok: false, status: s.status, detail: `HTTP ${s.status} but the signature is empty` };
  return { ok: true, raw, sig };
}

export function createAutoUpdater(deps) {
  const now = deps.now || Date.now;
  const later = deps.setTimeout || ((fn, ms) => setTimeout(fn, ms));
  const unref = (t) => { try { t && t.unref && t.unref(); } catch (e) {} return t; };
  const rand = deps.rand || Math.random;
  const out = deps.log || console;
  const say = (m) => { try { out.log(m); } catch (e) {} };
  const shout = (m) => { try { out.error(m); } catch (e) {} };
  let busy = false;
  let refusedQuietUntil = 0, unreachableQuietUntil = 0;

  async function check(trigger = 'periodic') {
    const onStart = trigger === 'start';
    const decide = (d) => { if (onStart) say(startLine(d)); return d; };
    const gate = autoUpdateGate({ enabled: deps.enabled(), channel: deps.channel() });
    if (!gate.ok) return decide({ kind: gate.reason });
    if (!deps.relayBase) return decide({ kind: 'no-relay' });
    if (busy) return decide({ kind: 'busy' });
    if (!deps.relmanOn) return decide({ kind: 'relman-off' });
    const installed = deps.installed();
    if (!installed) return decide({ kind: 'no-version' });
    if (!deps.manifestUrl) return decide({ kind: 'no-relay' });
    const got = await fetchManifest(deps.manifestUrl, { fetch: deps.fetch });
    if (!got.ok) {
      const d = { kind: 'unreachable', detail: got.detail, status: got.status || 0 };
      if (!onStart && d.status && now() >= unreachableQuietUntil) {
        unreachableQuietUntil = now() + QUIET_MS;
        shout(`[termtether] auto-update: channel unreachable (${d.detail}); next regular check in 6h`);
      }
      return d;
    }
    const floor = deps.floor();
    const res = deps.peek({ raw: got.raw, sig: got.sig, minVersion: floor });
    if (!res.ok) {
      if (res.reason === 'not-newer') return decide({ kind: 'current', installed });
      if (now() >= refusedQuietUntil) {
        refusedQuietUntil = now() + QUIET_MS;
        shout(deps.describeRejection(res));
      }
      return decide({ kind: 'refused', reason: res.reason });
    }
    const version = res.release.version;
    const hold = trigger === 'toggle' ? null
      : attemptHold({ attempt: readAttempt(deps.configDir), candidate: version, installed, nowMs: now() });
    if (hold) {
      const d = { kind: 'held', version, ...hold };
      if (!onStart) say(startLine(d).replace(' on start:', ':'));
      return decide(d);
    }
    const sess = await new Promise((r) => deps.checkSession(r));
    if (sess && sess.state === 'running') return decide({ kind: 'running', session: deps.session });
    busy = true;
    if (onStart) decide({ kind: 'apply', installed, version, tier: deps.relayBase });
    else say(`[termtether] auto-update ${installed} -> ${version} (signed manifest verified for ${deps.relayBase})`);
    deps.startUpdate(floor, (r) => {
      if (r && r.started) writeAttempt(deps.configDir, { version, from: installed, at: now() }, deps.attemptFs);
    });
    unref(later(() => { busy = false; deps.reportSession(); }, 5 * 60_000));
    return { kind: 'apply', version };
  }

  async function onStart(tries = 0) {
    let d;
    try { d = await check('start'); } catch (e) { d = { kind: 'unreachable', detail: String((e && e.message) || e) }; }
    if (d.kind !== 'unreachable') return d;
    const retryInMs = startRetryDelay(tries, rand);
    say(startLine({ ...d, retryInMs }));
    if (retryInMs) unref(later(() => onStart(tries + 1), retryInMs));
    return { ...d, retryInMs };
  }

  function schedule({ setInterval: every = setInterval } = {}) {
    unref(later(() => onStart(0), startDelayMs(rand)));
    unref(every(() => check('periodic'), PERIODIC_MS));
  }

  return { check, onStart, schedule, isBusy: () => busy };
}

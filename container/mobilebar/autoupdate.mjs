
import * as nodeFs from 'node:fs';
import { existsSync, mkdirSync, writeFileSync, unlinkSync, readFileSync } from 'node:fs';
import { writeFileAtomicWith } from './http-util.mjs';
import { cmpVersion, parseVersion } from './relman.mjs';

export const AUTOUPDATE_OFF = 'auto-update.off';
export const AUTOUPDATE_ON = 'auto-update.on';
const LEGACY_ON = 'auto-update';

export function autoUpdateEnabled(configDir, { signedIn = false, exists = existsSync } = {}) {
  if (exists(`${configDir}/${AUTOUPDATE_OFF}`)) return false;
  return signedIn === true || exists(`${configDir}/${AUTOUPDATE_ON}`);
}

export function setAutoUpdateEnabled(configDir, on) {
  const off = `${configDir}/${AUTOUPDATE_OFF}`;
  const optIn = `${configDir}/${AUTOUPDATE_ON}`;
  const legacy = `${configDir}/${LEGACY_ON}`;
  try { mkdirSync(configDir, { recursive: true }); } catch (e) {}
  if (on) {
    try { unlinkSync(off); } catch (e) {}
    try { writeFileSync(optIn, '1'); } catch (e) {}
  } else {
    try { writeFileSync(off, '1'); } catch (e) {}
    try { unlinkSync(optIn); } catch (e) {}
    try { unlinkSync(legacy); } catch (e) {}
  }
}

export const UPDATE_FAILED_MARK = 'Auto-update failed';
export const STALE_UPDATE_MS = 60 * 60_000;

export function updateSessionName(cliPath) {
  return 'auto-update-' + String(cliPath || 'termtether').split('/').pop();
}

export function updateSocketName(cliPath) {
  return 'tt-' + updateSessionName(cliPath);
}

export function lastLines(text, n = 12) {
  return String(text || '').split('\n').map((l) => l.replace(/\s+$/, '')).filter(Boolean).slice(-n);
}

export function classifyUpdatePane({ text, createdSec, nowMs }) {
  if (String(text || '').includes(UPDATE_FAILED_MARK)) return 'failed';
  const created = Number(createdSec) * 1000;
  if (Number.isFinite(created) && created > 0 && nowMs - created > STALE_UPDATE_MS) return 'stuck';
  return 'running';
}

function inspectOn(tmux, session, now, cb) {
  tmux(['list-sessions', '-F', '#{session_name}\t#{session_created}'], (err, out) => {
    if (err) return cb({ up: false, state: 'gone', tail: [] });
    const row = String(out || '').split('\n').map((l) => l.split('\t')).find(([name]) => name === session);
    if (!row) return cb({ up: true, state: 'gone', tail: [] });
    tmux(['capture-pane', '-p', '-J', '-S', '-200', '-t', `=${session}:`], (e2, text) => {
      const shown = e2 ? '' : text;
      cb({ up: true, state: classifyUpdatePane({ text: shown, createdSec: row[1], nowMs: now() }), tail: lastLines(shown) });
    });
  });
}
export function checkUpdateSession({ tmux, tmuxPrivate = null, session, now = Date.now }, cb) {
  inspectOn(tmux, session, now, (m) => {
    const mainServer = m.up ? 'up' : 'down';
    if (m.state !== 'gone') return cb({ state: m.state, tail: m.tail, mainServer, where: 'main' });
    if (!tmuxPrivate) return cb({ state: 'gone', tail: [], mainServer, where: null });
    inspectOn(tmuxPrivate, session, now, (p) => cb(p.state === 'gone'
      ? { state: 'gone', tail: [], mainServer, where: null }
      : { state: p.state, tail: p.tail, mainServer, where: 'private' }));
  });
}

function describe(session, res) {
  const why = res.state === 'failed' ? 'FAILED' : `has been running for over ${STALE_UPDATE_MS / 60_000} min`;
  const tail = res.tail.length ? `; its last output:\n${res.tail.map((l) => `    | ${l}`).join('\n')}` : '';
  return `[termtether] auto-update: the previous attempt ${why} (tmux session ${session})${tail}`;
}

export function reportUpdateSession({ tmux, tmuxPrivate = null, session, log = console, now, afterAttempt = false }, cb = () => {}) {
  checkUpdateSession({ tmux, tmuxPrivate, session, now }, (res) => {
    const say = (m) => { try { log.error(m); } catch (e) {} };
    if (res.state === 'failed' || res.state === 'stuck') say(describe(session, res));
    else if (res.state === 'gone' && afterAttempt) {
      say(`[termtether] auto-update did NOT land: tmux session ${session} is gone and this service was never restarted — the update left no output; it will be retried at the next check`);
    }
    cb(res);
  });
}

export function startUpdateSession({ tmux, tmuxPrivate = null, session, cwd, command, log = console, now }, cb = () => {}) {
  const say = (m) => { try { log.error(m); } catch (e) {} };
  const launch = (previous, mainServer) => {
    let run = tmux, where = 'main';
    if (mainServer !== 'up') {
      if (!tmuxPrivate) {
        say(`[termtether] auto-update NOT started: no tmux server is running, and starting one from here would start yours and its session restore`);
        return cb({ started: false, reason: 'no-server', previous });
      }
      run = tmuxPrivate; where = 'private';
      say(`[termtether] auto-update: no tmux server is running — the update runs on its own server (tmux -L tt-${session} attach to watch) so it does not start yours and its session restore`);
    }
    run(['new-session', '-d', '-s', session, '-c', cwd, 'bash', '-lc', command], (err) => {
      if (err) {
        say(`[termtether] auto-update could NOT start: tmux new-session -s ${session} failed (${String(err.message || err).trim()}) — nothing was installed`);
        return cb({ started: false, reason: 'tmux', previous, where });
      }
      cb({ started: true, previous, where });
    });
  };
  checkUpdateSession({ tmux, tmuxPrivate, session, now }, (res) => {
    if (res.state === 'gone') return launch('gone', res.mainServer);
    if (res.state === 'running') {
      say(`[termtether] auto-update NOT started: tmux session ${session} from an earlier attempt is still running — leaving it to finish`);
      return cb({ started: false, reason: 'running', previous: 'running', where: res.where });
    }
    say(`${describe(session, res)}\n[termtether] auto-update: replacing that session and retrying`);
    const found = res.where === 'private' ? tmuxPrivate : tmux;
    found(['kill-session', '-t', `=${session}`], () => launch(res.state, res.mainServer));
  });
}

export const UPDATE_ENV_PINNED = ['RELAY_BASE_DOMAIN', 'TT_CONFIG_DIR', 'TT_RELAY_ENV', 'TT_INSTALL_ROOT'];
export const UPDATE_ENV_UNSET = ['TT_HANDLE', 'TT_CHANNEL', 'TT_TMUX_SOCKET', 'TT_BROKER_HOST', 'TERMTETHER_YES',
  'TT_ALLOW_UNSIGNED', 'TT_ALLOW_DOWNGRADE', 'TERMTETHER_SRC', 'TERMTETHER_REPO', 'TT_INSTALL_LOG', 'TT_RELEASE_MANIFEST',
  'TT_ALLOWED', 'TT_PIN_KEYS', 'TT_PIN_FROM_AUTHZ',
  'TT_ENROLL', 'TT_ENROLL_MODE', 'TT_OWNER_HINT'];
export function shellQuote(v) {
  return `'${String(v ?? '').replace(/'/g, `'\\''`)}'`;
}
function identityEnvPrefix(own) {
  const out = [];
  for (const k of UPDATE_ENV_PINNED) {
    const v = String(own[k] ?? '').trim();
    out.push(v ? `export ${k}=${shellQuote(v)}; ` : `unset ${k}; `);
  }
  out.push(`unset ${UPDATE_ENV_UNSET.join(' ')}; `);
  return out.join('');
}
export function updateEnvPrefix(own) {
  return identityEnvPrefix(own) + 'export TT_AUTO_UPDATE=1; ';
}

export function attendedUpdateEnvPrefix(own) {
  return identityEnvPrefix(own) + 'unset TT_AUTO_UPDATE TT_MIN_VERSION; ';
}

export const START_DELAY_MIN_MS = 30_000;
export const START_DELAY_MAX_MS = 90_000;
export const START_RETRY_MS = [2 * 60_000, 10 * 60_000, 30 * 60_000];
export const RETRY_SAME_VERSION_MS = 4 * 3600_000;
export const ATTEMPT_FILE = 'auto-update-attempt.json';

export function startDelayMs(rand = Math.random) {
  const r = Math.min(1, Math.max(0, Number(rand()) || 0));
  return Math.round(START_DELAY_MIN_MS + r * (START_DELAY_MAX_MS - START_DELAY_MIN_MS));
}

export function isManualChannel(channel) {
  return String(channel || '').trim().startsWith('local:');
}

export function autoUpdateGate({ enabled, channel }) {
  if (!enabled) return { ok: false, reason: 'off' };
  if (isManualChannel(channel)) return { ok: false, reason: 'manual-channel' };
  return { ok: true };
}

export function attemptPath(configDir) { return `${configDir}/${ATTEMPT_FILE}`; }

export function readAttempt(configDir, read = readFileSync) {
  try {
    const j = JSON.parse(read(attemptPath(configDir), 'utf8'));
    const at = Number(j.at);
    if (!parseVersion(j.version) || !Number.isFinite(at)) return null;
    return { version: String(j.version).trim(), from: String(j.from || ''), at };
  } catch (e) { return null; }
}

export function writeAttempt(configDir, { version, from = '', at = Date.now() }, fsx = nodeFs) {
  try {
    return writeFileAtomicWith(fsx, attemptPath(configDir), JSON.stringify({ version, from, at }), { mode: 0o600 });
  } catch (e) {
    return false;
  }
}

export function attemptHold({ attempt, candidate, installed, nowMs, retryMs = RETRY_SAME_VERSION_MS }) {
  if (!attempt || !candidate || cmpVersion(attempt.version, candidate) !== 0) return null;
  const behind = cmpVersion(installed, candidate);
  if (behind !== null && behind >= 0) return null;
  const age = nowMs - attempt.at;
  if (!(age >= 0) || age >= retryMs) return null;
  return { failedAgoMs: age, retryAtMs: attempt.at + retryMs };
}

export function fmtAgo(ms) {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
}

export const START_PREFIX = '[termtether] auto-update on start:';
export function startLine(d) {
  const p = START_PREFIX;
  switch (d.kind) {
    case 'apply': return `${p} ${d.installed} → ${d.version} applying (signed manifest verified for ${d.tier})`;
    case 'current': return `${p} up to date (${d.installed})`;
    case 'held': return `${p} skipping: last attempt at ${d.version} failed ${fmtAgo(d.failedAgoMs)} ago, retrying after ${new Date(d.retryAtMs).toISOString()}`;
    case 'off': return `${p} skipping: auto-update is off (${AUTOUPDATE_OFF} present, or not signed in and not turned on)`;
    case 'manual-channel': return `${p} skipping: TT_CHANNEL is a local: checkout (manual-only channel)`;
    case 'no-relay': return `${p} skipping: no RELAY_BASE_DOMAIN`;
    case 'relman-off': return `${p} skipping: TT_RELEASE_MANIFEST=0 holds this box still`;
    case 'no-version': return `${p} skipping: no local VERSION to compare against`;
    case 'busy': return `${p} skipping: an update started by this process is still in flight`;
    case 'running': return `${p} skipping: update session ${d.session} is still running`;
    case 'refused': return `${p} not applying: the channel's release was refused (${d.reason})`;
    case 'unreachable': return d.retryInMs
      ? `${p} channel unreachable (${d.detail}), retrying in ${fmtAgo(d.retryInMs)}`
      : `${p} channel still unreachable (${d.detail}); next regular check in 6h`;
    default: return `${p} ${d.kind}`;
  }
}

export const START_RETRY_JITTER = 0.2;
export function startRetryDelay(tries, rand = Math.random) {
  const base = START_RETRY_MS[tries] || 0;
  if (!base) return 0;
  const r = Math.min(1, Math.max(0, Number(rand()) || 0));
  return Math.round(base * (1 - START_RETRY_JITTER + 2 * START_RETRY_JITTER * r));
}

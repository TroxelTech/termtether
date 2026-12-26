import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import nodePath from 'node:path';
import { execFile } from 'node:child_process';
import { createPublicKey, verify as cryptoVerify, randomBytes } from 'node:crypto';
import webpush from 'web-push';
import { CONFIG_DIR, FIX_PATH, HOME, LISTEN, RELAY_BASE, SHARED_TERM_DIR, TMUX_SOCKET, TTYD_LEGACY_PORT, ttydUpstream, cfg, cfgSource, relayEnvPath, firstPath, RTC_ON } from './config.mjs';
import { createHdnAudLive } from './hdn-aud-live.mjs';
import { httpRequestOptions, netConnectOptions, upstreamHost, describeUpstream, makeTtydDown } from './ttyd-upstream.mjs';
import { issueGrant, withGrantArg } from './ttyd-grant.mjs';
import { makeTermNoticeHandler, readTermNotice, termNoticeView, pushTermNoticeOnce } from './term-notice.mjs';
import { json, jsonFail, JSON_HEADERS, readJsonBody, safeEqual, sameOrigin, writeFileAtomic, guardRequest, guardUpgrade } from './http-util.mjs';
import { clockRequests } from './request-clock.mjs';
import { startLocalModeFromConfig } from './local-server.mjs';
import { LOCAL_OWNER_SUB, readLocalState, readToken as readLocalToken, revokeCodes as revokeLocalCodes, revokeSessions as revokeLocalSessions } from './local-mode.mjs';
import { createLocalOffer, createLocalPeers } from './local-rtc.mjs';
import {
  checkPushSub, storedPushSubs, bindPushSub, selectPushSubs, pushSubVerdict, pushOwnerOnlyKind,
  pushSubOp, pushSubLive, removePushSub, prunePushSubs,
} from './push-sub.mjs';
import { serveApproveParked } from './approve-parked.mjs';
import { tallyPushRefused } from './push-refused.mjs';
import { pushSendOptions, pushTag } from './push-opts.mjs';
import { pushAllowed, sendMcpPush, sendQuestionPush, questionOver, restoreHeldQuestions } from './push-quiet.mjs';
import { makeAgentLimits } from './agent-limit.mjs';
import { ASSETS, INJECT, CONN_CARD_SRC, currentBundle, fetchTtydRaw, SEC_HEADERS } from './bundle.mjs';
import { PUBLIC_PATHS } from './public-paths.mjs';
import { negotiate, precompressAssets } from './encoding.mjs';
import { InjectCache, serveInjected, serveTtydClient, ttydPageTransform } from './inject-cache.mjs';
import { createFontRoute, fontPreloadCache } from './font-route.mjs';
import { serveFiles, serveZip, filesRefusedReadOnly } from './files-api.mjs';
import { startWindowsApi, serveWindowsData } from './windows-api.mjs';
import { bindNotifs, addNotif, pruneNotifsWith, notifList } from './notifs.mjs';
import { makeServeOpen } from './file-open.mjs';
import { clientTty, tmuxRun, currentWin, tmuxBin, scrubLeakedTmuxEnv, tmuxScopeStatus } from './tmux.mjs';
import { normSub, evalSub } from './authz.mjs';
import { ctrlRefusalFor } from './owner-hint.mjs';
import { sessionClaims, timeProblem, badTimeLog } from './session-claims.mjs';
import { createOwnerSync } from './gh-owner-sync.mjs';
import { createGhApi } from './gh-api.mjs';
import { ownerFile } from './gh-owner-store.mjs';
import { createLiveSessions, wsCloseFrame, ROLE_CHANGED, REVOKED_WS_CODE } from './live-revoke.mjs';
import { ownerTag, withOwnerArg, OWNER_TAG_RE, callerOwner } from './client-owner.mjs';
import { boxAlerts } from './alert-feed.mjs';
import { boxEvents } from './ctrl-events.mjs';
import { boxMetrics, setBoxMetricsAddr, netdataAddrSetting } from './netdata-feed.mjs';
import { withSocketArg } from './tmux-socket.mjs';
import {
  installManifestUrl, installVersionUrl, isDevTier,
} from './appver.mjs';
import { usage as devUsageMeter, createWsClientSniffer, DEV_USAGE_TICK_MS } from './dev-usage.mjs';
import { createDevUsageReporter, devUsageEnvForced, devUsageUrl, DEV_USAGE_REPORT_MS, DEV_USAGE_FIRST_REPORT_MS } from './dev-usage-reporter.mjs';
import { reportUpdateSession, checkUpdateSession } from './autoupdate.mjs';
import { createAutoUpdater } from './autoupdate-check.mjs';
import { evaluateDeps, summarizeDeps, VERSION_PARSERS as depVersionParsers } from './depver.mjs';
import { createPathRoutes } from './path-view.mjs';
import { paneCwdAt } from './pane-cwd.mjs';
import { fsJailRoot } from './fs-jail.mjs';
import * as bootPin from './bootstrap-pin.mjs';
import * as testIssuer from './test-issuer.mjs';
import * as pinSet from './pinset.mjs';
import * as relayenv from './relayenv.mjs';
import * as relman from './relman.mjs';
import { createSseRegistry, SSE_HEARTBEAT_MS } from './sse-registry.mjs';
import { logStr, logNum } from './log-safe.mjs';
import { relayFeedback, makeFeedbackLimiter, FEEDBACK_BODY_MAX } from './feedback-relay.mjs';
import { makeRestoreAlarmHandler } from './restore-alarm-route.mjs';
import { makeSaveNow } from './save-gap-save.mjs';
import { readRestoreProcsAsync, reapStuckRestores, makeRestoreWatchdogTick, RESTORE_STUCK_S } from './restore-watchdog.mjs';
import { sessionPolicy } from './session-policy.mjs';
import { classify as classifyRoute, methodAllowed, readOnlyAllowed } from './route-policy.mjs';
import { ownerOnlyRefused, OWNER_ONLY_BODY, setShareCapAdmit, requestRole, READ_ONLY_BODY } from './owner-guard.mjs';
import { resolveSubRole, isManagerRole, ROLE_READ_ONLY, ROLE_OWNER } from './share-role-gate.mjs';
import { withRoleArg, createReadOnlyWsFilter } from './readonly-term.mjs';
import { loadMcpToken, mcpTokenOffered, mcpRefusal, mcpPushMessage, mcpClassPushAllowed } from './mcp-token.mjs';
import { createEventBus } from './event-bus.mjs';
import { loadPrivateParts, servePartList } from './private-parts.mjs';
import { createShareSync, shareFile, SHARE_CAP_NOTIFICATIONS } from './share-store.mjs';
import { foldSubject } from './ident-fold.mjs';
import { createShareReporter } from './share-report.mjs';
import { createShareRoutes } from './share-routes.mjs';
import { createCollabService } from './collab-setup.mjs';
import { createCollabRoutes } from './collab-routes.mjs';
import { createRoleRoute } from './role-route.mjs';
import { repairLiveNotifyHooks, ensureLiveHyperlinks } from './tmux-conf.mjs';
import { createStatusRoute } from './status-route.mjs';
import { createAuditRoute } from './mcp-audit-route.mjs';
import { createBoxMcpRoute } from './box-mcp-route.mjs';
import { startBoxMcpBoot } from './box-mcp-boot.mjs';
import { createCollabTranscriptRoute } from './collab-transcript-route.mjs';
import { sweep as collabSweep, retainDays as collabRetainDays } from './collab-retain.mjs';
import { collabStateDir, collabStateBases } from './collab-store.mjs';
import { peersPath as collabPeersPath } from './collab-peers.mjs';
import { productFromBase, proxySocketPaths, ensureProxySocketDir } from './shared-modules.mjs';
import { startControlSocket } from './control-socket.mjs';
import { settingsRows, syncTmuxSettings, syncLockedRcSettings, writeSetting, startMacBootRestore } from './settings-api.mjs';
import { readBoxPrefs, writeBoxPrefs } from './prefs-route.mjs';
import { createSnippetStore } from './snippet-store.mjs';
import { createBackupRoute } from './backup-route.mjs';
import { runServerUpdateBackground, bindAutoUpdate, autoUpdateOn, TT_CLI, UPDATE_SESSION, UPDATE_TMUX } from './updates.mjs';
import { summarizeWindow, readAutoSums, writeAutoSums } from './ai-tools.mjs';
import { saveRtcStatsSoon, boxAgentVersion, serveRtcStat, serveRtcStats, serveRtcDiag, serveRtcDiagGet, currentRtcStats, rtcDiagRing, telemetryDisabled } from './rtc-stats.mjs';
import { startSignalClient } from './signal-client.mjs';
import { startCollabEngine, collabEngine, collabChannelRouteDeps } from './collab.mjs';
import { collabSwitchOn, migrateCollabSwitch } from './collab-switch.mjs';
import { startOwnerSync, installEarlyPeopleHook, syncItemOn, boxWords } from './sync-wire.mjs';
import { FWD_RULES_NS } from './sync-forwards.mjs';
import { createCollabChannelRoutes, collabSelf } from './collab-channel-route.mjs';
import { createChatReadRoute, chatReadDeps } from './chat-read-route.mjs';
import {
  TT_HANDLE, TT_CRED, AUTHZ_URL,
  refreshAuthz, noteAuthzStaleness, authzSnapshot, passGate, authorizeSub, setRevokeAllHook, setLocalSignOutHook,
  dynAuthzNow, bindSessionAuth,
  getAcceptedPinset, setAcceptedPinset, getAcceptedFwdPinset, setAcceptedFwdPinset,
} from './session-auth.mjs';
import { dispatchRoutes, bindRoutes } from './routes.mjs';
import { verifyAccessToken as verifyOidcToken, parseBindJwk } from './oidc.mjs';
import { createJwksCache } from './oidc-jwks.mjs';
import { createFwdStore } from './fwd-store.mjs';
import { createFwdRoutes } from './fwd-routes.mjs';
import { createFwdJars, revokedJar } from './fwd-jar.mjs';
import { shimIntegrity } from './fwd-shim.mjs';
import { fwdBaseFor } from './fwd-base.mjs';
import { createCodeBook } from './fwd-codes.mjs';
import { boxPortDeny } from './fwd-deny.mjs';
import { probeFwdPin } from './fwd-pin-probe.mjs';
import { createFwdHints } from './fwd-tls.mjs';
import { boxIdentity, boxIdentityPath, signSyncRecord } from './identity.mjs';
import { pinCheckAnswer } from './pin-check.mjs';
import { createPinAlarm } from './pin-alarm.mjs';


const ttydDown = makeTtydDown();


try {
  if (!process.env.VAPID_PUBLIC && CONFIG_DIR) {
    const wp = readFileSync(`${CONFIG_DIR}/webpush.env`, 'utf8');
    for (const line of wp.split('\n')) {
      const m = /^(VAPID_PUBLIC|VAPID_PRIVATE|VAPID_SUBJECT|PUSH_TOKEN)=(.*)$/.exec(line);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
  }
} catch (e) { /* empty */ }
const VAPID_PUBLIC = process.env.VAPID_PUBLIC || '';
// SAFETY: A per-process secret that in-box loopback callers inherit from the environment, so they can authenticate; the gate itself denies outright on an empty token.
if (!process.env.PUSH_TOKEN) process.env.PUSH_TOKEN = randomBytes(24).toString('hex');
const PUSH_TOKEN = process.env.PUSH_TOKEN || '';
const MCP_TOKEN = loadMcpToken(CONFIG_DIR, { log: (m) => console.warn('[termtether/mcp] ' + m) });
const PUSH_ENABLED = !!(VAPID_PUBLIC && process.env.VAPID_PRIVATE);
if (PUSH_ENABLED) {
  try { webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@termtether.io', VAPID_PUBLIC, process.env.VAPID_PRIVATE); } catch (e) { console.log('vapid setup failed', e.message); }
}
const SUBS_FILE = `${CONFIG_DIR}/push-subs.json`;
function readSubs() { try { return storedPushSubs(JSON.parse(readFileSync(SUBS_FILE, 'utf8'))); } catch (e) { return []; } }
function callerSubject(req) { return (req && typeof req._ttSubject === 'string') ? req._ttSubject : ''; }
function subscribeAt(req) { const iat = Number(req && req._ttIat); return (Number.isFinite(iat) && iat > 0) ? Math.min(iat, Date.now() / 1000) : 0; }
function loopbackSubject(h) { if (typeof h !== 'string' || !h || h.length > 1600) return ''; try { return decodeURIComponent(h); } catch (e) { return ''; } }
// SAFETY: Push subscriptions hold per-device keys a local reader could use to spoof notifications, so the file is forced to 0600 even if it already existed looser.
function writeSubs(subs) { try { mkdirSync(nodePath.dirname(SUBS_FILE), { recursive: true }); writeFileAtomic(SUBS_FILE, JSON.stringify(subs), { mode: 0o600 }); chmodSync(SUBS_FILE, 0o600); } catch (e) {} }


const _sigCfg = String(cfg('TT_SIGNAL_HOST', '')).trim();
const SIGNAL_HOST = /^(off|none|0|false|no)$/i.test(_sigCfg) ? ''
  : (_sigCfg || (RELAY_BASE ? `signal.${RELAY_BASE}` : '')).replace(/^(wss?|https?):\/\//, '').replace(/\/+$/, '');
const BOOTSTRAP_PIN = bootPin.pinDecision(RELAY_BASE, cfg('TT_BOOTSTRAP_PIN', ''), cfg('TT_CHANNEL', ''));
const BOOTSTRAP_PIN_ON = BOOTSTRAP_PIN.on;
const PIN_OPTOUT_IGNORED = BOOTSTRAP_PIN_ON && bootPin.pinOptOutIgnored(RELAY_BASE, cfg('TT_BOOTSTRAP_PIN', ''));

let SESSION_JWKS_PIN = String(cfg('TT_SESSION_JWKS', '')).trim();
let capKeys = new Map();
let capKeysAt = 0;
function keysFromJwks(j) {
  const m = new Map();
  for (const k of (j.keys || [])) { try { m.set(k.kid, createPublicKey({ key: k, format: 'jwk' })); } catch (e) {} }
  return m;
}

const PINSET_ON = pinSet.pinsetEnabled(cfg('TT_PINSET', ''));
const PINSET_FILE = `${CONFIG_DIR}/pinset.json`;
const PINSET_MAXSEQ_FILE = pinSet.maxSeqPath(PINSET_FILE);
let pinsetMaxSeq = 0;
try { pinsetMaxSeq = pinSet.parseMaxSeq(readFileSync(PINSET_MAXSEQ_FILE, 'utf8')); } catch { /* empty */ }
// SAFETY: Without the release public key no pin set is accepted at all; a restriction that cannot be verified is not consumed.
const SOURCE_SIGNING_PUB = (() => {
  for (const u of [new URL('./source-signing.pub', import.meta.url), new URL('../../install/source-signing.pub', import.meta.url)]) {
    try { const t = readFileSync(fileURLToPath(u), 'utf8'); if (/BEGIN PUBLIC KEY/.test(t)) return t; } catch { /* empty */ }
  }
  return '';
})();
// SAFETY: The floor pin ships inside the signed agent and is per tier; no entry for this tier means no pin and the box fails closed.
const AGENT_PIN = bootPin.parsePin((() => { try { return readFileSync(fileURLToPath(new URL('./bootstrap-pin.json', import.meta.url)), 'utf8'); } catch { return ''; } })(), RELAY_BASE);
for (const l of bootPin.pinStartLines(BOOTSTRAP_PIN, RELAY_BASE, cfg('TT_BOOTSTRAP_PIN', ''), !!AGENT_PIN)) console.error('[termtether/pin] ' + l);
let _pinOkUntil = 0;

function applySessionJwksFromPinset(pinset) {
  if (typeof pinSet.planSessionPinApply !== 'function') return;
  const plan = pinSet.planSessionPinApply({
    pinset,
    currentJwks: SESSION_JWKS_PIN,
    pinKeysEnv: cfg('TT_PIN_KEYS', ''),
  });
  if (plan.action === 'skip' || plan.action === 'unchanged') return;
  let m;
  try {
    m = keysFromJwks(JSON.parse(plan.jwks));
    if (!m.size) throw new Error('no usable ES256 keys in pin');
  } catch (e) {
    console.error(`[termtether/pinset] sessionJwks present but unusable (${e.message}) — leaving prior session pin state`);
    return;
  }
  const relayPath = `${CONFIG_DIR}/relay.env`;
  try {
    relayenv.update(relayPath, (cur) => relayenv.set(cur, 'TT_SESSION_JWKS', plan.jwks));
  } catch (e) {
    console.error(`[termtether/pinset] sessionJwks accepted but could not write relay.env (${e.message}) — in-memory pin still applied; fix on next update`);
  }
  SESSION_JWKS_PIN = plan.jwks;
  capKeys = m;
  capKeysAt = Date.now();
  console.log(`[termtether/cap] session keys pinned from signed pin set seq=${pinset.seq} (${m.size} key(s); ${plan.reason})`);
}

function adoptPinset({ raw, sig, persist, fromStore }) {
  const plan = pinSet.planPinsetAccept({
    raw, sig, pub: SOURCE_SIGNING_PUB, tier: RELAY_BASE,
    maxSeq: pinsetMaxSeq,
    now: Date.now(),
    fromStore: fromStore === true,
  });
  if (!plan.ok) return plan;
  if (plan.action === 'keep' && getAcceptedPinset() && getAcceptedPinset().seq === plan.pinset.seq) {
    return { ok: false, reason: 'stale-seq', pinset: null, detail: '', nextMaxSeq: plan.nextMaxSeq, dropStored: false, action: 'reject' };
  }
  setAcceptedPinset(plan.pinset);
  pinsetMaxSeq = plan.nextMaxSeq;
  _pinOkUntil = 0;
  if (plan.persistSeq) {
    try { writeFileAtomic(PINSET_MAXSEQ_FILE, pinSet.formatMaxSeq(plan.nextMaxSeq), { mode: 0o600 }); }
    catch (e) { console.error(`[termtether/pinset] accepted seq ${plan.nextMaxSeq} but could not persist the ratchet to ${PINSET_MAXSEQ_FILE} (${e.message})`); }
  }
  if (persist && (plan.persistDoc || plan.action === 'keep')) {
    try { writeFileAtomic(PINSET_FILE, JSON.stringify({ doc: String(raw), sig: String(sig) }), { mode: 0o600 }); }
    catch (e) { console.error(`[termtether/pinset] accepted seq ${plan.pinset.seq} but could not persist it to ${PINSET_FILE} (${e.message}) — it will be re-fetched on the next authz poll`); }
  }
  try { applySessionJwksFromPinset(plan.pinset); } catch (e) {
    console.error(`[termtether/pinset] session pin apply failed (${e.message})`);
  }
  return plan;
}

// SAFETY: Re-verify the stored set at boot: files in the config dir are writable by anything running as this user, and only the signature makes them trustworthy. A rejection never deletes the seq ratchet.
if (PINSET_ON && BOOTSTRAP_PIN_ON) {
  if (!SOURCE_SIGNING_PUB) {
    console.error('[termtether/pinset] !!! no source-signing.pub beside the proxy — this box can verify NO pin set and will enforce only the pin its agent carries. Re-run `termtether update` to reinstall it.');
  } else {
    let stored = null;
    try { stored = JSON.parse(readFileSync(PINSET_FILE, 'utf8')); } catch { /* empty */ }
    if (stored && stored.doc != null && stored.sig != null) {
      const res = adoptPinset({ raw: stored.doc, sig: stored.sig, persist: false, fromStore: true });
      if (!res.ok) {
        console.error(pinSet.describeRejection(res, RELAY_BASE) + ` Stored at ${PINSET_FILE}.`);
        // SAFETY: Unlink only the document the plan rejected. The ratchet file is a different path and is not removed.
        if (res.dropStored) { try { unlinkSync(PINSET_FILE); } catch { /* empty */ } }
      } else {
        const age = Date.now() - Date.parse(res.pinset.issued);
        const held = Number.isFinite(age) && age > pinSet.PINSET_MAX_AGE_MS ? '; past the freshness window, still enforced' : '';
        console.log(`[termtether/pinset] enforcing couriered pin set seq=${res.pinset.seq} (issued ${res.pinset.issued}${held}) for ${RELAY_BASE}`);
      }
    }
  }
}

let _pinAlarm = null;
function pinAlarm() {
  if (!_pinAlarm) {
    _pinAlarm = createPinAlarm({
      dir: CONFIG_DIR, handle: TT_HANDLE || '', cli: 'termtether', note: PIN_OPTOUT_IGNORED ? bootPin.pinOptOutIgnoredLine(RELAY_BASE) : '',
      send: (m) => { if (PUSH_ENABLED) broadcastPush({ ...m, [PIN_ALARM_PUSH]: true }, (x) => console.log(`[termtether/pin-alarm] push: ${JSON.stringify(x)}`)); },
      log: (m) => console.error('[termtether/pin-alarm] ' + m),
    });
  }
  return _pinAlarm;
}
const PIN_ALARM_PUSH = Symbol('pin-alarm');
function notePinAlarm(kind, mismatches) { try { pinAlarm().observe(kind, mismatches); } catch (e) { console.error('[termtether/pin-alarm] ' + e.message); } }
function notePinPass(kind) { try { pinAlarm().pass(kind); } catch (e) { /* empty */ } }
function pinLiveBad() { if (!BOOTSTRAP_PIN_ON) return false; try { return pinAlarm().active('bootstrap'); } catch (e) { return false; } }
function pushTitle(m) { return (!m[PIN_ALARM_PUSH] && pinLiveBad()) ? 'termtether' : (m.title || 'termtether'); }
function pushBody(m) { return (!m[PIN_ALARM_PUSH] && pinLiveBad()) ? 'Open termtether to see it.' : (m.body || ''); }

const effectiveBootPin = () => pinSet.selectPin({ agentPin: AGENT_PIN, pinset: PINSET_ON ? getAcceptedPinset() : null, tier: RELAY_BASE });

function servePinCheck(req, res, url) {
  const { pin, source, seq } = effectiveBootPin();
  const body = pinCheckAnswer({ params: url.searchParams, enforced: BOOTSTRAP_PIN_ON, pin, source, seq });
  res.writeHead(200, { ...JSON_HEADERS, ...SEC_HEADERS, 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function assertBootstrapPin() {
  if (!BOOTSTRAP_PIN_ON) return;
  if (Date.now() < _pinOkUntil) return;
  const { pin, source, seq } = effectiveBootPin();
  if (!pin) throw new Error('bootstrap-pin missing for ' + RELAY_BASE);
  const origin = 'https://sh.' + RELAY_BASE;
  // SAFETY: The box fetches and hashes the live bootstrap itself rather than trusting infra or the client; any mismatch refuses the peer.
  const r = await bootPin.checkLive(pin, origin);
  if (!r.ok) {
    console.error(`[termtether/bootstrap-pin] mismatch (enforcing the ${source} pin${source === 'pinset' ? ` seq=${seq}` : ''})`, JSON.stringify(r.mismatches));
    notePinAlarm('bootstrap', r.mismatches);
    throw new Error('bootstrap-pin mismatch');
  }
  notePinPass('bootstrap');
  _pinOkUntil = Date.now() + 5000;
}


const CAP_JWKS_URL = (process.env.TT_CAP_JWKS_URL || (RELAY_BASE ? `https://auth.${RELAY_BASE}/.well-known/jwks.json` : '')).trim();
const b64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
async function refreshCapKeys() {
  // SAFETY: With session keys pinned the live JWKS is never fetched, so a compromised control plane cannot publish its own key and mint sessions.
  if (SESSION_JWKS_PIN) return true;
  if (!CAP_JWKS_URL) return;
  try {
    const r = await fetch(CAP_JWKS_URL, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const m = keysFromJwks(j);
    if (!m.size) throw new Error('empty JWKS');
    capKeys = m; capKeysAt = Date.now();
    return true;
  } catch (e) { console.log('[termtether/cap] JWKS refresh failed:', e.message); return false; }
}
// SAFETY: A malformed session-key pin leaves no keys (every session fails) rather than falling back to live keys, which would reopen the forged-session path the pin closes.
if (SESSION_JWKS_PIN) {
  try {
    capKeys = keysFromJwks(JSON.parse(SESSION_JWKS_PIN));
    if (!capKeys.size) throw new Error('no usable ES256 keys in pin');
    capKeysAt = Date.now();
    console.log(`[termtether/cap] session/cap keys PINNED (${capKeys.size} key(s)); live JWKS fetch disabled — rotate via signed pin set or re-run installer.`);
  } catch (e) {
    console.error('[termtether/cap] !!! TT_SESSION_JWKS is set but unusable (' + e.message + ') — FAILING CLOSED (no live-key fallback); sessions will be denied until fixed.');
  }
}
if (CAP_JWKS_URL && !SESSION_JWKS_PIN) {
  const JWKS_OK_MS = 3600_000, JWKS_RETRY_MS = 30_000;
  (function reloadCapKeys() { refreshCapKeys().then((ok) => setTimeout(reloadCapKeys, ok ? JWKS_OK_MS : JWKS_RETRY_MS).unref()); })();
  console.log(`[termtether/cap] session JWKS from ${CAP_JWKS_URL}`);
}

const TLS_DIRS = [process.env.TT_TLS_DIR, `${CONFIG_DIR}/tls`, `${HOME}/.config/termtether/tls`].filter(Boolean).map((d) => d.trim());
const TT_OWNER = normSub(cfg('TT_OWNER', ''));
const ALLOWED_SUBS = new Set(String(cfg('TT_ALLOWED_SUBS', '')).split(',').map(normSub).filter(Boolean));
let shareReporter = null;
const kickShareReport = () => { if (shareReporter) shareReporter.kick(); };
const ghOwner = createOwnerSync({
  file: ownerFile(CONFIG_DIR),
  api: createGhApi({ base: RELAY_BASE }),
  onChange: () => { recheckLive(); kickShareReport(); },
});
const shares = createShareSync({ file: shareFile(CONFIG_DIR), onChange: () => { recheckLive(); kickShareReport(); } });
const shareRoleOf = (folded) => shares.roleOf(folded);
function roleForSub(sub) { return resolveSubRole({ sub, owners: ownerSubs(), roleOf: shareRoleOf, allowedSubs: ALLOWED_SUBS }); }
function callerRole(req) { return requestRole(req, { owners: ownerSubs(), roleOf: shareRoleOf, allowedSubs: ALLOWED_SUBS }); }
setShareCapAdmit((req, path) => {
  if (path !== '/__termtether/subscribe') return false;
  const who = foldSubject(req && req._ttSubject);
  return !!who && shares.hasCap(who, SHARE_CAP_NOTIFICATIONS) === true;
});
function shareListFailed() {
  try { return shares.failed() === true; } catch { return true; }
}
function ownerIdentitySubs() {
  const subs = new Set();
  if (TT_OWNER) subs.add(TT_OWNER);
  for (const s of ghOwner.ownerEmailSubs()) subs.add(s);
  return subs;
}
let localServing = false;
function ownerSubs() {
  const subs = ownerIdentitySubs();
  if (!subs.size) for (const s of ALLOWED_SUBS) subs.add(s);
  if (localServing) subs.add(LOCAL_OWNER_SUB);
  return subs;
}
const tenantTls = (() => {
  for (const d of TLS_DIRS) { try { return { dir: d, cert: readFileSync(`${d}/fullchain.pem`), key: readFileSync(`${d}/privkey.pem`) }; } catch { /* empty */ } }
  return null;
})();


const OWNER_REPORT_URL = (process.env.TT_OWNER_REPORT_URL || (RELAY_BASE ? `https://auth.${RELAY_BASE}/__owner-verified` : '')).trim();
let _ownerReported = false;
function reportOwnerVerified(ownerSub) {
  if (_ownerReported || !OWNER_REPORT_URL || !TT_HANDLE || !TT_CRED) return;
  if (!/^email:/.test(ownerSub) || ownerSub !== TT_OWNER) return;
  _ownerReported = true;
  fetch(OWNER_REPORT_URL, { method: 'POST', headers: { 'x-tt-cred': TT_CRED, 'content-type': 'application/json' }, body: JSON.stringify({ handle: TT_HANDLE, owner: ownerSub }), signal: AbortSignal.timeout(5000) })
    .then((r) => console.log(`[termtether/oidc] reported verified owner email to registry: HTTP ${r.status}`))
    .catch((e) => { _ownerReported = false; });
}
const noteBadTime = badTimeLog();
function verifySessionToken(tok) {
  if (typeof tok !== 'string') return null;
  const p = tok.split('.'); if (p.length !== 3) return null;
  let hdr, payload;
  try { hdr = JSON.parse(b64url(p[0]).toString('utf8')); payload = JSON.parse(b64url(p[1]).toString('utf8')); } catch { return null; }
  if (hdr.alg !== 'ES256') return null;
  const key = capKeys.get(hdr.kid);
  if (!key) { if (Date.now() - capKeysAt > 60000) refreshCapKeys(); return null; }
  try { if (!cryptoVerify('sha256', Buffer.from(p[0] + '.' + p[1]), { key, dsaEncoding: 'ieee-p1363' }, b64url(p[2]))) return null; } catch { return null; }
  noteBadTime(timeProblem(payload));
  return sessionClaims(payload);
}

const TT_OIDC_ISSUER_PINNED = String(cfg('TT_OIDC_ISSUER', '')).trim().replace(/\/$/, '');
const TT_OIDC_ISSUER = testIssuer.mayPinIssuer(TT_OIDC_ISSUER_PINNED, RELAY_BASE) ? TT_OIDC_ISSUER_PINNED : '';
if (TT_OIDC_ISSUER_PINNED && !TT_OIDC_ISSUER) console.error(`[termtether/oidc] REFUSING the pinned issuer: it is a test-tier issuer and this box's base, ${RELAY_BASE}, is not on a tier that may hold one. OIDC sign-in is off until the pin is fixed (run this box's login again on its own base).`);
const TT_OIDC_AUD = new Set(String(cfg('TT_OIDC_AUD', '')).split(',').map((s) => s.trim()).filter(Boolean));
const TT_OIDC_JWKS_URL = (() => {
  const explicit = String(cfg('TT_OIDC_JWKS_URL', '')).trim();
  if (explicit) return explicit;
  if (!TT_OIDC_ISSUER) return '';
  try { return new URL(TT_OIDC_ISSUER).hostname.toLowerCase().endsWith('cloudflareaccess.com')
    ? `${TT_OIDC_ISSUER}/cdn-cgi/access/certs` : `${TT_OIDC_ISSUER}/.well-known/jwks.json`; } catch { return ''; }
})();
const OIDC_ID_CLAIM = String(cfg('TT_OIDC_IDENTITY_CLAIM', 'email')).trim() || 'email';
const OIDC_ON = !!(TT_OIDC_ISSUER && TT_OIDC_AUD.size && TT_OIDC_JWKS_URL);
const TT_OIDC_BIND_RAW = String(cfg('TT_OIDC_BIND_JWK', '')).trim();
const TT_OIDC_BIND_KEY = parseBindJwk(TT_OIDC_BIND_RAW);
const TT_OIDC_BIND_ON = !!TT_OIDC_BIND_RAW;
const hdnAudLive = createHdnAudLive({
  initial: String(cfg('TT_HDN_AUD', '')).trim(),
  base: RELAY_BASE,
  source: cfgSource('TT_HDN_AUD').source,
  persist: (v) => {
    const relayPath = relayEnvPath() || `${CONFIG_DIR}/relay.env`;
    relayenv.update(relayPath, (cur) => relayenv.set(cur, 'TT_HDN_AUD', v));
  },
});
const oidcJwks = createJwksCache({ url: OIDC_ON ? TT_OIDC_JWKS_URL : '', parse: keysFromJwks });
function verifyAccessToken(tok) {
  if (!OIDC_ON || typeof tok !== 'string') return null;
  return verifyOidcToken(tok, {
    issuer: TT_OIDC_ISSUER,
    auds: TT_OIDC_AUD,
    keys: oidcJwks.keys(),
    bindRequired: TT_OIDC_BIND_ON,
    bindKey: TT_OIDC_BIND_KEY,
    handle: TT_HANDLE,
    hdnAud: hdnAudLive.get(),
    now: Math.floor(Date.now() / 1000),
    idClaim: OIDC_ID_CLAIM,
    onUnknownKid: () => { oidcJwks.onUnknownKid(); },
    onBadTime: noteBadTime,
  });
}
if (OIDC_ON) {
  const OK_MS = 3600_000, RETRY_MS = 30_000;
  (function reload() { oidcJwks.refresh().then((ok) => setTimeout(reload, ok ? OK_MS : RETRY_MS).unref()); })();
  console.log(`[termtether/oidc] OIDC identity verification ENABLED — issuer=${TT_OIDC_ISSUER}, aud=${[...TT_OIDC_AUD].join(',')}, jwks=${TT_OIDC_JWKS_URL}, hdn-bind=${TT_OIDC_BIND_ON ? 'on' : 'off'}`);
}

function verifySession(req) {
  // SAFETY: Exactly one tt_session cookie is required, so a planted duplicate scoped to another path or host cannot shadow the real one.
  const all = [...(req.headers['cookie'] || '').matchAll(/(?:^|;\s*)tt_session=([^;]+)/g)];
  if (all.length !== 1) return null;
  return verifySessionToken(all[0][1]);
}
function ctrlRefusal(s) {
  if (!s) return null;
  return ctrlRefusalFor(s, {
    authz: authzSnapshot(), owner: TT_OWNER, ownerEmailSubs: ghOwner.ownerEmailSubs(), cliPath: TT_CLI,
  });
}
const FWD_BASE = (OIDC_ON && TT_HANDLE && RTC_ON) ? fwdBaseFor(RELAY_BASE, cfg('TT_FWD_BASE', '')) : '';
const fwdDeny = () => boxPortDeny({ listen: LISTEN, upPort: TTYD_LEGACY_PORT, home: HOME });
const fwdStore = createFwdStore({ file: `${CONFIG_DIR}/forwards.json`, deny: fwdDeny });
const fwdCodes = createCodeBook();
const fwdHints = createFwdHints();
const fwdJars = createFwdJars();
const FWD_PIN_ON = !/^(0|off|false|no)$/i.test(String(cfg('TT_FWD_PIN', '')).trim());
const FWD_PIN_AGENT = FWD_BASE ? bootPin.parsePin((() => { try { return readFileSync(fileURLToPath(new URL('./fwd-pin.json', import.meta.url)), 'utf8'); } catch { return ''; } })(), FWD_BASE) : null;
const FWD_PINSET_ON = pinSet.pinsetEnabled(cfg('TT_FWD_PINSET', ''));
const FWD_PINSET_FILE = `${CONFIG_DIR}/fwd-pinset.json`;
const FWD_PINSET_MAXSEQ_FILE = pinSet.maxSeqPath(FWD_PINSET_FILE);
let fwdPinsetMaxSeq = 0;
try { fwdPinsetMaxSeq = pinSet.parseMaxSeq(readFileSync(FWD_PINSET_MAXSEQ_FILE, 'utf8')); } catch { /* empty */ }
function fwdPin() {
  return pinSet.selectPin({ agentPin: FWD_PIN_AGENT, pinset: FWD_PINSET_ON ? getAcceptedFwdPinset() : null, tier: FWD_BASE }).pin;
}
const fwdShimSri = () => shimIntegrity(fwdPin());
const FWD_PIN_TTL_MS = 60000;
const _fwdPinOk = new Map();
function adoptFwdPinset({ raw, sig, persist, fromStore }) {
  const plan = pinSet.planPinsetAccept({
    raw, sig, pub: SOURCE_SIGNING_PUB, tier: FWD_BASE, kind: pinSet.KIND_FWD,
    maxSeq: fwdPinsetMaxSeq,
    now: Date.now(),
    fromStore: fromStore === true,
  });
  if (!plan.ok) return plan;
  if (plan.action === 'keep' && getAcceptedFwdPinset() && getAcceptedFwdPinset().seq === plan.pinset.seq) {
    return { ok: false, reason: 'stale-seq', pinset: null, detail: '', nextMaxSeq: plan.nextMaxSeq, dropStored: false, action: 'reject' };
  }
  setAcceptedFwdPinset(plan.pinset);
  fwdPinsetMaxSeq = plan.nextMaxSeq;
  _fwdPinOk.clear();
  if (plan.persistSeq) {
    try { writeFileAtomic(FWD_PINSET_MAXSEQ_FILE, pinSet.formatMaxSeq(plan.nextMaxSeq), { mode: 0o600 }); }
    catch (e) { console.error(`[termtether/fwd-pinset] accepted seq ${plan.nextMaxSeq} but could not persist the ratchet to ${FWD_PINSET_MAXSEQ_FILE} (${e.message})`); }
  }
  if (persist && (plan.persistDoc || plan.action === 'keep')) {
    try { writeFileAtomic(FWD_PINSET_FILE, JSON.stringify({ doc: String(raw), sig: String(sig) }), { mode: 0o600 }); }
    catch (e) { console.error(`[termtether/fwd-pinset] accepted seq ${plan.pinset.seq} but could not persist it to ${FWD_PINSET_FILE} (${e.message}) — it will be re-fetched on the next authz poll`); }
  }
  return plan;
}
// SAFETY: Re-verify the stored fwd set at boot, as for the bootstrap set: the signature, not the file, is what makes it trustworthy. A rejection never deletes the seq ratchet.
if (FWD_BASE && FWD_PIN_ON && FWD_PINSET_ON) {
  if (!SOURCE_SIGNING_PUB) {
    console.error('[termtether/fwd-pinset] no source-signing.pub beside the proxy — forwards are pinned by this agent\'s fwd-pin.json only. Re-run `termtether update` to reinstall it.');
  } else {
    let stored = null;
    try { stored = JSON.parse(readFileSync(FWD_PINSET_FILE, 'utf8')); } catch { /* empty */ }
    if (stored && stored.doc != null && stored.sig != null) {
      const res = adoptFwdPinset({ raw: stored.doc, sig: stored.sig, persist: false, fromStore: true });
      if (!res.ok) {
        console.error(pinSet.describeRejection(res, FWD_BASE, 'fwd-pinset') + ` Stored at ${FWD_PINSET_FILE}.`);
        if (res.dropStored) { try { unlinkSync(FWD_PINSET_FILE); } catch { /* empty */ } }
      } else {
        const age = Date.now() - Date.parse(res.pinset.issued);
        const held = Number.isFinite(age) && age > pinSet.PINSET_MAX_AGE_MS ? '; past the freshness window, still enforced' : '';
        console.log(`[termtether/fwd-pinset] enforcing couriered fwd pin set seq=${res.pinset.seq} (issued ${res.pinset.issued}${held}) for ${FWD_BASE}`);
      }
    }
  }
} else if (FWD_BASE && !FWD_PINSET_ON) {
  console.log('[termtether/fwd-pinset] loader disabled (TT_FWD_PINSET=0) — enforcing the fwd-pin.json this agent carries');
}
async function assertFwdPin(label, path) {
  if (!FWD_PIN_ON) return { shim: true };
  const pin = fwdPin();
  if (!pin) throw new Error('fwd-pin missing for ' + FWD_BASE);
  const hit = _fwdPinOk.get(label);
  if (hit && hit.until > Date.now()) return { shim: hit.shim };
  const judgedBy = getAcceptedFwdPinset();
  const r = await probeFwdPin(pin, `https://${label}.${FWD_BASE}`, path || '/');
  if (!r.ok) { console.error(`[termtether/fwd-pin] mismatch (enforcing the ${judgedBy && FWD_PINSET_ON ? `couriered fwd pin set seq=${judgedBy.seq}` : 'agent fwd-pin.json'}) — refusing forwards`, JSON.stringify(r.mismatches)); notePinAlarm('fwd', r.mismatches); throw new Error('fwd-pin mismatch'); }
  notePinPass('fwd');
  if (r.shim === false) console.log('[termtether/fwd-pin] /__ttfwd/ws.js not served yet — this forward runs without the WebSocket shim');
  if (_fwdPinOk.size > 256) _fwdPinOk.clear();
  // SAFETY: A pass is cached only if the pin did not change during the probe, so a verdict judged against an old pin is never reused.
  if (getAcceptedFwdPinset() === judgedBy) _fwdPinOk.set(label, { until: Date.now() + FWD_PIN_TTL_MS, shim: r.shim !== false });
  return { shim: r.shim !== false };
}
async function authorizeForward(args = {}) {
  const held = { sid: '' };
  return authorizeForwardOnce(args, held).finally(() => { if (held.sid) fwdCodes.settle(held.sid); });
}
async function authorizeForwardOnce({ token, code, peerFp, via } = {}, held) {
  if (!FWD_BASE) return null;
  let t;
  if (code != null) {
    // SAFETY: A code is consumed on first sight, so a link cannot be redeemed twice.
    const c = fwdCodes.redeem(code);
    if (c && c.sid) held.sid = c.sid;
    const e = c && fwdStore.byLabel(c.label);
    if (!c) { console.warn('[termtether/fwd] code REJECTED (unknown, used, or expired)'); return { why: 'code' }; }
    if (!e || e.port !== c.port) { console.warn('[termtether/fwd] code REJECTED: its port was removed or moved to a new origin'); return { why: 'gone' }; }
    t = { label: e.label, port: e.port, owner: c.owner, iat: c.iat, share: c.share === true, sid: c.sid };
    // SAFETY: A share link works only while its share is still listed: a revoked share's unopened link opens nothing.
    if (t.share && !(t.sid && fwdStore.shareActive(t.label, t.sid))) { console.warn('[termtether/fwd] code REJECTED: its shared link was revoked'); return { why: 'code' }; }
  } else {
    // SAFETY: A token must come from the peer it was issued to (its DTLS fingerprint), so a leaked token is useless on another connection.
    const v = fwdStore.verify(token, { fp: peerFp });
    if (!v.ok) { console.warn(`[termtether/fwd] token REJECTED (${v.why === 'gone' ? 'its label was rotated or removed' : 'bad, expired, or not this peer\'s'})`); return { why: v.why }; }
    t = v;
  }
  // SAFETY: A forward credential is valid only on its own origin, so a token for one forwarded app cannot open another.
  if (via && via.via === 'fwd' && via.label !== t.label) { console.warn('[termtether/fwd] REJECTED: presented on another forwarded origin than its own'); return { why: 'token' }; }
  const az = authzSnapshot();
  let sub = null;
  for (const s of az.subs) if (ownerTag(s) === t.owner) { sub = s; break; }
  // SAFETY: The forward's owner must still be an allowed sub that passes every deny check, so revoking or suspending a user also stops their forwards.
  if (!sub || !authorizeSub(sub, t.iat)) { console.warn(`[termtether/fwd] REJECTED for port ${t.port}: its caller is no longer allowed`); return { why: 'token' }; }
  const handedOut = !!t.sid && (code == null || t.share);
  // SAFETY: A read-only caller never opens a forwarded port with its own credential.
  if (!handedOut && roleForSub(sub) === ROLE_READ_ONLY) { console.warn(`[termtether/fwd] REJECTED for port ${t.port}: its caller has view-only access`); return { why: 'token' }; }
  const entry = fwdStore.byLabel(t.label);
  if (!entry) return { why: 'gone' };
  // SAFETY: The live bootstrap at this label must match the pin before anything is forwarded.
  const pinned = await assertFwdPin(t.label, entry.path);
  let issued;
  if (code != null) {
    issued = fwdStore.mint({ label: t.label, owner: t.owner, fp: peerFp, ...(t.share ? { sid: t.sid } : {}) });
    if (!issued) { console.warn('[termtether/fwd] could not issue a token (no usable DTLS fingerprint in the offer)'); return { why: 'code' }; }
  }
  console.log(`[termtether/fwd] forward OK port=${t.port}${entry.host !== '127.0.0.1' ? ` host=${entry.host}` : ''} sub=${sub}${issued ? (t.share ? ` (share link redeemed, label=${t.label.slice(0, 6)}… share=${t.sid})` : ' (code redeemed)') : (t.sid ? ` (share=${t.sid})` : '')}`);
  if (t.sid && !issued) fwdStore.touchShare(t.label, t.sid, t.owner);
  const sid = t.sid, iat = t.iat;
  // SAFETY: A forwarded request on the caller's own credential is served only while that caller is not read-only.
  const writable = () => roleForSub(sub) !== ROLE_READ_ONLY;
  const current = sid
    ? () => (fwdStore.shareActive(t.label, sid, { redeemed: true }) && authorizeSub(sub, iat) && (handedOut || writable()) ? fwdStore.byLabel(t.label) : null)
    : () => (writable() ? fwdStore.byLabel(t.label) : null);
  return { sub, owner: t.owner, iat: t.iat, port: t.port, host: entry.host, addr: entry.addr, scheme: entry.scheme, pin: entry.pin, current, label: t.label, ...(handedOut ? { share: true } : {}), ...(issued ? { token: issued } : {}), ...(pinned && pinned.shim === false ? { shim: false } : {}) };
}
const serveShare = createShareRoutes({ file: shareFile(CONFIG_DIR), sync: shares, owners: ownerSubs, allowedNow: () => authzSnapshot().subs, readJsonBody, callerRole, linksBy: (sub) => fwdStore.sharesBy(ownerTag(sub), { live: fwdCodes.shareLive }) });
const serveCollabSetup = createCollabRoutes({ service: createCollabService({
  identityFile: boxIdentityPath(),
  ownerFile: ownerFile(CONFIG_DIR),
  collabOn: () => collabSwitchOn({ configDir: CONFIG_DIR }),
}) });
const serveRole = createRoleRoute({
  ownerSubs,
  notificationsFor: (req) => {
    const who = foldSubject(req && req._ttSubject);
    return !!who && shares.hasCap(who, SHARE_CAP_NOTIFICATIONS) === true;
  },
  telemetryOff: telemetryDisabled,
  shareRoleFor: (req) => {
    const who = foldSubject(req && req._ttSubject);
    return who ? shares.roleOf(who) : undefined;
  },
  callerRole: (req) => callerRole(req),
});
const serveForwards = createFwdRoutes({
  store: fwdStore, codes: fwdCodes, base: FWD_BASE, handle: TT_HANDLE, readJsonBody, checkPin: assertFwdPin, hints: fwdHints, jars: fwdJars,
  isOwner: (req) => isManagerRole(callerRole(req)),
  isBoxOwner: (req) => callerRole(req) === ROLE_OWNER,
  wordsOf: boxWords,
  syncOn: () => syncItemOn(FWD_RULES_NS, { configDir: CONFIG_DIR }),
  fingerprint: () => { const id = boxIdentity(); return id ? id.fp : ''; },
});
const serveBackup = createBackupRoute({
  snippets: createSnippetStore({ file: `${CONFIG_DIR}/snippets.json` }),
  fwd: fwdStore, fwdEnabled: () => !!FWD_BASE && !!TT_HANDLE && fwdStore.ok(), deny: fwdDeny,
  settingsRows, writeSetting, readPrefs: readBoxPrefs, writePrefs: writeBoxPrefs, readJsonBody,
  isBoxOwner: (req) => callerRole(req) === ROLE_OWNER,
});


const liveSessions = createLiveSessions({
  log: (kind, why) => console.warn(`[termtether/authz] closed a live ${kind} connection — now denied: ${why}`),
  roleOf: (sub) => roleForSub(sub),
});
const turnRevoke = { fn: null };
function recheckLive() {
  const az = authzSnapshot();
  const dropped = fwdJars.dropRevoked((owner, iat) => revokedJar(az, owner, iat, { tag: ownerTag, evaluate: evalSub }));
  if (dropped) console.warn(`[termtether/fwd] dropped ${dropped} forwarded-app cookie jar(s) — their caller is now denied`);
  if (turnRevoke.fn) {
    turnRevoke.fn((sub, iat) => evalSub(az, sub, iat) !== 'ok')
      .then((r) => { if (r.revoked || r.failed) console.warn(`[termtether/rtc] revoked ${r.revoked} TURN credential(s) of now-denied callers` + (r.failed ? ` (${r.failed} failed, retried next sweep)` : '')); })
      .catch((e) => console.error('[termtether/rtc] TURN revoke sweep failed: ' + e.message));
  }
  return liveSessions.recheck(az);
}

bindSessionAuth({
  ghOwner, shares, ownerIdentitySubs, TT_OWNER, ALLOWED_SUBS,
  PINSET_ON, BOOTSTRAP_PIN_ON, adoptPinset,
  FWD_BASE, FWD_PIN_ON, FWD_PINSET_ON, adoptFwdPinset,
  OIDC_ON, verifyAccessToken, verifySession, recheckLive,
  onAuthzOidc: (oidc) => { if (OIDC_ON) hdnAudLive.offer(oidc); },
});
if (TT_HANDLE && TT_CRED && AUTHZ_URL) {
  refreshAuthz().then(() => {
    noteAuthzStaleness();
    recheckLive();
    const az = authzSnapshot();
    console.log(`[termtether/authz] box-local: owner=${TT_OWNER || '(unpinned)'} + ${ghOwner.ownerEmailSubs().size} GitHub-verified email(s), allow=${az.subs.size}`
      + `${az.subs.size === 0 ? ' — EMPTY ALLOWLIST: box DENIES all connections until `termtether update`/`login` pins the owner' : ''}`
      + `; infra-deny active=${dynAuthzNow().ok ? dynAuthzNow().active : 'n/a'} superseded=${dynAuthzNow().ok ? dynAuthzNow().superseded : 'n/a'} revokeSubs=${az.revokeSubs.size}`);
  });
  setInterval(() => { refreshAuthz().then(() => { noteAuthzStaleness(); recheckLive(); }); }, 60_000).unref();
}
if (BOOTSTRAP_PIN_ON) {
  setTimeout(() => { assertBootstrapPin().catch(() => {}); }, 60_000).unref();
  setInterval(() => { _pinOkUntil = 0; assertBootstrapPin().catch(() => {}); }, 10 * 60_000).unref();
}
ghOwner.start();
shares.start();
const SHARE_REPORT_URL = (process.env.TT_SHARE_REPORT_URL || (RELAY_BASE ? `https://auth.${RELAY_BASE}/__shares` : '')).trim();
shareReporter = createShareReporter({
  url: SHARE_REPORT_URL, handle: TT_HANDLE, cred: TT_CRED,
  snapshot: () => {
    const az = authzSnapshot();
    const githubId = ghOwner.githubId();
    return { owners: ownerIdentitySubs(), allow: az.subs, revoked: az.revokeSubs, roleOf: roleForSub, ...(githubId > 0 ? { githubId } : {}) };
  },
});
if (shareReporter) shareReporter.start();
if (tenantTls) {
  console.log(`[termtether/passthrough] tenant TLS termination ENABLED (cert: ${tenantTls.dir}, owner: ${TT_OWNER || '(unpinned)'})`);
  if (!CAP_JWKS_URL && !SESSION_JWKS_PIN) console.error('[termtether/passthrough] !!! TT_CAP_JWKS_URL is unset and no TT_SESSION_JWKS pin — sessions cannot be verified; passthrough will DENY ALL requests.');
}
if ((!TT_HANDLE || !TT_CRED) && !ALLOWED_SUBS.size) {
  console.error('[termtether/authz] !!! no registry cred (TT_HANDLE/TT_CONNECTOR_CRED) AND empty TT_ALLOWED_SUBS — will DENY ALL sessions/offers (fail-closed).');
}

const dir = fileURLToPath(new URL('.', import.meta.url));

bindNotifs({ sseBroadcast, serveWindowsData });
startWindowsApi();
function paneCwdFor(req, body, cb) {
  const tty = clientTty(String((body && body.cid) || ''), callerOwner(req));
  if (!tty) return cb('');
  paneCwdAt(tty, Number(body && body.x) || 0, Number(body && body.y) || 0, cb);
}
const pathRoutes = createPathRoutes({
  jailRoot: fsJailRoot(process.env, HOME), home: HOME, paneCwd: paneCwdFor, serveZip, secHeaders: SEC_HEADERS,
});

function serveVapidKey(req, res) { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); res.end(VAPID_PUBLIC); }

const AGENT_VERSION_FILE = process.env.TT_AGENT_VERSION_FILE
  || [`${dir}VERSION`, `${HOME}/.local/share/termtether/connector/VERSION`, '/opt/termtether/connector/VERSION'].find((p) => existsSync(p))
  || `${HOME}/.local/share/termtether/connector/VERSION`;
function serveServerVersion(req, res) {
  let installed = null; try { installed = readFileSync(AGENT_VERSION_FILE, 'utf8').trim() || null; } catch (e) {}
  const send = (latest) => { try { res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify({ installed, latest })); } catch (e) {} };
  const verUrl = installVersionUrl(cfg('TT_INSTALL_VERSION_URL'), RELAY_BASE);
  if (!verUrl) return send(null);
  fetch(verUrl, { signal: AbortSignal.timeout(4000) })
    .then((r) => (r.ok ? r.text() : null)).then((t) => send(t ? t.trim() || null : null)).catch(() => send(null));
}
const RELEASE_FLOOR_FILE = `${CONFIG_DIR}/release-floor.json`;
const RELMAN_ON = relman.releaseManifestEnabled(cfg('TT_RELEASE_MANIFEST', ''));
const installedAgentVersion = () => { try { return readFileSync(AGENT_VERSION_FILE, 'utf8').trim(); } catch (e) { return ''; } };
const storedFloor = () => { try { return String(JSON.parse(readFileSync(RELEASE_FLOOR_FILE, 'utf8')).version || ''); } catch (e) { return ''; } };
const currentFloor = () => relman.releaseFloor({ stored: storedFloor(), installed: installedAgentVersion() });
function recordFloor(v) {
  const next = relman.releaseFloor({ stored: storedFloor(), installed: v });
  if (!next || next === storedFloor()) return;
  try { writeFileSync(RELEASE_FLOOR_FILE, JSON.stringify({ version: next, at: new Date().toISOString() }), { mode: 0o600 }); }
  catch (e) { console.error(`[termtether/release] could not persist the update floor to ${RELEASE_FLOOR_FILE} (${e.message}) — the installed VERSION still bounds it`); }
}
if (RELMAN_ON) recordFloor(installedAgentVersion());

const autoUpdater = createAutoUpdater({
  enabled: autoUpdateOn,
  channel: () => cfg('TT_CHANNEL', ''),
  relayBase: RELAY_BASE,
  relmanOn: RELMAN_ON,
  installed: installedAgentVersion,
  manifestUrl: RELAY_BASE ? installManifestUrl(cfg('TT_INSTALL_MANIFEST_URL'), RELAY_BASE) : '',
  floor: currentFloor,
  configDir: CONFIG_DIR,
  fetch: (...a) => fetch(...a),
  peek: ({ raw, sig, minVersion }) => relman.peekRelease({ raw, sig, pub: SOURCE_SIGNING_PUB, tier: RELAY_BASE, minVersion }),
  describeRejection: (res) => relman.describeRejection(res, RELAY_BASE),
  session: UPDATE_SESSION,
  checkSession: (cb) => checkUpdateSession({ tmux: tmuxRun, tmuxPrivate: UPDATE_TMUX, session: UPDATE_SESSION }, cb),
  startUpdate: runServerUpdateBackground,
  reportSession: () => reportUpdateSession({ tmux: tmuxRun, tmuxPrivate: UPDATE_TMUX, session: UPDATE_SESSION, afterAttempt: true }),
});
const autoUpdateCheck = (trigger) => autoUpdater.check(trigger);
bindAutoUpdate(autoUpdateCheck);
if (RELAY_BASE) autoUpdater.schedule();
scrubLeakedTmuxEnv();
const repairNotifyHooks = () => repairLiveNotifyHooks(tmuxRun, (n) => {
  if (n) console.error(`[termtether/tmux] replaced ${n} unquoted notify hook(s) on the running tmux server`);
});
const repairHyperlinks = () => ensureLiveHyperlinks(tmuxRun, (added) => {
  if (added) console.error('[termtether/tmux] enabled OSC 8 hyperlinks on the running tmux server');
});
const repairLiveTmux = () => { repairNotifyHooks(); repairHyperlinks(); };
repairLiveTmux();
setInterval(repairLiveTmux, 10 * 60_000).unref();
makeAgentLimits().start();

const TTYD = process.env.TT_TTYD
  || firstPath([`${HOME}/.local/bin/ttyd`, '/usr/bin/ttyd', '/opt/homebrew/bin/ttyd', '/usr/local/bin/ttyd'])
  || 'ttyd';
const DEP_BINS = [
  { id: 'tmux', get bin() { return tmuxBin(); }, args: ['-V'] },
  { id: 'ttyd', bin: TTYD, args: ['--version'] },
];
const DEP_TTL_MS = 10 * 60_000;
let _depCache = { at: 0, rows: null };
function readDepVersions(cb) {
  if (_depCache.rows && Date.now() - _depCache.at < DEP_TTL_MS) return cb(_depCache.rows);
  let left = DEP_BINS.length;
  const readings = [];
  for (const d of DEP_BINS) {
    execFile(d.bin, d.args, { timeout: 3000, maxBuffer: 1 << 18 }, (err, stdout, stderr) => {
      const out = err && err.code === 'ENOENT' ? '' : `${stdout || ''}\n${stderr || ''}`;
      const parse = depVersionParsers[d.id];
      readings.push({ id: d.id, running: parse ? parse(out) : null, path: d.bin });
      if (--left === 0) {
        const rows = evaluateDeps(readings.sort((a, b) => a.id.localeCompare(b.id)), { isMac: process.platform === 'darwin' });
        _depCache = { at: Date.now(), rows };
        cb(rows);
      }
    });
  }
}
function serveDepVersions(req, res) {
  readDepVersions((rows) => {
    try {
      res.writeHead(200, { ...JSON_HEADERS });
      res.end(JSON.stringify({ deps: rows, summary: summarizeDeps(rows), tmuxScope: tmuxScopeStatus() }));
    } catch (e) {}
  });
}
function serveSubscribe(req, res) {
  if (req.method !== 'POST' || !PUSH_ENABLED) { res.writeHead(PUSH_ENABLED ? 405 : 503, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
  readJsonBody(req, res, (sub) => {
    const op = pushSubOp(sub);
    if (op) {
      const who = callerSubject(req);
      if (!who) { res.writeHead(403, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
      if (op.op === 'status') {
        res.writeHead(200, { ...JSON_HEADERS });
        return res.end(JSON.stringify({ ok: true, on: pushSubLive(readSubs(), op.endpoint, who, authzSnapshot()) }));
      }
      const r = removePushSub(readSubs(), op.endpoint, who);
      if (r.removed) writeSubs(r.subs);
      res.writeHead(200, { ...JSON_HEADERS });
      return res.end(JSON.stringify({ ok: true, removed: r.removed }));
    }
    const c = checkPushSub(sub);
    if (!c.sub) {
      console.warn('[termtether/push] subscription refused: ' + c.why);
      if (c.host) { tallyPushRefused(currentRtcStats(), c.host); saveRtcStatsSoon(); }
      res.writeHead(400, { ...JSON_HEADERS }); return res.end('{"ok":false}');
    }
    sub = bindPushSub(c.sub, { who: callerSubject(req), at: subscribeAt(req) });
    if (!sub) { res.writeHead(403, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
    const subs = readSubs().filter((s) => s.endpoint !== sub.endpoint); subs.push(sub); writeSubs(subs);
    res.writeHead(200, { ...JSON_HEADERS }); res.end('{"ok":true}');
  });
}
setRevokeAllHook(() => {
  const subs = readSubs();
  const keep = prunePushSubs(subs, authzSnapshot());
  if (keep.length !== subs.length) { writeSubs(keep); console.log('[termtether/push] sign-out-all removed ' + (subs.length - keep.length) + ' subscription(s)'); }
});
const serveApprove = serveApproveParked;
function broadcastPush(m, cb = () => {}, away = false) {
  m = m || {};
  pushAllowed(!!m.urgent, (allow, reason) => {
    if (!allow) return cb({ sent: 0, suppressed: reason || 'present' });
    const wire = (owner) => JSON.stringify({ title: pushTitle(m), body: pushBody(m), win: owner ? (m.win || '') : '', tag: pushTag(m, TT_HANDLE), handle: TT_HANDLE || '' });
    const opts = pushSendOptions(!!m.urgent);
    const subs = readSubs();
    const owners = ownerSubs();
    const pick = selectPushSubs(subs, authzSnapshot(), {
      owners: ownerSubs(), ownerOnly: pushOwnerOnlyKind(m), notify: (who) => shares.hasCap(who, SHARE_CAP_NOTIFICATIONS),
    });
    Promise.all(pick.send.map((s) => {
      const payload = wire(owners.has(foldSubject(s.who)));
      return webpush.sendNotification(s, payload, opts)
        .then(() => null)
        .catch((err) => (err && (err.statusCode === 404 || err.statusCode === 410)) ? s.endpoint : null);
    }))
      .then((gone) => {
        const dead = new Set(gone.filter(Boolean));
        if (dead.size || pick.prune.length) {
          const az = authzSnapshot();
          writeSubs(readSubs().filter((s) => !dead.has(s.endpoint) && pushSubVerdict(s, az) !== 'prune'));
        }
        cb({ sent: pick.send.length - dead.size, removed: dead.size + pick.prune.length, ...(pick.skipped ? { skipped: pick.skipped } : {}) });
      });
  }, away);
}
function servePush(req, res) {
  if (req.method !== 'POST') { res.writeHead(405, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
  const mcp = req._ttMcp === true;
  if (!PUSH_ENABLED || !(mcp || (PUSH_TOKEN && safeEqual(req.headers['x-termtether-token'] || '', PUSH_TOKEN)))) { res.writeHead(403, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
  readJsonBody(req, res, (m) => {
    const reply = (r) => { res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify({ ok: true, ...r })); };
    if (!mcp) return m && m.question ? sendQuestionPush(m, broadcastPush, reply) : broadcastPush(m, reply);
    const built = mcpPushMessage(m, TT_HANDLE);
    if (!built.body) { res.writeHead(400, { ...JSON_HEADERS }); return res.end(JSON.stringify({ ok: false, error: 'empty' })); }
    if (!mcpClassPushAllowed()) { res.writeHead(429, { ...JSON_HEADERS }); return res.end(JSON.stringify({ ok: false, error: 'rate' })); }
    sendMcpPush(built, broadcastPush, reply);
  });
}

function serveQuestionOver(req, res) {
  if (req.method !== 'POST') { res.writeHead(405, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
  if (!PUSH_TOKEN || !safeEqual(req.headers['x-termtether-token'] || '', PUSH_TOKEN)) { res.writeHead(403, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
  readJsonBody(req, res, (m) => {
    const ok = questionOver(m);
    res.writeHead(ok ? 200 : 400, { ...JSON_HEADERS }); res.end(JSON.stringify({ ok }));
  });
}




const AUTOMODE_FILE = CONFIG_DIR + '/automode';
function autoModeOn() { try { return readFileSync(AUTOMODE_FILE, 'utf8').trim() === '1'; } catch (e) { return false; } }

const sseClients = createSseRegistry({
  onClose: (_sink, reason) => console.warn('[termtether/sse] closed stream reason=' + logStr(reason, 16) + ' live=' + logNum(sseClients.size)),
});
const sseBeat = setInterval(() => { sseClients.beat(); }, SSE_HEARTBEAT_MS);
if (sseBeat.unref) sseBeat.unref();
const eventBus = createEventBus({
  sseClients, serveWindowsData, pruneNotifsWith, notifList, autoModeOn, readAutoSums, liveSessions, ownerSubs,
  alerts: boxAlerts, events: boxEvents, metrics: boxMetrics, JSON_HEADERS, logStr, logNum,
});
function sseBroadcast(obj) { eventBus.sseBroadcast(obj); }
function serveEvents(req, res) { return eventBus.serveEvents(req, res); }
function serveMetrics(req, res) { return eventBus.serveMetrics(req, res); }
loadPrivateParts({ relayBase: RELAY_BASE, configDir: CONFIG_DIR, publish: sseBroadcast })
  .catch((e) => console.warn('[termtether/parts] ' + logStr(e && e.message, 200)));
setBoxMetricsAddr(() => netdataAddrSetting({ configDir: CONFIG_DIR }));
function serveOpenFiles(req, res) {
  if (req.method !== 'POST') { res.writeHead(405, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
  readJsonBody(req, res, (m) => {
    m = m || {};
    const p = String(m.path || '');
    const pane = String(m.pane || '');
    const ok = () => { res.writeHead(200, { ...JSON_HEADERS }); res.end('{"ok":true}'); };
    if (!/^\/[^\0]{0,4096}$/.test(p)) { res.writeHead(400, { ...JSON_HEADERS }); return res.end('{"ok":false,"error":"bad path"}'); }
    const emit = (session) => { sseBroadcast({ type: 'openfiles', path: p, session: session || '' }); ok(); };
    if (pane && /^%?[A-Za-z0-9:._-]{1,80}$/.test(pane)) return tmuxRun(['display-message', '-p', '-t', pane, '#{session_name}'], (e, out) => emit(e ? '' : (out || '').trim()));
    emit('');
  });
}
function serveWinEvent(req, res) {
  if (req.method !== 'POST') { res.writeHead(405, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
  if (!PUSH_TOKEN || !safeEqual(req.headers['x-termtether-token'] || '', PUSH_TOKEN)) { res.writeHead(403, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
  readJsonBody(req, res, (m) => {
    m = m || {};
    const win = String(m.win || ''); const kind = String(m.kind || 'update');
    if (!/^[A-Za-z0-9 ._-]{1,60}:\d{1,4}$/.test(win)) { res.writeHead(400, { ...JSON_HEADERS }); return res.end('{"ok":false}'); }
    const ev = { type: 'event', win, winName: String(m.winName || win), kind, msg: String(m.msg || ''), ts: Date.now() };
    if (kind === 'permission' || kind === 'waiting') {
      addNotif({ win, winName: ev.winName, kind, msg: ev.msg, ts: ev.ts });
    } else if (kind === 'stop') {
      tmuxRun(['display-message', '-p', '-t', win, '#{window_active}'], (e, act) => {
        if (e || String(act).trim() !== '1') addNotif({ win, winName: ev.winName, kind, msg: ev.msg, ts: ev.ts });
      });
    }
    const finish = (summary) => {
      if (summary) {
        const sums = readAutoSums(); sums[win] = { winName: ev.winName, summary, kind, msg: ev.msg, ts: ev.ts }; writeAutoSums(sums);
        ev.summary = summary;
      }
      sseBroadcast(ev);
      res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify({ ok: true, summarized: !!summary }));
    };
    if (autoModeOn() && kind !== 'permission') summarizeWindow(win, (s) => finish(s));
    else finish('');
  });
}
function serveAutoMode(req, res) {
  const j = (o) => json(res, o);
  if (req.method === 'POST') {
    const on = (new URL(req.url, 'http://x').searchParams.get('on') || '') === '1';
    try { writeFileSync(AUTOMODE_FILE, on ? '1' : '0'); } catch (e) {}
    sseBroadcast({ type: 'automode', automode: on });
    return j({ ok: true, automode: on });
  }
  j({ automode: autoModeOn() });
}

const PEEK_TIMEOUT_MS = 15000;


const DEV_USAGE_ENV = devUsageEnvForced(process.env.TT_DEV_USAGE);
const DEV_USAGE_FLAG = `${CONFIG_DIR}/dev-usage-on`;
const DEV_USAGE_STORE = `${CONFIG_DIR}/dev-usage.json`;
const DEV_USAGE_FORGET = `${CONFIG_DIR}/dev-usage-forget`;
const DEV_USAGE_URL = devUsageUrl(process.env.TT_DEV_USAGE_URL, RELAY_BASE);
function devUsageAvailable() { return isDevTier(RELAY_BASE) && !!TT_HANDLE && !!TT_CRED && !!DEV_USAGE_URL; }
const devUsageMkdir = () => mkdirSync(CONFIG_DIR, { recursive: true });
const devUsageRm = (p) => { if (existsSync(p)) unlinkSync(p); };
const devUsage = createDevUsageReporter({
  available: devUsageAvailable, envForced: DEV_USAGE_ENV, meter: devUsageMeter,
  url: DEV_USAGE_URL, handle: TT_HANDLE, cred: TT_CRED, version: boxAgentVersion,
  fetch: (u, init) => fetch(u, init),
  log: (m) => console.log('[termtether/dev-usage] ' + m),
  files: {
    flagExists: () => existsSync(DEV_USAGE_FLAG),
    writeFlag: () => { devUsageMkdir(); writeFileSync(DEV_USAGE_FLAG, String(Date.now())); },
    removeFlag: () => devUsageRm(DEV_USAGE_FLAG),
    forgetExists: () => existsSync(DEV_USAGE_FORGET),
    storeExists: () => existsSync(DEV_USAGE_STORE),
    writeForget: () => { devUsageMkdir(); writeFileSync(DEV_USAGE_FORGET, String(Date.now())); },
    removeForget: () => devUsageRm(DEV_USAGE_FORGET),
    writeStore: (o) => { devUsageMkdir(); writeFileAtomic(DEV_USAGE_STORE, JSON.stringify(o)); },
    removeStore: () => devUsageRm(DEV_USAGE_STORE),
  },
});
function devUsageEnabled() { return devUsage.enabled(); }
if (devUsageAvailable()) {
  devUsage.reconcileEnvOff();
  devUsageMeter.configure({
    version: boxAgentVersion,
    load: () => (devUsageEnabled() && existsSync(DEV_USAGE_STORE) ? JSON.parse(readFileSync(DEV_USAGE_STORE, 'utf8')) : null),
  });
  setInterval(() => { if (devUsageEnabled()) devUsage.tick(); else devUsageMeter.pause(); }, DEV_USAGE_TICK_MS).unref();
  setTimeout(() => devUsage.cycle(), DEV_USAGE_FIRST_REPORT_MS).unref();
  setInterval(() => devUsage.cycle(), DEV_USAGE_REPORT_MS).unref();
  console.log('[termtether/dev-usage] dev tier: opt-in usage reporting ' + (devUsageEnabled() ? 'ON' : 'off') + (DEV_USAGE_ENV ? ' (TT_DEV_USAGE)' : ''));
}
function serveDevUsage(req, res) {
  if (req.method === 'POST') {
    return readJsonBody(req, res, (m) => {
      devUsage.setOn(!!(m && m.on === true)).then((r) => {
        if (r.ok) return json(res, r.view);
        res.writeHead(r.status, { ...JSON_HEADERS });
        res.end(JSON.stringify({ ok: false, error: r.error }));
      }).catch(() => { try { res.writeHead(500); res.end(); } catch (e) {} });
    });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, POST', 'content-type': 'text/plain' }); return res.end('method not allowed');
  }
  json(res, devUsage.view());
}

const feedbackLimiter = makeFeedbackLimiter();
function serveFeedback(req, res) {
  const j = (status, o, extra) => { try { res.writeHead(status, { ...JSON_HEADERS, ...(extra || {}) }); res.end(JSON.stringify(o)); } catch (e) {} };
  if (req.method !== 'POST') return j(405, { ok: false, error: 'POST required' });
  readJsonBody(req, res, async (m) => {
    const out = await relayFeedback({
      relayBase: RELAY_BASE, handle: TT_HANDLE, cred: TT_CRED, caller: callerOwner(req),
      message: m && m.message, page: m && m.page, userAgent: req.headers['user-agent'] || '',
      shot: m && m.shot, limiter: feedbackLimiter,
    });
    j(out.status, out.body, out.retryAfter ? { 'retry-after': out.retryAfter } : null);
  }, FEEDBACK_BODY_MAX);
}

function serveSessionPolicy(req, res) {
  try { res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify(sessionPolicy({ oidcOn: OIDC_ON, bindOn: TT_OIDC_BIND_ON }))); } catch (e) {}
}


const serveRestoreAlarm = makeRestoreAlarmHandler({
  dir: TMUX_SOCKET.resurrectDir, callerOwner, readJsonBody,
  log: (who) => console.log(`[termtether/restore-alarm] acknowledged by ${logStr(who, 16)}`),
  saveNow: makeSaveNow({ dir: TMUX_SOCKET.resurrectDir, home: HOME, run: tmuxRun }),
  logSaveGap: (who, what) => console.log(`[termtether/save-gap] ${what} by ${logStr(who, 16)}`),
});
if (process.platform === 'linux') {
  const stuckS = Number(process.env.TT_RESTORE_STUCK_S) > 0 ? Number(process.env.TT_RESTORE_STUCK_S) : RESTORE_STUCK_S;
  const tick = makeRestoreWatchdogTick({
    read: readRestoreProcsAsync,
    reap: (procs) => reapStuckRestores({ procs, maxAgeS: stuckS, kill: (pid, sig) => process.kill(pid, sig), dir: TMUX_SOCKET.resurrectDir, log: console }),
  });
  setInterval(tick, 60_000).unref();
}

const serveTermNotice = makeTermNoticeHandler({ noticeDir: CONFIG_DIR, upstream: ttydUpstream, cliName: 'termtether' });

const HANDLES_TTL_MS = 60_000;
let handlesCache = { at: 0, list: null, shared: [] };
function serveHandles(req, res) {
  const j = (status, o) => { try { res.writeHead(status, { ...JSON_HEADERS }); res.end(JSON.stringify(o)); } catch (e) {} };
  if (!callerOwner(req)) return j(403, { handles: [], error: 'login required' });
  if (!RELAY_BASE || !TT_HANDLE || !TT_CRED) return j(200, { handles: [] });
  if (handlesCache.list && (Date.now() - handlesCache.at) < HANDLES_TTL_MS) return j(200, { handles: handlesCache.list, shared: handlesCache.shared || [] });
  (async () => {
    try {
      const r = await fetch(`https://auth.${RELAY_BASE}/__handles?handle=${encodeURIComponent(TT_HANDLE)}`, {
        headers: { 'x-tt-cred': TT_CRED }, signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      const list = (Array.isArray(d && d.handles) ? d.handles : [])
        .map((h) => ({ handle: String((h && h.handle) || '').toLowerCase(), online: !!(h && h.online) }))
        .filter((h) => /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(h.handle));
      const shared = (Array.isArray(d && d.shared) ? d.shared : [])
        .map((h) => ({ handle: String((h && h.handle) || '').toLowerCase(), owner: String((h && h.owner) || '') }))
        .filter((h) => /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(h.handle) && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(h.owner))
        .slice(0, 50);
      handlesCache = { at: Date.now(), list, shared };
      return j(200, { handles: list, shared });
    } catch (e) {
      console.log('[termtether/handles] list unavailable:', e.message);
      return j(502, { handles: [] });
    }
  })();
}



let rtc = null;
if (RTC_ON) {
  try { rtc = await import('./rtc.mjs'); turnRevoke.fn = rtc.revokeTurnDenied; rtc.setRoleResolver(roleForSub); console.log('[termtether/rtc] WebRTC direct path ENABLED'); }
  catch (e) { console.error('[termtether/rtc] disabled — failed to load rtc.mjs (is node-datachannel installed?):', e.message); }
}

let socialNoted = null;
let applySocialServices = (state) => { socialNoted = state; };
try {
  const { onSocialState } = await import('./social-ops.mjs');
  onSocialState((state) => applySocialServices(state));
  const { bootSocial } = await import('./social-boot.mjs');
  const boot = await bootSocial();
  if (boot && boot.sync && boot.sync.locked) console.warn('[termtether/social] sync stays as the operator set it');
} catch (e) { console.error('[termtether/social] boot failed:', e && e.message); }

if (RTC_ON && rtc && SIGNAL_HOST && TT_HANDLE && TT_CRED) {
  await startSignalClient({
    SIGNAL_HOST, TT_HANDLE, TT_CRED, rtc,
    assertBootstrapPin, OIDC_ON, liveSessions, FWD_BASE,
    authorizeForward, fwdHints, fwdJars, fwdShimSri, fwdStore,
    verifyAccessToken, authorizeSub, reportOwnerVerified, authzSnapshot,
    ctrlRefusal, verifySessionToken,
    dynAuthz: dynAuthzNow,
    onSignalConnect: () => {
      import('./social-boot.mjs').then(async ({ openSocial }) => {
        const ops = openSocial();
        const view = await ops.status();
        if (view && view.state !== 'off') await ops.refresh();
      }).catch((e) => console.error('[termtether/social] refresh failed:', e && e.message));
    },
    onChainPush: async (msg) => {
      try {
        const [{ deliverChainPush }, { openSocial }, { fpWords }] = await Promise.all([
          import('./social-push.mjs'), import('./social-boot.mjs'), import('./fp-shared.mjs'),
        ]);
        await deliverChainPush(msg, {
          open: () => openSocial(),
          words: (fp) => fpWords(fp),
          notify: (n) => {
            if (!PUSH_ENABLED || !n || typeof n.text !== 'string') return;
            broadcastPush({ title: 'Social', body: n.text, tag: String(n.tag || 'tt-social'), ownerOnly: 'social' }, () => {});
          },
          poke: () => sseBroadcast({ type: 'social' }),
        });
      } catch (e) { console.error('[termtether/social] push failed:', e && e.message); }
    },
  });
}

const COLLAB_PRODUCT = productFromBase(RELAY_BASE);
const COLLAB_DIR = collabStateDir(process.env, COLLAB_PRODUCT);
const syncNotify = (n) => {
  if (!PUSH_ENABLED || !n || typeof n.text !== 'string') return;
  broadcastPush({ title: 'Box sync', body: n.text, tag: String(n.tag || 'tt-sync'), ownerOnly: 'collab' }, () => {});
};
migrateCollabSwitch({ configDir: CONFIG_DIR });
try {
  installEarlyPeopleHook({ configDir: CONFIG_DIR, identity: boxIdentity, signRecord: signSyncRecord, notify: syncNotify, log: console.log, fwdStore });
} catch (e) { console.error('[termtether/sync] people hook failed:', e && e.message); }
const chatNotify = (e) => sseBroadcast({ type: 'chat', ...e });
if (RTC_ON && rtc && SIGNAL_HOST && TT_HANDLE && TT_CRED) {
  const { createSocialRuntime } = await import('./social-runtime.mjs');
  const { socialOn, onChainWritten } = await import('./social-store.mjs');
  let chainHooked = false;
  const socialRuntime = createSocialRuntime({
    async start() {
      await startCollabEngine({ SIGNAL_HOST, TT_HANDLE, TT_CRED, CONFIG_DIR, RELAY_BASE, STATE_DIR: COLLAB_DIR }).catch((e) => console.error('[termtether/collab] engine failed to start:', e && e.message));
      if (!chainHooked) {
        chainHooked = true;
        onChainWritten((lines) => {
          const eng = collabEngine();
          if (eng && typeof eng.announceChain === 'function') eng.announceChain(lines);
        });
      }
      await startOwnerSync({
        SIGNAL_HOST, TT_HANDLE, TT_CRED, CONFIG_DIR, RELAY_BASE, notify: syncNotify,
        endSessions: () => { const eng = collabEngine(); if (eng) eng.recheck(); },
        fwd: { store: fwdStore, applySynced: serveForwards.applySynced },
      }).catch((e) => console.error('[termtether/sync] failed to start:', e && e.message));
      const { startChatEngine } = await import('./chat-engine-boot.mjs');
      await startChatEngine({ SIGNAL_HOST, TT_HANDLE, TT_CRED, CONFIG_DIR, notify: chatNotify, RELAY_BASE }).catch((e) => console.error('[termtether/chat] failed to start:', e && e.message));
      chatNotify({ what: 'switch' });
    },
    async stop() {
      const { stopCollabEngine } = await import('./collab.mjs');
      const { stopOwnerSync } = await import('./sync-wire.mjs');
      const { stopChatEngine } = await import('./chat-engine-boot.mjs');
      stopCollabEngine();
      stopOwnerSync();
      stopChatEngine();
      chatNotify({ what: 'switch' });
    },
  });
  applySocialServices = (state) => {
    socialNoted = state;
    socialRuntime.apply(state).catch((e) => console.error('[termtether/social] services:', e && e.message));
  };
  {
    const { onChatSwitch } = await import('./chat-switch.mjs');
    const { applyChatSwitch } = await import('./chat-engine-boot.mjs');
    onChatSwitch(() => applyChatSwitch({
      running: () => socialRuntime.running(), configDir: CONFIG_DIR, start: { SIGNAL_HOST, TT_HANDLE, TT_CRED, notify: chatNotify },
    }).then(() => chatNotify({ what: 'switch' })).catch((e) => console.error('[termtether/chat] switch:', e && e.message)));
  }
  const socialState = socialNoted || (socialOn(CONFIG_DIR) ? 'on' : 'off');
  if (socialState !== 'on') {
    console.warn('[termtether/collab] social is off: collaboration channels stay off');
    console.warn('[termtether/sync] social is off: box sync stays off');
  }
  await socialRuntime.apply(socialState);
}
const collabChannels = createCollabChannelRoutes(collabChannelRouteDeps(CONFIG_DIR, {
  engine: collabEngine,
  dir: COLLAB_DIR,
  peersFile: collabPeersPath(CONFIG_DIR),
  sendDeny: () => [CONFIG_DIR, ...collabStateBases(process.env), nodePath.dirname(dir)],
  self: () => collabSelf({ handle: TT_HANDLE, relay: RELAY_BASE, product: COLLAB_PRODUCT, configDir: CONFIG_DIR, home: HOME }),
  cliName: TT_CLI.split('/').pop() || 'termtether',
  base: RELAY_BASE,
}));
{
  const eng = collabEngine();
  if (eng) {
    eng.events.on('notice', (n) => {
      if (!PUSH_ENABLED || !n || typeof n.text !== 'string') return;
      broadcastPush({ title: 'Collaboration', body: n.text, tag: 'tt-collab-notice', ownerOnly: 'collab' }, (x) => console.log(`[termtether/collab] notice push: ${JSON.stringify(x)}`));
    });
  }
}

const runCollabSweep = () => {
  try {
    const r = collabSweep({ dir: COLLAB_DIR, days: collabRetainDays() });
    if (!r.ok) console.error(`[termtether/collab] retention sweep skipped: ${r.reason}`);
    else if (r.channels || r.records) console.log(`[termtether/collab] retention: removed ${r.channels} channel(s), ${r.records} record(s)`);
  } catch (e) { console.error('[termtether/collab] retention sweep failed:', e && e.message); }
};
setTimeout(runCollabSweep, 60_000).unref();
setInterval(runCollabSweep, 3600_000).unref();

process.on('unhandledRejection', (e, pr) => {
  console.error('[termtether/proxy] unhandled rejection (kept running):', e && e.stack || e, pr);
});
process.on('uncaughtException', (e, origin) => {
  console.error('[termtether/proxy] FATAL uncaught exception (' + origin + '), exiting for a clean restart:', e && e.stack || e);
  process.exit(1);
});

const serveOpen = makeServeOpen({ tmuxRun, clientTty, currentWin, owner: callerOwner });
precompressAssets(ASSETS).catch((e) => console.error('[termtether/proxy] precompress:', e && e.message || e));
const pageCache = fontPreloadCache({ inject: INJECT, href: () => serveNerdFont.nerdFontHref(), makeCache: (inject) => new InjectCache(ttydPageTransform(inject, (m) => console.warn('[termtether/proxy] ' + m))) });
const refillPageCache = () => fetchTtydRaw().then((raw) => { pageCache.lookup(raw); });
const server = http.createServer(guardRequest((req, res) => {
  let path = req.url.split('?')[0];
  if (path === '/__termtether/health') { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('ok'); }
  const publicPath = PUBLIC_PATHS.has(path);
  // SAFETY: Every TLS-terminated request except the public health probe and PUBLIC_PATHS passes passGate; the box never relies on the relay to authorize.
  if (req.socket._ttTls) {
    if (!publicPath) {
      const g = passGate(req);
      if (!g.ok) {
        if (g.redirect) { res.writeHead(302, { location: g.redirect, 'cache-control': 'no-store', ...SEC_HEADERS }); return res.end(); }
        res.writeHead(g.status || 403, { 'content-type': 'text/plain', ...SEC_HEADERS }); return res.end('forbidden');
      }
      req._ttOwner = ownerTag(g.sub);
      req._ttSubject = g.sub || '';
      req._ttIat = Number(g.iat) || 0;
    }
  // SAFETY: A request offering the box MCP token is judged only by that token and the MCP allowlist (mcp-token.mjs), never by PUSH_TOKEN, and is never the owner.
  } else if (!publicPath && mcpTokenOffered(req.headers)) {
    const refusal = mcpRefusal(req, MCP_TOKEN);
    if (refusal) { res.writeHead(403, { ...JSON_HEADERS, ...SEC_HEADERS }); return res.end(refusal); }
    req._ttMcp = true;
  // SAFETY: Plaintext connections are loopback tools; anything but the public path needs the in-box token (constant-time compare), so nothing reaches the terminal on the relay's word.
  } else if (!publicPath && !(PUSH_TOKEN && safeEqual(req.headers['x-termtether-token'] || '', PUSH_TOKEN))) {
    res.writeHead(403, { 'content-type': 'text/plain', ...SEC_HEADERS });
    return res.end('This box serves its terminal only over its own end-to-end-encrypted connection (passthrough); the relay never sees plaintext. If you own this box, run `termtether cert` to enable it.');
  }
  if (!req.socket._ttTls && !req._ttMcp && OWNER_TAG_RE.test(req.headers['x-termtether-sub'] || '')) req._ttOwner = req.headers['x-termtether-sub'];
  req._ttTransport = (!req.socket._ttTls && !req._ttMcp && String(req.headers['x-tt-transport'] || '') === 'direct') ? 'direct' : 'turn';
  if (!req.socket._ttTls && req._ttOwner) {
    const subj = loopbackSubject(req.headers['x-termtether-subject']);
    if (subj && ownerTag(subj) === req._ttOwner) {
      req._ttSubject = subj;
      const iat = Number(req.headers['x-termtether-iat']);
      req._ttIat = (Number.isFinite(iat) && iat > 0) ? iat : 0;
    }
  }
  if (path.startsWith('/__termtether/') && !methodAllowed(path, req.method)) {
    res.writeHead(405, { ...JSON_HEADERS, allow: 'POST', ...SEC_HEADERS });
    return res.end('{"ok":false,"error":"method"}');
  }
  if (req.method === 'POST' && path.startsWith('/__termtether/') && !sameOrigin(req)) {
    res.writeHead(403, { ...JSON_HEADERS }); return res.end('{"ok":false,"error":"cross-site blocked"}');
  }
  if (path.startsWith('/__termtether/') && !classifyRoute(path)) {
    res.writeHead(404, { ...JSON_HEADERS, ...SEC_HEADERS });
    return res.end('{"ok":false,"error":"no such endpoint"}');
  }
  req._ttRole = publicPath ? null : callerRole(req);
  if (req._ttRole === ROLE_READ_ONLY && path.startsWith('/__termtether/') && !readOnlyAllowed(path, req.method)) {
    res.writeHead(403, { ...JSON_HEADERS, ...SEC_HEADERS });
    return res.end(READ_ONLY_BODY);
  }
  if (ownerOnlyRefused(req, path, ownerSubs(), req._ttRole)) {
    res.writeHead(403, { ...JSON_HEADERS, ...SEC_HEADERS });
    const subscribeUnsure = path === '/__termtether/subscribe'
      && (!(req && req._ttSubject) || shareListFailed());
    return res.end(subscribeUnsure ? '{"ok":false}' : OWNER_ONLY_BODY);
  }
  if (dispatchRoutes(req, res, path) !== false) return;
  if (path === '/__termtether/parts') return servePartList(req, res);
  if (rtc && path === '/__termtether/rtc/ice') { return rtc.clientIceConfig(req._ttOwner, { sub: req._ttSubject, iat: req._ttIat }).then((cfg) => { res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify(cfg)); }).catch((e) => jsonFail(res, 500, 'ice-failed', { tag: 'rtc', err: e })); }
  if (rtc && path === '/__termtether/rtc/offer' && req.method === 'POST') {
    return readJsonBody(req, res, async (m) => {
      try {
        const opts = { nonce: m && m.nonce, live: liveSessions };
        if (OIDC_ON) {
          opts.authorize = (tok) => {
            const s = verifyAccessToken(tok);
            return (s && authorizeSub(s.sub, s.iat)) ? { sub: s.sub, iat: s.iat } : ctrlRefusal(s);
          };
        } else {
          const _sc = /(?:^|;\s*)tt_session=([^;]+)/.exec(req.headers.cookie || '');
          opts.session = _sc ? _sc[1] : undefined;
          const sess = opts.session ? verifySessionToken(opts.session) : null;
          if (sess && sess.sub) { opts.sub = sess.sub; opts.iat = sess.iat; }
        }
        await assertBootstrapPin();
        const ans = await rtc.handleOffer(String((m && m.sdp) || ''), (m && m.candidates) || [], opts);
        res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify(ans));
      } catch (e) {
        try {
          const rtcDiag = rtcDiagRing();
          rtcDiag.push({ at: new Date().toISOString(), phase: 'failed', reason: 'offer-failed', sel: '' });
          while (rtcDiag.length > 20) rtcDiag.shift();
        } catch (er) {}
        jsonFail(res, 500, 'offer-failed', { tag: 'rtc', err: e });
      }
    });
  }
  if (path === '/__termtether/rtc/stat' && req.method === 'POST') return serveRtcStat(req, res);
  if (path === '/__termtether/rtc/stats') return serveRtcStats(req, res);
  if (path === '/__termtether/rtc/diag' && req.method === 'POST') return serveRtcDiag(req, res, rtc);
  if (path === '/__termtether/rtc/diag') return serveRtcDiagGet(req, res);
  if (path === '/__termtether/conn-card.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', ...SEC_HEADERS });
    return res.end(CONN_CARD_SRC);
  }
  if (path === '/__termtether/pin-check') { let u; try { u = new URL(req.url, 'http://x'); } catch (e) { res.writeHead(400); return res.end(); } return servePinCheck(req, res, u); }
  if (path === '/__termtether/bundle-hash') {
    return currentBundle().then((b) => {
      res.writeHead(200, { ...JSON_HEADERS, ...SEC_HEADERS });
      res.end(JSON.stringify({ hash: b.hash }));
    }).catch(() => {
      res.writeHead(502, { ...JSON_HEADERS });
      res.end(JSON.stringify({ error: 'bundle-unavailable' }));
    });
  }
  if (path === '/__termtether/ttyd-client') {
    return currentBundle().then((b) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...SEC_HEADERS });
      res.end(b.ttyd);
    }).catch(() => { res.writeHead(502); res.end('upstream error'); });
  }
  if (path.startsWith('/__termtether/ttyd-client.')) return serveTtydClient(req, res, pageCache, path, SEC_HEADERS, refillPageCache);
  if (path.startsWith('/__termtether/fonts/')) return serveNerdFont(req, res, path);
  if (path === '/files' || path === '/files/' || path.startsWith('/files/')) {
    if (filesRefusedReadOnly(req, res)) return;
    return serveFiles(req, res, path);
  }
  if (ASSETS[path]) {
    const a = ASSETS[path];
    if (a.body == null) { res.writeHead(404); return res.end('not built yet'); }
    const n = negotiate(req.headers['accept-encoding'], a.enc || { identity: a.body });
    res.writeHead(200, { 'content-type': a.type, ...SEC_HEADERS, ...(a.headers || {}), ...n.headers });
    return res.end(n.body);
  }
  const upstream = ttydUpstream();
  const headers = { ...req.headers, 'accept-encoding': 'identity' };
  const up = http.request(httpRequestOptions(upstream, { method: req.method, path: req.url, headers }), (ur) => {
    const ct = ur.headers['content-type'] || '';
    if (ct.includes('text/html')) {
      serveInjected(ur, req, res, pageCache, SEC_HEADERS);
    } else {
      res.writeHead(ur.statusCode || 200, ur.headers);
      ur.pipe(res);
    }
  });
  up.on('error', (e) => { const why = ttydDown(upstream, e); res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' }); res.end(why); });
  req.pipe(up);
}));
clockRequests(server);

server.on('upgrade', guardUpgrade((req, socket, head) => {
  let gSub, gIat, gRole;
  if (socket._ttTls) {
    if (!sameOrigin(req)) {
      console.log('[termtether/pass] ws upgrade REJECTED (cross-site origin)');
      try { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); } catch (e) {}
      return socket.destroy();
    }
    const g = passGate(req);
    if (!g.ok) {
      console.log('[termtether/pass] ws upgrade REJECTED (no valid session)');
      try { socket.write(g.redirect ? `HTTP/1.1 302 Found\r\nLocation: ${g.redirect}\r\n\r\n` : `HTTP/1.1 ${g.status || 403} Forbidden\r\n\r\n`); } catch (e) {}
      return socket.destroy();
    }
    gRole = roleForSub(g.sub);
    console.log('[termtether/pass] ws upgrade ok sub=' + g.sub + (gRole === ROLE_READ_ONLY ? ' (view-only: input filtered)' : ''));
    gSub = g.sub; gIat = g.iat;
    req.url = withOwnerArg(req.url, ownerTag(g.sub));
    req.url = withSocketArg(req.url, TMUX_SOCKET.socket);
    req.url = withGrantArg(req.url, issueGrant(SHARED_TERM_DIR));
    req.url = withRoleArg(req.url, gRole === ROLE_READ_ONLY, gRole === ROLE_OWNER);
  } else {
    console.log('[termtether/pass] ws upgrade REJECTED (plaintext — box has no passthrough cert; run `termtether cert`)');
    try { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); } catch (e) {}
    return socket.destroy();
  }
  const upstream = ttydUpstream();
  const roFilter = gRole === ROLE_READ_ONLY ? createReadOnlyWsFilter() : null;
  let stopFeed = () => {};
  if (roFilter) {
    // SAFETY: The filtered direction is not a pipe, so the browser's end and close must end the terminal themselves, or a dropped viewer leaves its tmux client attached.
    socket.on('end', () => { try { up.end(); } catch (e) {} });
    socket.on('close', () => { try { up.destroy(); } catch (e) {} });
  }
  const up = net.connect(netConnectOptions(upstream), () => {
    let lines = `${req.method} ${req.url} HTTP/1.1\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      let k = req.rawHeaders[i], v = req.rawHeaders[i + 1];
      if (k.toLowerCase() === 'host') v = upstreamHost(upstream);
      // SAFETY: A view-only socket negotiates no WebSocket extension, so the input filter can read every frame's command byte.
      if (roFilter && k.toLowerCase() === 'sec-websocket-extensions') continue;
      lines += `${k}: ${v}\r\n`;
    }
    up.write(lines + '\r\n');
    if (roFilter) {
      // SAFETY: A view-only browser's frames reach ttyd only through the filter; a frame it cannot judge cuts the terminal.
      const feed = (chunk) => {
        const out = roFilter.push(chunk);
        if (out === null) {
          console.warn('[termtether/pass] view-only terminal closed: its WebSocket frames broke the protocol');
          try { up.destroy(); } catch (e) {}
          try { socket.destroy(); } catch (e) {}
          return;
        }
        for (const b of out) if (!up.write(b)) socket.pause();
      };
      up.on('drain', () => socket.resume());
      if (head && head.length) feed(head);
      socket.on('data', feed);
      stopFeed = () => socket.removeListener('data', feed);
      up.pipe(socket);
      return;
    }
    if (head && head.length) up.write(head);
    socket.pipe(up); up.pipe(socket);
    const term = devUsageMeter.attach();
    const sniff = createWsClientSniffer(term.input);
    if (head && head.length) sniff.push(head);
    socket.on('data', sniff.push);
    socket.on('close', term.detach);
  });
  up.on('error', (e) => { ttydDown(upstream, e); socket.destroy(); });
  socket.on('error', () => up.destroy());
  const untrack = liveSessions.track({
    kind: 'ws', sub: gSub, iat: gIat, role: gRole,
    close: (why) => {
      try { socket.unpipe(up); } catch (e) {}
      try { stopFeed(); } catch (e) {}
      try { up.unpipe(socket); } catch (e) {}
      try { up.destroy(); } catch (e) {}
      try { socket.end(why === ROLE_CHANGED ? wsCloseFrame(REVOKED_WS_CODE, ROLE_CHANGED) : wsCloseFrame()); } catch (e) {}
      setTimeout(() => { try { socket.destroy(); } catch (e) {} }, 1000).unref();
    },
  });
  socket.on('close', untrack);
}));

try { syncTmuxSettings(settingsRows()); } catch (e) {}
try { syncLockedRcSettings(settingsRows()); } catch (e) {}
try { startMacBootRestore(settingsRows()); } catch (e) {}

try {
  const view = termNoticeView({ upstream: ttydUpstream(), notice: readTermNotice(CONFIG_DIR) });
  if (view) console.log(`[termtether/term-notice] ${view.kind}: ${view.summary} — ${view.fix}`);
  const r = pushTermNoticeOnce(view, { configDir: CONFIG_DIR, enabled: PUSH_ENABLED, handle: TT_HANDLE || '', send: (m) => broadcastPush(m, (x) => console.log(`[termtether/term-notice] push: ${JSON.stringify(x)}`)) });
  if (r === 'sent') console.log('[termtether/term-notice] pushed to the owner\'s devices');
} catch (e) { console.log('[termtether/term-notice] check failed:', e && e.message); }
// SAFETY: A control-socket connection gets no trust for arriving there; it is handed to the plaintext gate like any loopback connection.
function openControlSocket() {
  let paths;
  try { paths = proxySocketPaths(CONFIG_DIR); } catch (e) { console.log(`[termtether/control-socket] ${e.message}`); return; }
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  startControlSocket({
    paths,
    ensureDir: (p) => ensureProxySocketDir(p, { uid }),
    onConnection: (socket) => { server.emit('connection', socket); },
  }).catch((e) => console.log(`[termtether/control-socket] ${e && e.message}`));
}
// SAFETY: The proxy listens on loopback only; remote browsers reach it solely through the box's own outbound connection, so the port is never exposed.
if (!tenantTls) {
  server.listen(LISTEN, '127.0.0.1', () => {
    console.log(`termtether mobilebar proxy :${LISTEN} -> ttyd ${describeUpstream(ttydUpstream())} (plaintext)`);
    restoreHeldQuestions(broadcastPush);
    openControlSocket();
  });
} else {
  net.createServer((socket) => {
    socket.on('error', () => {});
    const guard = setTimeout(() => socket.destroy(), PEEK_TIMEOUT_MS);
    const peek = () => {
      const chunk = socket.read();
      if (!chunk) { socket.once('readable', peek); return; }
      clearTimeout(guard);
      socket.unshift(chunk);
      if (chunk[0] === 0x16) {
        const tlsSock = new tls.TLSSocket(socket, { isServer: true, key: tenantTls.key, cert: tenantTls.cert });
        tlsSock.on('error', () => {});
        tlsSock._ttTls = true;
        server.emit('connection', tlsSock);
      } else {
        server.emit('connection', socket);
      }
    };
    socket.once('readable', peek);
  }).listen(LISTEN, '127.0.0.1', () => {
    console.log(`termtether mobilebar proxy :${LISTEN} -> ttyd ${describeUpstream(ttydUpstream())} (passthrough: TLS terminates here)`);
    restoreHeldQuestions(broadcastPush);
    openControlSocket();
  });
}

const localPeers = createLocalPeers({
  token: () => readLocalToken(CONFIG_DIR),
  log: (n) => console.warn(`[termtether/local] closed ${n} live local terminal connection(s): the local token was rotated or removed`),
});
startLocalModeFromConfig({ configDir: CONFIG_DIR, cliName: TT_CLI.split('/').pop() || 'termtether',
  offer: rtc ? createLocalOffer({ rtc, token: () => readLocalToken(CONFIG_DIR), peers: localPeers }) : null,
}).then((l) => {
  localServing = !!l;
  if (l) for (const s of l.servers) s.once('close', () => { localServing = false; });
}, () => {});
setLocalSignOutHook((graceMs) => {
  if (!readLocalState(CONFIG_DIR).enabled) return false;
  revokeLocalSessions(CONFIG_DIR);
  revokeLocalCodes(CONFIG_DIR);
  const t = setTimeout(() => localPeers.closeAll(), Number(graceMs) || 0);
  if (t.unref) t.unref();
  return true;
});

const serveNerdFont = createFontRoute({ dir: dir + 'fonts' });
const serveStatus = createStatusRoute({
  viewers: () => liveSessions.size(),
  channel: () => cfg('TT_CHANNEL', ''),
});
const serveAudit = createAuditRoute({
  configDir: CONFIG_DIR,
  product: productFromBase(RELAY_BASE),
  platform: process.platform,
});
const serveBoxMcp = createBoxMcpRoute({
  home: HOME,
  configDir: CONFIG_DIR,
  product: productFromBase(RELAY_BASE),
  cliName: TT_CLI.split('/').pop() || 'termtether',
  platform: process.platform,
  uid: typeof process.getuid === 'function' ? process.getuid() : null,
  env: { ...process.env, PATH: [process.env.PATH || '', FIX_PATH, '/opt/homebrew/bin'].filter(Boolean).join(':') },
});
startBoxMcpBoot({
  home: HOME, configDir: CONFIG_DIR, product: productFromBase(RELAY_BASE), cli: TT_CLI,
  uid: typeof process.getuid === 'function' ? process.getuid() : null,
});
const serveCollabTranscript = createCollabTranscriptRoute({ dir: COLLAB_DIR, peersFile: collabPeersPath(CONFIG_DIR) });
const chatRead = createChatReadRoute(chatReadDeps({ configDir: CONFIG_DIR, home: HOME }));
bindRoutes({
  serveChatRead: (req, res) => chatRead.serve(req, res),
  serveCollabTranscript,
  serveCollabChannels: (req, res, path) => collabChannels.serve(req, res, path),
  serveEvents, serveMetrics, serveWinEvent, serveAutoMode, serveApprove, pathRoutes,
  serveShare, serveCollabSetup, serveRole, serveForwards, serveBackup, serveServerVersion, serveDepVersions,
  serveOpenFiles, serveOpen, serveVapidKey, serveSubscribe, servePush, serveQuestionOver,
  serveDevUsage, serveFeedback, serveRestoreAlarm, serveTermNotice,
  serveSessionPolicy, serveHandles,
  serveStatus, serveAudit, serveBoxMcp,
});

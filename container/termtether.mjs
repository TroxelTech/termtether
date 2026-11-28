#!/usr/bin/env node

import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync, copyFileSync, unlinkSync, renameSync, statSync, lstatSync, readdirSync, readlinkSync, accessSync, constants as fsConstants } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInterface as createDoctorRl } from 'node:readline';
import { X509Certificate, createPublicKey, randomBytes, createHash } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { format } from 'node:util';
import { productFromBase, productPaths } from './product.mjs';
import { boxMcpMain, registerHelpLine, updateHintLine } from './box-mcp.mjs';
import { fleetMain } from './box-mcp-fleet-cli.mjs';
import { INSTALL_EXIT, updateDoneLine } from './box-mcp-install.mjs';
import { cliFilesFrom, shippedSrcRoots, linuxChannelNote } from './channel.mjs';
import { driftReport, legacyClientCids, helperChecks, helperInstallerName, helperRefreshPlan, notifyHooksRefreshPlan, NOTIFY_HOOKS_INSTALLER, resolveContainer, stampFreeSha } from './helper-drift.mjs';
import { doctorFixes, offerDoctorFixes, termDaemonState, termDaemonReport, plistUser, termPlistPort, unitEnv, proxyPointer, socketToStat, lingerReport, listenPorts, distroTtydState, distroTtydReport, parseTtydPkgMarker, ttydOwnerConfig, TTYD_PKG_MARKER, ttydVersionReport, ttydBinFromUnit, ttydBinFromPlist, prereqReport, TERM_NOTICE_FILE, parseTermNotice, termNoticeReport, helperGateReport, exposedNotice } from './term-daemon.mjs';
import { reconcilePlan, reconcileReport } from './relay-reconcile.mjs';
import { readTermUnits, termTcpUnits, termTcpUnitsReport } from './term-tcp-units.mjs';
import { plistDriftState, plistDriftReport, plistEnvDict, repairPlan, serviceTtCli, orderedUnitTexts, ttCliUnitReport } from './plist-drift.mjs';
import { configDeliveryReport, envKeys, siteEnvState, sessionPinState, deliversEnvFile,
  overrideResolution, overrideResolutionReport } from './config-delivery.mjs';
import { attachDerivation, topologyState, topologyReport } from './tmux-topology.mjs';
import { parseOutcome, restoreOutcomeReport, isPhantomTmuxArgv, OUTCOME_FILE, staleSpinnerPids, staleSpinnerLines } from './restore-outcome.mjs';
import { run, runBash, tryRun, output, outputStatus, bashArgv, runUpdateStep, UPDATE_RESULT_ENV } from './hostexec.mjs';
import { withPrivateTmpDir, stageFile } from './private-tmp.mjs';
import { syncConfigWhenCurrent } from './update-current-sync.mjs';
import { scrubUnattendedEnv, scrubbedLine, isUnattended } from './unattended-env.mjs';
import { supersededLine, hasBoxKinds, enrollLines } from './superseded-line.mjs';
import { shimPaths, nodeFromUnit, nodeFromWrapper, nodeFromPlist, rewriteNodeExec, nodeShimState, nodeShimPlan, nodeShimReport } from './node-shim.mjs';

const IS_MAC = process.platform === 'darwin';

const _argv = process.argv.slice(2);
const ARGS = [];
for (let i = 0; i < _argv.length; i++) {
  const a = _argv[i];
  if (a === '--instance' || a === '-i' || a.startsWith('--instance=') || a === '--base' || a.startsWith('--base=')) {
    console.error('termtether: --base and --instance are gone. termtether.io uses the termtether command; termtether.dev uses termtether-dev.');
    process.exit(2);
  } else ARGS.push(a);
}

function readEnvEarly(file, key) {
  try { const m = readFileSync(file, 'utf8').match(new RegExp(`^${key}=(.*)$`, 'm')); return m && m[1].trim(); } catch { return null; }
}
const _cfgGuess = process.env.TT_CONFIG_DIR || join(homedir(), '.config', 'termtether');
const BASE = process.env.RELAY_BASE_DOMAIN || readEnvEarly(process.env.TT_RELAY_ENV || join(_cfgGuess, 'relay.env'), 'RELAY_BASE_DOMAIN') || 'termtether.io';
if (!process.env.RELAY_BASE_DOMAIN && String(BASE).trim().toLowerCase() === 'termtether.test') process.env.RELAY_BASE_DOMAIN = BASE;
const PRODUCT = productFromBase(BASE);
const PATHS = productPaths(PRODUCT);
const CONFIG_DIR = process.env.TT_CONFIG_DIR || PATHS.configDir;
const INSTALL_ROOT = process.env.TT_INSTALL_ROOT || PATHS.shareDir;
const RELAY_ENV = process.env.TT_RELAY_ENV || join(CONFIG_DIR, 'relay.env');
const PROXY_UNIT = PATHS.proxyUnit;
const MAC_LABEL = PATHS.macLabel;
const CLI_NAME = PATHS.cliName;
const NOT_ENROLLED_ADVICE = `not enrolled: on https://${BASE}/dashboard press + Add a box (or reinstall/replace on the tile) and run its command here`;
const RESTART_UNITS = [PROXY_UNIT];
const AUTH = `https://auth.${BASE}`;

const userRuntimeDir = (env, uid) => env.XDG_RUNTIME_DIR || (uid == null ? '' : `/run/user/${uid}`);
if (!IS_MAC) {
  const _rt = userRuntimeDir(process.env, typeof process.getuid === 'function' ? process.getuid() : null);
  if (_rt) process.env.XDG_RUNTIME_DIR = _rt;
}

function readEnv(key) {
  try { const m = readFileSync(RELAY_ENV, 'utf8').match(new RegExp(`^${key}=(.*)$`, 'm')); return m && m[1].trim(); } catch { return null; }
}
async function loadRelayEnv() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'relayenv.mjs')).href, new URL('./mobilebar/relayenv.mjs', import.meta.url).href]) {
    try { return await import(u); } catch { /* empty */ }
  }
  return null;
}
const relayenv = await loadRelayEnv();
async function loadRelman() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'relman.mjs')).href, new URL('./mobilebar/relman.mjs', import.meta.url).href]) {
    try { return await import(u); } catch { /* empty */ }
  }
  return null;
}
const relman = await loadRelman();

async function loadSiteEnvModule() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'siteenv.mjs')).href, new URL('./mobilebar/siteenv.mjs', import.meta.url).href]) {
    try { return await import(u); } catch { /* empty */ }
  }
  return null;
}
const siteenv = await loadSiteEnvModule();
async function loadOwnerCli() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'gh-owner-cli.mjs')).href, new URL('./mobilebar/gh-owner-cli.mjs', import.meta.url).href]) {
    try { return await import(u); } catch { /* empty */ }
  }
  return null;
}
const OWNER_FILE = join(CONFIG_DIR, 'github-owner.json');
async function loadOwnerTofu() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'owner-tofu.mjs')).href, new URL('./mobilebar/owner-tofu.mjs', import.meta.url).href]) {
    try { return await import(u); } catch { /* empty */ }
  }
  return null;
}
async function loadBoxIdentity() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'identity.mjs')).href, new URL('./mobilebar/identity.mjs', import.meta.url).href]) {
    try { const m = await import(u); if (typeof m.boxIdentity === 'function') return m; } catch { /* empty */ }
  }
  return null;
}
async function loadEnrollProof() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'enroll-proof.mjs')).href, new URL('./mobilebar/enroll-proof.mjs', import.meta.url).href]) {
    try { const m = await import(u); if (typeof m.enrollProof === 'function' && typeof m.retirePrevious === 'function') return m; } catch { /* empty */ }
  }
  return null;
}
async function loadEnrollClaim() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'enroll-claim.mjs')).href, new URL('./mobilebar/enroll-claim.mjs', import.meta.url).href]) {
    try { const m = await import(u); if (typeof m.decideClaim === 'function') return m; } catch { /* empty */ }
  }
  return null;
}
async function loadEnrollSession() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'enroll-session.mjs')).href, new URL('./mobilebar/enroll-session.mjs', import.meta.url).href]) {
    try {
      const m = await import(u);
      if (typeof m.redeemOrResume === 'function' && typeof m.sessionStartSig === 'function') return m;
    } catch { /* empty */ }
  }
  return null;
}
async function loadSelfRevoke() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'enroll-self-revoke.mjs')).href, new URL('./mobilebar/enroll-self-revoke.mjs', import.meta.url).href]) {
    try { const m = await import(u); if (typeof m.selfRevokeMinted === 'function') return m; } catch { /* empty */ }
  }
  return null;
}
async function loadUntrustedText() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'untrusted-text.mjs')).href, new URL('./mobilebar/untrusted-text.mjs', import.meta.url).href]) {
    try { const m = await import(u); if (typeof m.showUntrusted === 'function') return m; } catch { /* empty */ }
  }
  return null;
}
const untrustedText = await loadUntrustedText();
const showInfra = (v) => untrustedText ? untrustedText.showUntrusted(v) : `(not shown: mobilebar/untrusted-text.mjs did not load — run \`${CLI_NAME} update\`)`;
async function ownerLinkPin() {
  const t = await loadOwnerTofu();
  if (!t) return null;
  const rec = t.readOwnerRecord(OWNER_FILE, { log: { error() {} } });
  return t.pinnedIdentity('', rec).linked ? `github:${rec.github_id}` : '';
}
async function ownerCmd(sub, { fromLogin = false } = {}) {
  const m = await loadOwnerCli();
  if (!m) { console.error(`${CLI_NAME}: cannot load mobilebar/gh-owner-cli.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); return 1; }
  const force = !fromLogin && (ARGS.includes('--force') || process.argv.includes('--force'));
  return m.ownerCommand(sub, { file: OWNER_FILE, cliName: CLI_NAME, pinned: readEnv('TT_OWNER') || '', force, fromLogin });
}
async function shareCmd(argv) {
  let m = null;
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'share-cli.mjs')).href, new URL('./mobilebar/share-cli.mjs', import.meta.url).href]) {
    try { m = await import(u); break; } catch { /* empty */ }
  }
  if (!m) { console.error(`${CLI_NAME}: cannot load mobilebar/share-cli.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); return 1; }
  const parsed = m.parseShareCommandArgs(argv);
  if (!parsed.ok || parsed.extra.length) {
    if (parsed.why) console.error(`${CLI_NAME} share: ${parsed.why}`);
    console.error(m.SHARE_USAGE_LINE ? m.SHARE_USAGE_LINE(CLI_NAME) : `usage: ${CLI_NAME} share <add [--notify] <who> | rm <who> | ls>`);
    return 2;
  }
  return m.shareCommand(parsed.sub, parsed.target, { role: parsed.role || '', file: join(CONFIG_DIR, 'shares.json'), cliName: CLI_NAME, owners: m.ownersFor({ pinned: readEnv('TT_OWNER') || '', ownerFile: OWNER_FILE }), alsoAllowed: m.allowedSubsFrom(readEnv('TT_ALLOWED_SUBS') || ''), notify: parsed.notify });
}
async function identityCmd(verb = 'identity') {
  let m = null;
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'identity-cli.mjs')).href, new URL('./mobilebar/identity-cli.mjs', import.meta.url).href]) {
    try { m = await import(u); break; } catch { /* empty */ }
  }
  if (!m) { console.error(`${CLI_NAME}: cannot load mobilebar/identity-cli.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); return 1; }
  return m.identityCommand(ARGS.slice(1), { file: process.env.TT_IDENTITY_FILE || join(CONFIG_DIR, 'box-identity.json'), base: BASE, handle: readEnv('TT_HANDLE') || '', cliName: CLI_NAME, verb });
}
async function loadCollabSetup() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'collab-setup.mjs')).href, new URL('./mobilebar/collab-setup.mjs', import.meta.url).href]) {
    try { return await import(u); } catch { /* empty */ }
  }
  return null;
}
async function collabCmd(argv) {
  const m = await loadCollabSetup();
  if (!m) { console.error(`${CLI_NAME}: cannot load mobilebar/collab-setup.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); return 1; }
  return m.collabCommand(argv, { ownerFile: OWNER_FILE, cliName: CLI_NAME, tty: !!process.stdin.isTTY, file: join(CONFIG_DIR, 'collab-peers.json') });
}
async function localCmd(argv) {
  let m = null;
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'local-cli.mjs')).href, new URL('./mobilebar/local-cli.mjs', import.meta.url).href]) {
    try { m = await import(u); break; } catch { /* empty */ }
  }
  if (!m) { console.error(`${CLI_NAME}: cannot load mobilebar/local-cli.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); return 1; }
  return m.localCommand(argv, { configDir: CONFIG_DIR, cliName: CLI_NAME, restart: () => restartProxy('so local mode takes effect') });
}
async function quickstartCmd(argv) {
  let m = null;
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'quickstart-cli.mjs')).href, new URL('./mobilebar/quickstart-cli.mjs', import.meta.url).href]) {
    try { m = await import(u); break; } catch { /* empty */ }
  }
  if (!m) { console.error(`${CLI_NAME}: cannot load mobilebar/quickstart-cli.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); return 1; }
  return m.quickstartCommand(argv, { configDir: CONFIG_DIR, cliName: CLI_NAME });
}
async function syncCmd(argv) {
  let m = null;
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'sync-cli.mjs')).href, new URL('./mobilebar/sync-cli.mjs', import.meta.url).href]) {
    try { m = await import(u); break; } catch { /* empty */ }
  }
  if (!m) { console.error(`${CLI_NAME}: cannot load mobilebar/sync-cli.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); return 1; }
  return m.syncCommand(argv, { configDir: CONFIG_DIR, cliName: CLI_NAME, relayBase: BASE });
}
async function verifyCmd(argv) {
  const m = await loadCollabSetup();
  if (!m) { console.error(`${CLI_NAME}: cannot load mobilebar/collab-setup.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); return 1; }
  return m.verifyCommand(argv, { ownerFile: OWNER_FILE, cliName: CLI_NAME, tty: !!process.stdin.isTTY });
}
function writeRelayEnv(mutate) {
  if (!relayenv) throw new Error(`cannot load mobilebar/relayenv.mjs from ${INSTALL_ROOT} — refusing to write ${RELAY_ENV}`);
  mkdirSync(dirname(RELAY_ENV), { recursive: true });
  const cur = existsSync(RELAY_ENV) ? readFileSync(RELAY_ENV, 'utf8') : '';
  relayenv.write(RELAY_ENV, mutate(cur, (env, k, v) => relayenv.set(env, k, v), (env, k) => relayenv.unset(env, k)));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const RENEW_BEFORE_DAYS = 30;
function certStatus() {
  try {
    const pem = readFileSync(join(dirname(RELAY_ENV), 'tls', 'fullchain.pem'), 'utf8');
    const daysLeft = Math.floor((Date.parse(new X509Certificate(pem).validTo) - Date.now()) / 86400000);
    return { present: true, daysLeft };
  } catch { return { present: false, daysLeft: -1 }; }
}
async function post(path) {
  try {
    const r = await fetch(`${AUTH}${path}`, { method: 'POST' });
    const body = await r.text();
    try { return JSON.parse(body); }
    catch { return { status: 'blip', reason: `HTTP ${r.status}: ${body.slice(0, 120) || 'non-JSON response'}` }; }
  } catch (e) { return { status: 'blip', reason: e.message }; }
}
async function postJson(path, payload) {
  try {
    const r = await fetch(`${AUTH}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const text = await r.text();
    try { return { http: r.status, body: JSON.parse(text) }; } catch { return { http: r.status, body: null }; }
  } catch { return { http: 0, body: null }; }
}
async function enrollSupported() {
  try { return (await fetch(`${AUTH}/__enroll/start`, { method: 'GET' })).status === 405; } catch { return false; }
}
function agentVersion() {
  for (const f of [join(dirname(fileURLToPath(import.meta.url)), 'VERSION'), join(INSTALL_ROOT, 'connector', 'VERSION')]) {
    try { const v = readFileSync(f, 'utf8').trim(); if (v) return v; } catch { /* empty */ }
  }
  return '';
}
function doctorHeader({ cli, release, host, handles }) {
  const hs = handles.length ? `${handles.length > 1 ? 'handles' : 'handle'} ${handles.join(', ')}` : 'no handle';
  return `${cli} ${release || '(version unknown)'} on ${host || '(unknown host)'} (${hs})`;
}
function doctorIdentity() {
  let host = ''; try { host = hostname(); } catch { /* empty */ }
  const handle = String(readEnv('TT_HANDLE') || '').trim();
  return { release: agentVersion() || null, host: host || null, handles: handle ? [handle] : [] };
}

const isTransientPoll = (p) => p.status === 'blip' || (p.status === 'error' && p.reason === 'no_token');

function pollPace(st, p) {
  let intervalMs = st.intervalMs;
  if (p && p.status === 'slow_down') {
    const askedMs = Math.min((Number(p.interval) || 0) * 1000, 900000);
    intervalMs = Math.max(st.intervalMs + 5000, askedMs);
  }
  const noisy = !!(p && (p.transient || p.status === 'blip' || (p.status === 'error' && p.reason === 'no_token')));
  const streak = noisy ? st.streak + 1 : 0;
  const waitMs = noisy ? Math.min(intervalMs * (streak + 1), Math.max(intervalMs, 30000)) : intervalMs;
  return { intervalMs, streak, waitMs };
}

async function login(handle, { acceptNewOwner = false, acceptNewOidc = false, acceptBindChange = false, owner } = {}) {
  if (!handle) { console.error(`usage: ${CLI_NAME} login <handle> [--owner you@example.com] [--accept-new-owner] [--accept-new-oidc] [--accept-bind-change]`); process.exit(2); }
  const tofu = await loadOwnerTofu();
  if (!tofu || typeof tofu.relayEnvRefusal !== 'function') { console.error(`${CLI_NAME}: cannot load mobilebar/owner-tofu.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); process.exit(1); }
  if (!untrustedText) { console.error(`${CLI_NAME}: cannot load mobilebar/untrusted-text.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); process.exit(1); }
  const ec = await loadEnrollClaim();
  if (!ec) { console.error(`${CLI_NAME}: cannot load mobilebar/enroll-claim.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); process.exit(1); }
  const envRefusal = tofu.relayEnvRefusal({ path: RELAY_ENV, read: () => readFileSync(RELAY_ENV, 'utf8'), parse: relayenv && relayenv.parse,
    set: relayenv && relayenv.set, access: (d) => accessSync(d, fsConstants.W_OK), cliName: CLI_NAME, handle });
  if (envRefusal.length) { for (const l of envRefusal) console.error(l); process.exit(1); }
  const ownerRec = tofu.readOwnerRecord(OWNER_FILE);
  const enrolled = !!readEnv('TT_CONNECTOR_CRED');
  const note = tofu.preflightNote(tofu.pinnedIdentity(readEnv('TT_OWNER') || '', ownerRec), { enrolled });
  if (note) console.log(note);
  const tty = !!(process.stdin.isTTY && process.stdout.isTTY);
  const ask = tty ? async (q) => {
    const { createInterface } = await import('node:readline/promises');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { return tofu.isYes(await rl.question(q)); } finally { rl.close(); }
  } : null;

  const req = ec.ownerRequest({ flag: owner, env: process.env.TT_OWNER, current: readEnv('TT_OWNER') || '', linked: tofu.pinnedIdentity('', ownerRec).linked > 0, enrolled });
  let claim = ec.decideClaim({ current: readEnv('TT_OWNER') || '', rec: ownerRec, owner: req, accept: acceptNewOwner, tty, enrolled, cliName: CLI_NAME, handle });
  if (claim.action === 'ask') {
    let yes = false;
    try { yes = await ask(claim.question); } catch { yes = false; }
    if (!yes) { for (const l of claim.lines) console.error(l); process.exit(1); }
    claim = claim.yes;
  }
  if (claim.action === 'refuse') { for (const l of claim.lines) console.error(l); process.exit(1); }
  if (claim.action === 'probe') {
    if (await enrollSupported()) { for (const l of claim.lines) console.error(l); process.exit(1); }
  } else {
    let startProof = null;
    try {
      const idm0 = await loadBoxIdentity();
      if (idm0) idm0.boxIdentity();
      const ep0 = await loadEnrollProof();
      if (ep0 && typeof ep0.enrollStartProof === 'function') startProof = ep0.enrollStartProof(handle, { file: process.env.TT_IDENTITY_FILE || join(CONFIG_DIR, 'box-identity.json') });
    } catch { startProof = null; }
    const begun = await postJson('/__enroll/start', ec.startBody({ handle, claim, label: hostname(), os: process.platform, agent: agentVersion(), proof: startProof }));
    const kind = ec.classifyStart(begun);
    if (kind.kind === 'refuse') { for (const l of kind.lines) console.error(l); process.exit(1); }
    if (kind.kind === 'new') return enrollApprove(begun.body);
  }
  const legacyClaim = claim.action === 'claim' && req.value ? claim : null;

  const start = await post(`/__device/start?handle=${encodeURIComponent(handle)}`);
  if (!start.poll_id) { console.error('device start failed:', showInfra(start.reason || start.error || JSON.stringify(start))); process.exit(1); }
  console.log(`\n  On any device (phone or laptop), sign into GitHub with the account that should own ${handle}:`);
  console.log(`  ${showInfra(start.verification_uri)}`);
  console.log(`\n  Then enter this code:  ${showInfra(start.user_code)}`);
  console.log(`\n  The code is good for about ${Math.round((start.expires_in || 900) / 60)} minutes.\n  Waiting for approval…`);
  const intervalMs = (start.interval || 5) * 1000;
  const deadline = Date.now() + (start.expires_in || 900) * 1000;
  const MAX_BLIPS = 12;
  let blips = 0;
  let pace = { intervalMs, streak: 0, waitMs: intervalMs };
  for (;;) {
    if (Date.now() >= deadline) {
      console.error(`\nlogin failed: that code expired (they last about ${Math.round((start.expires_in || 900) / 60)} minutes).`);
      console.error(`  run \`${CLI_NAME} login ${handle}\` for a fresh one.`); process.exit(1);
    }
    await sleep(pace.waitMs);
    const p = await post(`/__device/poll?poll_id=${start.poll_id}`);
    pace = pollPace(pace, p);
    if (p.status === 'pending') { blips = 0; continue; }
    if (p.status === 'slow_down') { blips = 0; continue; }
    if (isTransientPoll(p)) {
      if (++blips >= MAX_BLIPS) {
        console.error(`\nlogin failed: ${MAX_BLIPS} unexplained answers in a row (last: ${p.reason ? showInfra(p.reason) : 'no_token'}).`); process.exit(1);
      }
      continue;
    }
    if (p.status === 'authorized') {
      const incoming = tofu.incomingPin({ owner: p.owner, ownerEmail: p.owner_email });
      const mismatch = ec.legacyOwnerMismatch(legacyClaim, incoming);
      if (mismatch) { for (const l of mismatch) console.error(l); process.exit(1); }
      const verdict = await tofu.decide({ current: readEnv('TT_OWNER') || '', rec: ownerRec, incoming, enrolled, accept: acceptNewOwner || !!legacyClaim, ask });
      if (verdict.action === 'refuse') {
        for (const l of tofu.refusalLines({ pinned: verdict.pinned, incoming, handle, reason: verdict.reason, cliName: CLI_NAME })) console.error(l);
        process.exit(1);
      }
      if (verdict.dropLink) {
        try { tofu.removeOwnerRecord(OWNER_FILE); }
        catch (e) { console.error(`  could not remove the previous owner's GitHub link (${OWNER_FILE}): ${e.code || e.message}; nothing was changed`); process.exit(1); }
        console.log(`  ! unlinked GitHub ${verdict.pinned.login}: it belonged to the previous owner. Link yours with \`${CLI_NAME} owner link\`.`);
      }
      const notes = [];
      if (verdict.action === 'change') notes.push(`  ! owner changed: ${tofu.describePinned(verdict.pinned)} -> ${showInfra(verdict.pin)} (confirmed on this box)`);
      if (verdict.action === 'adopt') notes.push(`  ! owner pinned: ${showInfra(verdict.pin)} (this enrolled box had none; confirmed on this box)`);
      return finishLogin(p, verdict, notes);
    }
    console.error(`\nlogin ${p.status ? showInfra(p.status) : 'failed'}${p.reason ? ': ' + showInfra(p.reason) : ''}`); process.exit(1);
  }

  async function enrollApprove(start) {
    for (const l of ec.approveLines({ start, handle, claim })) console.log(l);
    const intervalMs = (Number(start.interval) || 5) * 1000;
    const expiresIn = Number(start.expires_in) || 600;
    const deadline = Date.now() + expiresIn * 1000;
    const MAX_BLIPS = 12;
    let blips = 0;
    let pace = { intervalMs, streak: 0, waitMs: intervalMs };
    const idm = await loadBoxIdentity();
    if (idm) idm.boxIdentity();
    const ep = await loadEnrollProof();
    const proof = ep ? ep.enrollProof(start.request_id, { file: process.env.TT_IDENTITY_FILE || join(CONFIG_DIR, 'box-identity.json') }) : null;
    for (;;) {
      if (Date.now() >= deadline) {
        console.error(`\nlogin failed: the code expired (it lasts about ${Math.round(expiresIn / 60)} minutes).`);
        console.error(`  run \`${CLI_NAME} login ${handle}\` for a fresh one.`); process.exit(1);
      }
      await sleep(pace.waitMs);
      const r = await postJson('/__enroll/poll', { request_id: start.request_id, ...(proof || {}) });
      const step = ec.pollStep(r, { cliName: CLI_NAME, handle });
      pace = pollPace(pace, step.kind === 'blip' ? { status: 'blip' } : r.body);
      if (step.kind === 'wait') { blips = 0; continue; }
      if (step.kind === 'blip') {
        if (++blips >= MAX_BLIPS) { console.error(`\nlogin failed: ${MAX_BLIPS} unexplained answers in a row.`); process.exit(1); }
        continue;
      }
      if (step.kind === 'stop') { for (const l of step.lines) console.error(l); process.exit(1); }
      const p = r.body;
      const refuseMinted = async () => {
        let cred = typeof p.credential === 'string' ? p.credential : '';
        p.credential = '';
        const minted = !!cred;
        const sr = minted ? await loadSelfRevoke() : null;
        const retired = sr ? await sr.selfRevokeMinted(AUTH, { handle, cred }) : false;
        cred = '';
        if (retired) console.error(`  The credential this approval issued was retired, so a previous box for "${handle}" (if any) is current again.`);
        else if (minted) console.error(`  ! Could not confirm the credential this approval issued was retired (nobody on this box holds it). Revoke the newest device for "${handle}" on the dashboard; until then a previous box for it stays superseded.`);
        process.exit(1);
      };
      const v = ec.approverVerdict(claim, p.approver, { handle });
      if (!v.ok) {
        for (const l of v.lines) console.error(l);
        await refuseMinted();
      }
      if (claim.confirmAfter) {
        let yes = false;
        try { yes = await ask(ec.confirmQuestion(v.approver, handle)); } catch { yes = false; }
        if (!yes) { for (const l of ec.notConfirmedLines(handle, CLI_NAME)) console.error(l); await refuseMinted(); }
      }
      if (claim.dropLink) {
        try { tofu.removeOwnerRecord(OWNER_FILE); }
        catch (e) { console.error(`  could not remove the previous owner's GitHub link (${OWNER_FILE}): ${e.code || e.message}; nothing was changed`); await refuseMinted(); }
        console.log(`  ! unlinked GitHub ${claim.pinned.login}: it belonged to the previous owner. Link yours with \`${CLI_NAME} owner link\`.`);
      }
      const notes = claim.changed ? [`  ! owner changed: ${tofu.describePinned(claim.pinned)} -> ${showInfra(v.pin)} (confirmed on this box)`] : [];
      return finishLogin(p, { pin: v.pin, backfill: claim.backfill }, notes);
    }
  }

  async function finishLogin(p, verdict, notes) {
    const kinds = hasBoxKinds(p);
    const supLine = kinds ? null : supersededLine({ superseded: p.superseded, supersededRevokeAt: p.supersededRevokeAt, supersededLastRevokeAt: p.supersededLastRevokeAt, handle, appHost: `app.${BASE}` });
    if (supLine) console.log(supLine);
    saveCred(handle, p.credential, verdict.pin);
    if (kinds) {
      let retired = null;
      if (Number(p.supersededSameBox) > 0) {
        const ep = await loadEnrollProof();
        if (ep) retired = await ep.retirePrevious(AUTH, { handle, cred: p.credential });
      }
      for (const l of enrollLines(p, { handle, appHost: `app.${BASE}`, retired })) console.log(l);
    }
    for (const l of notes) console.log(l);
    await enableE2E();
    try { await ensureConfig(false, { ownerAuthenticated: true, ownerFromAuthz: verdict.backfill, oidcConfirm: { accept: acceptNewOidc, ask }, bindConfirm: { accept: acceptBindChange, ask } }); }
    catch (e) {
      console.error('  config after login failed: ' + e.message);
      console.error('  keeping the previous OIDC pin; proxy not restarted into a weaker authN');
      process.exit(1);
    }
    const why = await restartProxy();
    if (why) {
      console.error(`\n✗ enrolled, but the proxy is NOT running the new owner pin: ${why}`);
      console.error(`  until it does, this box DENIES every session (fail-closed) and answers 503.`);
      console.error(`  run:    ${restartHint()}`);
      console.error(`  verify: ${CLI_NAME} status   (then open https://sh.${BASE}/${handle})`);
      process.exit(1);
    }
    console.log(`  ✓ proxy restarted — the owner pin is live`);
    console.log(`  open: https://sh.${BASE}/${handle}\n`);
  }
}

function saveCred(handle, cred, pin) {
  writeRelayEnv((env, set) => {
    env = set(env, 'TT_HANDLE', handle);
    env = set(env, 'TT_CONNECTOR_CRED', cred);
    if (pin) env = set(env, 'TT_OWNER', pin);
    return env;
  });
  const owner = pin || readEnv('TT_OWNER') || '';
  console.log(`\n✓ enrolled "${handle}"${owner ? ` (owner: ${showInfra(owner)})` : ''} — credential saved to ${RELAY_ENV}`);
}
const restartCommands = (isMac, macLabel, unit) => (isMac
  ? [['sudo', 'launchctl', 'kickstart', '-k', `system/${macLabel}`]]
  : [['systemctl', '--user', 'restart', `${unit}.service`],
    ['sudo', 'systemctl', 'restart', `${unit}.service`]]);
const restartHint = () => (IS_MAC
  ? `sudo launchctl kickstart -k system/${MAC_LABEL}`
  : `systemctl --user restart ${PROXY_UNIT}.service`);

function unitState() {
  return output('systemctl', ['--user', 'is-active', `${PROXY_UNIT}.service`]) || 'inactive';
}

async function restartProxy(why = 'so the owner pin takes effect') {
  console.log(`==> restarting the proxy ${why}`);
  let ran = false;
  for (const [file, ...args] of restartCommands(IS_MAC, MAC_LABEL, PROXY_UNIT)) {
    if (tryRun(file, args)) { ran = true; break; }
  }
  if (!ran) return 'the restart command failed (its error is above)';
  if (IS_MAC) return null;
  let state = 'unknown';
  for (let i = 0; i < 8; i++) {
    state = unitState();
    if (state === 'active') return null;
    await sleep(400);
  }
  return `${PROXY_UNIT}.service is "${state}", not active — check: journalctl --user -u ${PROXY_UNIT}`;
}
const UPDATE_PHASE_ENV = 'TT_UPDATE_PHASE';
const IS_UPDATE_PHASE2 = process.env[UPDATE_PHASE_ENV] === '2';

function reexecNewCli(newCliPath) {
  if (!existsSync(newCliPath)) return null;
  console.log(`==> handing over to the updated ${CLI_NAME} (${newCliPath})`);
  const r = spawnSync(process.execPath, [newCliPath, 'update'], {
    stdio: 'inherit',
    env: { ...process.env, [UPDATE_PHASE_ENV]: '2' },
  });
  if (r.error) { console.warn(`  ⚠ could not start the updated CLI: ${r.error.message}`); return null; }
  return r.status == null ? 1 : r.status;
}

function shippedContainer(needs, {
  srcEnv = process.env.TERMTETHER_SRC || '',
  installRoot = INSTALL_ROOT,
  channel = readEnv('TT_CHANNEL') || '',
  product = PRODUCT,
} = {}) {
  const roots = shippedSrcRoots({
    srcEnv,
    installRoot,
    channel,
    channelCache: join(homedir(), '.cache', product, 'channel', 'src'),
  });
  for (const r of roots) { const c = join(r, 'container'); if (existsSync(join(c, needs))) return c; }
  return null;
}

function shippedRoot(rel) {
  const roots = shippedSrcRoots({
    srcEnv: process.env.TERMTETHER_SRC || '',
    installRoot: INSTALL_ROOT,
    channel: readEnv('TT_CHANNEL') || '',
    channelCache: join(homedir(), '.cache', PRODUCT, 'channel', 'src'),
  });
  return roots.find((r) => existsSync(join(r, rel))) || null;
}

function refreshNotifyHooks() {
  const root = shippedRoot(NOTIFY_HOOKS_INSTALLER);
  const plan = notifyHooksRefreshPlan({ isMac: IS_MAC, srcRoot: root || '', env: process.env });
  if (!plan) {
    console.warn(`  ⚠ notify hooks NOT refreshed: no ${NOTIFY_HOOKS_INSTALLER} in this release's source.`);
    return false;
  }
  try { run('/bin/bash', [plan.path], { env: plan.env }); return true; }
  catch (e) {
    console.warn(`  ⚠ notify hook refresh failed (${e.message}) — the rest of the update stands, but`);
    console.warn(`    ~/.local/bin/termtether-claude-notify may be an older copy. Re-run by hand: bash ${plan.path}`);
    return false;
  }
}

function refreshHelpers() {
  const script = helperInstallerName(IS_MAC);
  const containerDir = shippedContainer(script);
  if (!containerDir) {
    console.warn(`  ⚠ helpers NOT refreshed: no ${script} in this release's source.`);
    console.warn(`    A box on an older layout may still run a helper from install day — check with \`${CLI_NAME} doctor\`.`);
    return false;
  }
  const plan = helperRefreshPlan({ isMac: IS_MAC, containerDir });
  const env = { ...process.env, ...plan.env };
  if (IS_MAC) env.TT_CONN_DIR = join(INSTALL_ROOT, 'connector');
  try { run('/bin/bash', [plan.path], { env }); return true; }
  catch (e) {
    console.warn(`  ⚠ helper refresh failed (${e.message}) — the rest of the update stands, but this box may`);
    console.warn(`    still run an older helper. Re-run by hand: bash ${plan.path}`);
    return false;
  }
}

function installSourceSigningPub() {
  const barDir = join(INSTALL_ROOT, 'mobilebar');
  if (!existsSync(barDir)) return false;
  const dest = join(barDir, 'source-signing.pub');
  const roots = shippedSrcRoots({
    srcEnv: process.env.TERMTETHER_SRC || '',
    installRoot: INSTALL_ROOT,
    channel: readEnv('TT_CHANNEL') || '',
    channelCache: join(homedir(), '.cache', PRODUCT, 'channel', 'src'),
  });
  for (const r of roots) {
    const k = join(r, 'install', 'source-signing.pub');
    if (!existsSync(k)) continue;
    try { copyFileSync(k, dest); return true; }
    catch (e) {
      console.warn(`  ⚠ could not install source-signing.pub (${e.message}) — this box will refuse every signed pin set`);
      return false;
    }
  }
  console.warn('  ⚠ no install/source-signing.pub in this release\'s source — this box will refuse every signed pin set');
  return false;
}

async function finishUpdate() {
  console.log('==> checking config (owner pin)');
  try { await ensureConfig(); } catch (e) { console.log('  config check skipped:', e.message); }
  console.log("==> reconciling relay.env with this box's own state");
  try { reconcileRelayEnv(); } catch (e) { console.log('  relay.env reconcile skipped:', e.message); }
  console.log('==> applying session-key pin from signed pin set');
  try { await applySessionPinFromPinset(); } catch (e) { console.log('  session pin apply skipped:', e.message); }
  console.log('==> refreshing helper scripts (~/.local/bin)');
  const refreshed = refreshHelpers();
  if (IS_MAC) {
    console.log('==> refreshing notify hooks (~/.local/bin/termtether-*notify)');
    refreshNotifyHooks();
  }
  installSourceSigningPub();
  console.log('==> restarting services');
  const quiet = { stdio: ['ignore', 'inherit', 'ignore'] };
  if (IS_MAC) tryRun('pkill', ['-f', join(INSTALL_ROOT, 'mobilebar', 'proxy.mjs')], quiet);
  else for (const s of RESTART_UNITS) { tryRun('systemctl', ['--user', 'restart', `${s}.service`], quiet) || tryRun('sudo', ['systemctl', 'restart', `${s}.service`], quiet); }
  let boxMcpCode = null;
  if (IS_MAC) {
    console.log('==> box MCP (LaunchAgent)');
    try {
      boxMcpCode = await boxMcpMain(['install'], { product: PRODUCT, configDir: CONFIG_DIR, installRoot: INSTALL_ROOT, home: process.env.TT_HOME || homedir(), cliName: CLI_NAME, healthTries: 15 });
    } catch (e) { boxMcpCode = INSTALL_EXIT.failed; console.log(`  box MCP step skipped: ${e.message}`); }
  }
  console.log(`\n${updateDoneLine({ cliName: CLI_NAME, isMac: IS_MAC, boxMcpCode })}`);
  const mcpHint = updateHintLine({ product: PRODUCT, configDir: CONFIG_DIR, home: process.env.TT_HOME || homedir(), cliName: CLI_NAME });
  if (mcpHint) console.log(mcpHint);
  try {
    const r = termDaemonCheck();
    if (r.degraded) { console.log(''); for (const l of r.lines) console.log(l); }
    const g = helperGateCheck({ state: r.state, port: r.port, refreshed });
    for (const l of g.lines) console.log(l);
    if (g.exposed) writeTermNotice(exposedNotice({ exposed: true, port: r.port, cliName: CLI_NAME, key: randomBytes(8).toString('hex') }));
    else clearTermNotice('tcp-exposed');
  } catch { /* empty */ }
}

function updateInstallerEnv(env, resultFile) {
  const out = { ...env, TT_UPDATE: '1', RELAY_BASE_DOMAIN: BASE, [UPDATE_RESULT_ENV]: resultFile };
  if (env.TT_AUTO_UPDATE) delete out.TERMTETHER_YES;
  return out;
}

async function syncWhenCurrent() {
  try {
    await syncConfigWhenCurrent({
      readRelay: () => (existsSync(RELAY_ENV) ? readFileSync(RELAY_ENV, 'utf8') : ''),
      ensureConfig: () => ensureConfig(),
      restart: () => restartProxy(),
    });
  } catch (e) { console.log('  config check skipped:', e && e.message); }
}

async function update() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1;
  if (uid === 0) { console.error(`${CLI_NAME}: run \`${CLI_NAME} update\` as your user, not root`); process.exit(1); }
  const unattendedDropped = scrubUnattendedEnv(process.env);
  if (unattendedDropped.length && !IS_UPDATE_PHASE2) console.log(scrubbedLine(unattendedDropped, CLI_NAME));
  if (IS_UPDATE_PHASE2) { await finishUpdate(); return; }
  if (IS_MAC) { await macUpdate(); return; }
  console.log(`==> updating ${CLI_NAME} from https://${BASE} …`);
  const SRC = process.env.TERMTETHER_SRC || join(INSTALL_ROOT, 'src');
  const localInstaller = join(SRC, 'install.sh');
  const runPinnedInstaller = async (installer) => {
    const step = withPrivateTmpDir('termtether-update-', (dir) => {
      const tmpInstaller = stageFile(installer, dir, 'install.sh');
      const resultFile = join(dir, 'result');
      return runUpdateStep(() => run('/bin/bash', [tmpInstaller], { env: updateInstallerEnv(process.env, resultFile) }), { cliName: CLI_NAME, resultFile });
    });
    if (step.current) await syncWhenCurrent();
    if (step.done) process.exit(step.code);
  };
  if (existsSync(localInstaller)) {
    await runPinnedInstaller(localInstaller);
  } else {
    const manual = () => console.error(`  ${CLI_NAME}: no verified installer to run. To reinstall by hand, review and run:\n    curl --proto '=https' --tlsv1.2 -fsSL https://${BASE}/install -o install.sh && less install.sh && bash install.sh`);
    console.log(`==> no local installer at ${localInstaller} — fetching the signed bundle and verifying it against the pinned release key`);
    const floor = macUpdateFloor();
    const current = floor && floor !== String(process.env.TT_MIN_VERSION || '').trim() ? macInstalledVersion() : '';
    let fetched = null;
    const pre = runUpdateStep(() => { fetched = fetchChannelSrc(`https://${BASE}/install`, floor, current); }, { cliName: CLI_NAME, label: 'bootstrap source check' });
    if (pre.done) { manual(); process.exit(pre.code); }
    if (fetched === null) { await syncWhenCurrent(); process.exit(0); }
    const verifiedInstaller = join(fetched, 'install.sh');
    if (!existsSync(verifiedInstaller)) { console.error(`${CLI_NAME}: the verified bundle carries no install.sh — refusing`); manual(); process.exit(1); }
    await runPinnedInstaller(verifiedInstaller);
  }
  const status = reexecNewCli(join(INSTALL_ROOT, 'connector', 'termtether.mjs'));
  if (status !== null) process.exit(status);
  console.warn(`  ⚠ no updated CLI to hand over to — finishing with the running (older) ${CLI_NAME}.`);
  await finishUpdate();
}

async function macUpdate() {
  const ROOT = INSTALL_ROOT;
  const barDir = join(ROOT, 'mobilebar');
  const cliDir = join(ROOT, 'connector');
  if (!existsSync(barDir)) { console.error(`${CLI_NAME}: ${barDir} not found — run the full installer (setup-macos.sh, needs sudo) once first`); process.exit(1); }
  console.log(`==> updating ${CLI_NAME} from https://${BASE} … (code-only, no sudo)`);
  const ch = (readEnv('TT_CHANNEL') || '').trim();
  const floor = macUpdateFloor();
  if (floor) console.log(`  update floor: ${floor} (older or equal releases are refused; TT_ALLOW_DOWNGRADE=1 waives a DERIVED floor)`);
  const current = floor && floor !== String(process.env.TT_MIN_VERSION || '').trim() ? macInstalledVersion() : '';
  let src = null;
  const step = runUpdateStep(() => {
    src = ch.startsWith('local:')
      ? ch.slice('local:'.length)
      : fetchChannelSrc((/^https?:\/\//.test(ch) ? ch : `https://${BASE}/install`).replace(/\/+$/, ''), floor, current);
  }, { cliName: CLI_NAME, label: 'channel source check' });
  if (step.done) process.exit(step.code);
  if (src === null) { await syncWhenCurrent(); return; }
  const c = join(src, 'container');
  if (!existsSync(join(c, 'mobilebar', 'proxy.mjs'))) { console.error(`${CLI_NAME}: verified source at ${src} has no container/mobilebar — aborting`); process.exit(1); }
  for (const f of [...cliFilesFrom((n) => readFileSync(join(c, n), 'utf8')), 'VERSION']) {
    const s = join(c, f); try { if (existsSync(s)) copyFileSync(s, join(cliDir, f)); } catch (e) { console.log(`  (skip ${f}: ${e.message})`); }
  }
  console.log(`==> deploying proxy code -> ${barDir}`);
  run('cp', ['-a', join(c, 'mobilebar') + '/.', barDir + '/']);
  try {
    runBash([
      '. "$1"',
      'command -v tt_prune_stale >/dev/null || { echo "  (this source has no tt_prune_stale — skipping the prune)"; exit 0; }',
      'tt_prune_stale "$2" "$3"',
    ].join('\n'), [join(c, 'product.sh'), barDir, join(c, 'mobilebar')]);
  } catch (e) { console.log(`  ⚠ stale-module prune failed (${e.message}) — ${barDir} may still hold retired modules`); }
  try { const v = join(c, 'VERSION'); if (existsSync(v)) copyFileSync(v, join(barDir, 'VERSION')); } catch (e) { console.log(`  (skip VERSION: ${e.message})`); }
  try { const k = join(src, 'install', 'source-signing.pub'); if (existsSync(k)) copyFileSync(k, join(barDir, 'source-signing.pub')); } catch (e) { console.log(`  (skip source-signing.pub: ${e.message})`); }
  tryRun('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: barDir, stdio: 'ignore' });
  try {
    runBash([
      '. "$1"',
      'command -v tt_ndc_install >/dev/null || exit 0',
      'tt_ndc_install "$2" "$3"',
    ].join('\n'), [join(c, 'product.sh'), barDir, process.execPath]);
  } catch (e) { console.log(`  ⚠ node-datachannel prebuild step failed (${e.message}) — WebRTC may be disabled`); }
  const status = reexecNewCli(join(cliDir, 'termtether.mjs'));
  if (status !== null) process.exit(status);
  console.warn(`  ⚠ no updated CLI to hand over to — finishing with the running (older) ${CLI_NAME}.`);
  await finishUpdate();
}

const SOURCE_SIGNING_PUB = `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEJ4w81P2nNPuAAdUYCrw4YcIs3jp9
FBgH/T2pVterp+WLgc1i+uJ4Pd7ex0riLFB89ILiYD3QoVJ8VHvRs/oGxQ==
-----END PUBLIC KEY-----`;

function macInstalledVersion() {
  try { return readFileSync(join(INSTALL_ROOT, 'connector', 'VERSION'), 'utf8').trim(); } catch { return ''; }
}
function macUpdateFloor() {
  let storedJson = ''; try { storedJson = readFileSync(join(CONFIG_DIR, 'release-floor.json'), 'utf8'); } catch { /* empty */ }
  let installed = ''; try { installed = readFileSync(join(INSTALL_ROOT, 'connector', 'VERSION'), 'utf8'); } catch { /* empty */ }
  if (relman && typeof relman.updateFloor === 'function') return relman.updateFloor({ env: process.env, storedJson, installed });
  return String(process.env.TT_MIN_VERSION || '').trim();
}

function fetchChannelSrc(urlbase, minVersion = String(process.env.TT_MIN_VERSION || ''), installed = '') {
  const cache = join(homedir(), '.cache', PRODUCT, 'channel');
  console.log(`  channel: fetching ${urlbase}/source.tgz …`);
  let u; try { u = new URL(urlbase); } catch { u = null; }
  if (!u || !/^https?:$/.test(u.protocol)) { console.error(`${CLI_NAME}: TT_CHANNEL is not an http(s) URL — refusing to fetch from it`); process.exit(1); }
  runBash([
    'set -euo pipefail',
    'TT_UMASK0=$(umask); umask 077',
    'CACHE=$1; URL=$2',
    'rm -rf "$CACHE"; mkdir -p "$CACHE/dl" "$CACHE/src"',
    'curl --proto-redir =https --tlsv1.2 -fsSL "$URL/source.tgz" -o "$CACHE/dl/source.tgz"',
    'curl --proto-redir =https --tlsv1.2 -fsSL "$URL/source.tgz.sig" -o "$CACHE/dl/source.tgz.sig"',
    'printf \'%s\\n\' "$3" > "$CACHE/dl/pub.pem"',
    'command -v openssl >/dev/null || { echo "termtether: openssl required to verify the channel source" >&2; exit 1; }',
    'openssl dgst -sha256 -verify "$CACHE/dl/pub.pem" -signature "$CACHE/dl/source.tgz.sig" "$CACHE/dl/source.tgz" >/dev/null \\',
    '  || { echo "termtether: channel source SIGNATURE VERIFICATION FAILED — refusing to update from a possibly-tampered source" >&2; exit 1; }',
    'TIER=$4; MINV=$5; INST=$6',
    'curl --proto-redir =https --tlsv1.2 -fsSL "$URL/source.manifest.json"     -o "$CACHE/dl/m.json" 2>/dev/null || :',
    'curl --proto-redir =https --tlsv1.2 -fsSL "$URL/source.manifest.json.sig" -o "$CACHE/dl/m.sig"  2>/dev/null || :',
    '[ -s "$CACHE/dl/m.json" ] && [ -s "$CACHE/dl/m.sig" ] \\',
    '  || { echo "termtether: this channel publishes no signed release manifest — refusing to install a bundle with no version or tier binding" >&2; exit 1; }',
    'openssl dgst -sha256 -verify "$CACHE/dl/pub.pem" -signature "$CACHE/dl/m.sig" "$CACHE/dl/m.json" >/dev/null \\',
    '  || { echo "termtether: release manifest SIGNATURE VERIFICATION FAILED — refusing this bundle" >&2; exit 1; }',
    'mfield() { grep -o "\\"$1\\":\\"[^\\"]*\\"" "$CACHE/dl/m.json" | head -1 | sed "s/^\\"$1\\":\\"//; s/\\"$//"; }',
    'MPURPOSE=$(mfield purpose); MTIER=$(mfield tier); MVER=$(mfield version); MSHA=$(mfield sha256)',
    '[ "$MPURPOSE" = "agent-release" ] \\',
    '  || { echo "termtether: the signed document is a \'$MPURPOSE\', not an agent release — refusing" >&2; exit 1; }',
    '[ "$MTIER" = "$TIER" ] \\',
    '  || { echo "termtether: this bundle is built for \'$MTIER\' but this box is on \'$TIER\' — a cross-tier bundle is never installed" >&2; exit 1; }',
    'GOT=$(openssl dgst -sha256 -r "$CACHE/dl/source.tgz" | cut -d" " -f1)',
    '[ -n "$MSHA" ] && [ "$GOT" = "$MSHA" ] \\',
    '  || { echo "termtether: source.tgz is NOT the bundle this manifest describes — refusing" >&2; exit 1; }',
    'if [ -n "$MINV" ]; then',
    '  if [ -n "$INST" ] && [ "$INST" = "$MVER" ]; then echo "termtether: already on $MVER — nothing to update."; printf "current\\n" > "$CACHE/current"; exit 0; fi',
    '  vkey() { case "$1" in *[!0-9.]*) return 1;; [0-9][0-9][0-9][0-9].[0-9][0-9].[0-9][0-9]*) ;; *) return 1;; esac; n=$(printf "%s" "$1" | tr -d "."); printf "%s %s" "$(printf "%s" "$n" | cut -c1-8)" "$(printf "%s" "$n" | cut -c9- | sed "s/^0*//; s/^$/0/")"; }',
    '  A=$(vkey "$MVER") && B=$(vkey "$MINV") \\',
    '    || { echo "termtether: cannot compare version \'$MVER\' with \'$MINV\' — refusing rather than guessing" >&2; exit 1; }',
    '  AD=$(printf "%s" "$A" | cut -d" " -f1); AS=$(printf "%s" "$A" | cut -d" " -f2)',
    '  BD=$(printf "%s" "$B" | cut -d" " -f1); BS=$(printf "%s" "$B" | cut -d" " -f2)',
    '  [ "$AD" -gt "$BD" ] || { [ "$AD" -eq "$BD" ] && [ "$AS" -gt "$BS" ]; } \\',
    '    || { echo "termtether: $MVER is not NEWER than the $MINV this box has already accepted (a downgrade) — refusing" >&2; exit 1; }',
    'fi',
    'umask "$TT_UMASK0"',
    'tar xz -C "$CACHE/src" -f "$CACHE/dl/source.tgz"',
    'echo "  channel: source.tgz + release manifest verified ✓ ($MTIER $MVER) + extracted"',
  ].join('\n'), [cache, urlbase, SOURCE_SIGNING_PUB, String(BASE || '').toLowerCase(), String(minVersion || ''), String(installed || '')]);
  if (existsSync(join(cache, 'current'))) return null;
  return join(cache, 'src');
}
function status() {
  let env = ''; try { env = readFileSync(RELAY_ENV, 'utf8'); } catch { /* empty */ }
  const g = (k) => { const m = env.match(new RegExp(`^${k}=(.*)$`, 'm')); return m ? m[1].trim() : ''; };
  const active = IS_MAC ? 'n/a' : unitState();
  if (!env) { console.log(`${CLI_NAME}  (no ${RELAY_ENV})`); return; }
  console.log(`${CLI_NAME.padEnd(16)} ${active.padEnd(9)} handle=${g('TT_HANDLE') || '-'}  base=${g('RELAY_BASE_DOMAIN') || '-'}  owner=${g('TT_OWNER') ? showInfra(g('TT_OWNER')) : '-'}`);
  const collab = collabStatusLine(g('TT_HANDLE'), g('RELAY_BASE_DOMAIN') || BASE, join(CONFIG_DIR, 'github-identity.json'));
  if (collab) console.log(collab);
  if (active === 'active' && configOutrunsProxy(mtimeMs(RELAY_ENV), proxyStartedMs())) {
    console.log(`  ⚠ the RUNNING proxy started before ${RELAY_ENV} was last written — it is serving the older config.`);
    console.log(`    apply it:  ${restartHint()}`);
  }
}
function collabStatusLine(handle, base, file) {
  let rec = null;
  try { rec = JSON.parse(readFileSync(file, 'utf8')); } catch { return ''; }
  if (!rec || typeof rec !== 'object' || !Array.isArray(rec.users) || !rec.users.includes('collab')) return '';
  const login = typeof rec.login === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(rec.login) ? rec.login : '';
  const h = /^[a-z0-9-]{1,39}$/.test(String(handle || '')) ? handle : '-';
  return `  collab: on  peers open/join with handle=${h} on ${showInfra(String(base || '-'))}${login ? `  (box key published under GitHub @${login}: checked by the peer, not the address)` : ''}`;
}
const configOutrunsProxy = (envMs, procMs) => Number.isFinite(envMs) && Number.isFinite(procMs) && envMs > procMs;
const mtimeMs = (f) => { try { return statSync(f).mtimeMs; } catch { return NaN; } };
function proxyStartedMs() {
  if (IS_MAC) return NaN;
  try {
    const pid = output('systemctl', ['--user', 'show', '-p', 'MainPID', '--value', `${PROXY_UNIT}.service`]);
    if (!/^[1-9][0-9]*$/.test(pid)) return NaN;
    return statSync(`/proc/${pid}`).ctimeMs;
  } catch { return NaN; }
}
function parseActiveEnter(text) {
  let s = String(text || '').trim().split('\n')[0].trim();
  const eq = s.indexOf('=');
  if (eq > 0 && !s.slice(0, eq).includes(' ')) s = s.slice(eq + 1).trim();
  if (s.startsWith('@')) s = s.slice(1);
  if (!s || s === 'n/a' || s === '0') return NaN;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (!(n > 0)) return NaN;
    return n > 1e14 ? n / 1000 : n * 1000;
  }
  const sec = output('date', ['-d', s, '+%s'], { env: { ...process.env, LC_ALL: 'C' } });
  if (!/^[1-9][0-9]*$/.test(sec)) return NaN;
  return Number(sec) * 1000;
}
function parseActiveEnterState(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 2) return lines[0] === 'active' ? parseActiveEnter(lines[1]) : NaN;
  if (lines.length === 1 && !/^(active|inactive|failed|activating|deactivating)$/.test(lines[0])) return parseActiveEnter(lines[0]);
  return NaN;
}
function parseLaunchdPid(text) {
  const m = /^\s*pid\s*=\s*([1-9][0-9]*)\s*$/m.exec(String(text || ''));
  return m ? m[1] : '';
}
function parsePsLstart(text) {
  const s = String(text || '').trim();
  if (!/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) +[0-9]{1,2} [0-9]{2}:[0-9]{2}:[0-9]{2} [0-9]{4}$/.test(s)) return NaN;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : NaN;
}
function proxyActiveEnterMs() {
  if (IS_MAC) return launchdProxyStartedMs();
  const unit = `${PROXY_UNIT}.service`;
  for (const args of [
    ['--user', 'show', '--timestamp=unix', '-p', 'ActiveState', '-p', 'ActiveEnterTimestamp', '--value', unit],
    ['show', '--timestamp=unix', '-p', 'ActiveState', '-p', 'ActiveEnterTimestamp', '--value', unit],
    ['--user', 'show', '-p', 'ActiveState', '-p', 'ActiveEnterTimestamp', '--value', unit],
    ['show', '-p', 'ActiveState', '-p', 'ActiveEnterTimestamp', '--value', unit],
  ]) {
    const parsed = parseActiveEnterState(output('systemctl', args));
    if (Number.isFinite(parsed)) return parsed;
  }
  return NaN;
}
function launchdProxyStartedMs() {
  const pid = parseLaunchdPid(output('launchctl', ['print', `system/${MAC_LABEL}`]));
  if (!pid) return NaN;
  return parsePsLstart(output('ps', ['-o', 'lstart=', '-p', pid], { env: { ...process.env, LC_ALL: 'C' } }));
}

async function cert(force = false) {
  const handle = process.env.TT_HANDLE || readEnv('TT_HANDLE');
  const cred = process.env.TT_CONNECTOR_CRED || readEnv('TT_CONNECTOR_CRED');
  if (!handle || !cred) { console.error(NOT_ENROLLED_ADVICE); return false; }
  if (!force) {
    const st = certStatus();
    if (st.present && st.daysLeft > RENEW_BEFORE_DAYS) { console.log(`cert healthy (${st.daysLeft}d left) — no renewal needed.`); return 'ok'; }
  }
  const domain = `${handle}.${BASE}`;
  const tlsDir = join(dirname(RELAY_ENV), 'tls');
  mkdirSync(tlsDir, { recursive: true, mode: 0o700 });
  const keyPath = join(tlsDir, 'privkey.pem'), csrPath = join(tlsDir, 'csr.pem'), certPath = join(tlsDir, 'fullchain.pem');
  const quiet = { stdio: ['ignore', 'ignore', 'inherit'] };
  if (!existsSync(keyPath)) run('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', keyPath], quiet);
  chmodSync(keyPath, 0o600);
  run('openssl', ['req', '-new', '-key', keyPath, '-subj', `/CN=${domain}`, '-out', csrPath], quiet);
  const r = await fetch(`${AUTH}/__acme/order?handle=${encodeURIComponent(handle)}`, {
    method: 'POST', headers: { 'X-TT-Cred': cred, 'X-TT-Csr': Buffer.from(readFileSync(csrPath, 'utf8')).toString('base64url') },
  });
  const body = await r.text();
  if (r.status === 503) return 'retired';
  if (!r.ok) { console.error(`cert order failed (${r.status}): ${showInfra(body)}`); return false; }
  let out;
  try { out = JSON.parse(body); } catch { throw new Error('cert order answered with a body that is not JSON'); }
  writeFileSync(certPath, out.cert, { mode: 0o644 });
  console.log(`\n✓ cert for ${domain} saved -> ${certPath}${out.staging ? '   (LE STAGING — not browser-trusted yet)' : ''}`);
  console.log(`  private key: ${keyPath} — generated locally, never sent to the broker.`);
  return 'issued';
}
async function enableE2E() {
  try { const r = await cert(); if (r) return r; } catch (e) { console.log('  cert step skipped:', e.message); }
  return false;
}

const normLogin = (s) => { s = String(s || '').trim().toLowerCase(); return s && (s.includes(':') ? s : 'github:' + s); };
async function getAuthz(handle, cred) {
  const r = await fetch(`${AUTH}/__authz?handle=${encodeURIComponent(handle)}`, { headers: { 'x-tt-cred': cred } });
  if (!r.ok) throw new Error('authz ' + r.status);
  const body = await r.text();
  try { return JSON.parse(body); } catch { throw new Error('authz answered with a body that is not JSON'); }
}
const mayPinTrustRoot = ({ ownerAuthenticated, optIn }) => !!ownerAuthenticated || !!optIn;

const bindPromptText = (kind) => [
  kind === 'off'
    ? '\n  TermTether\'s answer would turn handle-bind OFF on this box: a sign-in token minted for ANOTHER box would be accepted here.'
    : '\n  TermTether\'s answer would REPLACE this box\'s handle-bind key (which decides which sign-in tokens count as minted for this box).',
  '  Accept it only if you know TermTether made this change on purpose. Accept? [y/N] ',
].join('\n');

const TEST_IDP_HOST_RE = /^id-test\./i;
const TEST_TIER_BASE = 'termtether.test';
const TEST_APEXES = [TEST_TIER_BASE];

const isTestIdpIssuer = (iss) => {
  let host = '';
  try { host = new URL(String(iss || '')).hostname.toLowerCase().replace(/\.+$/, ''); } catch { return false; }
  return TEST_IDP_HOST_RE.test(host) || host === TEST_TIER_BASE || host.endsWith('.' + TEST_TIER_BASE);
};

const mayPinIssuer = (iss, relayBase) => !isTestIdpIssuer(iss) || TEST_APEXES.includes(String(relayBase || '').trim().toLowerCase());

async function loadOidcTofu() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'oidc-tofu.mjs')).href, new URL('./mobilebar/oidc-tofu.mjs', import.meta.url).href]) {
    try { return await import(u); } catch { /* empty */ }
  }
  return null;
}

async function loadSaasOidcPin() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'saas-oidc-pin.mjs')).href, new URL('./mobilebar/saas-oidc-pin.mjs', import.meta.url).href]) {
    try { return await import(u); } catch { /* empty */ }
  }
  return null;
}

async function ensureConfig(autoLogin = true, opts = {}) {
  const handle = readEnv('TT_HANDLE'), cred = readEnv('TT_CONNECTOR_CRED');
  if (!handle || !cred) { console.log(`  (${NOT_ENROLLED_ADVICE})`); return; }
  const az = await getAuthz(handle, cred);
  const mayPin = mayPinTrustRoot({ ownerAuthenticated: opts.ownerAuthenticated, optIn: !isUnattended(process.env) && /^(1|true|yes|on)$/i.test(process.env.TT_PIN_FROM_AUTHZ || '') });
  const pinNote = `run \`${CLI_NAME} login ${handle}\` (GitHub device flow) so the box learns this from an owner-authenticated step, not from infra`;
  const ownerSub = normLogin(readEnv('TT_OWNER') || az.owner || '');
  const link = readEnv('TT_OWNER') ? '' : await ownerLinkPin();
  if (!ownerSub && !link) { console.log('  ⚠ registry returned no owner — cannot pin safely; run `' + CLI_NAME + ' login ' + handle + '` to pin the owner'); return; }
  if (link === null) {
    console.warn(`  ⚠ owner is NOT pinned, and mobilebar/owner-tofu.mjs did not load to check for a GitHub link.`);
    console.warn(`    Not taking the owner from /__authz on a box that may be linked — run \`${CLI_NAME} update\`.`);
    return;
  }
  if (!readEnv('TT_OWNER') && !link) {
    if (opts.ownerFromAuthz === false) throw new Error(`no owner pinned after login, and /__authz may not choose one on this box (owner check: ${CLI_NAME} status)`);
    if (!mayPin) {
      console.warn(`  ⚠ owner is NOT pinned, and the only value available came from /__authz (infra, untrusted).`);
      console.warn(`    Refusing to let a background ${'`update`/`doctor`'} choose who owns this box — ${pinNote}.`);
      console.warn(`    (Set TT_PIN_FROM_AUTHZ=1 to accept the registry's answer for an automated enroll.)`);
      return;
    }
    writeRelayEnv((env, set) => set(env, 'TT_OWNER', ownerSub));
    console.log(`  ✓ pinned owner: ${showInfra(ownerSub)}   ← trust root, from ${opts.ownerAuthenticated ? 'this owner-authenticated login' : 'TT_PIN_FROM_AUTHZ'}`);
  } else {
    console.log(link ? `  ✓ config OK (owner pinned by the GitHub link, ${link}; \`${CLI_NAME} login ${handle}\` writes it as TT_OWNER)` : '  ✓ config OK (owner pinned)');
  }

  if (!(az.oidc && az.oidc.issuer && az.oidc.aud)) {
    if (mayPin && !readEnv('TT_OIDC_ISSUER')) {
      throw new Error('/__authz returned no OIDC issuer/aud; refusing to boot without a trust root');
    }
    return;
  }
  if (az.oidc && az.oidc.issuer && az.oidc.aud) {
    const pins = []; const pin = (k, v) => pins.push([k, v]); let mismatch = false; let refusedSaaSOidc = false;
    const curIss = readEnv('TT_OIDC_ISSUER'), curAud = readEnv('TT_OIDC_AUD');
    const fileBase = readEnv('RELAY_BASE_DOMAIN') || BASE;
    if (!mayPinIssuer(az.oidc.issuer, BASE) || !mayPinIssuer(az.oidc.issuer, fileBase)) {
      const shownBase = mayPinIssuer(az.oidc.issuer, BASE) ? fileBase : BASE;
      console.warn(`  ⚠ /__authz offered a TEST IdP issuer (${showInfra(az.oidc.issuer)}) to a box on ${shownBase} — REFUSING to pin it.`);
      console.warn(`    The test IdP mints identities with no human in the loop; it is only valid for a throwaway box on a test apex.`);
      console.warn(`    This box keeps ${curIss ? `its pinned issuer (${showInfra(curIss)})` : 'no issuer'} and is unchanged. If you meant to point`);
      console.warn(`    at the test control plane, you are running against the wrong one — check the URL.`);
      return;
    }
    const needsFirstPin = !curIss || !curAud;
    if (needsFirstPin && !mayPin) {
      console.warn(`  ⚠ OIDC issuer/aud are NOT pinned, and /__authz (infra, untrusted) is the only source.`);
      console.warn(`    Refusing to establish the trust root from a background run — ${pinNote}.`);
      console.warn(`    (Set TT_PIN_FROM_AUTHZ=1 to accept the registry's answer for an automated enroll.)`);
      console.warn(`    Until pinned, the box cannot verify OIDC tokens and will deny connections — failing closed on purpose.`);
      return;
    }
    const saasOidc = await loadSaasOidcPin();
    if (!saasOidc) throw new Error(`cannot load mobilebar/saas-oidc-pin.mjs from ${INSTALL_ROOT} — refusing to judge the OIDC trust root; run \`${CLI_NAME} update\``);
    const saasTier = saasOidc.tierKey(BASE);
    if (saasTier && needsFirstPin && !saasOidc.pairMatches(BASE, az.oidc.issuer, az.oidc.aud)) {
      refusedSaaSOidc = true;
      console.warn(`  ⚠ /__authz offered an OIDC issuer this ${saasTier} release does not bake — the offered issuer was refused.`);
      console.warn('    Nothing was written, and the proxy is not restarted onto it.');
      if (opts.ownerAuthenticated && !curIss) throw new Error(`the offered OIDC issuer was refused for ${saasTier}; nothing was written`);
    } else {
      const oidcTofu = await loadOidcTofu();
      if (!oidcTofu) throw new Error(`cannot load mobilebar/oidc-tofu.mjs from ${INSTALL_ROOT} — refusing to judge the OIDC trust root; run \`${CLI_NAME} update\``);
      const rotated = oidcTofu.trustRootChanges({ TT_OIDC_ISSUER: curIss, TT_OIDC_AUD: curAud }, az.oidc);
      if (rotated.length && !(await oidcTofu.confirmChange(rotated, opts.oidcConfirm))) {
        mismatch = true;
        if (opts.ownerAuthenticated) {
          for (const l of oidcTofu.refusalLines(rotated, { handle, cliName: CLI_NAME, restartHint: restartHint() })) console.error(l);
          throw new Error('the new OIDC trust root was not confirmed on this box');
        }
      } else {
        if (!curIss) pin('TT_OIDC_ISSUER', az.oidc.issuer);
        if (!curAud) pin('TT_OIDC_AUD', az.oidc.aud);
        for (const c of rotated) pin(c.key, c.to);
      }
    }
    const curBind = readEnv('TT_OIDC_BIND_JWK');
    const wantBind = String(az.oidc.bindJwk || '').trim();
    const drops = []; const drop = (k) => drops.push(k);
    let keptBind = false, refusedBind = false, unconfirmedBind = '', saasBindMiss = false;
    const bindMoveOk = async (kind) => {
      if (!opts.ownerAuthenticated) return true;
      const c = opts.bindConfirm || {};
      if (c.accept === true) return true;
      if (typeof c.ask !== 'function') { unconfirmedBind = kind; return false; }
      let yes = false;
      try { yes = (await c.ask(bindPromptText(kind))) === true; } catch { yes = false; }
      if (!yes) unconfirmedBind = kind;
      return yes;
    };
    if (wantBind) {
      if (!curBind) {
        const fill = saasOidc.bindFill(BASE, wantBind);
        if (fill.fill) pin('TT_OIDC_BIND_JWK', fill.value);
        else saasBindMiss = true;
      }
      else if (curBind !== wantBind) { if (mayPin && await bindMoveOk('rotate')) pin('TT_OIDC_BIND_JWK', wantBind); else if (!mayPin) refusedBind = true; }
    } else if (curBind) {
      if (mayPin && await bindMoveOk('off')) drop('TT_OIDC_BIND_JWK');
      else if (!mayPin) keptBind = true;
    } else if (saasTier) saasBindMiss = true;
    const curHdnAud = readEnv('TT_HDN_AUD');
    const wantHdnAud = String(az.oidc.hdnAud || '').trim();
    let keptHdnAud = false;
    if (wantHdnAud) { if (curHdnAud !== wantHdnAud) pin('TT_HDN_AUD', wantHdnAud); }
    else if (curHdnAud) {
      if (mayPin) drop('TT_HDN_AUD');
      else keptHdnAud = true;
    }
    const effHdnAudBefore = proxyCfg('TT_HDN_AUD');
    if (pins.length || drops.length) {
      writeRelayEnv((env, set, unset) => {
        let e = pins.reduce((acc, [k, v]) => set(acc, k, v), env);
        for (const k of drops) e = unset(e, k);
        return e;
      });
      const wroteTrust = pins.some(([k]) => k === 'TT_OIDC_ISSUER' || k === 'TT_OIDC_AUD');
      const wroteBind = pins.some(([k]) => k === 'TT_OIDC_BIND_JWK');
      if (wroteTrust || (wroteBind && !refusedSaaSOidc)) {
        console.log('  ✓ pinned OIDC trust root at enroll:');
        console.log(`      issuer: ${showInfra(az.oidc.issuer)}`);
        console.log(`      aud:    ${showInfra(az.oidc.aud)}`);
      } else if (wroteBind) {
        console.log('  ✓ pinned TT_OIDC_BIND_JWK — the handle-bind key baked in this release');
      }
      if (pins.some(([k]) => k === 'TT_HDN_AUD')) {
        console.log(`  ✓ pinned TT_HDN_AUD origin: ${showInfra(wantHdnAud)}  (tt-hdn wrappers must be minted for this origin)`);
        console.log(`    apply it:  ${restartHint()}`);
      }
      if (drops.includes('TT_OIDC_BIND_JWK')) {
        console.log('  ⚠ cleared TT_OIDC_BIND_JWK — handle-bind is OFF: a sign-in token minted for another box is now accepted here.');
        console.log('    If you did not mean to withdraw handle-bind, treat this as a possible control-plane compromise.');
        console.log(`    apply it:  ${restartHint()}`);
      }
      if (drops.includes('TT_HDN_AUD')) {
        console.log('  ✓ cleared TT_HDN_AUD — infra serves no origin for this box; tt-hdn wrappers are checked on their handle only');
        console.log(`    apply it:  ${restartHint()}`);
      }
      if (proxyCfg('TT_HDN_AUD') !== effHdnAudBefore) hdnAudPendingRestart = true;
    }
    if (keptHdnAud) {
      console.warn(`  ⚠ /__authz served no origin for this box — KEEPING the pinned TT_HDN_AUD (${showInfra(curHdnAud)}).`);
      console.warn('    Clearing it would let a sign-in wrapper minted at ANOTHER box\'s origin be replayed at this one,');
      console.warn('    so infra may not switch it off from a background run.');
      console.warn(`    If sign-ins now fail and the origin was withdrawn on purpose, run \`${CLI_NAME} login ${handle}\` on this box to clear it.`);
    }
    if (keptBind) {
      console.warn('  ⚠ /__authz served no handle-bind key — KEEPING the pinned TT_OIDC_BIND_JWK (hdn-bind stays on).');
      console.warn('    Turning handle-bind off would let a sign-in token minted for ANOTHER box be replayed at this one,');
      console.warn('    so infra may not switch it off from a background run.');
      console.warn(`    If sign-ins now fail and handle-bind was withdrawn on purpose, run \`${CLI_NAME} login ${handle}\` on this box to clear it.`);
    }
    if (unconfirmedBind) {
      const what = unconfirmedBind === 'off' ? 'to turn handle-bind OFF (served no key)' : 'a DIFFERENT handle-bind key';
      console.warn(`  ⚠ /__authz asked ${what} — NOT confirmed on this box, so the pinned TT_OIDC_BIND_JWK is KEPT.`);
      console.warn('    The sign-in you just approved went through TermTether\'s servers too, so it does not prove this change is wanted.');
      console.warn(`    If it is deliberate, confirm it here:  ${CLI_NAME} login ${handle} --accept-bind-change   (or answer y on a terminal)`);
    }
    if (refusedBind) {
      console.warn('  ⚠ /__authz served a DIFFERENT handle-bind key — KEEPING the pinned TT_OIDC_BIND_JWK.');
      console.warn('    A background run may not move it: the key decides which sign-in tokens count as minted for THIS box.');
      console.warn(`    If this is a deliberate rotation, run \`${CLI_NAME} login ${handle}\` on this box.`);
    }
    if (saasBindMiss) {
      console.warn(`  ⚠ the served handle-bind key is not the key in this ${saasTier} release — TT_OIDC_BIND_JWK left unset.`);
      console.warn('    Bind stays off until a release whose baked key matches what is served.');
    }
    if (mismatch) {
      console.warn(`  ⚠ /__authz returned an OIDC issuer/aud DIFFERENT from the pinned values — REFUSING to adopt it.`);
      console.warn(`    The box keeps its pinned trust root. If this is a deliberate rotation, re-run \`${CLI_NAME} login ${handle}\` on this box`);
      console.warn(`    and confirm the new values there (or pass --accept-new-oidc);`);
      console.warn(`    otherwise treat it as a possible control-plane compromise.`);
    }
    const owner = readEnv('TT_OWNER') || '';
    const oidcOwner = owner.includes(':') && !owner.startsWith('github:');
    const linkPin = oidcOwner ? '' : (owner ? await ownerLinkPin() : link);
    if (oidcOwner) { console.log(`  ✓ OIDC owner pinned: ${showInfra(owner)}`); }
    else if (linkPin && !owner) { console.log(`  ✓ OIDC owner: the linked GitHub account's verified emails — run \`${CLI_NAME} login ${handle}\` to write the pin (${linkPin}) as TT_OWNER`); }
    else if (linkPin && owner === linkPin) { console.log(`  ✓ OIDC owner: the linked GitHub account's verified emails (pinned as ${showInfra(owner)})`); }
    else if (autoLogin && process.stdin.isTTY && !isUnattended(process.env)) { console.log('  → owner needs (re)pinning for OIDC — starting sign-in…'); await login(handle); return; }
    else { console.log(`  ⚠ OIDC enabled but owner is ${owner ? showInfra(owner) : '(unpinned)'} — run \`${CLI_NAME} login ${handle}\` to pin your email owner; the box denies connections until then.`); }
  }
}

let hdnAudPendingRestart = false;

function hdnBindReport() {
  const raw = String(proxyCfg('TT_OIDC_BIND_JWK') || '').trim();
  const out = { lines: [], degraded: false };
  const started = proxyActiveEnterMs();
  const known = Number.isFinite(started);
  const apply = `changed since the proxy started; restart to apply (${restartHint()})`;
  const unknown = `proxy start time unknown; not reporting it as enforced (${restartHint()})`;
  const stale = (key) => known && configOutrunsProxy(hdnKeyFileMs(key), started);
  if (!raw) {
    out.lines.push(!known ? `  ⚠ hdn-bind: off — ${unknown}` : stale('TT_OIDC_BIND_JWK') ? `  ⚠ hdn-bind: off — ${apply}` : '  ✓ hdn-bind: off');
    return out;
  }
  let parseable = false;
  try { createPublicKey({ key: JSON.parse(raw), format: 'jwk' }); parseable = true; } catch { /* empty */ }
  if (!parseable) {
    const why = !known ? unknown : stale('TT_OIDC_BIND_JWK') ? apply : 'every OIDC login will fail';
    out.lines.push(`  ✗ hdn-bind: ON but TT_OIDC_BIND_JWK is not a usable JWK — ${why}`);
    out.degraded = true;
    return out;
  }
  out.lines.push(!known
    ? `  ⚠ hdn-bind: on — ${unknown}`
    : stale('TT_OIDC_BIND_JWK')
      ? `  ⚠ hdn-bind: on — ${apply}`
      : '  ✓ hdn-bind: on — raw Access JWTs are rejected; browser must present typ=tt-hdn from /bridge2');
  const aud = String(proxyCfg('TT_HDN_AUD') || '').trim();
  const fromSite = aud && siteCfg('TT_HDN_AUD') === aud ? ' (set in site.env, which overrides relay.env and /__authz)' : '';
  const staleAud = stale('TT_HDN_AUD');
  if (aud && hdnAudPendingRestart) out.lines.push(`  ⚠ hdn-bind origin: ${showInfra(aud)} — pinned by this run; the proxy enforces it after a restart (${restartHint()})`);
  else if (aud && !known) out.lines.push(`  ⚠ hdn-bind origin: ${showInfra(aud)}${fromSite} — ${unknown}`);
  else if (aud && staleAud) out.lines.push(`  ⚠ hdn-bind origin: ${showInfra(aud)}${fromSite} — ${apply}`);
  else if (aud) out.lines.push(`  ✓ hdn-bind origin: ${showInfra(aud)}${fromSite} — a wrapper minted for any other origin is rejected`);
  else if (hdnAudPendingRestart) out.lines.push(`  ⚠ hdn-bind origin: cleared by this run; until the proxy restarts it still enforces the previous origin (${restartHint()})`);
  else if (!known) out.lines.push(`  ⚠ hdn-bind origin: ${unknown}`);
  else if (staleAud) out.lines.push(`  ⚠ hdn-bind origin: ${apply}`);
  else out.lines.push(`  ⚠ hdn-bind origin: NOT pinned (TT_HDN_AUD unset) — a wrapper minted at another box's origin for this handle is accepted; \`${CLI_NAME} update\` pins it once infra serves it`);
  return out;
}
function hdnKeyFileMs(key) {
  const site = loadedSiteEnv();
  if (String(site.env[key] || '').trim()) return mtimeMs(site.path);
  if (String(readEnv(key) || '').trim()) return mtimeMs(RELAY_ENV);
  const times = [mtimeMs(RELAY_ENV)];
  if (site.path) times.push(mtimeMs(site.path));
  let max = NaN;
  for (const t of times) if (Number.isFinite(t) && !(t < max)) max = t;
  return max;
}

const siteEnvExplicit = (env, plistEnv, isMac) => String((env && env.TT_SITE_ENV) || (isMac && plistEnv && plistEnv.TT_SITE_ENV) || '').trim();
function loadedSiteEnv() {
  if (!siteenv || typeof siteenv.loadSiteEnv !== 'function' || typeof siteenv.siteEnvCandidates !== 'function') return { path: '', env: {} };
  const explicit = siteEnvExplicit(process.env, IS_MAC ? mobilebarPlistEnv() : null, IS_MAC);
  try {
    const loaded = siteenv.loadSiteEnv(siteenv.siteEnvCandidates({ explicit, configDir: CONFIG_DIR }), (p) => readFileSync(p, 'utf8'));
    return { path: loaded.path || '', env: loaded.env || {} };
  } catch { return { path: '', env: {} }; }
}
function siteCfg(key) {
  return String(loadedSiteEnv().env[key] || '');
}
function proxyCfg(key) {
  const site = { ...loadedSiteEnv().env };
  const relay = {};
  try {
    if (relayenv) Object.assign(relay, relayenv.parse(readFileSync(RELAY_ENV, 'utf8')));
  } catch {
    const v = readEnv(key);
    if (v) relay[key] = v;
  }
  if (!siteenv || !siteenv.layeredCfg) return readEnv(key) || '';
  return siteenv.layeredCfg(key, { env: process.env, site, relay, fallback: '' }) || '';
}

async function pinReport() {
  const out = { state: 'off', lines: [] };
  const bootPin = await import(pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'bootstrap-pin.mjs')).href).catch(() => null);
  if (!bootPin) { out.state = 'error'; out.lines.push('  ? bootstrap pin: cannot load the checker from this install'); return out; }

  const pinChannel = proxyCfg('TT_CHANNEL');
  if (!bootPin.pinEnabled(BASE, proxyCfg('TT_BOOTSTRAP_PIN'), pinChannel)) {
    const owned = bootPin.tierForUpdateChannel(pinChannel);
    if (owned && !bootPin.channelMatchesBase(owned, BASE)) {
      out.lines.push(`  - bootstrap pin: not enforced — TT_CHANNEL is for ${owned} but RELAY_BASE is ${BASE} (TT_BOOTSTRAP_PIN=1 to force)`);
    } else {
      out.lines.push(`  - bootstrap pin: not enforced for ${BASE} (TT_BOOTSTRAP_PIN=1 to enable)`);
    }
    return out;
  }
  if (typeof bootPin.pinOptOutIgnored === 'function' && bootPin.pinOptOutIgnored(BASE, proxyCfg('TT_BOOTSTRAP_PIN'))) {
    out.lines.push(`  ! bootstrap pin: ${bootPin.pinOptOutIgnoredLine(BASE)}`);
  }

  let agentPin = null, agentVer = '';
  try { agentPin = bootPin.parsePin(readFileSync(join(INSTALL_ROOT, 'mobilebar', 'bootstrap-pin.json'), 'utf8'), BASE); } catch { /* empty */ }
  try { agentVer = readFileSync(join(INSTALL_ROOT, 'mobilebar', 'VERSION'), 'utf8').trim(); } catch { /* empty */ }

  const pinSet = await import(pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'pinset.mjs')).href).catch(() => null);
  let accepted = null, pinsetNote = '';
  if (!pinSet) {
    pinsetNote = '  - pin set: this install predates the signed pin set (no pinset.mjs) — the agent file is the only source';
  } else if (!pinSet.pinsetEnabled(readEnv('TT_PINSET') || '')) {
    pinsetNote = '  - pin set: loader disabled (TT_PINSET=0) — enforcing the pin this agent carries';
  } else {
    let pub = '';
    try { pub = readFileSync(join(INSTALL_ROOT, 'mobilebar', 'source-signing.pub'), 'utf8'); } catch { /* empty */ }
    let stored = null;
    try { stored = JSON.parse(readFileSync(join(CONFIG_DIR, 'pinset.json'), 'utf8')); } catch { /* empty */ }
    if (!pub) {
      pinsetNote = `  ✗ pin set: no source-signing.pub in ${join(INSTALL_ROOT, 'mobilebar')} — this box can verify NO pin set. Run \`${CLI_NAME} update\`.`;
    } else if (!stored) {
      pinsetNote = '  - pin set: none accepted yet — enforcing the pin this agent carries (the floor)';
    } else {
      let maxSeq = 0;
      try { maxSeq = pinSet.parseMaxSeq(readFileSync(pinSet.maxSeqPath(join(CONFIG_DIR, 'pinset.json')), 'utf8')); } catch { /* empty */ }
      const res = pinSet.planPinsetAccept({ raw: stored.doc, sig: stored.sig, pub, tier: BASE, maxSeq, fromStore: true });
      if (res.ok && res.pinset) {
        accepted = res.pinset;
        const age = Date.now() - Date.parse(res.pinset.issued);
        const held = Number.isFinite(age) && age > pinSet.PINSET_MAX_AGE_MS ? '; past the freshness window, still enforced' : '';
        pinsetNote = `  ✓ pin set: seq=${res.pinset.seq} issued ${res.pinset.issued} (verified against the release signing key${held})`;
      } else pinsetNote = '  ✗ ' + pinSet.describeRejection(res, BASE).replace(/^\[termtether\/pinset\] /, '');
    }
  }
  const eff = pinSet ? pinSet.selectPin({ agentPin, pinset: accepted, tier: BASE }) : { pin: agentPin, source: agentPin ? 'agent' : 'none', seq: 0 };
  const installed = eff.pin;
  const from = eff.source === 'pinset' ? `couriered pin set seq=${eff.seq}` : `agent ${agentVer || '?'}`;
  if (pinsetNote) out.lines.push(pinsetNote);
  if (!installed) {
    out.state = 'unsigned';
    out.lines.push(`  ✗ bootstrap pin: nothing pins ${BASE} — neither this agent (${agentVer || 'unknown'}) nor any accepted pin set — so the box is REFUSING every new peer.`);
    out.lines.push('    A tier with no entry cannot be verified, so it fail-closes rather than guess. Run `' + CLI_NAME + ' update`;');
    out.lines.push('    if that does not fix it, this tier was never pinned and the agent needs one before it can serve.');
    return out;
  }

  const origin = 'https://sh.' + BASE;
  const live = [];
  for (const f of installed.files) {
    try {
      const hex = bootPin.sha256Hex(await bootPin.fetchBytes(origin + f.path));
      live.push({ path: f.path, hex, ok: bootPin.matchPin(installed, f.path, hex) });
    } catch (e) {
      if (f.optional && /http 404/.test(String(e && e.message))) { live.push({ path: f.path, hex: '(404, optional)', ok: true }); continue; }
      out.state = 'error';
      out.lines.push(`  ? bootstrap pin: could not fetch ${origin}${f.path} (${e.message}) — cannot tell whether this box would accept peers.`);
      return out;
    }
  }

  if (live.every((l) => l.ok)) {
    out.state = 'pass';
    out.lines.push(`  ✓ bootstrap pin OK: ${origin} matches the set from ${from} (${live.length} path${live.length === 1 ? '' : 's'})`);
    return out;
  }

  let publishedHas = null;
  if (eff.source === 'pinset') {
    out.state = 'unknown';
    out.lines.push('  ✗ bootstrap pin MISMATCH — this box is REFUSING every new peer.');
    for (const l of live) out.lines.push(`      ${l.ok ? 'ok  ' : 'BAD '} ${l.path}  live=${l.hex}`);
    out.lines.push(`    expected by ${from} for ${BASE}`);
    out.lines.push('    The pin in force was couriered, not shipped in this agent, so "is the box behind?" is a');
    out.lines.push('    question about DELIVERY: check this box\'s authz poll (it carries the pin set every 60s) and');
    out.lines.push(`    whether a newer seq than ${eff.seq} has been published for ${BASE}.`);
    return out;
  }
  try {
    publishedHas = withPrivateTmpDir('tt-pin-check-', (tgz) => {
      run('curl', ['--proto', '=https', '--tlsv1.2', '-fsSL', '--max-time', '60', '-o', join(tgz, 's.tgz'), `https://${BASE}/install/source.tgz`], { stdio: 'ignore' });
      run('tar', ['xzf', join(tgz, 's.tgz'), '-C', tgz, 'container/mobilebar/bootstrap-pin.json'], { stdio: 'ignore' });
      const pub = bootPin.parsePin(readFileSync(join(tgz, 'container', 'mobilebar', 'bootstrap-pin.json'), 'utf8'), BASE);
      return pub ? live.every((l) => l.ok || bootPin.matchPin(pub, l.path, l.hex)) : null;
    });
  } catch { publishedHas = null; }

  out.state = bootPin.pinVerdict({ allLiveMatch: false, publishedPinsLive: publishedHas });
  out.lines.push(`  ✗ bootstrap pin MISMATCH — this box is REFUSING every new peer.`);
  for (const l of live) out.lines.push(`      ${l.ok ? 'ok  ' : 'BAD '} ${l.path}  live=${l.hex}`);
  out.lines.push(`    expected by ${from} for ${BASE}`);
  if (publishedHas === true) {
    out.lines.push(`    The published agent DOES pin what ${origin} is serving, so this box is just behind:`);
    out.lines.push(`      run \`${CLI_NAME} update\``);
  } else if (out.state === 'unsigned') {
    out.lines.push(`    NO released agent on this channel pins those bytes. Cloudflare is serving something that was`);
    out.lines.push(`    never signed — treat as an incident, not an update. Do not "fix" it by widening the pin.`);
  } else {
    out.lines.push(`    Could not read the published agent to tell whether this box is behind or infra is serving`);
    out.lines.push(`    something unsigned. Check ${'https://' + BASE + '/install/source.tgz'} before assuming either.`);
  }
  return out;
}

const [cmd, arg] = ARGS;
function installedPeers() {
  const share = join(homedir(), '.local', 'share');
  let names = [];
  try { names = readdirSync(share); } catch (e) { return []; }
  return names
    .filter((n) => n !== PRODUCT && /^termtether(-[a-z0-9-]+)?$/.test(n))
    .sort()
    .map((n) => {
      let channel = '';
      try {
        const m = readFileSync(join(homedir(), '.config', n, 'relay.env'), 'utf8').match(/^TT_CHANNEL=(.*)$/m);
        if (m) channel = m[1].trim();
      } catch (e) { /* empty */ }
      const opts = { srcEnv: '', installRoot: join(share, n), channel, product: n };
      const container = resolveContainer({ isMac: IS_MAC, find: (f) => shippedContainer(f, opts) });
      return { product: n, container };
    })
    .filter((p) => p.container);
}

function helperDrift() {
  const text = (p) => { try { return readFileSync(p, 'utf8'); } catch (e) { return null; } };
  const sha = (p) => stampFreeSha(text(p));
  const installer = helperInstallerName(IS_MAC);
  const container = resolveContainer({ isMac: IS_MAC, find: (f) => shippedContainer(f) });
  const helpers = helperChecks({
    isMac: IS_MAC,
    container,
    bin: join(homedir(), '.local', 'bin'),
    sha,
    text,
    peers: installedPeers(),
    agentVersion: text(join(INSTALL_ROOT, 'mobilebar', 'VERSION'))?.trim() || '',
  });
  const clientsDir = join(homedir(), '.config', 'termtether', 'clients');
  let records = [];
  try {
    records = readdirSync(clientsDir).map((cid) => {
      let raw = '';
      try { raw = readFileSync(join(clientsDir, cid), 'utf8'); } catch (e) { raw = ''; }
      return { cid, raw };
    });
  } catch (e) { /* empty */ }
  return driftReport({ helpers, legacyCids: legacyClientCids(records), cliName: CLI_NAME, installerScript: installer, isMac: IS_MAC });
}

const LD_DIR = '/Library/LaunchDaemons';
function termDaemonCheck() {
  const text = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };
  const home = process.env.TT_HOME || homedir();
  let env = null;
  let daemons = [];
  if (IS_MAC) {
    const mb = text(join(LD_DIR, `${MAC_LABEL}.plist`));
    env = mb == null ? null : plistEnvDict(mb);
    try {
      daemons = readdirSync(LD_DIR)
        .filter((f) => /^io\.termtether.*\.term.*\.plist$/.test(f))
        .map((f) => {
          const xml = text(join(LD_DIR, f));
          return { label: f.replace(/\.plist$/, ''), user: plistUser(xml), port: termPlistPort(xml) };
        });
    } catch { /* empty */ }
  } else {
    const unit = text(join(homedir(), '.config', 'systemd', 'user', `${PROXY_UNIT}.service`));
    env = unit == null ? null : unitEnv(unit);
  }
  const pointer = proxyPointer(env);
  const uid0 = typeof process.getuid === 'function' ? process.getuid() : null;
  const sockPath = socketToStat(pointer, home, { uid: uid0, product: PATHS.termRunDir });
  const st = (p) => {
    try {
      const s = lstatSync(p);
      return { isSocket: s.isSocket(), isDir: s.isDirectory(), isSymlink: s.isSymbolicLink(), uid: s.uid, mode: s.mode };
    } catch { return null; }
  };
  const user = process.env.USER || process.env.LOGNAME || '';
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const r = termDaemonState({
    user, uid, home, pointer, daemons, platform: process.platform, product: PATHS.termRunDir,
    sock: st(sockPath), dir: st(sockPath.slice(0, sockPath.lastIndexOf('/'))),
  });
  return { ...termDaemonReport(r, { cliName: CLI_NAME, isMac: IS_MAC, termUnit: PATHS.termUnit }), state: r.state, port: r.port };
}

const TERM_NOTICE_PATH = () => join(process.env.TT_HOME || homedir(), '.config', PRODUCT, TERM_NOTICE_FILE);
function readTermNotice() { try { return parseTermNotice(readFileSync(TERM_NOTICE_PATH(), 'utf8')); } catch { return null; } }
function writeTermNotice(n) {
  const p = TERM_NOTICE_PATH();
  try { mkdirSync(dirname(p), { recursive: true }); writeFileSync(`${p}.tmp`, JSON.stringify(n) + '\n'); renameSync(`${p}.tmp`, p); return true; } catch { return false; }
}
function clearTermNotice(kind) {
  const cur = readTermNotice();
  if (!cur || (kind && cur.kind !== kind)) return;
  try { unlinkSync(TERM_NOTICE_PATH()); } catch { /* empty */ }
}
function helperGateCheck({ state, port, refreshed = true }) {
  const helperPath = join(process.env.TT_HOME || homedir(), '.local', 'bin', 'termtether-attach');
  let helperText = null; try { helperText = readFileSync(helperPath, 'utf8'); } catch { /* empty */ }
  const r = helperGateReport({ state, helperText, helperPath, refreshed, cliName: CLI_NAME, isMac: IS_MAC });
  return { ...r, port };
}

const safeRead = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };
function terminalTtyd() {
  let bin = null;
  let defined = false;
  if (IS_MAC) {
    const user = process.env.USER || process.env.LOGNAME || '';
    let xmls = [];
    try {
      xmls = readdirSync(LD_DIR).filter((f) => /^io\.termtether.*\.term.*\.plist$/.test(f))
        .map((f) => safeRead(join(LD_DIR, f))).filter(Boolean);
    } catch { /* empty */ }
    const mine = xmls.find((x) => plistUser(x) === user) || xmls[0];
    defined = Boolean(mine);
    bin = mine ? ttydBinFromPlist(mine) : null;
  } else {
    const unit = safeRead(join(homedir(), '.config', 'systemd', 'user', `${PATHS.termUnit}.service`));
    defined = unit != null;
    bin = ttydBinFromUnit(unit);
  }
  return { bin, defined };
}
function ttydVersionCheck() {
  const { bin } = terminalTtyd();
  const versionText = bin ? output(bin, ['--version']) : '';
  const setup = join(INSTALL_ROOT, 'src', 'container', 'setup.sh');
  return ttydVersionReport({ bin, versionText, isMac: IS_MAC, setup: existsSync(setup) ? `bash ${setup}` : '' });
}

function ttydOwnerConfigRead() {
  const root = process.env.TT_TTYD_SYSROOT || '';
  const dropIns = [];
  for (const d of ['/etc/systemd/system/ttyd.service.d', '/run/systemd/system/ttyd.service.d']) {
    let names = [];
    try { names = readdirSync(root + d).filter((n) => n.endsWith('.conf')).sort(); } catch { /* empty */ }
    for (const n of names) dropIns.push(`${d}/${n}`);
  }
  let etcUnitLink = null;
  try {
    const st = lstatSync(root + '/etc/systemd/system/ttyd.service');
    etcUnitLink = st.isSymbolicLink() ? readlinkSync(root + '/etc/systemd/system/ttyd.service') : '';
  } catch { /* empty */ }
  let conffileMd5 = null;
  const cf = output('dpkg-query', ['-W', '-f=${Conffiles}\n', 'ttyd']);
  if (cf) for (const l of cf.split('\n')) { const f = l.trim().split(/\s+/); if (f[0] === '/etc/default/ttyd') { conffileMd5 = f[1]; break; } }
  let defaultMd5 = null;
  let defaultUnreadable = false;
  try { defaultMd5 = createHash('md5').update(readFileSync(root + '/etc/default/ttyd')).digest('hex'); } catch (e) { defaultUnreadable = !(e && e.code === 'ENOENT'); }
  return ttydOwnerConfig({ dropIns, etcUnitLink, conffileMd5, defaultMd5, defaultUnreadable });
}
function distroTtydCheck() {
  const proc = process.env.TT_PROC_ROOT || '/proc';
  let unit = null;
  const shown = output(process.env.TT_SYSTEMCTL || 'systemctl', ['show', '-p', 'LoadState', '-p', 'ActiveState', '-p', 'UnitFileState', '-p', 'MainPID', 'ttyd.service']);
  if (shown) unit = Object.fromEntries(shown.split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  const listening = new Set();
  for (const f of ['net/tcp', 'net/tcp6']) for (const p of listenPorts(safeRead(join(proc, f)))) listening.add(p);
  const ttyds = [];
  let pids = [];
  try { pids = readdirSync(proc).filter((d) => /^\d+$/.test(d)); } catch { /* empty */ }
  for (const pid of pids) {
    if ((safeRead(join(proc, pid, 'comm')) || '').trim() !== 'ttyd') continue;
    const argv = (safeRead(join(proc, pid, 'cmdline')) || '').split('\0').filter(Boolean);
    if (argv.length) ttyds.push({ pid: Number(pid), argv });
  }
  const marker = parseTtydPkgMarker(safeRead(join(process.env.TT_HOME || homedir(), ...TTYD_PKG_MARKER)));
  let ownerConfig = unit && unit.LoadState && unit.LoadState !== 'not-found' ? ttydOwnerConfigRead() : [];
  if (unit && unit.LoadState && unit.LoadState !== 'not-found') {
    const root = process.env.TT_TTYD_SYSROOT || '';
    const dropIns = [];
    const unitFiles = [];
    for (const d of ['/etc/systemd/system.control/ttyd.service.d', '/run/systemd/system.control/ttyd.service.d']) {
      let names = [];
      try { names = readdirSync(root + d).filter((n) => n.endsWith('.conf')).sort(); } catch { /* empty */ }
      for (const n of names) dropIns.push(`${d}/${n}`);
    }
    for (const p of ['/etc/systemd/system.control/ttyd.service', '/run/systemd/system.control/ttyd.service']) {
      try {
        const st = lstatSync(root + p);
        const link = st.isSymbolicLink() ? readlinkSync(root + p) : '';
        if (link !== '/dev/null') unitFiles.push(p);
      } catch { /* empty */ }
    }
    if (dropIns.length || unitFiles.length) ownerConfig = [...ownerConfig, ...ttydOwnerConfig({ dropIns, unitFiles })];
  }
  return distroTtydReport(distroTtydState({ unit, listening, ttyds, marker, ownerConfig }), { isMac: IS_MAC });
}

function mobilebarPlistEnv() {
  if (!IS_MAC) return {};
  return plistEnvDict(safeRead(join(LD_DIR, `${MAC_LABEL}.plist`)) || '');
}
async function applySessionPinFromPinset() {
  const pinSet = await import(pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'pinset.mjs')).href).catch(() => null);
  if (!pinSet || typeof pinSet.planSessionPinApply !== 'function') {
    console.log('  · session pin: this agent has no pinset.sessionJwks — skipping');
    return;
  }
  if (pinSet.sessionPinOptOut(readEnv('TT_PIN_KEYS') || '')) {
    console.log('  · session pin: TT_PIN_KEYS opts out — leaving TT_SESSION_JWKS alone');
    return;
  }
  let pub = '';
  try { pub = readFileSync(join(INSTALL_ROOT, 'mobilebar', 'source-signing.pub'), 'utf8'); } catch { /* empty */ }
  if (!pub) {
    console.log('  · session pin: no source-signing.pub — cannot verify a pin set');
    return;
  }
  const pinsetPath = join(CONFIG_DIR, 'pinset.json');
  let stored = null;
  try { stored = JSON.parse(readFileSync(pinsetPath, 'utf8')); } catch { /* empty */ }
  if (!stored || !stored.doc || !stored.sig) {
    console.log('  · session pin: no accepted pin set on disk yet — will pin when /__authz couriers one with sessionJwks');
    return;
  }
  let maxSeq = 0;
  try { maxSeq = pinSet.parseMaxSeq(readFileSync(pinSet.maxSeqPath(pinsetPath), 'utf8')); } catch { /* empty */ }
  const res = pinSet.planPinsetAccept({
    raw: stored.doc, sig: stored.sig, pub, tier: BASE, maxSeq, fromStore: true,
  });
  if (!res.ok || !res.pinset) {
    console.log('  · session pin: stored pin set failed re-verify — ' + (res.reason || 'rejected'));
    return;
  }
  const plan = pinSet.planSessionPinApply({
    pinset: res.pinset,
    currentJwks: readEnv('TT_SESSION_JWKS') || '',
    pinKeysEnv: readEnv('TT_PIN_KEYS') || '',
  });
  if (plan.action === 'skip') {
    console.log(`  · session pin: ${plan.reason}`);
    return;
  }
  if (plan.action === 'unchanged') {
    console.log('  ✓ session pin: already matches the signed pin set');
    return;
  }
  writeRelayEnv((env, set) => set(env, 'TT_SESSION_JWKS', plan.jwks));
  console.log(`  ✓ session pin: wrote TT_SESSION_JWKS (${plan.reason})`);
}

function reconcileRelayEnv() {
  const relay = relayenv ? relayenv.parse(safeRead(RELAY_ENV) || '') : {};
  const plan = reconcilePlan({ relay, plistEnv: mobilebarPlistEnv() });
  if (!Object.keys(plan.writes).length) return plan;
  writeRelayEnv((cur, set) => {
    let out = cur;
    for (const [k, v] of Object.entries(plan.writes)) out = set(out, k, v);
    return out;
  });
  for (const l of reconcileReport(plan)) console.log(l);
  return plan;
}
function plistDriftCheck() {
  const xml = IS_MAC ? safeRead(join(LD_DIR, `${MAC_LABEL}.plist`)) : null;
  return plistDriftReport(plistDriftState({ xml, nodeExists: isExecFile }), { cliName: CLI_NAME, isMac: IS_MAC, label: `${MAC_LABEL}.plist` });
}
function ttCliUnitCheck() {
  const dir = join(homedir(), '.config', 'systemd', 'user');
  const unit = `${PROXY_UNIT}.service`;
  const main = safeRead(join(dir, unit));
  if (main == null) return ttCliUnitReport({ defined: false });
  const dropIns = [];
  try {
    for (const name of readdirSync(join(dir, `${unit}.d`))) {
      if (!name.endsWith('.conf')) continue;
      const text = safeRead(join(dir, `${unit}.d`, name));
      if (text != null) dropIns.push({ name, text });
    }
  } catch { /* empty */ }
  return ttCliUnitReport({
    defined: true,
    ttCli: serviceTtCli(orderedUnitTexts(main, dropIns)),
    cliName: CLI_NAME,
    label: unit,
  });
}
function isExecFile(p) {
  try { accessSync(p, fsConstants.X_OK); return statSync(p).isFile(); } catch { return false; }
}

async function nodeRuntimeCheck() {
  const { shim, record } = shimPaths(INSTALL_ROOT);
  const wrapperPath = join(homedir(), '.local', 'bin', CLI_NAME);
  const unitPath = join(homedir(), '.config', 'systemd', 'user', `${PROXY_UNIT}.service`);
  const defPath = IS_MAC ? join(LD_DIR, `${MAC_LABEL}.plist`) : unitPath;
  const files = { unit: unitPath, wrapper: wrapperPath };
  const defText = safeRead(defPath);
  const wrapperText = safeRead(wrapperPath);
  const execs = [];
  if (defText != null) execs.push({ what: IS_MAC ? `${MAC_LABEL}.plist` : `${PROXY_UNIT}.service`, kind: IS_MAC ? 'plist' : 'unit', path: IS_MAC ? nodeFromPlist(defText) : nodeFromUnit(defText) });
  if (wrapperText != null) execs.push({ what: wrapperPath, kind: 'wrapper', path: nodeFromWrapper(wrapperText) });
  const st = nodeShimState({ execs, shim, shimOk: isExecFile(shim), recorded: (safeRead(record) || '').trim(), exists: isExecFile });
  const plan = nodeShimPlan(st, { node: process.execPath });
  const done = { recorded: false, rewritten: [], failed: [] };
  let shimOk = st.shimOk;
  if (plan.needsShim) {
    try {
      mkdirSync(dirname(shim), { recursive: true });
      copyFileSync(join(dirname(fileURLToPath(import.meta.url)), 'node-shim.sh'), shim);
      chmodSync(shim, 0o755);
      shimOk = true;
    } catch (e) { console.log(`  ? node: could not install the shim at ${shim}: ${e.message}`); }
  }
  if (plan.record && shimOk) {
    try {
      const tmp = `${record}.${process.pid}`;
      writeFileSync(tmp, `${plan.record}\n`, { mode: 0o644 });
      renameSync(tmp, record);
      done.recorded = true;
    } catch (e) { console.log(`  ? node: could not record ${plan.record} in ${record}: ${e.message}`); }
  }
  for (const r of plan.rewrite) {
    const d = st.defs.find((x) => x.what === r.what);
    try {
      if (!shimOk) throw new Error('no shim');
      const file = files[r.kind];
      writeFileSync(file, rewriteNodeExec(safeRead(file), r.kind, shim));
      done.rewritten.push(r.what);
    } catch { done.failed.push(d.what); }
  }
  if (plan.restart && done.rewritten.includes(`${PROXY_UNIT}.service`)) {
    if (!tryRun('systemctl', ['--user', 'daemon-reload']) || !tryRun('systemctl', ['--user', 'restart', `${PROXY_UNIT}.service`])) {
      console.log(`  ? node: could not restart ${PROXY_UNIT}.service — run: systemctl --user daemon-reload && systemctl --user restart ${PROXY_UNIT}`);
    }
  }
  return nodeShimReport(st, plan, { cliName: CLI_NAME, isMac: IS_MAC, done });
}
function configDeliveryCheck() {
  const siteEnvFile = join(CONFIG_DIR, 'site.env');
  let exists = false; let text = '';
  try { text = readFileSync(siteEnvFile, 'utf8'); exists = true; } catch { /* empty */ }
  let shadow = { lines: [], degraded: false };
  try {
    if (siteenv && relayenv && exists) {
      shadow = overrideResolutionReport(
        overrideResolution({
          site: siteenv.parseSiteEnv(text).env,
          relay: relayenv.parse(readFileSync(RELAY_ENV, 'utf8')),
        }),
        { configDir: CONFIG_DIR },
      );
    }
  } catch { /* empty */ }
  const base = configDeliveryReport({
    site: siteEnvState({ exists, delivered: deliversEnvFile(process.platform), text }),
    pin: sessionPinState({ jwks: readEnv('TT_SESSION_JWKS') || '', installerCanPin: true }),
    platform: process.platform,
    configDir: CONFIG_DIR,
    base: BASE,
    cliName: CLI_NAME,
    turn: { keys: envKeys(text), env: process.env },
  });
  return { lines: [...base.lines, ...shadow.lines], degraded: base.degraded || shadow.degraded };
}
async function loadTmuxSocket() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'tmux-socket.mjs')).href, new URL('./mobilebar/tmux-socket.mjs', import.meta.url).href]) {
    try { return await import(u); } catch { /* empty */ }
  }
  return null;
}

const ATTACH_PROBE = 'sock="$2"\nHOME="$3"\neval "$1"\n'
  + 'printf "%s\\n" "a:${TM[*]:1}" "t:$term_dir" "c:$term_dir/clients" "w:$term_dir/last-ws" "l:$lock_name" "h:$halt_file" "r:$resurrect_default"\n';
const ATTACH_FIELDS = ['socketArgs', 'termDir', 'clientsDir', 'lastWsFile', 'lockFileName', 'haltFile', 'resurrectDir'];
function runAttachDerivation(block, sock, home) {
  const [file, ...argv] = bashArgv(ATTACH_PROBE, [block, sock, home]);
  const rows = output(file, argv).split('\n').filter((l) => /^[a-z]:/.test(l));
  if (rows.length !== ATTACH_FIELDS.length) return null;
  return Object.fromEntries(ATTACH_FIELDS.map((k, i) => [k, rows[i].slice(2)]));
}


function phantomTmuxPresent() {
  let ids;
  try { ids = readdirSync('/proc'); } catch { return false; }
  for (const id of ids) {
    if (!/^\d+$/.test(id)) continue;
    let raw;
    try { raw = readFileSync(`/proc/${id}/cmdline`); } catch { continue; }
    const args = raw.toString('utf8').split('\0');
    if (args.length && args[args.length - 1] === '') args.pop();
    const bin = args[0] || '';
    if (bin !== 'tmux' && !bin.endsWith('/tmux')) continue;
    if (isPhantomTmuxArgv(args)) return true;
  }
  return false;
}

async function restoreDir() {
  const mod = await loadTmuxSocket();
  if (!mod) return join(homedir(), '.local/share/tmux/resurrect');
  const envKey = mod.SOCKET_ENV_KEY;
  const sock = process.env[envKey] || readEnv(envKey) || '';
  return mod.resolveTmuxSocket({ socket: sock, home: homedir() }).resurrectDir;
}

async function restoreOutcomeCheck() {
  const dir = await restoreDir();
  const outcomePath = join(dir, OUTCOME_FILE);
  let raw = null;
  let missing = false;
  try { raw = readFileSync(outcomePath, 'utf8'); } catch { missing = true; }
  const r = restoreOutcomeReport({
    outcome: parseOutcome(raw),
    platform: process.platform,
    outcomePath,
    phantom: missing && phantomTmuxPresent(),
  });
  let stale = [], stuck = [], stuckLines = [];
  try {
    const wd = await loadMobilebar('restore-watchdog.mjs');
    if (wd) {
      const procs = wd.readUserProcs({ procDir: process.env.TT_PROC_ROOT || '/proc' });
      stale = staleSpinnerPids(procs);
      stuck = wd.findStuckRestores(procs, { maxAgeS: wd.RESTORE_LATE_S });
      stuckLines = wd.stuckRestoreLines(stuck);
    }
  } catch { /* empty */ }
  return { ...r, lines: [...r.lines, ...stuckLines, ...staleSpinnerLines(stale)], staleSpinners: stale.length, stuckRestores: stuck.length };
}

const DOCTOR_TMUX_CANDIDATES = ['/opt/homebrew/bin/tmux', '/home/linuxbrew/.linuxbrew/bin/tmux', '/usr/local/bin/tmux', '/snap/bin/tmux', '/usr/bin/tmux'];
async function loadTmuxKept() {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'tmux-kept.mjs')).href, new URL('./mobilebar/tmux-kept.mjs', import.meta.url).href]) {
    try { return await import(u); } catch { /* empty */ }
  }
  return null;
}

async function loadMobilebar(name) {
  for (const u of [pathToFileURL(join(INSTALL_ROOT, 'mobilebar', name)).href, new URL(`./mobilebar/${name}`, import.meta.url).href]) {
    try { return await import(u); } catch { /* empty */ }
  }
  return null;
}
async function restoreAlarmMods() {
  const [alarm, store] = await Promise.all([loadMobilebar('restore-alarm.mjs'), loadMobilebar('restore-alarm-store.mjs')]);
  if (!alarm || !store) throw new Error('mobilebar/restore-alarm.mjs could not be loaded');
  return { alarm, store };
}

async function restoreAlarmCheck() {
  const { alarm, store } = await restoreAlarmMods();
  return alarm.alarmReport(store.readAlarm(await restoreDir()), { cliName: CLI_NAME, platform: process.platform });
}

async function saveGapCheck() {
  const [mod, store] = await Promise.all([loadMobilebar('save-gap.mjs'), loadMobilebar('save-gap-store.mjs')]);
  if (!mod) throw new Error('mobilebar/save-gap.mjs could not be loaded');
  const dir = await restoreDir();
  let raw = null;
  try { raw = readFileSync(join(dir, mod.SAVE_OUTCOME_FILE), 'utf8'); } catch { /* empty */ }
  const dismissal = store ? store.readDismissal(dir) : null;
  return mod.saveGapReport(mod.parseSaveOutcome(raw), { platform: process.platform, logPath: join(dir, 'termtether-claude.log'), dismissal });
}

async function ackRestore() {
  const { alarm, store } = await restoreAlarmMods();
  const r = store.ackAlarm(await restoreDir(), null, 'cli');
  if (r.result === 'acked') console.log(`  restore alarm: acknowledged — ${alarm.alarmSummary(r.acked)}. doctor stops failing on it until a restore loses panes again.`);
  else console.log('  restore alarm: nothing to acknowledge (no unacknowledged lost panes).');
}

async function tmuxTopologyCheck() {
  const mod = await loadTmuxSocket();
  if (!mod) return { lines: ['  ? tmux topology: mobilebar/tmux-socket.mjs could not be loaded — skipping'], degraded: false };
  const envKey = mod.SOCKET_ENV_KEY;
  const raw = process.env[envKey] || readEnv(envKey) || '';
  const home = homedir();
  const resolved = mod.resolveTmuxSocket({ socket: raw, home });

  const exists = {};
  for (const k of ['clientsDir', 'lastWsFile', 'resurrectDir']) exists[k] = existsSync(resolved[k]);

  const kept = (await loadTmuxKept())?.keptTmux(home) || null;
  const tmuxBin = process.env.TT_TMUX || kept || DOCTOR_TMUX_CANDIDATES.find((p) => existsSync(p)) || 'tmux';
  let server = { state: 'no-tmux' };
  if (output(tmuxBin, ['-V'])) {
    const sp = output(tmuxBin, [...resolved.args, 'display-message', '-p', '#{socket_path}']);
    server = sp ? { state: 'up', socketPath: sp } : { state: 'down' };
  }

  const attach = join(home, '.local', 'bin', 'termtether-attach');
  let src = null;
  try { src = readFileSync(attach, 'utf8'); } catch (e) { /* empty */ }
  const helper = { present: src != null, hasBlock: false, derived: null };
  if (src != null) {
    const block = attachDerivation(src);
    helper.hasBlock = Boolean(block);
    if (block) helper.derived = runAttachDerivation(block, raw, home);
  }
  return topologyReport(topologyState({ resolved, exists, server, helper }), { cliName: CLI_NAME, envKey });
}


async function enroll(argv) {
  try { process.title = `${CLI_NAME} enroll`; } catch { /* empty */ }
  if (!untrustedText) { console.error(`${CLI_NAME}: cannot load mobilebar/untrusted-text.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); process.exit(1); }
  const es = await loadEnrollSession();
  if (!es) { console.error(`${CLI_NAME}: cannot load mobilebar/enroll-session.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); process.exit(1); }
  const parsed = es.parseEnrollArgs(argv);
  if (parsed.error) { console.error(`${CLI_NAME} enroll: ${es.redactTicket(parsed.error)}`); process.exit(2); }
  let ticket = '';
  if (parsed.readTicket) {
    try { ticket = await es.readSetupTicket(process.stdin, process.stderr); }
    catch (e) {
      if (e && e.code === 'ABORT') process.exit(130);
      const msg = e && e.code === 'TICKET_INPUT' ? e.message : 'could not read the setup ticket';
      console.error(`${CLI_NAME} enroll: ${es.redactTicket(msg)}`);
      process.exit(2);
    }
  }
  const tofu = await loadOwnerTofu();
  if (!tofu || typeof tofu.relayEnvRefusal !== 'function') { console.error(`${CLI_NAME}: cannot load mobilebar/owner-tofu.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); process.exit(1); }
  const ec = await loadEnrollClaim();
  if (!ec) { console.error(`${CLI_NAME}: cannot load mobilebar/enroll-claim.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); process.exit(1); }
  const home = process.env.TT_HOME || homedir();
  const got = await es.redeemOrResume({
    home, product: PRODUCT, ticket: parsed.session ? '' : ticket, base: BASE, fetchImpl: globalThis.fetch,
  });
  if (!got.ok) {
    if (got.legacy) {
      const h = process.env.TT_HANDLE || '';
      if (!h) { console.error(`${CLI_NAME}: this relay has no setup session. ${NOT_ENROLLED_ADVICE}`); process.exit(1); }
      return login(h, { owner: parsed.owner || undefined, acceptNewOwner: parsed.acceptNewOwner });
    }
    if (got.absent) {
      const p = es.dashboardPointer(BASE);
      console.error(`no install session on this machine. Get a setup command from your dashboard: ${showInfra(p.url)}`);
      process.exit(1);
    }
    if (got.retry) { console.error(got.message); process.exit(1); }
    console.error(got.message || es.dashboardPointer(BASE).message);
    process.exit(1);
  }
  const dir = got.dir;
  let pem;
  try { pem = es.readKey(dir); }
  catch { console.error(es.dashboardPointer(BASE).message); process.exit(1); }
  const session = got.session;
  const ownerRec = tofu.readOwnerRecord(OWNER_FILE);
  const enrolled = !!readEnv('TT_CONNECTOR_CRED');
  const tty = !!(process.stdin.isTTY && process.stdout.isTTY);
  const answer = tty ? async (q) => {
    const { createInterface } = await import('node:readline/promises');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { return await rl.question(q); } finally { rl.close(); }
  } : null;
  const ask = tty ? async (q) => tofu.isYes(await answer(q)) : null;
  // SAFETY: infra's owner_hint pins nothing on an ownerless box without a y typed here ([y/N]; Enter is no).
  if (typeof ec.ownerHintStep !== 'function') { console.error(`${CLI_NAME}: mobilebar/enroll-claim.mjs in ${INSTALL_ROOT} is out of date — run \`${CLI_NAME} update\``); process.exit(1); }
  const typed = ec.ownerRequest({ flag: parsed.owner || undefined, env: process.env.TT_OWNER, current: readEnv('TT_OWNER') || '', linked: tofu.pinnedIdentity('', ownerRec).linked > 0, enrolled });
  const hint = ec.ownerHintStep({ hint: session.owner_hint, req: typed, current: readEnv('TT_OWNER') || '', rec: ownerRec, tty, cliName: CLI_NAME, handle: session.handle });
  if (hint.action === 'refuse') { for (const l of hint.lines) console.error(l); process.exit(1); }
  let req = hint.owner;
  if (hint.action === 'ask') {
    let yes = false;
    try { yes = ec.hintYes(await answer(hint.question)); } catch { yes = false; }
    if (!yes) { for (const l of hint.lines) console.error(l); process.exit(1); }
    req = hint.yes;
  }
  let claim = ec.decideClaim({ current: readEnv('TT_OWNER') || '', rec: ownerRec, owner: req, accept: parsed.acceptNewOwner, tty, enrolled, cliName: CLI_NAME, handle: session.handle });
  if (claim.action === 'ask') {
    let yes = false;
    try { yes = await ask(claim.question); } catch { yes = false; }
    if (!yes) { for (const l of claim.lines) console.error(l); process.exit(1); }
    claim = claim.yes;
  } else if (claim.action === 'claim' && claim.changed) {
    console.log(`  --accept-new-owner: replacing the pinned owner ${tofu.describePinned(claim.pinned)} with ${showInfra(claim.pin)} once that account approves`);
  }
  if (claim.action === 'refuse' || claim.action === 'probe') { for (const l of claim.lines) console.error(l); process.exit(1); }
  let startProof = null;
  try {
    const idm0 = await loadBoxIdentity();
    if (idm0) idm0.boxIdentity();
    const ep0 = await loadEnrollProof();
    if (ep0 && typeof ep0.enrollStartProof === 'function') startProof = ep0.enrollStartProof(session.handle, { file: process.env.TT_IDENTITY_FILE || join(CONFIG_DIR, 'box-identity.json') });
  } catch { startProof = null; }
  const startBody = (sig, sigAt) => {
    const b = ec.startBody({ handle: session.handle, claim, label: hostname(), os: process.platform, agent: agentVersion(), proof: startProof });
    delete b.handle;
    b.session_id = session.session_id;
    b.sig = sig;
    b.sig_at = sigAt;
    return b;
  };
  let current = session;
  let begun = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    let signed;
    try { signed = es.sessionStartSig(dir, current, pem); }
    catch (e) {
      if (e && e.code === 'EBUSY') { console.error(e.message); process.exit(1); }
      throw e;
    }
    current = signed.session;
    begun = await postJson('/__enroll/start', startBody(signed.sig, signed.sig_at));
    if (begun.http !== 409) break;
  }
  const pointerOf = (reason) => {
    const known = es.dashboardPointer(BASE);
    const prefix = 'This setup command has expired or was already used. Get a new one from your dashboard: ';
    if (typeof reason === 'string' && reason.startsWith(prefix)) return prefix + showInfra(reason.slice(prefix.length));
    return known.message;
  };
  if (!begun || begun.http === 409) {
    console.error('another setup step on this machine started at the same time; run it again');
    process.exit(1);
  }
  if (begun.http === 429 || begun.http === 0) {
    const why = begun.http === 429 && begun.body && begun.body.reason ? showInfra(begun.body.reason) : 'the setup service did not answer; re-run the same command';
    console.error(why);
    process.exit(1);
  }
  if (begun.http === 403) {
    try { es.deleteSession(dir); } catch { /* empty */ }
    console.error(pointerOf(begun.body && begun.body.reason));
    process.exit(1);
  }
  const sb = begun.body && typeof begun.body === 'object' ? begun.body : null;
  const confirm = sb && typeof sb.confirm_url === 'string' && sb.confirm_url.startsWith('https://') ? sb.confirm_url : '';
  const startHandle = sb && typeof sb.handle === 'string' ? sb.handle : '';
  if (begun.http !== 200 || !confirm || !startHandle || typeof sb.request_id !== 'string' || !sb.request_id) {
    console.error('the setup service did not answer; re-run the same command');
    process.exit(1);
  }
  const envCheck = (handle) => tofu.relayEnvRefusal({
    path: RELAY_ENV, read: () => readFileSync(RELAY_ENV, 'utf8'), parse: relayenv && relayenv.parse,
    set: relayenv && relayenv.set, access: (d) => accessSync(d, fsConstants.W_OK), cliName: CLI_NAME, handle,
  });
  const refused = envCheck(startHandle);
  if (refused.length) { for (const l of refused) console.error(l); process.exit(1); }
  console.log(`\n  Click on the link to verify your account access:\n  ${showInfra(confirm)}\n\n  Waiting for your confirmation…`);
  const intervalMs = (Number(sb.interval) || 5) * 1000;
  const expiresIn = Number(sb.expires_in) || 600;
  const deadline = Date.now() + expiresIn * 1000;
  const MAX_BLIPS = 12;
  let blips = 0;
  let pace = { intervalMs, streak: 0, waitMs: intervalMs };
  const idm = await loadBoxIdentity();
  if (idm) { try { idm.boxIdentity(); } catch { /* empty */ } }
  const ep = await loadEnrollProof();
  const proof = ep ? ep.enrollProof(sb.request_id, { file: process.env.TT_IDENTITY_FILE || join(CONFIG_DIR, 'box-identity.json') }) : null;
  const refuseMinted = async (cred, handle) => {
    const c = typeof cred === 'string' ? cred : '';
    if (!c) return;
    const sr = await loadSelfRevoke();
    if (sr) await sr.selfRevokeMinted(AUTH, { handle, cred: c });
  };
  for (;;) {
    if (Date.now() >= deadline) {
      console.error('\nenroll failed: the confirmation expired.');
      console.error('  re-run the same command.');
      process.exit(1);
    }
    await sleep(pace.waitMs);
    const r = await postJson('/__enroll/poll', { request_id: sb.request_id, ...(proof || {}) });
    const step = ec.pollStep(r, { cliName: CLI_NAME, handle: startHandle });
    pace = pollPace(pace, step.kind === 'blip' ? { status: 'blip' } : r.body);
    if (step.kind === 'wait') { blips = 0; continue; }
    if (step.kind === 'blip') {
      if (++blips >= MAX_BLIPS) { console.error(`\nenroll failed: ${MAX_BLIPS} unexplained answers in a row.`); process.exit(1); }
      continue;
    }
    if (step.kind === 'stop') { for (const l of step.lines) console.error(l); process.exit(1); }
    const p = r.body;
    const pollHandle = p && typeof p.handle === 'string' && p.handle ? p.handle : startHandle;
    const again = envCheck(pollHandle);
    if (again.length) { for (const l of again) console.error(l); await refuseMinted(p.credential, pollHandle); process.exit(1); }
    const v = ec.approverVerdict(claim, p.approver, { handle: pollHandle });
    if (!v.ok) { for (const l of v.lines) console.error(l); await refuseMinted(p.credential, pollHandle); process.exit(1); }
    if (claim.confirmAfter) {
      let yes = false;
      try { yes = await ask(ec.confirmQuestion(v.approver, pollHandle)); } catch { yes = false; }
      if (!yes) { for (const l of ec.notConfirmedLines(pollHandle, CLI_NAME)) console.error(l); await refuseMinted(p.credential, pollHandle); process.exit(1); }
    }
    if (claim.dropLink) {
      try { tofu.removeOwnerRecord(OWNER_FILE); }
      catch (e) { console.error(`  could not remove the previous owner's GitHub link (${OWNER_FILE}): ${e.code || e.message}; nothing was changed`); await refuseMinted(p.credential, pollHandle); process.exit(1); }
      console.log(`  ! unlinked GitHub ${claim.pinned.login}: it belonged to the previous owner. Link yours with \`${CLI_NAME} owner link\`.`);
    }
    const kinds = hasBoxKinds(p);
    const supLine = kinds ? null : supersededLine({ superseded: p.superseded, supersededRevokeAt: p.supersededRevokeAt, supersededLastRevokeAt: p.supersededLastRevokeAt, handle: pollHandle, appHost: `app.${BASE}` });
    if (supLine) console.log(supLine);
    saveCred(pollHandle, p.credential, v.pin);
    try { es.deleteSession(dir); } catch { /* empty */ }
    if (kinds) {
      let retired = null;
      if (Number(p.supersededSameBox) > 0 && ep) retired = await ep.retirePrevious(AUTH, { handle: pollHandle, cred: p.credential });
      for (const l of enrollLines(p, { handle: pollHandle, appHost: `app.${BASE}`, retired })) console.log(l);
    }
    if (claim.changed) console.log(`  ! owner changed: ${tofu.describePinned(claim.pinned)} -> ${showInfra(v.pin)} (confirmed on this box)`);
    await enableE2E();
    try { await ensureConfig(false, { ownerAuthenticated: true, ownerFromAuthz: claim.backfill, oidcConfirm: { accept: false, ask }, bindConfirm: { accept: false, ask } }); }
    catch (e) {
      console.error('  config after login failed: ' + e.message);
      console.error('  keeping the previous OIDC pin; proxy not restarted into a weaker authN');
      process.exit(1);
    }
    const why = await restartProxy();
    if (why) {
      console.error(`\n✗ enrolled, but the proxy is NOT running the new owner pin: ${why}`);
      console.error('  until it does, this box DENIES every session (fail-closed) and answers 503.');
      console.error(`  run:    ${restartHint()}`);
      console.error(`  verify: ${CLI_NAME} status   (then open https://sh.${BASE}/${pollHandle})`);
      process.exit(1);
    }
    console.log('  ✓ proxy restarted — the owner pin is live');
    console.log(`  open: https://sh.${BASE}/${pollHandle}\n`);
    return;
  }
}

if (cmd === 'enroll') await enroll(ARGS.slice(1));
else if (cmd === 'login') {
  const ec = await loadEnrollClaim();
  if (!ec) { console.error(`${CLI_NAME}: cannot load mobilebar/enroll-claim.mjs from ${INSTALL_ROOT} — run \`${CLI_NAME} update\``); process.exit(1); }
  const la = ec.parseLoginArgs(ARGS.slice(1));
  if (la.error) { console.error(`${CLI_NAME} login: ${la.error}`); process.exit(2); }
  await login(la.handle, { acceptNewOwner: la.acceptNewOwner, acceptNewOidc: la.acceptNewOidc, acceptBindChange: la.acceptBindChange, owner: la.owner });
}
else if (cmd === 'owner') process.exit(await ownerCmd(arg));
else if (cmd === 'share') process.exit(await shareCmd(ARGS.slice(1)));
else if (cmd === 'identity') process.exit(await identityCmd());
else if (cmd === 'fingerprint') process.exit(await identityCmd('fingerprint'));
else if (cmd === 'verify') process.exit(await verifyCmd(ARGS.slice(1)));
else if (cmd === 'collab') process.exit(await collabCmd(ARGS.slice(1)));
else if (cmd === 'local') process.exit(await localCmd(ARGS.slice(1)));
else if (cmd === 'quickstart') process.exit(await quickstartCmd(ARGS.slice(1)));
else if (cmd === 'sync') process.exit(await syncCmd(ARGS.slice(1)));
else if (cmd === 'status') {
  status();
  try {
    const r = await pinReport();
    if (r.state === 'pass') console.log('  bootstrap pin: OK');
    else if (r.state === 'off') console.log('  bootstrap pin: not enforced');
    else console.log(`  bootstrap pin: ${r.state.toUpperCase()} — refusing new peers; run \`${CLI_NAME} doctor\``);
  } catch { /* empty */ }
  try {
    const r = await restoreOutcomeCheck();
    const summary = (r.lines || []).find((l) => /restore outcome:/.test(l)) || (r.lines || [])[0];
    if (summary) console.log(summary.replace(/^\s+/, '  '));
    const spin = (r.lines || []).find((l) => /restore spinner:/.test(l));
    if (spin) console.log(spin.replace(/^\s+/, '  '));
    const stuck = (r.lines || []).find((l) => /restore stuck:/.test(l));
    if (stuck) console.log(stuck.replace(/^\s+/, '  '));
  } catch { /* empty */ }
  try {
    const a = await restoreAlarmCheck();
    if (a.alarm) console.log(a.lines[0].replace(/^\s+/, '  '));
  } catch { /* empty */ }
  try {
    const g = await saveGapCheck();
    if (g.alarm) console.log(g.lines[0].replace(/^\s+/, '  '));
  } catch { /* empty */ }
}
else if (cmd === 'doctor') {
  const jsonMode = ARGS.includes('--json');
  let bad = false;
  const checks = [];
  let cur = null;
  const realLog = console.log;
  const realError = console.error;
  const realWarn = console.warn;
  const capLine = (args) => {
    const line = format(...args);
    if (!cur || /^checking /.test(line.trim())) return;
    cur.lines.push(line);
  };
  if (jsonMode) {
    console.log = (...a) => capLine(a);
    console.error = (...a) => capLine(a);
    console.warn = (...a) => capLine(a);
  }
  const close = () => {
    if (!jsonMode || !cur) return;
    const failed = cur.failed;
    const detail = cur.lines.map((l) => l.trim()).filter(Boolean).join('\n');
    const marked = !failed && cur.lines.some((l) => /^[?!⚠]/.test(l.trim()));
    checks.push({ name: cur.name, status: failed ? 'fail' : marked ? 'warn' : 'ok', detail });
    cur = null;
  };
  const open = (name) => {
    if (!jsonMode) return;
    close();
    cur = { name, lines: [], failed: false };
  };
  const emitJson = () => {
    close();
    console.log = realLog;
    console.error = realError;
    console.warn = realWarn;
    realLog(JSON.stringify({ release: ident.release, host: ident.host, handles: ident.handles, ok: !bad, checks }));
    process.exit(bad ? 1 : 0);
  };
  const ident = doctorIdentity();
  if (!jsonMode) console.log(doctorHeader({ cli: CLI_NAME, ...ident }));
  if (ARGS.includes('--ack-restore') || process.argv.includes('--ack-restore')) {
    open('ack-restore');
    try { await ackRestore(); }
    catch (e) {
      console.error(`${CLI_NAME}: could not acknowledge the restore alarm: ${e.message}`);
      bad = true;
      if (cur) cur.failed = true;
      if (jsonMode) emitJson();
      process.exit(1);
    }
    close();
  }
  console.log('checking config…');
  open('config');
  try { await ensureConfig(); }
  catch (e) {
    console.error('doctor failed:', e.message);
    bad = true;
    if (cur) cur.failed = true;
    if (jsonMode) emitJson();
    process.exit(1);
  }
  close();
  console.log('checking handle-bind…');
  open('handle-bind');
  try {
    const r = hdnBindReport();
    for (const l of r.lines) console.log(l);
    if (r.degraded) bad = true;
    if (r.degraded && cur) cur.failed = true;
  } catch (e) { console.log('  ? handle-bind: check failed:', e.message); }
  close();
  console.log('checking GitHub owner link…');
  open('github-owner');
  try {
    const m = await loadOwnerCli();
    if (!m) console.log(`  ? GitHub owner: cannot load mobilebar/gh-owner-cli.mjs — run \`${CLI_NAME} update\``);
    else {
      if (!existsSync(OWNER_FILE)) {
        console.log(`  - GitHub owner: not linked (optional). If your primary email may change, \`${CLI_NAME} owner link\` keeps you from being locked out.`);
      } else {
        const r = m.ownerDoctorReport({ file: OWNER_FILE, cliName: CLI_NAME });
        for (const l of r.lines) console.log(l);
        if (r.degraded) bad = true;
        if (r.degraded && cur) cur.failed = true;
      }
    }
  } catch (e) { console.log('  ? GitHub owner: check failed:', e.message); }
  close();
  console.log('checking collaboration…');
  open('collaboration');
  try {
    const m = await loadCollabSetup();
    if (!m) console.log(`  ? collab: cannot load mobilebar/collab-setup.mjs — run \`${CLI_NAME} update\``);
    else {
      const r = m.collabDoctorReport({ file: m.boxIdentityPath(), cliName: CLI_NAME });
      for (const l of r.lines) console.log(l);
      if (r.degraded) bad = true;
      if (r.degraded && cur) cur.failed = true;
    }
  } catch (e) { console.log('  ? collab: check failed:', e.message); }
  close();
  console.log('checking bootstrap pin…');
  open('bootstrap-pin');
  let pinsOn = true;
  try {
    const r = await pinReport();
    pinsOn = r.state !== 'off';
    for (const l of r.lines) console.log(l);
    if (r.state === 'stale' || r.state === 'unsigned' || r.state === 'unknown') bad = true;
    if ((r.state === 'stale' || r.state === 'unsigned' || r.state === 'unknown') && cur) cur.failed = true;
  } catch (e) { console.log('  ? bootstrap pin: check failed:', e.message); }
  open('pin-alarm');
  try {
    const alarm = await import(pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'pin-alarm.mjs')).href)
      .catch(() => import(new URL('./mobilebar/pin-alarm.mjs', import.meta.url).href)).catch(() => null);
    let doc = null;
    try { doc = readFileSync(join(CONFIG_DIR, 'pin-alarm.json'), 'utf8'); } catch { /* empty */ }
    const fwdOn = !/^(0|off|false|no)$/i.test(String(proxyCfg('TT_FWD_PIN') || '').trim());
    if (alarm && doc) for (const l of alarm.describeAlarm(doc, Date.now(), { pinsOn: { bootstrap: pinsOn, fwd: fwdOn } })) { console.log(l.text); if (l.red) bad = true; }
    if (cur && cur.lines.some((l) => l.trim().startsWith('✗'))) cur.failed = true;
  } catch (e) { console.log('  ? pin alarm: check failed:', e.message); }
  open('update-channel');
  try {
    const note = linuxChannelNote({ channel: readEnv('TT_CHANNEL') || '', base: BASE, isMac: IS_MAC, cliName: CLI_NAME });
    if (note) console.log(note);
  } catch (e) { console.log('  ? update channel: check failed:', e.message); }
  close();
  console.log('checking configuration delivery…');
  open('configuration-delivery');
  try {
    const r = configDeliveryCheck();
    for (const l of r.lines) console.log(l);
    if (r.degraded) bad = true;
    if (r.degraded && cur) cur.failed = true;
  } catch (e) { console.log('  ? configuration delivery: check failed:', e.message); }
  let helpersFixable = false;
  close();
  console.log('checking helper scripts…');
  open('helper-scripts');
  try {
    const r = helperDrift();
    helpersFixable = Boolean(r.fixable);
    for (const l of r.lines) console.log(l);
    if (r.degraded) bad = true;
    if (r.degraded && cur) cur.failed = true;
  } catch (e) { console.log('  ? helper scripts: check failed:', e.message); }
  close();
  console.log('checking tmux topology…');
  open('tmux-topology');
  try {
    const r = await tmuxTopologyCheck();
    for (const l of r.lines) console.log(l);
    if (r.degraded) bad = true;
    if (r.degraded && cur) cur.failed = true;
  } catch (e) { console.log('  ? tmux topology: check failed:', e.message); }
  close();
  console.log('checking restore outcome…');
  open('restore-outcome');
  try {
    const r = await restoreOutcomeCheck();
    for (const l of r.lines) console.log(l);
  } catch (e) { console.log('  ? restore outcome: check failed:', e.message); }
  open('restore-alarm');
  try {
    const r = await restoreAlarmCheck();
    for (const l of r.lines) console.log(l);
    if (r.alarm) bad = true;
    if (r.alarm && cur) cur.failed = true;
  } catch (e) { console.log('  ? restore alarm: check failed:', e.message); }
  open('resurrect-save');
  try {
    const r = await saveGapCheck();
    for (const l of r.lines) console.log(l);
    if (r.alarm) bad = true;
    if (r.alarm && cur) cur.failed = true;
  } catch (e) { console.log('  ? resurrect save: check failed:', e.message); }
  let daemonState = '';
  close();
  console.log('checking terminal daemon (socket, owner, no TCP)…');
  open('terminal-daemon');
  try {
    const r = termDaemonCheck();
    daemonState = r.state;
    for (const l of r.lines) console.log(l);
    if (r.degraded) bad = true;
    if (r.degraded && cur) cur.failed = true;
    open('helper-gate');
    const g = helperGateCheck({ state: r.state, port: r.port });
    for (const l of g.lines) console.log(l);
    if (g.degraded) bad = true;
    if (g.degraded && cur) cur.failed = true;
  } catch (e) { console.log('  ? terminal daemon: check failed:', e.message); }
  close();
  console.log('checking the terminal notice…');
  open('terminal-notice');
  try {
    const r = termNoticeReport(readTermNotice(), { cliName: CLI_NAME });
    for (const l of r.lines) console.log(l);
    if (r.degraded) bad = true;
    if (r.degraded && cur) cur.failed = true;
  } catch (e) { console.log('  ? terminal notice: check failed:', e.message); }
  close();
  console.log('checking the terminal\'s ttyd version…');
  open('ttyd-version');
  try {
    const r = ttydVersionCheck();
    for (const l of r.lines) console.log(l);
    if (r.degraded) bad = true;
    if (r.degraded && cur) cur.failed = true;
  } catch (e) { console.log('  ? ttyd version: check failed:', e.message); }
  close();
  console.log('checking the terminal\'s prerequisites (tmux, ttyd)…');
  open('prerequisites');
  try {
    const { bin, defined } = terminalTtyd();
    const onPath = String(process.env.PATH || '').split(':').filter(Boolean).map((d) => join(d, 'tmux'));
    const tmux = [...DOCTOR_TMUX_CANDIDATES, ...onPath].find((p) => existsSync(p)) || null;
    const r = prereqReport({ hasTerminal: defined, tmux, ttydBin: bin, ttydExists: Boolean(bin && existsSync(bin)), cliName: CLI_NAME, base: BASE });
    for (const l of r.lines) console.log(l);
    if (r.degraded) bad = true;
    if (r.degraded && cur) cur.failed = true;
  } catch (e) { console.log('  ? prerequisites: check failed:', e.message); }
  let lingerValue = null;
  let lingerUser = '';
  if (!IS_MAC) {
    close();
    console.log('checking voice audio…');
    open('voice-audio');
    try {
      const vd = await import(pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'voice-doctor.mjs')).href)
        .catch(() => import(new URL('./mobilebar/voice-doctor.mjs', import.meta.url).href));
      const onPath = (c) => String(process.env.PATH || '').split(':').filter(Boolean).some((d) => existsSync(join(d, c)));
      const tmuxEnv = async () => {
        const mod = await loadTmuxSocket();
        if (!mod) return null;
        const home = homedir();
        const resolved = mod.resolveTmuxSocket({ socket: process.env[mod.SOCKET_ENV_KEY] || readEnv(mod.SOCKET_ENV_KEY) || '', home });
        const kept = (await loadTmuxKept())?.keptTmux(home) || null;
        const bin = process.env.TT_TMUX || kept || DOCTOR_TMUX_CANDIDATES.find((x) => existsSync(x)) || 'tmux';
        return output(bin, [...resolved.args, 'show-environment', '-g']) || null;
      };
      const env = await tmuxEnv();
      const uid = typeof process.getuid === 'function' ? process.getuid() : null;
      const audioEnv = { ...process.env, LANG: 'C', LC_ALL: 'C', ...(process.env.XDG_RUNTIME_DIR || uid == null ? {} : { XDG_RUNTIME_DIR: `/run/user/${uid}` }) };
      const audioOut = (f, a) => output(f, a, { env: audioEnv, timeout: 5000 });
      const probe = vd.voiceProbe({ output: audioOut, has: onPath, exists: existsSync, tmuxEnv: () => env });
      const voiceOff = /^(0|off|false|no)$/i.test(String(proxyCfg('TT_VOICE') || '').trim());
      for (const l of vd.voiceDoctorReport(probe, { cliName: CLI_NAME, voiceOff }).lines) console.log(l);
    } catch (e) { console.log('  ? voice audio: check failed:', e.message); }
    close();
    console.log('checking every termtether terminal unit for a TCP listener…');
    open('terminal-units');
    try {
      const home = process.env.TT_HOME || homedir();
      const { units, isOwned } = readTermUnits({ unitDir: join(home, '.config', 'systemd', 'user'), home });
      const r = termTcpUnitsReport(termTcpUnits(units, { isOwned }), { cliName: CLI_NAME });
      for (const l of r.lines) console.log(l);
      if (r.degraded) bad = true;
      if (r.degraded && cur) cur.failed = true;
    } catch (e) { console.log('  ? terminal units: check failed:', e.message); }
    close();
    console.log('checking for the ttyd package\'s own listener (TCP :7681)…');
    open('distro-ttyd');
    try {
      const r = distroTtydCheck();
      for (const l of r.lines) console.log(l);
      if (r.degraded) bad = true;
      if (r.degraded && cur) cur.failed = true;
    } catch (e) { console.log('  ? distro ttyd: check failed:', e.message); }
    close();
    console.log('checking linger (the terminal\'s /run/user dir survives logout)…');
    open('linger');
    try {
      const user = process.env.USER || process.env.LOGNAME || output('id', ['-un']).trim();
      let v = null;
      try { v = output('loginctl', ['show-user', user, '-p', 'Linger', '--value']); } catch { v = null; }
      let pid1 = '';
      try { pid1 = readFileSync('/proc/1/comm', 'utf8'); } catch { pid1 = ''; }
      const comm = String(pid1).replace(/\0/g, '').trim();
      lingerValue = comm && comm !== 'systemd' ? null : v;
      lingerUser = user;
      const r = lingerReport(v, { user, pid1 });
      for (const l of r.lines) console.log(l);
      if (r.degraded) bad = true;
      if (r.degraded && cur) cur.failed = true;
    } catch (e) { console.log('  ? linger: check failed:', e.message); }
  }
  close();
  console.log('checking node runtime…');
  open('node-runtime');
  try {
    const r = await nodeRuntimeCheck();
    for (const l of r.lines) console.log(l);
    if (r.degraded) bad = true;
    if (r.degraded && cur) cur.failed = true;
  } catch (e) { console.log('  ? node runtime: check failed:', e.message); }
  if (!IS_MAC) {
    close();
    console.log('checking the proxy unit for TT_CLI…');
    open('tt-cli');
    try {
      const r = ttCliUnitCheck();
      for (const l of r.lines) console.log(l);
    } catch (e) { console.log('  ? TT_CLI: check failed:', e.message); }
  }
  close();
  console.log('checking the box MCP…');
  open('box-mcp');
  try {
    if (jsonMode) {
      let buf = '';
      const stream = { write(s) { buf += String(s); return true; } };
      await boxMcpMain(['status'], { product: PRODUCT, configDir: CONFIG_DIR, installRoot: INSTALL_ROOT, home: process.env.TT_HOME || homedir(), cliName: CLI_NAME, stdout: stream, stderr: stream });
      for (const line of buf.split('\n')) if (line) console.log(line);
    } else {
      await boxMcpMain(['status'], { product: PRODUCT, configDir: CONFIG_DIR, installRoot: INSTALL_ROOT, home: process.env.TT_HOME || homedir(), cliName: CLI_NAME });
    }
  } catch (e) { console.log('  ? box MCP: check failed:', e.message); }
  if (IS_MAC) {
    close();
    console.log('checking service definition…');
    open('service-definition');
    try {
      const r = plistDriftCheck();
      for (const l of r.lines) console.log(l);
      if (r.degraded) bad = true;
      if (r.degraded && cur) cur.failed = true;
    } catch (e) { console.log('  ? service definition: check failed:', e.message); }
  }
  let wslFixes = [];
  let wslAfter = {};
  if (!IS_MAC) {
    try {
      open('wsl');
      const wd = await import(pathToFileURL(join(INSTALL_ROOT, 'mobilebar', 'wsl-doctor.mjs')).href)
        .catch(() => import(new URL('./mobilebar/wsl-doctor.mjs', import.meta.url).href));
      const wslExec = (file, args) => outputStatus(file, args, { timeout: 3000 });
      const fetchDate = async () => {
        const r = await fetch(`${AUTH}/`, { method: 'HEAD', signal: AbortSignal.timeout(3000) });
        return { date: r.headers.get('date'), at: Date.now() };
      };
      const r = await wd.wslDoctorReport({
        fs: { readFile: (p) => readFileSync(p, 'utf8'), exists: (p) => existsSync(p) }, exec: wslExec, fetchDate, env: process.env,
        base: BASE, cliName: CLI_NAME, installRoot: INSTALL_ROOT, home: process.env.TT_HOME || homedir(),
      });
      if (r.kind !== 'none') {
        console.log('checking WSL…');
        for (const l of r.lines) console.log(l);
        if (r.degraded) bad = true;
        if (r.degraded && cur) cur.failed = true;
        wslFixes = r.fixes; wslAfter = r.after;
      } else if (cur && cur.name === 'wsl') cur = null;
    } catch (e) { console.log('  ? WSL: check failed:', e.message); }
  }
  if (jsonMode) emitJson();
  try {
    const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY) && !isUnattended(process.env) && !process.env.TT_DOCTOR_NO_FIX;
    const fixes = [...doctorFixes({ lingerValue, daemonState, helpersFixable, user: lingerUser, cliName: CLI_NAME, isMac: IS_MAC, termUnit: PATHS.termUnit, selfArgv: [process.execPath, fileURLToPath(import.meta.url)] }), ...wslFixes];
    let closed = false;
    const done = await offerDoctorFixes({
      fixes, interactive,
      ask: (q) => new Promise((resolve) => {
        if (closed) { resolve(null); return; }
        const rl = createDoctorRl({ input: process.stdin, output: process.stdout });
        let answered = false;
        rl.on('close', () => { if (!answered) { closed = true; resolve(null); } });
        rl.question(q, (a) => { answered = true; rl.close(); resolve(a); });
      }),
      run: (argv) => tryRun(argv[0], argv.slice(1), { stdio: 'inherit' }),
      print: (l) => console.log(l),
    });
    for (const id of done.ran) for (const l of wslAfter[id] || []) console.log(l);
  } catch (e) { console.log('  ? fixes: could not offer them:', e.message); }
  console.log('done.');
  if (bad) {
    console.error(`${CLI_NAME}: doctor found a problem (see the ✗ lines above, and any line that says the terminal is down).`);
    process.exit(1);
  }
}
else if (cmd === 'uninstall') {
  const rest = ARGS.slice(1);
  let keep = false;
  let purge = false;
  let yes = false;
  let undoOutside = false;
  for (const a of rest) {
    if (a === '--keep-config') keep = true;
    else if (a === '--purge') purge = true;
    else if (a === '--yes') yes = true;
    else if (a === '--undo-outside') undoOutside = true;
    else { console.error(topUsage()); process.exit(2); }
  }
  const installer = join(INSTALL_ROOT, 'src', 'install.sh');
  const flags = `${yes ? ' TT_UNINSTALL_YES=1' : ''}${keep ? ' TT_UNINSTALL_KEEP_CONFIG=1' : ''}${purge ? ' TT_UNINSTALL_PURGE=1' : ''}${undoOutside ? ' TT_UNINSTALL_UNDO_OUTSIDE=1' : ''}`;
  if (!existsSync(installer)) {
    console.error(`${CLI_NAME}: no installer on this machine. Clean up with:\n  curl --proto '=https' --tlsv1.2 -fsSL https://${BASE}/install | TT_UNINSTALL=1${flags} bash`);
    process.exit(1);
  }
  const env = { ...process.env, TT_UNINSTALL: '1', RELAY_BASE_DOMAIN: BASE };
  if (yes) env.TT_UNINSTALL_YES = '1';
  if (keep) env.TT_UNINSTALL_KEEP_CONFIG = '1';
  else delete env.TT_UNINSTALL_KEEP_CONFIG;
  if (purge) env.TT_UNINSTALL_PURGE = '1';
  else delete env.TT_UNINSTALL_PURGE;
  if (undoOutside) env.TT_UNINSTALL_UNDO_OUTSIDE = '1';
  else delete env.TT_UNINSTALL_UNDO_OUTSIDE;
  if (!tryRun('bash', [installer], { stdio: 'inherit', env })) process.exit(1);
  process.exit(0);
}
else if (cmd === 'update') await update();
else if (cmd === 'repair') {
  const r = plistDriftCheck();
  for (const l of r.lines) console.log(l);
  const drift = plistDriftState({ xml: IS_MAC ? safeRead(join(LD_DIR, `${MAC_LABEL}.plist`)) : null, nodeExists: isExecFile });
  const container = resolveContainer({ isMac: IS_MAC, find: (f) => shippedContainer(f) });
  const plan = repairPlan({
    drift,
    containerDir: container || '',
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    isMac: IS_MAC,
    base: BASE,
    product: PRODUCT,
  });
  if (plan.action === 'none') { console.log(`  nothing to repair — ${plan.reason}`); process.exit(0); }
  if (plan.action === 'blocked') { console.error(`  cannot repair: ${plan.reason.replace(/<cli>/g, CLI_NAME)}`); process.exit(1); }
  if (plan.action === 'instruct') {
    console.log(`\n  ${plan.reason}. Run this yourself, once:\n\n      ${plan.command}\n`);
    process.exit(1);
  }
  console.log(`\n==> re-running the installer's service-definition step (it asks for sudo itself, once):\n      ${plan.command}\n`);
  const [bin, ...argv] = plan.argv;
  const st = tryRun(bin, argv, { stdio: 'inherit', env: { ...process.env, ...plan.env } });
  if (!st) { console.error(`\n${CLI_NAME}: repair failed. Run it by hand:  ${plan.command}`); process.exit(1); }
  console.log(`\n✓ service definition repaired. Run \`${CLI_NAME} doctor\` to confirm.`);
}
else if (cmd === 'box-mcp') {
  process.exit(await boxMcpMain(ARGS.slice(1), {
    product: PRODUCT,
    configDir: CONFIG_DIR,
    installRoot: INSTALL_ROOT,
    home: process.env.TT_HOME || homedir(),
    cliName: CLI_NAME,
  }));
}
else if (cmd === 'fleet') {
  process.exit(await fleetMain(ARGS.slice(1), { product: PRODUCT, home: process.env.TT_HOME || homedir() }));
}
else if (cmd === 'cert') {
  const r = await cert(ARGS.includes('--force') || process.argv.includes('--force'));
  if (r === 'retired') console.log('cert issuance is retired: this box connects over WebRTC and needs no cert.');
  if (r === 'issued' && !IS_MAC) tryRun('systemctl', ['--user', 'try-restart', `${PROXY_UNIT}.service`], { stdio: 'ignore' });
  process.exit(r === 'issued' ? 0 : r === 'ok' ? 2 : 1);
}
else if (cmd === '--help' || cmd === '-h' || cmd === 'help') { console.log(topUsage()); process.exit(0); }
else { console.error(topUsage()); process.exit(2); }

function topUsage() {
  return `usage: ${CLI_NAME} <login <handle> [--owner you@example.com] [--accept-new-owner] [--accept-new-oidc] [--accept-bind-change] | enroll [--session] [--owner you@example.com] | owner <link [--force]|refresh|unlink|status> | share <add [--role co-owner|standard|read-only] [--notify] <email:x|github:x>|role <email:x|github:x> <role>|rm <email:x|github:x>|ls> | identity [--words|--qr|--pair|--json] | fingerprint (same as identity) | verify <on|off|status|delete> | collab <setup|off|peers|trust|forget|ls|show|watch|purge> | local <on [--port N]|off|open [--print]|status|rotate> | quickstart [status|--rearm] | sync <status|requests|confirm <handle>|remove <handle>|admit <fingerprint>|on|off> | box-mcp [--daemon|audit|install|enable|disable|status|register|unregister] | fleet <wait <task_id>...|watch> [--json] | status | doctor [--ack-restore] [--json] | cert | update | repair | uninstall [--yes] [--keep-config] [--purge] [--undo-outside]>\n  termtether.io uses the termtether command; termtether.dev uses termtether-dev\n  enroll reads the setup ticket from stdin. A terminal prompts for it and does not echo it.\n  uninstall removes this product's units and files. It asks before removing ~/.config. --yes skips that question and undoes outside changes recorded in outside-changes.tsv. --keep-config leaves ~/.config. --purge also removes shared helpers when no other TermTether product is installed. --undo-outside also removes the Claude Code and Codex CLIs that ledger recorded. Without that flag those CLIs are kept.\n\n${registerHelpLine(CLI_NAME)}\n  ${CLI_NAME} box-mcp --help     every box-mcp word`;
}

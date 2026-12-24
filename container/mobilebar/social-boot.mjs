
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { CONFIG_DIR, RELAY_BASE, cfg } from './config.mjs';
import { boxIdentity, signChainEntry, signChainJoin, signSyncRecord } from './identity.mjs';
import { buildJoin, canonicalJson, joinCanonical, lineOf } from './chain-core.mjs';
import { githubIdForBox, readFeatureState } from './github-identity.mjs';
import { fpWords } from './fp-shared.mjs';
import { peersPath } from './collab-peers.mjs';
import { createPeopleStore, peoplePath } from './collab-people.mjs';
import { collabEngine } from './collab.mjs';
import { collabSwitchOn, turnCollabOff } from './collab-switch.mjs';

export { turnCollabOff };
import {
  settingSpec, settingsFile, readStore, writeStoreValue, effectiveSettings, SCOPE_PRODUCT,
} from './settings.mjs';
import { createSocialStore, socialStateDir } from './social-store.mjs';
import { createSocialClient, signalHostFrom } from './social-client.mjs';
import { createSocialOps, watchSocialState } from './social-ops.mjs';
import { createSyncStore, syncPath } from './sync-store.mjs';
import { versionSigner } from './sync-members.mjs';
import { readAdmitted, syncItemOn, helloNamesFile } from './sync-wire.mjs';
import { readHelloNames } from './sync-hello-names.mjs';
import { COLLAB_PEOPLE_NS } from './sync-collab-people.mjs';
import { FWD_RULES_NS } from './sync-forwards.mjs';

export function loadBoxKey() {
  const id = boxIdentity();
  if (!id || !id.fp || !id.pubJwk) return null;
  return { fp: id.fp, pub: id.pubJwk };
}

function signEntry(payload) {
  const canonical = canonicalJson(payload);
  if (canonical == null) return null;
  const signed = signChainEntry(canonical);
  if (!signed || typeof signed.sig !== 'string') return null;
  return lineOf(payload, signed.sig, signed.pub);
}

function signJoin(req) {
  const canonical = joinCanonical(req);
  if (canonical == null) return null;
  const signed = signChainJoin(canonical);
  if (!signed || typeof signed.sig !== 'string') return null;
  return buildJoin(req, signed.sig);
}

export function signalHostNow() {
  return signalHostFrom(cfg('TT_SIGNAL_HOST', ''), RELAY_BASE);
}

export function deviceCred() {
  return cfg('TT_CONNECTOR_CRED', '');
}

export function cliNameFrom(env) {
  const base = String((env && env.TT_CLI) || '').split('/').filter(Boolean).pop() || '';
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(base) ? base : 'termtether';
}

export function readSyncOn({ configDir, env }) {
  try {
    const spec = settingSpec('sync.enabled');
    const file = settingsFile(SCOPE_PRODUCT, { configDir, sharedDir: configDir });
    const store = readStore(file);
    const row = effectiveSettings({
      stores: { [SCOPE_PRODUCT]: store },
      env: env || {},
    }).find((item) => item.key === spec.key);
    return !!(row && row.value);
  } catch { return false; }
}

export function turnSyncOff({ configDir, env }) {
  const spec = settingSpec('sync.enabled');
  const file = settingsFile(SCOPE_PRODUCT, { configDir, sharedDir: configDir });
  const store = readStore(file);
  const row = effectiveSettings({
    stores: { [SCOPE_PRODUCT]: store },
    env: env || {},
  }).find((item) => item.key === spec.key);
  if (row && row.locked) return { ok: false, locked: true, env: row.env };
  const wrote = writeStoreValue(file, spec.key, false);
  return wrote.ok ? { ok: true, changed: true } : wrote;
}


export function nameReaders(configDir) {
  return {
    names: () => readAdmitted(configDir),
    helloNames: () => readHelloNames(helloNamesFile(configDir)),
  };
}

export function openSocial(opts = {}) {
  const configDir = opts.configDir || CONFIG_DIR;
  const env = opts.env || process.env;
  const home = opts.home || homedir();
  const base = opts.base != null ? opts.base : RELAY_BASE;
  const store = opts.store || createSocialStore({
    configDir,
    peerDir: opts.peerDir || socialStateDir(env, home),
    peersFile: opts.peersFile || peersPath(configDir),
  });
  const handle = opts.handle != null ? opts.handle : cfg('TT_HANDLE', '');
  const client = opts.client || createSocialClient({
    fetch: opts.fetch || globalThis.fetch,
    signalHost: opts.signalHost != null ? opts.signalHost : signalHostNow(),
    cred: opts.cred != null ? opts.cred : deviceCred(),
    handle,
  });
  return createSocialOps({
    store,
    client,
    key: opts.key || loadBoxKey,
    signEntry: opts.signEntry || signEntry,
    signJoin: opts.signJoin || signJoin,
    githubId: opts.githubId || (() => githubIdForBox({ configDir })),
    gistId: opts.gistId || (() => readFeatureState({ configDir }).gistId || null),
    now: opts.now,
    syncOff: opts.syncOff || (() => turnSyncOff({ configDir, env })),
    collabOff: opts.collabOff || (() => turnCollabOff({ configDir, boxGist: opts.boxGist })),
    collabOn: opts.collabOn || (() => collabSwitchOn({ configDir, env })),
    syncOn: opts.syncOn || (() => readSyncOn({ configDir, env })),
    syncPeopleOn: opts.syncPeopleOn || (() => syncItemOn(COLLAB_PEOPLE_NS, { configDir, env })),
    syncForwardsOn: opts.syncForwardsOn || (() => syncItemOn(FWD_RULES_NS, { configDir, env })),
    gh: opts.gh,
    base,
    peopleSync: opts.peopleSync,
    peersFile: opts.peersFile || peersPath(configDir),
    words: opts.words || fpWords,
    trustStore: opts.trustStore || null,
    openTrustStore: opts.openTrustStore || (() => openTrustStore(configDir)),
    handle,
    names: opts.names || nameReaders(configDir).names,
    helloNames: opts.helloNames || nameReaders(configDir).helloNames,
    peopleStore: opts.peopleStore !== undefined
      ? opts.peopleStore
      : createPeopleStore({ file: peoplePath(opts.peersFile || peersPath(configDir)) }),
    endSessions: opts.endSessions || (() => {
      const eng = collabEngine();
      if (eng && typeof eng.recheck === 'function') eng.recheck();
    }),
    cliName: opts.cliName || cliNameFrom(env),
    linkName: opts.linkName || (() => { try { return readFeatureState({ configDir }).login || ''; } catch { return ''; } }),
    relayBase: opts.relayBase != null ? opts.relayBase : RELAY_BASE,
  });
}

function openTrustStore(configDir) {
  const file = syncPath(configDir);
  if (!existsSync(file)) return null;
  const id = boxIdentity();
  if (!id || !id.fp) return null;
  return createSyncStore({
    file,
    self: id.fp,
    sign: versionSigner({ sign: signSyncRecord }),
  });
}

export function bootSocial(opts = {}) {
  const configDir = opts.configDir || CONFIG_DIR;
  const env = opts.env || process.env;
  const home = opts.home || homedir();
  const store = opts.store || createSocialStore({
    configDir,
    peerDir: opts.peerDir || socialStateDir(env, home),
    peersFile: opts.peersFile || peersPath(configDir),
  });
  const ops = openSocial({ ...opts, store });
  const boot = ops.upgrade();
  const stopWatch = opts.watch === false
    ? () => {}
    : watchSocialState(store, { intervalMs: opts.watchMs || 1000 });
  const refresh = Promise.resolve().then(async () => {
    try {
      const view = await ops.status();
      if (view && view.state !== 'off') return await ops.refresh();
      return null;
    } catch {
      return { ok: false, reason: 'refresh' };
    }
  });
  refresh.catch(() => {});
  return { ...boot, refresh, stopWatch };
}

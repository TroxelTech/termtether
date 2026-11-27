
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { readStoreFile, writeStoreFile, peersPath } from './collab-peers.mjs';
import { createPeopleStore, peoplePath, setPeopleChangeHook } from './collab-people.mjs';
import { effectiveSettings, readStore, settingsFile, SCOPE_PRODUCT } from './settings.mjs';
import { createSyncStore, syncPath } from './sync-store.mjs';
import { BOX_ID_RE } from './sync-version.mjs';
import { versionSigner, versionAcceptor, memberOf } from './sync-members.mjs';
import {
  createCollabPeopleModule, peopleChangeWriter, reconcileCollabPeople, seedCollabPeople,
} from './sync-collab-people.mjs';

export const SYNC_ENABLED_KEY = 'sync.enabled';
export const REQUESTS_FILE_NAME = 'requests.json';
export const REQUESTS_MAX = 16;
export const REQUEST_TTL_MS = 7 * 24 * 3_600_000;
export const POLL_MS = 60_000;
export const REQUEST_PUSH_DELAY_MS = 2 * 60_000;
export const REQUEST_PUSHES_PER_HOUR = 3;
export const RETRY_TRIES = 4;
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const GIST_RE = /^[0-9a-f]{1,64}$/;
const HOUR_MS = 3_600_000;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const defaultConfigDir = () => process.env.TT_CONFIG_DIR || join(homedir(), '.config', 'termtether');

export function syncEnabledSetting({ configDir, env = process.env } = {}) {
  try {
    const row = effectiveSettings({ stores: { [SCOPE_PRODUCT]: readStore(settingsFile(SCOPE_PRODUCT, { configDir })) }, env })
      .find((r) => r.key === SYNC_ENABLED_KEY);
    return !!row && row.value === true;
  } catch { return false; }
}

export function openOwnerSyncStore({ configDir = defaultConfigDir(), self, signRecord, endSessions, notify, now } = {}) {
  const people = createPeopleStore({ file: peoplePath(peersPath(configDir)), onChange: null });
  const mod = createCollabPeopleModule({ people, endSessions, notify });
  const store = createSyncStore({
    file: syncPath(configDir), self, ...(now ? { now } : {}),
    sign: versionSigner(signRecord ? { sign: signRecord } : {}), accept: versionAcceptor(),
  });
  return { store, mod, people };
}

export async function withStoreRetry(fn, { tries = RETRY_TRIES, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      const code = e && e.code;
      if (i >= tries || (code !== 'store-busy' && code !== 'store-lock-lost')) throw e;
      await wait(50 * i);
    }
  }
}


export function requestsPath(configDir = defaultConfigDir()) {
  return join(dirname(syncPath(configDir)), REQUESTS_FILE_NAME);
}

export function validateRequests(d) {
  if (!isObj(d) || d.v !== 1 || !isObj(d.r)) return null;
  if (Object.keys(d).some((k) => k !== 'v' && k !== 'r')) return null;
  const r = Object.create(null);
  for (const [fp, q] of Object.entries(d.r)) {
    if (!BOX_ID_RE.test(fp) || !isObj(q)) return null;
    if (typeof q.handle !== 'string' || !HANDLE_RE.test(q.handle)) return null;
    if (typeof q.gist !== 'string' || !GIST_RE.test(q.gist)) return null;
    if (!isObj(q.pub) || !Number.isSafeInteger(q.at) || q.at < 0) return null;
    r[fp] = { handle: q.handle, gist: q.gist, pub: q.pub, at: q.at };
  }
  if (Object.keys(r).length > REQUESTS_MAX) return null;
  return { v: 1, r: { ...r } };
}
const emptyRequests = () => ({ v: 1, r: {} });

export function readRequests(file, { now = Date.now() } = {}) {
  const got = readStoreFile(file, validateRequests, emptyRequests);
  if (!got.ok) return [];
  return Object.entries(got.doc.r)
    .filter(([, q]) => now - q.at < REQUEST_TTL_MS)
    .map(([fp, q]) => ({ fp, ...q }))
    .sort((a, b) => b.at - a.at);
}

export function noteRequest(file, { fp, handle, gist, pub }, { now = Date.now() } = {}) {
  const got = readStoreFile(file, validateRequests, emptyRequests);
  const doc = got.ok ? got.doc : emptyRequests();
  const prev = doc.r[fp];
  const fresh = !prev || now - prev.at >= REQUEST_TTL_MS || prev.handle !== handle;
  const r = { ...doc.r, [fp]: { handle, gist, pub, at: fresh ? now : prev.at } };
  const keep = Object.entries(r).filter(([, q]) => now - q.at < REQUEST_TTL_MS).sort((a, b) => b[1].at - a[1].at).slice(0, REQUESTS_MAX);
  const w = writeStoreFile(file, { v: 1, r: Object.fromEntries(keep) }, validateRequests);
  return w.ok && fresh;
}

export function dropRequest(file, fp) {
  const got = readStoreFile(file, validateRequests, emptyRequests);
  if (!got.ok || got.missing || !Object.hasOwn(got.doc.r, fp)) return false;
  const r = { ...got.doc.r };
  delete r[fp];
  return writeStoreFile(file, { v: 1, r }, validateRequests).ok;
}


export async function installPeopleSync({ configDir = defaultConfigDir(), env = process.env, identity = null } = {}) {
  if (!existsSync(syncPath(configDir)) && !syncEnabledSetting({ configDir, env })) return false;
  const { boxIdentity, signSyncRecord } = identity || await import('./identity.mjs');
  const id = boxIdentity();
  if (!id || !id.fp) return false;
  const { store, mod } = openOwnerSyncStore({ configDir, self: id.fp, signRecord: signSyncRecord });
  setPeopleChangeHook(peopleChangeWriter(store, mod));
  return true;
}

const refusedNotice = ({ notify, log }) => ({ refused }) => {
  log(`[termtether/sync] local change not synced: refused=${refused.length}`);
  notify({ tag: 'tt-sync-local-refused', text: 'A change to trusted or blocked people on this box did not reach box sync. Your other boxes do not have it; make the change again, or check `termtether sync status`.' });
};


export function installEarlyPeopleHook({ configDir = defaultConfigDir(), env = process.env, identity, signRecord, notify = () => {}, log = () => {} } = {}) {
  if (!existsSync(syncPath(configDir)) && !syncEnabledSetting({ configDir, env })) return false;
  const id = typeof identity === 'function' ? identity() : null;
  if (!id || !id.fp) return false;
  const { store, mod } = openOwnerSyncStore({ configDir, self: id.fp, signRecord });
  setPeopleChangeHook(peopleChangeWriter(store, mod, { onRefused: refusedNotice({ notify, log }) }));
  return true;
}

export function handlesLister({ RELAY_BASE, TT_HANDLE, TT_CRED, fetchImpl = globalThis.fetch }) {
  return async () => {
    try {
      const r = await fetchImpl(`https://auth.${RELAY_BASE}/__handles?handle=${encodeURIComponent(TT_HANDLE)}`, {
        headers: { 'x-tt-cred': TT_CRED }, signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) return null;
      const d = await r.json();
      if (!d || !Array.isArray(d.handles)) return null;
      return d.handles.map((h) => ({ handle: String((h && h.handle) || '').toLowerCase(), online: !!(h && h.online) }))
        .filter((h) => HANDLE_RE.test(h.handle));
    } catch { return null; }
  };
}

export function createOwnerSync({
  configDir = defaultConfigDir(), self, signRecord, env = process.env, engineFactory,
  notify = () => {}, endSessions = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  log = () => {}, wait,
}) {
  const { store, mod, people } = openOwnerSyncStore({ configDir, self, signRecord, endSessions, notify, now });
  const reqFile = requestsPath(configDir);
  const enabled = () => syncEnabledSetting({ configDir, env });
  let engine = null;
  let running = false;
  let timer = null;
  let stopped = false;
  let applying = Promise.resolve();
  const requestPushes = [];
  let heldSince = -Infinity;
  const retry = (fn) => withStoreRetry(fn, wait ? { wait } : {});

  const onRefused = refusedNotice({ notify, log });
  const hook = () => setPeopleChangeHook(peopleChangeWriter(store, mod, { onWrite: () => { if (engine && running) engine.changed(); }, onRefused }));
  if (existsSync(store.file)) hook();

  async function reconcile() {
    try { await retry(() => reconcileCollabPeople(people, store, mod, { endSessions, notify })); }
    catch (e) { log(`[termtether/sync] reconcile failed: ${(e && e.code) || 'error'}`); }
  }
  async function prepare() {
    hook();
    await reconcile();
    try {
      const r = await retry(() => seedCollabPeople(store, mod));
      if (r.seeded.length || r.refused.length) log(`[termtether/sync] seeded=${r.seeded.length} refused=${r.refused.length}`);
    } catch (e) { log(`[termtether/sync] seed failed: ${(e && e.code) || 'error'}`); }
  }

  function onChanges(changes) {
    applying = applying.then(async () => {
      try { await retry(() => mod.applyRemote(changes)); }
      catch (e) { log(`[termtether/sync] apply failed: ${(e && e.code) || 'error'}`); await reconcile(); }
    });
  }

  function build() {
    engine = engineFactory({ store, enabled });
    engine.events.on('changes', onChanges);
    engine.events.on('joined', ({ handle, fp }) => {
      dropRequest(reqFile, fp);
      notify({ tag: `tt-sync-joined:${fp}`, text: `Box ${handle} joined your box sync.` });
    });
    engine.events.on('request', (q) => {
      let fresh = false;
      try { fresh = noteRequest(reqFile, q, { now: now() }); } catch { fresh = false; }
      if (!fresh) return;
      setTimer(() => {
        let still = false;
        try { still = memberOf(store.read(), q.fp).state === 'unknown'; } catch { still = false; }
        if (!still || stopped) return;
        const t = now();
        while (requestPushes.length && requestPushes[0] <= t - HOUR_MS) requestPushes.shift();
        if (requestPushes.length < REQUEST_PUSHES_PER_HOUR) {
          requestPushes.push(t);
          notify({ tag: `tt-sync-request:${q.fp}`, text: `Box ${q.handle} asks to join your box sync. To let it in, run on this box: termtether sync confirm ${q.handle}` });
        } else if (heldSince <= t - HOUR_MS) {
          heldSince = t;
          notify({ tag: 'tt-sync-requests', text: 'More boxes asked to join your box sync. To see them, run on this box: termtether sync requests' });
        } else log('[termtether/sync] request push held: hourly cap');
      }, REQUEST_PUSH_DELAY_MS);
    });
    engine.events.on('removed', () => notify({ tag: 'tt-sync-removed', text: 'This box was removed from your box sync. It keeps its copy and no longer syncs.' }));
  }

  async function poll() {
    if (stopped) return;
    const on = enabled();
    if (on && !running) {
      await prepare();
      if (stopped) return;
      if (!engine) build();
      running = true;
      log('[termtether/sync] on');
      await engine.start();
    } else if (!on && running) {
      running = false;
      engine.stop();
      log('[termtether/sync] off');
    }
  }
  const loop = () => { timer = setTimer(() => { timer = null; poll().catch(() => {}).finally(() => { if (!stopped) loop(); }); }, POLL_MS); };

  return {
    get engine() { return engine; },
    store,
    async start() { await poll(); if (!stopped) loop(); },
    poll,
    stop() { stopped = true; if (timer) { clearTimer(timer); timer = null; } if (engine && running) engine.stop(); running = false; },
    settled: () => applying,
    status: () => ({ enabled: enabled(), running, ...(engine ? { engine: engine.status() } : {}) }),
  };
}

let _sync = null;
export const ownerSync = () => _sync;

export async function startOwnerSync({
  SIGNAL_HOST, TT_HANDLE, TT_CRED, CONFIG_DIR, RELAY_BASE, notify, endSessions, log = console.log, env = process.env,
}) {
  if (_sync) return _sync;
  const configDir = CONFIG_DIR || defaultConfigDir();
  const WS = (await import('ws').catch(() => null))?.WebSocket;
  const ndcMod = await import('node-datachannel').catch(() => null);
  const ndc = ndcMod && (ndcMod.default || ndcMod);
  if (!WS || !ndc) return null;
  const { boxIdentity, signSyncRecord, signSyncHello } = await import('./identity.mjs');
  const id = boxIdentity();
  if (!id || !id.fp) { log('[termtether/sync] no box identity: box sync off'); return null; }
  const { verifyGist } = await import('./gist-verify.mjs');
  const { collabGistId, githubIdForBox } = await import('./github-identity.mjs');
  const { createSyncEngine } = await import('./sync-engine.mjs');
  const listHandles = handlesLister({ RELAY_BASE, TT_HANDLE, TT_CRED });
  _sync = createOwnerSync({
    configDir, self: id.fp, signRecord: signSyncRecord, env, notify, endSessions, log,
    engineFactory: ({ store, enabled }) => createSyncEngine({
      host: SIGNAL_HOST, cred: TT_CRED, ownHandle: TT_HANDLE, self: id.fp, store, WS, ndc,
      listHandles,
      gist: (args) => verifyGist(args),
      ownGithubId: () => githubIdForBox({ configDir }),
      ownGist: () => { const me = boxIdentity(); return collabGistId({ configDir, boxGist: me && me.gist && me.gist.id }); },
      sign: signSyncHello,
      enabled,
      log,
    }),
  });
  await _sync.start();
  return _sync;
}


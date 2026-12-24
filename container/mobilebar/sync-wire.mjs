
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { readStoreFile, writeStoreFile, peersPath } from './collab-peers.mjs';
import { writeFileAtomic } from './http-util.mjs';
import { createPeopleStore, liftedChainsIn, peoplePath, setPeopleChangeHook } from './collab-people.mjs';
import { effectiveSettings, readStore, settingsFile, SCOPE_PRODUCT, STORE_KEY } from './settings.mjs';
import { socialOn, socialDir, readChain, readState, onChainWritten, CHAIN_FILE, STATE_FILE } from './social-store.mjs';
import { verifyChain } from './chain-core.mjs';
import { createSyncStore, syncPath } from './sync-store.mjs';
import { attachChatLog } from './chat-log.mjs';
import { chatLogInputs } from './chat-log-inputs.mjs';
import { BOX_ID_RE } from './sync-version.mjs';
import { versionSigner, versionAcceptor } from './sync-members.mjs';
import {
  COLLAB_PEOPLE_NS, createCollabPeopleModule, peopleChangeWriter, reconcileCollabPeople, seedCollabPeople,
} from './sync-collab-people.mjs';
import { FWD_RULES_NS, createFwdRulesModule, fwdRuleChangeWriter, seedFwdRules } from './sync-forwards.mjs';
import {
  COLLAB_CHAINS_NS, applyChainChanges, chainsChangeWriter, reconcileCollabChains, seedCollabChains,
} from './sync-collab-chains.mjs';
import { fpWords } from './fp-shared.mjs';
import { flaggedTrusts, revokedKeyFps } from './trust-review.mjs';
import { boxOwnFingerprint } from './identity.mjs';

export const SYNC_ENABLED_KEY = 'sync.enabled';
export const SYNC_ITEMS = Object.freeze({ [COLLAB_PEOPLE_NS]: 'sync.people', [COLLAB_CHAINS_NS]: 'sync.people', [FWD_RULES_NS]: 'sync.forwards' });
export const REQUESTS_FILE_NAME = 'requests.json';
export const REQUESTS_MAX = 16;
export const REQUEST_TTL_MS = 7 * 24 * 3_600_000;
export const POLL_MS = 60_000;
export const REQUEST_PUSH_DELAY_MS = 2 * 60_000;
export const REQUEST_PUSHES_PER_HOUR = 3;
export const RETRY_TRIES = 4;
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const GIST_RE = /^[0-9a-f]{1,64}$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const defaultConfigDir = () => process.env.TT_CONFIG_DIR || join(homedir(), '.config', 'termtether');

export function syncEnabledSetting({ configDir, env = process.env } = {}) {
  try {
    const dir = configDir || defaultConfigDir();
    if (!socialOn(dir)) return false;
    if (readState(socialDir(dir)).hold) return false;
    const row = effectiveSettings({ stores: { [SCOPE_PRODUCT]: readStore(settingsFile(SCOPE_PRODUCT, { configDir: dir })) }, env })
      .find((r) => r.key === SYNC_ENABLED_KEY);
    return !!row && row.value === true;
  } catch { return false; }
}

export function syncItemOn(ns, { configDir, env = process.env } = {}) {
  try {
    if (!Object.hasOwn(SYNC_ITEMS, ns)) return true;
    const dir = configDir || defaultConfigDir();
    if (!socialOn(dir)) return false;
    if (readState(socialDir(dir)).hold) return false;
    const row = effectiveSettings({ stores: { [SCOPE_PRODUCT]: strictStore(settingsFile(SCOPE_PRODUCT, { configDir: dir })) }, env })
      .find((r) => r.key === SYNC_ITEMS[ns]);
    return !!row && row.value === true;
  } catch { return false; }
}

function strictStore(file) {
  if (!existsSync(file)) return {};
  const o = JSON.parse(readFileSync(file, 'utf8'));
  const st = isObj(o) ? (o[STORE_KEY] === undefined ? {} : o[STORE_KEY]) : null;
  if (!isObj(st)) throw new Error('settings-malformed');
  return st;
}

export const SYNC_ITEMS_MIGRATED_KEY = 'syncItemsMigrated';
const SYNC_ITEMS_MIGRATION = 1;
export const MIGRATION_1_ITEMS = Object.freeze(['sync.people']);

export function migrateSyncItems({ configDir = defaultConfigDir(), env = process.env, write = writeFileAtomic } = {}) {
  const file = settingsFile(SCOPE_PRODUCT, { configDir });
  if (!file) return { ran: false, items: [] };
  let all = {};
  if (existsSync(file)) {
    try { all = JSON.parse(readFileSync(file, 'utf8')); } catch { return { ran: false, items: [] }; }
    if (!isObj(all)) return { ran: false, items: [] };
  }
  if (all[SYNC_ITEMS_MIGRATED_KEY] >= SYNC_ITEMS_MIGRATION) return { ran: false, items: [] };
  if (all[STORE_KEY] !== undefined && !isObj(all[STORE_KEY])) return { ran: false, items: [] };
  const st = isObj(all[STORE_KEY]) ? { ...all[STORE_KEY] } : {};
  const syncOn = effectiveSettings({ stores: { [SCOPE_PRODUCT]: st }, env })
    .find((r) => r.key === SYNC_ENABLED_KEY)?.value === true;
  const items = [];
  if (syncOn) {
    for (const key of MIGRATION_1_ITEMS) {
      if (Object.hasOwn(st, key)) continue;
      st[key] = true;
      items.push(key);
    }
  }
  const next = { ...all, [SYNC_ITEMS_MIGRATED_KEY]: SYNC_ITEMS_MIGRATION };
  if (items.length) next[STORE_KEY] = st;
  try {
    mkdirSync(dirname(file), { recursive: true });
    write(file, JSON.stringify(next));
  } catch { return { ran: false, items: [] }; }
  return { ran: true, items };
}

function itemGateFor(configDir, env) {
  let turn = null;
  return (ns) => {
    if (!turn) { turn = new Map(); queueMicrotask(() => { turn = null; }); }
    if (!turn.has(ns)) turn.set(ns, syncItemOn(ns, { configDir, env }));
    return turn.get(ns);
  };
}

function fileBytes(file) {
  try { return readFileSync(file); }
  catch { return null; }
}
function contentMark(chainBuf, stateBuf) {
  const h = createHash('sha256');
  h.update(chainBuf);
  h.update('\0');
  if (stateBuf) h.update(stateBuf);
  return h.digest('base64url');
}

export function chainPubs(configDir, { verify = verifyChain } = {}) {
  let cache = null;
  const load = () => {
    const dir = socialDir(configDir);
    const chainBuf = fileBytes(join(dir, CHAIN_FILE));
    if (!chainBuf) { cache = null; const err = new Error('unreadable'); err.code = 'unreadable'; throw err; }
    const stateBuf = fileBytes(join(dir, STATE_FILE));
    const mark = contentMark(chainBuf, stateBuf);
    if (cache && cache.mark === mark) return cache;
    let lines;
    try { lines = readChain(dir); }
    catch { cache = null; const err = new Error('unreadable'); err.code = 'unreadable'; throw err; }
    const got = verify(lines);
    const state = readState(dir);
    const keys = new Map();
    const same = !!(got && got.ok && state.chain && got.chain === state.chain && Array.isArray(got.keys));
    if (same) for (const k of got.keys) if (k && k.fp && k.pub) keys.set(k.fp, k.pub);
    cache = { mark, keys, ok: same };
    return cache;
  };
  const lookup = (fp) => {
    const got = load();
    if (!got.ok) return null;
    return got.keys.get(fp) || null;
  };
  lookup.verified = () => load().ok === true;
  lookup.ids = () => {
    const got = load();
    return got.ok ? [...got.keys.keys()] : null;
  };
  return lookup;
}

export function chainActiveOf(activePub) {
  return (fp) => {
    if (activePub.verified() !== true) {
      const err = new Error('unverified');
      err.code = 'unverified';
      throw err;
    }
    return activePub(fp) != null;
  };
}

export function chainActiveSet(activePub) {
  return () => {
    const ids = activePub.ids();
    if (!ids) {
      const err = new Error('unverified');
      err.code = 'unverified';
      throw err;
    }
    return ids;
  };
}

export function admittedFile(configDir = defaultConfigDir()) {
  return join(dirname(syncPath(configDir)), 'admitted.json');
}

export function helloNamesFile(configDir = defaultConfigDir()) {
  return join(dirname(syncPath(configDir)), 'hello-names.json');
}

export function readAdmitted(configDir = defaultConfigDir()) {
  const names = new Map();
  try {
    const raw = JSON.parse(readFileSync(admittedFile(configDir), 'utf8'));
    if (!raw || raw.v !== 1 || !raw.names || typeof raw.names !== 'object' || Array.isArray(raw.names)) return names;
    for (const [fp, name] of Object.entries(raw.names)) {
      if (typeof name === 'string' && name) names.set(fp, name);
    }
  } catch { /* empty */ }
  return names;
}

export const boxWords = (fp) => {
  try {
    const list = BOX_ID_RE.test(String(fp || '')) ? fpWords(fp) : [];
    return Array.isArray(list) ? list.join(' ') : '';
  } catch { return ''; }
};

export function openOwnerSyncStore({ configDir = defaultConfigDir(), self, signRecord, endSessions, notify, now, pubOf, env = process.env, chatDeps, fwd = null } = {}) {
  const people = createPeopleStore({ file: peoplePath(peersPath(configDir)), onChange: null });
  const mod = createCollabPeopleModule({ people, endSessions, notify });
  const sign = versionSigner(signRecord ? { sign: signRecord } : {});
  const accept = versionAcceptor(pubOf ? { pubOf } : {});
  const store = createSyncStore({ file: syncPath(configDir), self, ...(now ? { now } : {}), sign, accept });
  const chat = { configDir, self, env, sign, accept, ...chatLogInputs({ configDir, env, ...(chatDeps ? { deps: chatDeps } : {}) }) };
  const fwdMod = fwd ? createFwdRulesModule({ fwd, notify, wordsOf: boxWords, self }) : null;
  return { store: attachChatLog(store, chat), mod, people, fwdMod };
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


export function peopleSyncHook(store, mod, { onWrite = () => {}, onRefused = () => {} } = {}) {
  const people = peopleChangeWriter(store, mod, { onWrite });
  const chains = chainsChangeWriter(store, { onWrite });
  return (before, after) => {
    const a = people(before, after);
    const b = chains(before, after);
    const out = { ok: a.ok && b.ok, wrote: a.wrote + b.wrote, refused: [...a.refused, ...b.refused] };
    if (out.refused.length) { try { onRefused(out); } catch { /* empty */ } }
    return out;
  };
}

export async function installPeopleSync({ configDir = defaultConfigDir(), env = process.env, identity = null } = {}) {
  if (!existsSync(syncPath(configDir)) && !syncEnabledSetting({ configDir, env })) return false;
  const { boxIdentity, signSyncRecord } = identity || await import('./identity.mjs');
  const id = boxIdentity();
  if (!id || !id.fp) return false;
  const { store, mod } = openOwnerSyncStore({ configDir, self: id.fp, signRecord: signSyncRecord, env });
  setPeopleChangeHook(peopleSyncHook(store, mod));
  return true;
}

const refusedNotice = ({ notify, log }) => ({ refused }) => {
  log(`[termtether/sync] local change not synced: refused=${refused.length}`);
  notify({ tag: 'tt-sync-local-refused', text: 'A change to trusted or blocked people on this box did not reach box sync. Your other boxes do not have it; make the change again, or check `termtether sync status`.' });
};

const fwdRefusedNotice = ({ notify, log }) => ({ refused }) => {
  log(`[termtether/sync] local forward change not synced: refused=${refused.length}`);
  notify({ tag: 'tt-sync-local-refused-fwd', text: 'A change to HTTP forwarding rules on this box did not reach box sync. Your other boxes do not have it; make the change again, or check `termtether sync status`.' });
};


export function installEarlyPeopleHook({ configDir = defaultConfigDir(), env = process.env, identity, signRecord, notify = () => {}, log = () => {}, fwdStore = null } = {}) {
  try {
    const m = migrateSyncItems({ configDir, env });
    if (m.items.length) log(`[termtether/sync] box sync was on: turned on ${m.items.join(', ')} once`);
  } catch { /* empty */ }
  if (!existsSync(syncPath(configDir)) && !syncEnabledSetting({ configDir, env })) return false;
  const id = typeof identity === 'function' ? identity() : null;
  if (!id || !id.fp) return false;
  const { store, mod } = openOwnerSyncStore({ configDir, self: id.fp, signRecord, env });
  setPeopleChangeHook(peopleSyncHook(store, mod, { onRefused: refusedNotice({ notify, log }) }));
  if (fwdStore && typeof fwdStore.setOnChange === 'function') {
    fwdStore.setOnChange(fwdRuleChangeWriter(store, { ns: FWD_RULES_NS }, { onRefused: fwdRefusedNotice({ notify, log }) }));
  }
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
  configDir = defaultConfigDir(), self, signRecord, env = process.env, engineFactory, pubOf, watchChain,
  notify = () => {}, endSessions = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  log = () => {}, wait, fwd = null, helloFactory = null,
}) {
  const { store, mod, people, fwdMod } = openOwnerSyncStore({ configDir, self, signRecord, endSessions, notify, now, pubOf, env, fwd });
  const reqFile = requestsPath(configDir);
  const enabled = () => syncEnabledSetting({ configDir, env });
  const peopleOn = () => syncItemOn(COLLAB_PEOPLE_NS, { configDir, env });
  let peopleWas = null;
  const fwdOn = () => !!fwdMod && syncItemOn(FWD_RULES_NS, { configDir, env });
  let fwdWas = null;
  let engine = null;
  let running = false;
  let hello = null;
  const helloAllowed = () => {
    try { return socialOn(configDir) && !readState(socialDir(configDir)).hold; } catch { return false; }
  };
  function stopHello() {
    if (!hello) return;
    try { hello.stop(); } catch { /* empty */ }
    hello = null;
    log('[termtether/sync] names: hello off');
  }
  let timer = null;
  let stopped = false;
  let applying = Promise.resolve();
  let unChain = null;
  const retry = (fn) => withStoreRetry(fn, wait ? { wait } : {});
  function dropChain() {
    const off = unChain;
    unChain = null;
    if (typeof off === 'function') { try { off(); } catch { /* empty */ } }
  }

  const onRefused = refusedNotice({ notify, log });
  const sent = () => { if (engine && running) engine.changed(); };
  const onFwdRefused = fwdRefusedNotice({ notify, log });
  const hook = () => {
    setPeopleChangeHook(peopleSyncHook(store, mod, { onWrite: sent, onRefused }));
    if (fwdMod) fwd.store.setOnChange(fwdRuleChangeWriter(store, fwdMod, { onWrite: sent, onRefused: onFwdRefused }));
  };
  if (existsSync(store.file)) hook();

  async function reconcile() {
    try { await retry(() => reconcileCollabPeople(people, store, mod, { endSessions, notify })); }
    catch (e) { log(`[termtether/sync] reconcile failed: ${(e && e.code) || 'error'}`); }
    try { await retry(() => reconcileCollabChains(people, store)); }
    catch (e) { log(`[termtether/sync] chains reconcile failed: ${(e && e.code) || 'error'}`); }
  }
  async function prepareFwd() {
    if (!fwdMod) return;
    try {
      const r = await fwdMod.reconcile(store);
      if (r.results.length) log(`[termtether/sync] forwards reconciled=${r.results.length}`);
    } catch (e) { log(`[termtether/sync] forwards reconcile failed: ${(e && e.code) || 'error'}`); }
    try {
      const r = await retry(() => seedFwdRules(store, fwdMod));
      if (r.seeded.length || r.refused.length) log(`[termtether/sync] forwards seeded=${r.seeded.length} refused=${r.refused.length}`);
    } catch (e) { log(`[termtether/sync] forwards seed failed: ${(e && e.code) || 'error'}`); }
  }
  async function prepare() {
    hook();
    await reconcile();
    try {
      const r = await retry(() => seedCollabPeople(store, mod));
      if (r.seeded.length || r.refused.length) log(`[termtether/sync] seeded=${r.seeded.length} refused=${r.refused.length}`);
    } catch (e) { log(`[termtether/sync] seed failed: ${(e && e.code) || 'error'}`); }
    try {
      const r = await retry(() => seedCollabChains(store, people));
      if (r.seeded.length || r.refused.length) log(`[termtether/sync] chains seeded=${r.seeded.length} refused=${r.refused.length}`);
    } catch (e) { log(`[termtether/sync] chains seed failed: ${(e && e.code) || 'error'}`); }
    if (fwdOn()) await prepareFwd();
  }

  function onChanges(changes) {
    applying = applying.then(async () => {
      try {
        await retry(() => mod.applyRemote(changes));
        await retry(() => applyChainChanges(people, changes, { notify }));
      } catch (e) { log(`[termtether/sync] apply failed: ${(e && e.code) || 'error'}`); await reconcile(); }
      if (fwdMod && Array.isArray(changes) && changes.some((c) => c && c.ns === FWD_RULES_NS)) {
        try {
          const r = await fwdMod.applyRemote(changes);
          if (r.refused) log(`[termtether/sync] forwards refused=${r.refused}`);
        } catch (e) { log(`[termtether/sync] forwards apply failed: ${(e && e.code) || 'error'}`); await prepareFwd(); }
      }
    });
  }

  function build() {
    dropChain();
    engine = engineFactory({ store, enabled });
    engine.events.on('changes', onChanges);
    engine.events.on('joined', ({ handle, fp }) => {
      dropRequest(reqFile, fp);
      notify({ tag: `tt-sync-joined:${fp}`, text: `Box ${handle} joined your box sync.` });
    });
    engine.events.on('removed', () => notify({ tag: 'tt-sync-removed', text: 'This box was removed from your box sync. It keeps its copy and no longer syncs.' }));
    if (typeof watchChain === 'function') {
      try {
        const off = watchChain(engine);
        unChain = typeof off === 'function' ? off : null;
      } catch { unChain = null; }
    }
  }

  async function poll() {
    if (stopped) return;
    const on = enabled();
    if (on || typeof helloFactory !== 'function' || !helloAllowed()) stopHello();
    else if (!hello) {
      hello = helloFactory();
      log('[termtether/sync] names: hello on');
      hello.start().catch(() => {});
    }
    const people = peopleOn();
    const forwards = fwdOn();
    if (on && !running) {
      await prepare();
      if (stopped) return;
      if (!engine) build();
      running = true;
      peopleWas = people;
      fwdWas = forwards;
      log('[termtether/sync] on');
      await engine.start();
    } else if (on && running) {
      let again = false;
      if (people && peopleWas === false) {
        await prepare();
        if (stopped) return;
        log('[termtether/sync] item on: collab.people');
        again = true;
      } else if (!people && peopleWas !== false) log('[termtether/sync] item off: collab.people');
      if (forwards && fwdWas === false) {
        hook();
        await prepareFwd();
        if (stopped) return;
        log('[termtether/sync] item on: fwd.rules');
        again = true;
      } else if (!forwards && fwdWas !== false && fwdMod) log('[termtether/sync] item off: fwd.rules');
      peopleWas = people;
      fwdWas = forwards;
      if (again) engine.itemsChanged();
    } else if (!on && running) {
      running = false;
      engine.stop();
      dropChain();
      log('[termtether/sync] off');
    }
  }
  const loop = () => { timer = setTimer(() => { timer = null; poll().catch(() => {}).finally(() => { if (!stopped) loop(); }); }, POLL_MS); };

  return {
    get engine() { return engine; },
    store,
    async start() { await poll(); if (!stopped) loop(); },
    poll,
    stop() {
      stopped = true;
      if (timer) { clearTimer(timer); timer = null; }
      stopHello();
      if (engine && running) engine.stop();
      running = false;
      dropChain();
    },
    settled: () => applying,
    status: () => ({ enabled: enabled(), running, hello: !!hello, ...(engine ? { engine: engine.status() } : {}) }),
  };
}

let _sync = null;
export const ownerSync = () => _sync;

const OMIT_READ_SELF = 'SHA256:' + 'A'.repeat(43);

export function omitSuspendedFor(configDir) {
  let suspendedTurn = null;
  return (ns, key) => {
    if (!suspendedTurn) {
      suspendedTurn = new Set();
      queueMicrotask(() => { suspendedTurn = null; });
      try {
        const dir = socialDir(configDir);
        const lines = readChain(dir);
        const verified = verifyChain(lines);
        if (verified.ok) {
          const st = readState(dir);
          if (st && !(st.chain && st.chain !== verified.chain)) {
            const file = syncPath(configDir);
            if (existsSync(file)) {
              const sync = createSyncStore({ file, self: OMIT_READ_SELF, unsigned: true });
              const doc = sync.read();
              const rows = flaggedTrusts(doc, {
                active: verified.active,
                revoked: revokedKeyFps(lines, verified.active),
                priorActive: st.priorActive,
                self: boxOwnFingerprint(configDir),
                lifted: liftedChainsIn(peoplePath(peersPath(configDir))),
              });
              for (const row of rows) suspendedTurn.add(row.ns + '\0' + row.key);
            }
          }
        }
      } catch { /* empty */ }
    }
    return suspendedTurn.has(ns + '\0' + key);
  };
}

export function ownerSyncEngineOptions(configDir, opts, { env = process.env } = {}) {
  return { ...(opts || {}), omitRecord: omitSuspendedFor(configDir), acceptNs: itemGateFor(configDir, env) };
}

export async function startOwnerSync({
  SIGNAL_HOST, TT_HANDLE, TT_CRED, CONFIG_DIR, RELAY_BASE, notify, endSessions, log = console.log, env = process.env, fwd = null,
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
  const { collabGistId } = await import('./github-identity.mjs');
  const { createSyncEngine } = await import('./sync-engine.mjs');
  const { createHelloNames } = await import('./sync-hello-names.mjs');
  const listHandles = handlesLister({ RELAY_BASE, TT_HANDLE, TT_CRED });
  const activePub = chainPubs(configDir);
  _sync = createOwnerSync({
    configDir, self: id.fp, signRecord: signSyncRecord, env, notify, endSessions, log, pubOf: activePub, fwd,
    watchChain: (engine) => onChainWritten(() => engine.chainChanged()),
    helloFactory: () => createHelloNames({
      host: SIGNAL_HOST, cred: TT_CRED, ownHandle: TT_HANDLE, WS, ndc, listHandles,
      sign: signSyncHello, activeOf: chainActiveOf(activePub), namesPath: helloNamesFile(configDir), log,
    }),
    engineFactory: ({ store, enabled }) => createSyncEngine(ownerSyncEngineOptions(configDir, {
      host: SIGNAL_HOST, cred: TT_CRED, ownHandle: TT_HANDLE, self: id.fp, store, WS, ndc,
      listHandles,
      ownGist: () => { const me = boxIdentity(); return collabGistId({ configDir, boxGist: me && me.gist && me.gist.id }); },
      sign: signSyncHello,
      activeOf: chainActiveOf(activePub),
      activeSet: chainActiveSet(activePub),
      admittedPath: admittedFile(configDir),
      enabled,
      log,
    }, { env })),
  });
  await _sync.start();
  return _sync;
}

export function stopOwnerSync() {
  if (_sync && typeof _sync.stop === 'function') {
    try { _sync.stop(); } catch { /* empty */ }
  }
  _sync = null;
}


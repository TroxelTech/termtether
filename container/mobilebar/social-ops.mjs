
import { watch } from 'node:fs';
import { dirname } from 'node:path';
import {
  chooseCopy, publicKeyFingerprint, verifyChain, verifyJoin,
} from './chain-core.mjs';
import { RESET_REASON, identityRecoveryUrl, resetReason } from './social-client.mjs';
import {
  JOIN_CODE_TRIES, addedJoin, codeLike, joinCode, normalizeCode, showCode,
} from './join-code.mjs';
import { showUntrusted } from './untrusted-text.mjs';
import { COLLAB_PEOPLE_NS } from './sync-collab-people.mjs';
import { untrustPerson as dropTrustedPerson, profileUrl, removeChainPerson, blockChain, forgetLiftedChain, CHAIN_ID_RE } from './collab-people.mjs';
import { COLLAB_CHAINS_NS } from './sync-collab-chains.mjs';
import { previewTrustPerson, collabPeopleCommand } from './collab-people-cli.mjs';
import { createLinkOps } from './social-link-ops.mjs';
import { flaggedTrusts, revokedKeyFps } from './trust-review.mjs';

const FP_RE = /^SHA256:[A-Za-z0-9_-]{43}$/;
const PARTIAL_TOMBSTONE = 'Removed on this box, but the tombstone did not land. The trust stays flagged. Remove again to finish.';
const GH_ID_RE = /^[1-9][0-9]{0,15}$/;
const HANDLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HOLDS = new Set(['chain-rollback', 'chain-fork', 'chain-reset', 'empty', 'verify']);

function plain(value, max) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);
}

function handleOf(value) {
  const text = plain(value, 64);
  return HANDLE_RE.test(text) ? text : '';
}

function displayHandle(value) {
  const text = handleOf(value);
  return text ? showUntrusted(text) : '';
}

function infraHandle(value) {
  return codeLike(handleOf(value)) ? '' : displayHandle(value);
}

function expiresOf(value) {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function mentioned(lines, fp) {
  for (const line of lines) {
    let parsed;
    try { parsed = JSON.parse(line); }
    catch { continue; }
    const body = parsed && parsed.p && parsed.p.body;
    if (!body || typeof body !== 'object') continue;
    if (body.key && body.key.fp === fp) return true;
    if (body.fp === fp) return true;
  }
  return false;
}

function eldestFp(lines) {
  try {
    const p = JSON.parse(lines[0]).p;
    return p && p.type === 'eldest' && p.body && p.body.key ? p.body.key.fp : null;
  } catch {
    return null;
  }
}

function boxesOf(lines, active, self, words, name, chainId) {
  const out = [];
  const seen = new Set();
  for (const line of lines) {
    let parsed;
    try { parsed = JSON.parse(line); }
    catch { continue; }
    const key = parsed && parsed.p && parsed.p.body && parsed.p.body.key;
    if (!key || typeof key.fp !== 'string' || !active.includes(key.fp) || seen.has(key.fp)) continue;
    seen.add(key.fp);
    const named = name(key.fp);
    const added = key.fp === self ? null : addedJoin(lines, key.fp);
    const code = added && added.chain === chainId ? showCode(joinCode(chainId, key.fp, added.sig)) : '';
    out.push({ fp: key.fp, words: words(key.fp), name: named.name, nameFrom: named.from, self: key.fp === self, code });
  }
  return out;
}

function reconcile(localLines, fetchedLines) {
  const localResult = localLines.length ? verifyChain(localLines) : null;
  const local = localResult && localResult.ok ? localResult : null;
  if (localLines.length && !local) {
    return { ok: false, reason: 'verify', rule: localResult.rule, keep: true };
  }
  const pin = local ? { seq: local.seq, hash: local.head, chain: local.chain } : null;

  if (!fetchedLines.length) {
    if (local) return { ok: false, reason: 'empty', keep: true };
    return { ok: true, empty: true, lines: [] };
  }

  const fetched = verifyChain(fetchedLines);
  if (local) {
    if (!fetched.ok) return { ok: false, reason: 'verify', rule: fetched.rule, keep: true };
    if (fetched.chain !== local.chain) return { ok: false, reason: 'chain-reset', keep: true };
    const chosen = chooseCopy([fetchedLines], pin, local.chain);
    if (!chosen.ok) {
      const reason = chosen.rule === 'chain-fork' || chosen.rule === 'chain-rollback' || chosen.rule === 'chain-reset'
        ? chosen.rule : 'verify';
      return { ok: false, reason, rule: chosen.rule, keep: true };
    }
    const same = chosen.head === local.head && chosen.seq === local.seq;
    return { ok: true, lines: chosen.lines, result: chosen, same };
  }

  if (!fetched.ok) return { ok: false, reason: 'verify', rule: fetched.rule, keep: false };
  const chosen = chooseCopy([fetchedLines], null, fetched.chain);
  if (!chosen.ok) return { ok: false, reason: chosen.rule || 'verify', keep: false };
  return { ok: true, lines: chosen.lines, result: chosen, same: false };
}

const stateWatchers = new Set();
let lastNoted = null;

export function onSocialState(fn) {
  stateWatchers.add(fn);
  return () => stateWatchers.delete(fn);
}

function noteState(state) {
  if (state !== 'on' && state !== 'off' && state !== 'pending') return;
  lastNoted = state;
  for (const fn of stateWatchers) {
    try { fn(state); } catch { /* empty */ }
  }
}

function noteDisk(store) {
  let cur;
  try { cur = store.readState(); }
  catch { return; }
  if (!cur || cur.state === lastNoted) return;
  noteState(cur.state);
}

export function watchSocialState(store, { intervalMs = 1000 } = {}) {
  const tick = () => noteDisk(store);
  let watcher = null;
  const arm = () => {
    if (watcher || !store || typeof store.dir !== 'string') return;
    try {
      watcher = watch(store.dir, { persistent: false }, () => tick());
      watcher.on('error', () => {});
    } catch { watcher = null; }
  };
  arm();
  const timer = setInterval(() => { arm(); tick(); }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return () => {
    clearInterval(timer);
    if (watcher) {
      try { watcher.close(); } catch { /* empty */ }
    }
  };
}

export function createSocialOps(deps) {
  const store = deps.store;
  const client = deps.client;
  const key = () => (typeof deps.key === 'function' ? deps.key() : deps.key);
  const githubId = () => (typeof deps.githubId === 'function' ? deps.githubId() : deps.githubId);
  const cliName = typeof deps.cliName === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(deps.cliName)
    ? deps.cliName
    : 'termtether';
  const now = () => (typeof deps.now === 'function' ? deps.now() : Date.now());
  const relayBase = () => (typeof deps.relayBase === 'function' ? deps.relayBase() : deps.relayBase);
  const resetText = () => resetReason(relayBase());
  const wordsOf = (fp) => {
    const list = typeof deps.words === 'function' ? deps.words(fp) : [];
    return Array.isArray(list) ? list.join(' ') : '';
  };
  const signEntry = (payload) => (typeof deps.signEntry === 'function' ? deps.signEntry(payload) : null);
  const signJoin = (req) => (typeof deps.signJoin === 'function' ? deps.signJoin(req) : null);
  const writeState = store.writeState.bind(store);
  store.writeState = (state) => {
    const saved = writeState(state);
    if (saved && saved.state) noteState(saved.state);
    return saved;
  };

  function readLocal() {
    try {
      const lines = store.readChain();
      return { lines: Array.isArray(lines) ? lines : [], refused: false };
    } catch (e) {
      if (e && e.code === 'untrusted') return { lines: [], refused: true };
      throw e;
    }
  }

  function verifiedLocal() {
    const local = readLocal();
    if (local.refused || !local.lines.length) return null;
    const verified = verifyChain(local.lines);
    if (!verified.ok) return null;
    const cur = store.readState();
    if (cur.chain && cur.chain !== verified.chain) return null;
    return { lines: local.lines, verified };
  }

  let openedStore = null;
  function trustHandle() {
    if (deps.trustStore) return deps.trustStore;
    if (openedStore) return openedStore;
    try { openedStore = typeof deps.openTrustStore === 'function' ? deps.openTrustStore() : null; }
    catch { openedStore = null; }
    return openedStore;
  }

  function trustDoc() {
    const sync = trustHandle();
    if (!sync || typeof sync.read !== 'function') return null;
    try { return sync.read(); }
    catch { return null; }
  }

  function liftedHere() {
    try {
      const r = deps.peopleStore && deps.peopleStore.read();
      return (r && r.ok && r.doc.lifted_chains) || {};
    } catch { return {}; }
  }

  function flaggedRows(onlyFp) {
    const chain = verifiedLocal();
    const doc = trustDoc();
    const mine = key();
    if (!chain || !doc || !mine || !mine.fp || !chain.verified.active.includes(mine.fp)) return [];
    const rows = flaggedTrusts(doc, {
      active: chain.verified.active,
      revoked: revokedKeyFps(chain.lines, chain.verified.active),
      priorActive: store.readState().priorActive,
      self: mine.fp,
      lifted: liftedHere(),
    });
    if (!onlyFp) return rows;
    return rows.filter((row) => row.by === onlyFp);
  }

  function entryOf(row) {
    if (row.ns === COLLAB_CHAINS_NS && row.pin) {
      let login = '';
      try {
        const r = deps.peopleStore && deps.peopleStore.read();
        const p = r && r.ok && r.doc.people[String(row.githubId)];
        if (p && p.login) login = p.login;
      } catch { /* empty */ }
      return { key: row.key, login: (login || 'GitHub id ' + row.githubId) + ' (identity pin)', by: row.by, pin: true };
    }
    if (row.ns === COLLAB_CHAINS_NS) {
      const login = row.name || 'identity ' + row.key.slice(0, 8) + '…';
      if (!row.val) return { key: row.key, login: login + ' (unblocked)', by: row.by, chain: row.key, unblock: true };
      return { key: row.key, login, by: row.by, chain: row.key };
    }
    return { key: row.key, githubId: row.githubId, login: row.login, by: row.by };
  }

  function reviewOf(onlyFp) {
    return flaggedRows(onlyFp).map(entryOf);
  }

  function namesOf(from = deps.names) {
    try {
      const names = typeof from === 'function' ? from() : null;
      return names instanceof Map ? names : new Map();
    } catch { return new Map(); }
  }

  function boxNamer() {
    const mine = key();
    const hello = namesOf();
    const said = namesOf(deps.helloNames);
    let book = new Map();
    try { book = store.readNames(); } catch { /* empty */ }
    const own = typeof deps.handle === 'function' ? deps.handle() : deps.handle;
    return (fp) => {
      const tries = [[mine && mine.fp === fp ? own : '', 'self'], [hello.get(fp), 'box'], [said.get(fp), 'hello'], [book.get(fp), 'infra']];
      for (const [raw, from] of tries) {
        const name = from === 'infra' ? infraHandle(raw) : displayHandle(raw);
        if (name) return { name, from };
      }
      return { name: '', from: '' };
    };
  }

  function noteNames(rows) {
    try {
      const book = store.readNames();
      const before = JSON.stringify([...book]);
      for (const row of rows) {
        const name = handleOf(row.handle);
        if (name && !codeLike(name) && FP_RE.test(row.fp)) book.set(row.fp, name);
      }
      if (JSON.stringify([...book]) !== before) store.writeNames(book);
    } catch { /* empty */ }
  }

  async function pruneNames(rows) {
    try {
      const chain = verifiedLocal();
      if (!chain) return;
      const keep = new Set([...chain.verified.active, ...rows.map((row) => row.fp)]);
      if ([...store.readNames().keys()].every((fp) => keep.has(fp))) return;
      const loaded = await loadAccount();
      const account = loaded.ok && loaded.lines.length ? verifyChain(loaded.lines) : null;
      if (!account || !account.ok || account.chain !== chain.verified.chain) return;
      for (const fp of account.active) keep.add(fp);
      const book = store.readNames();
      for (const fp of [...book.keys()]) if (!keep.has(fp)) book.delete(fp);
      store.writeNames(book);
    } catch { /* empty */ }
  }

  function reviewsGrouped() {
    const names = namesOf();
    const groups = new Map();
    for (const row of flaggedRows()) {
      if (!groups.has(row.by)) {
        groups.set(row.by, {
          fp: row.by,
          handle: names.get(row.by) || '',
          words: wordsOf(row.by),
          why: row.why,
          people: [],
        });
      }
      const { by, ...entry } = entryOf(row);
      groups.get(by).people.push(entry);
    }
    return [...groups.values()];
  }

  function signerOk() {
    const mine = key();
    if (!mine || !mine.fp) return null;
    const chain = verifiedLocal();
    if (!chain || !chain.verified.active.includes(mine.fp)) return null;
    return mine.fp;
  }

  function decide(fp, githubId, mode) {
    if (!signerOk()) return { ok: false, reason: 'signer' };
    const sync = trustHandle();
    if (!sync) return { ok: false, reason: 'no-store' };
    const want = githubId == null || githubId === 'all' ? null : String(githubId);
    const rows = flaggedRows(fp || null).filter((row) => !want || row.key === want);
    if (!rows.length) return { ok: false, reason: 'not-flagged' };
    try {
      for (const row of rows) {
        if (mode === 'keep') {
          if (!row.val ? typeof sync.delete !== 'function' : typeof sync.rewrite !== 'function') return { ok: false, reason: 'no-store' };
          if (!row.val) sync.delete(row.ns, row.key, { ifBy: row.by });
          else sync.rewrite(row.ns, row.key, row.val, { ifBy: row.by });
          if (row.ns === COLLAB_CHAINS_NS && deps.peopleStore && typeof deps.peopleStore.update === 'function') {
            try { deps.peopleStore.update((doc) => forgetLiftedChain(doc, row.key)); } catch { /* empty */ }
          }
        } else if (row.ns === COLLAB_CHAINS_NS) {
          const out = removeChainRow(sync, row);
          if (!out.ok) return out;
        } else {
          let droppedLocally = false;
          if (deps.peopleStore && typeof deps.peopleStore.update === 'function') {
            const updated = deps.peopleStore.update((doc) => {
              const people = doc && doc.people;
              if (!people || !Object.prototype.hasOwnProperty.call(people, String(row.githubId))) return null;
              return dropTrustedPerson(doc, row.githubId);
            });
            if (!updated || updated.ok !== true) return { ok: false, reason: (updated && updated.reason) || 'people' };
            droppedLocally = updated.changed === true;
          }
          if (typeof sync.delete !== 'function') return { ok: false, reason: 'no-store' };
          try {
            sync.delete(COLLAB_PEOPLE_NS, row.githubId);
          } catch (e) {
            if (droppedLocally) return { ok: false, reason: 'partial', error: PARTIAL_TOMBSTONE };
            throw e;
          }
          if (typeof deps.endSessions === 'function') deps.endSessions(row.githubId);
        }
      }
    } catch (e) {
      return { ok: false, reason: (e && e.code) || 'write' };
    }
    return { ok: true };
  }

  function removeChainRow(sync, row) {
    if (row.unblocked) {
      const block = { state: 'blocked', name: row.unblocked.name || '', at: row.unblocked.at };
      if (deps.peopleStore && typeof deps.peopleStore.update === 'function') {
        const updated = deps.peopleStore.update((doc) => blockChain(doc, { chain: row.key, name: block.name, at: block.at }));
        if (!updated || updated.ok !== true) return { ok: false, reason: (updated && updated.reason) || 'people' };
      }
      if (typeof sync.set !== 'function') return { ok: false, reason: 'no-store' };
      sync.set(COLLAB_CHAINS_NS, row.key, block);
      return { ok: true };
    }
    if (deps.peopleStore && typeof deps.peopleStore.update === 'function') {
      const updated = deps.peopleStore.update((doc) => {
        if (!row.pin) return doc.chains && Object.prototype.hasOwnProperty.call(doc.chains, row.key) ? removeChainPerson(doc, row.key) : null;
        const p = doc.people && doc.people[String(row.githubId)];
        if (!p || p.chain !== row.key) return null;
        const next = { ...p };
        delete next.chain; delete next.seq; delete next.hash;
        return { ...doc, people: { ...doc.people, [String(row.githubId)]: next } };
      });
      if (!updated || updated.ok !== true) return { ok: false, reason: (updated && updated.reason) || 'people' };
    }
    if (typeof sync.delete !== 'function') return { ok: false, reason: 'no-store' };
    sync.delete(COLLAB_CHAINS_NS, row.key);
    return { ok: true };
  }

  function oneTrust(fp, githubId, mode) {
    if (typeof fp !== 'string' || !FP_RE.test(fp)) return { ok: false, reason: 'fp' };
    if (typeof githubId !== 'string' || !(GH_ID_RE.test(githubId) || CHAIN_ID_RE.test(githubId))) {
      return { ok: false, reason: 'github-id', error: 'That GitHub id is not valid.' };
    }
    return decide(fp, githubId, mode);
  }

  function keepTrust(fp, githubId) { return oneTrust(fp, githubId, 'keep'); }
  function removeTrust(fp, githubId) { return oneTrust(fp, githubId, 'remove'); }
  function keepAll(fp) { return decide(fp, 'all', 'keep'); }
  function removeAll(fp) { return decide(fp, 'all', 'remove'); }

  function rememberHold(reason) {
    if (!HOLDS.has(reason)) return null;
    const cur = store.readState();
    if (cur.hold === reason) return cur;
    return store.writeState({ ...cur, hold: reason, upgraded: cur.upgraded === true });
  }

  function clearHold() {
    const cur = store.readState();
    if (!cur.hold) return cur;
    return store.writeState({ ...cur, hold: null, upgraded: cur.upgraded === true });
  }

  function codeOk(chainId) {
    const j = store.readState().join;
    return !!(j && j.ok === true && j.chain === chainId);
  }

  function awaitCode(lines, result, mine) {
    const cur = store.readState();
    const added = addedJoin(lines, mine.fp);
    let join = cur.join && cur.join.chain === result.chain ? cur.join : null;
    if (added && added.chain === result.chain && (!join || join.sig !== added.sig)) {
      join = { chain: result.chain, sig: added.sig, tries: cur.join ? cur.join.tries : 0, ok: false };
    }
    if (!join) return { ok: false, reason: 'join-code' };
    store.writeState({ ...cur, state: 'pending', join, notice: null, upgraded: cur.upgraded === true });
    return { ok: true, state: 'pending', code: 'needed', words: wordsOf(mine.fp), chain: result.chain };
  }

  function saveVerified(lines, result, stateName) {
    const local = readLocal();
    let priorActive;
    if (!local.refused && local.lines.length) {
      const old = verifyChain(local.lines);
      if (old.ok && old.chain !== result.chain) {
        const stored = store.readState().priorActive || [];
        priorActive = stored.concat(old.active);
      }
    }
    store.writeChain(lines);
    const cur = store.readState();
    const next = {
      v: 1,
      state: stateName,
      chain: result.chain,
      upgraded: cur.upgraded === true,
      hold: null,
      join: stateName === 'pending' ? cur.join : null,
    };
    if (priorActive) next.priorActive = priorActive;
    return store.writeState(next);
  }

  function leave(reason) {
    const cur = store.readState();
    store.writeState({ ...cur, state: 'off', upgraded: cur.upgraded === true });
    const sync = typeof deps.syncOff === 'function' ? deps.syncOff() : { ok: true };
    const collab = typeof deps.collabOff === 'function' ? deps.collabOff() : { ok: true };
    return { ok: true, state: 'off', reason, sync, collab };
  }

  async function loadAccount() {
    const got = await client.getChain();
    if (!got.ok) return { ok: false, reason: got.reason || 'network', status: got.status };
    const lines = got.json && Array.isArray(got.json.lines) ? got.json.lines : null;
    if (!lines || lines.some((line) => typeof line !== 'string')) return { ok: false, reason: 'verify' };
    return { ok: true, lines };
  }

  function applyAdopted(lines, result, { asking = false } = {}) {
    const mine = key();
    if (!mine || !mine.fp) return { ok: false, reason: 'no-key' };
    const was = store.readState();
    const onThis = was.state === 'on' && was.chain === result.chain;
    const ownEldest = eldestFp(lines) === mine.fp;
    if (!onThis && !ownEldest && !codeOk(result.chain)) {
      if (was.state === 'off' && !asking) return { ok: true, state: 'absent', lines, result };
      if (result.active.includes(mine.fp)) return awaitCode(lines, result, mine);
      if (mentioned(lines, mine.fp)) return { ...leave('revoked'), lines, result };
      return { ok: true, state: was.state === 'pending' ? 'pending' : 'absent', lines, result };
    }
    clearHold();
    if (result.active.includes(mine.fp)) {
      saveVerified(lines, result, 'on');
      return { ok: true, state: 'on', lines, result };
    }
    if (mentioned(lines, mine.fp)) {
      saveVerified(lines, result, 'off');
      return { ...leave('revoked'), lines, result };
    }
    const cur = store.readState();
    if (cur.state === 'on') {
      saveVerified(lines, result, 'off');
      return { ...leave('replaced'), lines, result };
    }
    saveVerified(lines, result, cur.state === 'pending' ? 'pending' : 'off');
    return { ok: true, state: cur.state === 'pending' ? 'pending' : 'absent', lines, result };
  }

  function hold(decision) {
    if (decision.keep) rememberHold(decision.reason === 'verify' ? 'verify' : decision.reason);
    return { ok: false, reason: decision.reason, rule: decision.rule, kept: !!decision.keep };
  }

  async function refresh() {
    try {
      return await refreshInner();
    } finally {
      noteDisk(store);
    }
  }

  async function refreshInner() {
    upgrade();
    const loaded = await loadAccount();
    if (!loaded.ok) return loaded;
    const local = readLocal();
    if (local.refused) return { ok: false, reason: 'untrusted', kept: true };
    const decision = reconcile(local.lines, loaded.lines);
    if (!decision.ok) {
      if (decision.reason === 'chain-reset' && decision.keep) {
        const cur = store.readState();
        rememberHold('chain-reset');
        const fetched = verifyChain(loaded.lines);
        const mine = key();
        if (cur.state === 'pending' && cur.hold === 'chain-reset' && fetched.ok && mine && mine.fp && fetched.active.includes(mine.fp)) {
          return applyAdopted(loaded.lines, fetched);
        }
        return { ok: false, reason: 'chain-reset', kept: true };
      }
      return hold(decision);
    }
    if (decision.empty) {
      clearHold();
      return { ok: true, empty: true };
    }
    if (decision.same) {
      clearHold();
      const cur = store.readState();
      return { ok: true, state: cur.state, unchanged: true, lines: local.lines, result: decision.result };
    }
    return applyAdopted(decision.lines, decision.result);
  }

  async function enable() {
    upgrade();
    const mine = key();
    if (!mine || !mine.fp || !mine.pub || typeof deps.signEntry !== 'function') return { ok: false, reason: 'no-key' };
    const local = readLocal();
    if (local.refused) return { ok: false, reason: 'untrusted', kept: true };
    const loaded = await loadAccount();
    if (!loaded.ok) {
      if (local.lines.length && loaded.reason === 'verify') rememberHold('verify');
      return loaded;
    }
    if (!loaded.lines.length) {
      if (local.lines.length) {
        const have = verifyChain(local.lines);
        if (!have.ok) {
          rememberHold('verify');
          return { ok: false, reason: 'verify', rule: have.rule, kept: true };
        }
        rememberHold('empty');
        return { ok: false, reason: 'empty', kept: true };
      }
      const id = githubId();
      if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, reason: 'github-id' };
      const line = signEntry({
        v: 1, chain: '', seq: 1, prev: '', type: 'eldest', signer: mine.fp, ctime: now(),
        body: { github_id: id, key: { pub: mine.pub, fp: mine.fp } },
      });
      if (typeof line !== 'string') return { ok: false, reason: 'sign' };
      const check = verifyChain([line]);
      if (!check.ok) return { ok: false, reason: 'verify', rule: check.rule };
      const posted = await client.append([line]);
      if (posted.status === 409 && posted.reason === 'exists') {
        const again = await loadAccount();
        if (!again.ok) return { ok: false, reason: posted.reason || 'append' };
        const decision = reconcile(readLocal().lines, again.lines);
        if (!decision.ok || decision.empty) return { ok: false, reason: decision.reason || 'exists', kept: !!(decision && decision.keep) };
        return finishExisting(decision, mine);
      }
      if (!posted.ok) return { ok: false, reason: posted.reason || 'append', status: posted.status };
      saveVerified([line], check, 'on');
      return { ok: true, state: 'on', chain: check.chain };
    }
    const decision = reconcile(local.lines, loaded.lines);
    if (!decision.ok) return hold(decision);
    return finishExisting(decision, mine);
  }

  async function fresh() {
    upgrade();
    const mine = key();
    if (!mine || !mine.fp || !mine.pub || typeof deps.signEntry !== 'function') return { ok: false, reason: 'no-key' };
    const local = readLocal();
    if (local.refused) return { ok: false, reason: 'untrusted', kept: true };
    if (!local.lines.length) return enable();
    const loaded = await loadAccount();
    if (!loaded.ok) return loaded;
    if (loaded.lines.length) {
      await refresh();
      return { ok: false, reason: 'exists' };
    }
    const id = githubId();
    if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, reason: 'github-id' };
    const line = signEntry({
      v: 1, chain: '', seq: 1, prev: '', type: 'eldest', signer: mine.fp, ctime: now(),
      body: { github_id: id, key: { pub: mine.pub, fp: mine.fp } },
    });
    if (typeof line !== 'string') return { ok: false, reason: 'sign' };
    const check = verifyChain([line]);
    if (!check.ok) return { ok: false, reason: 'verify', rule: check.rule };
    const saved = typeof store.backup === 'function' ? store.backup(now()) : { ok: false, reason: 'backup' };
    if (!saved || !saved.ok) return { ok: false, reason: (saved && saved.reason) || 'backup', kept: true };
    const posted = await client.append([line]);
    if (!posted.ok) {
      if (posted.status === 409 && posted.reason === 'reserved') rememberHold('empty');
      if (posted.status === 409 && posted.reason === 'exists') {
        await refresh();
        return { ok: false, reason: 'exists', backup: saved.dest };
      }
      return { ok: false, reason: posted.reason || 'append', status: posted.status, kept: true, backup: saved.dest };
    }
    saveVerified([line], check, 'on');
    return { ok: true, state: 'on', chain: check.chain, backup: saved.dest };
  }

  async function finishExisting(decision, mine) {
    const applied = applyAdopted(decision.lines, decision.result, { asking: true });
    if (applied.state === 'on') return { ok: true, state: 'on', chain: decision.result.chain };
    if (applied.reason === 'revoked' || applied.reason === 'replaced') {
      return { ok: false, state: 'off', reason: applied.reason, sync: applied.sync, collab: applied.collab };
    }
    if (applied.code === 'needed' || applied.ok === false) return applied;
    const join = signJoin({
      chain: decision.result.chain, fp: mine.fp, pub: mine.pub, ctime: now(),
    });
    if (!join) return { ok: false, reason: 'sign' };
    const posted = await client.join(join.req, join.sig);
    if (!posted.ok && posted.status !== 202) {
      if (posted.reason === 'in-chain') return refresh();
      return { ok: false, reason: posted.reason || 'join', status: posted.status };
    }
    const cur = store.readState();
    store.writeState({
      v: 1, state: 'pending', chain: cur.chain, upgraded: cur.upgraded === true, hold: null, notice: null,
      join: { chain: decision.result.chain, sig: join.sig, tries: 0, ok: false },
    });
    return { ok: true, state: 'pending', words: wordsOf(mine.fp), chain: decision.result.chain };
  }

  async function pendingRows() {
    const got = await client.pending();
    if (!got.ok || !got.json || !Array.isArray(got.json.pending)) return [];
    const rows = got.json.pending.filter((row) => row && FP_RE.test(row.fp));
    noteNames(rows);
    await pruneNames(rows);
    return rows;
  }

  async function preview(fp) {
    if (!FP_RE.test(fp)) return { ok: false, reason: 'fp' };
    const row = (await pendingRows()).find((item) => item.fp === fp);
    if (!row || !row.req || typeof row.sig !== 'string') return { ok: false, reason: 'no-request' };
    if (!verifyJoin(row.req, row.sig)) return { ok: false, reason: 'join' };
    if (row.req.fp !== fp || publicKeyFingerprint(row.req.pub) !== row.req.fp) return { ok: false, reason: 'join' };
    const local = readLocal();
    if (local.refused) return { ok: false, reason: 'untrusted' };
    const verified = local.lines.length ? verifyChain(local.lines) : null;
    if (!verified || !verified.ok) return { ok: false, reason: 'verify' };
    if (row.req.chain !== verified.chain) return { ok: false, reason: 'other-identity' };
    return {
      ok: true, fp, handle: infraHandle(row.handle), words: wordsOf(fp), code: showCode(joinCode(verified.chain, fp, row.sig)), row,
    };
  }

  async function approve(fp) {
    const seen = await preview(fp);
    if (!seen.ok) return seen;
    const words = seen.words;
    const mine = key();
    if (!mine || !mine.fp || !mine.pub) return { ok: false, reason: 'no-key' };
    const loaded = await loadAccount();
    if (!loaded.ok) return { ok: false, reason: loaded.reason || 'verify' };
    const local = readLocal();
    if (local.refused) return { ok: false, reason: 'untrusted', kept: true };
    const decision = reconcile(local.lines, loaded.lines);
    if (!decision.ok || decision.empty) return { ok: false, reason: decision.reason || 'verify', kept: !!(decision && decision.keep) };
    if (!decision.result.active.includes(mine.fp)) return { ok: false, reason: 'signer' };
    const req = seen.row.req;
    const line = signEntry({
      v: 1,
      chain: decision.result.chain,
      seq: decision.result.seq + 1,
      prev: decision.result.head,
      type: 'box.add',
      signer: mine.fp,
      ctime: now(),
      body: { key: { pub: req.pub, fp: req.fp }, join: { req, sig: seen.row.sig } },
    });
    if (typeof line !== 'string') return { ok: false, reason: 'sign' };
    const check = verifyChain([...decision.lines, line]);
    if (!check.ok) return { ok: false, reason: 'verify', rule: check.rule };
    const posted = await client.append([line]);
    if (!posted.ok) return { ok: false, reason: posted.reason || 'append', status: posted.status };
    saveVerified([...decision.lines, line], check, 'on');
    return {
      ok: true, state: 'on', fp, handle: seen.handle, words, code: showCode(joinCode(check.chain, fp, seen.row.sig)),
    };
  }

  async function deny(fp) {
    if (!FP_RE.test(fp)) return { ok: false, reason: 'fp' };
    const posted = await client.deny(fp);
    if (!posted.ok && posted.status !== 204) return { ok: false, reason: posted.reason || 'deny', status: posted.status };
    return { ok: true };
  }

  async function rejoin() {
    const local = readLocal();
    if (local.refused) return { ok: false, reason: 'untrusted', kept: true };
    const cur = store.readState();
    if (cur.hold !== 'chain-reset') return { ok: false, reason: 'no-reset' };
    const mine = key();
    if (!mine || !mine.fp || !mine.pub) return { ok: false, reason: 'no-key' };
    const loaded = await loadAccount();
    if (!loaded.ok) return { ok: false, reason: loaded.reason || 'network', kept: true };
    const fetched = verifyChain(loaded.lines);
    if (!fetched.ok) return { ok: false, reason: 'verify', rule: fetched.rule, kept: true };
    const localVerified = local.lines.length ? verifyChain(local.lines) : null;
    if (!localVerified || !localVerified.ok || localVerified.chain === fetched.chain) {
      return { ok: false, reason: 'no-reset', kept: true };
    }
    const join = signJoin({ chain: fetched.chain, fp: mine.fp, pub: mine.pub, ctime: now() });
    if (!join) return { ok: false, reason: 'sign' };
    const posted = await client.join(join.req, join.sig);
    if (!posted.ok && posted.status !== 202) {
      if (posted.reason === 'in-chain' && fetched.active.includes(mine.fp)) {
        return applyAdopted(loaded.lines, fetched, { asking: true });
      }
      return { ok: false, reason: posted.reason || 'join', status: posted.status, kept: true };
    }
    store.writeState({
      v: 1, state: 'pending', chain: cur.chain, upgraded: cur.upgraded === true, hold: 'chain-reset', notice: null,
      join: { chain: fetched.chain, sig: join.sig, tries: 0, ok: false },
    });
    if (typeof deps.syncOff === 'function') deps.syncOff();
    if (typeof deps.collabOff === 'function') deps.collabOff();
    return { ok: true, state: 'pending', hold: 'chain-reset', words: wordsOf(mine.fp) };
  }

  async function cancel() {
    const mine = key();
    if (!mine || !mine.fp) return { ok: false, reason: 'no-key' };
    const posted = await client.deny(mine.fp);
    if (!posted.ok && posted.status !== 204 && posted.status !== 404) {
      return { ok: false, reason: posted.reason || 'deny', status: posted.status };
    }
    return dropJoin(mine);
  }

  function dropJoin(mine) {
    const cur = store.readState();
    if (cur.state === 'pending' && cur.hold === 'chain-reset') {
      const local = readLocal();
      const verified = !local.refused && local.lines.length ? verifyChain(local.lines) : null;
      const back = verified && verified.ok && verified.active.includes(mine.fp) ? 'on' : 'off';
      store.writeState({ ...cur, state: back, hold: 'chain-reset', notice: null, join: null, upgraded: cur.upgraded === true });
      return { ok: true, state: back, hold: 'chain-reset' };
    }
    store.writeState({ ...cur, state: 'off', hold: null, notice: null, join: null, upgraded: cur.upgraded === true });
    return { ok: true, state: 'off' };
  }

  async function confirmCode(typed) {
    const want = normalizeCode(typed);
    if (!want) return { ok: false, reason: 'code-format' };
    const mine = key();
    if (!mine || !mine.fp) return { ok: false, reason: 'no-key' };
    const cur = store.readState();
    if (cur.state !== 'pending' || !cur.join) return { ok: false, reason: 'no-join' };
    if (!cur.join.ok) {
      const expected = joinCode(cur.join.chain, mine.fp, cur.join.sig);
      if (!expected) return { ok: false, reason: 'no-join' };
      if (want !== expected) {
        const tries = cur.join.tries + 1;
        if (tries >= JOIN_CODE_TRIES) {
          const back = dropJoin(mine);
          try { await client.deny(mine.fp); } catch { /* empty */ }
          return { ok: false, reason: 'code-start-over', state: back.state };
        }
        store.writeState({ ...cur, join: { ...cur.join, tries }, upgraded: cur.upgraded === true });
        return { ok: false, reason: 'code', left: JOIN_CODE_TRIES - tries };
      }
      store.writeState({ ...cur, join: { ...cur.join, ok: true }, upgraded: cur.upgraded === true });
    }
    await refresh();
    const after = store.readState();
    if (after.state === 'on') return { ok: true, state: 'on', chain: after.chain };
    return { ok: true, state: after.state, confirmed: true };
  }

  async function remove(arg) {
    const mine = key();
    if (!mine || !mine.fp || !mine.pub) return { ok: false, reason: 'no-key' };
    let fp = FP_RE.test(arg) ? arg : '';
    if (!fp) {
      const handle = handleOf(arg);
      const rows = (await pendingRows()).filter((row) => handleOf(row.handle) === handle && handle);
      if (rows.length === 1) return deny(rows[0].fp);
      return {
        ok: false,
        reason: 'handle',
        error: 'No pending request for that handle. Pass the box fingerprint to remove a box already on the chain.',
      };
    }
    const loaded = await loadAccount();
    if (!loaded.ok) return { ok: false, reason: loaded.reason || 'verify' };
    const local = readLocal();
    if (local.refused) return { ok: false, reason: 'untrusted', kept: true };
    const decision = reconcile(local.lines, loaded.lines);
    if (!decision.ok || decision.empty) return { ok: false, reason: decision.reason || 'verify', kept: !!(decision && decision.keep) };
    if (!decision.result.active.includes(fp)) return { ok: false, reason: 'not-active' };
    if (!decision.result.active.includes(mine.fp)) return { ok: false, reason: 'signer' };
    const line = signEntry({
      v: 1,
      chain: decision.result.chain,
      seq: decision.result.seq + 1,
      prev: decision.result.head,
      type: 'box.revoke',
      signer: mine.fp,
      ctime: now(),
      body: { fp },
    });
    if (typeof line !== 'string') return { ok: false, reason: 'sign' };
    const check = verifyChain([...decision.lines, line]);
    if (!check.ok) return { ok: false, reason: 'verify', rule: check.rule };
    const posted = await client.append([line]);
    if (!posted.ok) return { ok: false, reason: posted.reason || 'append', status: posted.status };
    const self = fp === mine.fp || !check.active.includes(mine.fp);
    saveVerified([...decision.lines, line], check, self ? 'off' : 'on');
    if (self) leave('revoked');
    const selfGone = self;
    return {
      ok: true,
      state: selfGone ? 'off' : 'on',
      infra: removeInfra(fp),
      words: wordsOf(fp),
      review: selfGone ? [] : reviewOf(fp),
    };
  }

  function removeInfra(fp) {
    let text = 'Sign out that handle\'s devices and revoke its device credential. If that box published a GitHub key gist, delete it too.';
    const mine = key();
    if (!mine || fp !== mine.fp) return text;
    const id = typeof deps.gistId === 'function' ? deps.gistId() : deps.gistId;
    if (typeof id === 'string' && /^[0-9a-f]{1,64}$/i.test(id)) {
      text += ' This box\'s gist is https://gist.github.com/' + id + '.';
    }
    return text;
  }

  async function reset(session) {
    if (typeof session !== 'string' || !session) return { ok: false, reason: 'owner-login', error: resetText() };
    const mine = key();
    const id = githubId();
    if (!mine || !mine.fp || !mine.pub) return { ok: false, reason: 'no-key' };
    if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, reason: 'github-id' };
    const line = signEntry({
      v: 1, chain: '', seq: 1, prev: '', type: 'eldest', signer: mine.fp, ctime: now(),
      body: { github_id: id, key: { pub: mine.pub, fp: mine.fp } },
    });
    if (typeof line !== 'string') return { ok: false, reason: 'sign' };
    const check = verifyChain([line]);
    if (!check.ok) return { ok: false, reason: 'verify', rule: check.rule };
    const posted = await client.reset(session, [line]);
    if (!posted.ok) return { ok: false, reason: posted.reason || 'reset', status: posted.status };
    saveVerified([line], check, 'on');
    return { ok: true, state: 'on', chain: check.chain };
  }

  function flagOn(fn) {
    if (typeof fn !== 'function') return false;
    try { return fn() === true; } catch { return false; }
  }

  async function peopleView() {
    const storePeople = deps.peopleStore;
    if (!storePeople || typeof storePeople.read !== 'function') return [];
    let loaded;
    try { loaded = storePeople.read(); } catch { return []; }
    if (!loaded || loaded.ok !== true || !loaded.doc || !loaded.doc.people || typeof loaded.doc.people !== 'object') return [];
    const people = loaded.doc.people;
    return Object.keys(people).filter((id) => /^[1-9][0-9]{0,15}$/.test(id)).sort((a, b) => Number(a) - Number(b)).map((id) => {
      const row = people[id] || {};
      const login = typeof row.login === 'string' ? row.login : '';
      return {
        id,
        login,
        profile: login ? profileUrl(login) : '',
        connected: typeof row.chain === 'string' && CHAIN_ID_RE.test(row.chain),
      };
    });
  }

  function personOpts() {
    const file = deps.peersFile;
    return {
      file,
      peopleFile: deps.peopleStore && deps.peopleStore.file,
      gh: deps.gh,
      base: deps.base,
      ownGithubId: githubId(),
      configDir: file ? dirname(file) : undefined,
      peersFile: file,
      now: typeof deps.now === 'function' ? deps.now() : undefined,
    };
  }

  function commandResult(code, lines) {
    const syncLine = lines.find((line) => /not in box sync/.test(line));
    if (code === 0) {
      if (syncLine) return { ok: false, reason: 'trust', error: syncLine };
      return { ok: true };
    }
    const error = lines.length ? lines[lines.length - 1] : '';
    if (/no trusted person/.test(error)) return { ok: false, reason: 'not-trusted', error };
    return error && /\s/.test(error) ? { ok: false, reason: 'trust', error } : { ok: false, reason: 'trust' };
  }

  async function lookupPerson(login) {
    if (store.readState().state !== 'on') return { ok: false, reason: 'social-off' };
    const preview = await previewTrustPerson(login, personOpts());
    if (!preview.ok) {
      return {
        ok: false,
        reason: preview.reason === 'store' ? 'no-store' : preview.reason,
        login: preview.login,
        type: preview.type,
      };
    }
    return {
      ok: true,
      id: preview.id,
      login: preview.login,
      name: preview.name || '',
      profile: preview.profile,
      lines: preview.lines,
      advice: preview.advice,
    };
  }

  async function trustPersonLogin(login, confirm) {
    if (store.readState().state !== 'on') return { ok: false, reason: 'social-off' };
    const lines = [];
    const out = {
      log(s) { lines.push(String(s)); },
      error(s) { lines.push(String(s)); },
    };
    const code = await collabPeopleCommand(['trust-person', login], {
      ...personOpts(),
      isTTY: true,
      ask: async () => confirm,
      peopleSync: false,
      installPeopleSync: deps.installPeopleSync,
      out,
    });
    return commandResult(code, lines);
  }

  async function untrustPersonLogin(person) {
    if (store.readState().state !== 'on') return { ok: false, reason: 'social-off' };
    const lines = [];
    const out = {
      log(s) { lines.push(String(s)); },
      error(s) { lines.push(String(s)); },
    };
    const code = await collabPeopleCommand(['untrust-person', String(person)], {
      ...personOpts(),
      isTTY: true,
      peopleSync: false,
      installPeopleSync: deps.installPeopleSync,
      out,
    });
    return commandResult(code, lines);
  }

  async function status(opts = {}) {
    const mine = key() || {};
    const cur = store.readState();
    const local = readLocal();
    const lines = local.lines;
    const verified = lines.length ? verifyChain(lines) : null;
    const active = verified && verified.ok ? verified.active : [];
    let pending = [];
    const wantNet = opts.refresh === true && (cur.state === 'on' || cur.state === 'pending');
    if (wantNet) {
      try {
        const chainId = verified && verified.ok && cur.state === 'on' ? verified.chain : null;
        pending = (await pendingRows()).map((row) => ({
          fp: row.fp,
          handle: infraHandle(row.handle),
          words: wordsOf(row.fp),
          expires: expiresOf(row.expires),
          code: requestCode(row, chainId),
          other: !!(chainId && row.req && typeof row.req.chain === 'string' && row.req.chain !== chainId),
        }));
      } catch { pending = []; }
    }
    const nameOf = boxNamer();
    const view = {
      ok: true,
      state: cur.state,
      chain: verified && verified.ok ? verified.chain : cur.chain,
      words: mine.fp ? wordsOf(mine.fp) : '',
      self: mine.fp || null,
      name: mine.fp ? nameOf(mine.fp).name : '',
      keyActive: !!(mine.fp && active.includes(mine.fp)),
      boxes: verified && verified.ok ? boxesOf(lines, active, mine.fp, wordsOf, nameOf, verified.chain) : [],
      pending,
      join: cur.state === 'pending' && cur.join
        ? { confirmed: cur.join.ok === true, left: JOIN_CODE_TRIES - cur.join.tries }
        : null,
      hold: cur.hold,
      notice: cur.notice || null,
      reviews: reviewsGrouped(),
      cli: cliName,
      reset: { enabled: false, reason: resetText(), url: identityRecoveryUrl(relayBase()) },
      collab: flagOn(deps.collabOn),
      sync: flagOn(deps.syncOn),
      syncPeople: flagOn(deps.syncPeopleOn),
      syncForwards: flagOn(deps.syncForwardsOn),
      people: await peopleView(),
      chainPeople: links.people(),
    };
    noteDisk(store);
    return view;
  }

  function requestCode(row, chainId) {
    if (!chainId || !row || !row.req || row.req.chain !== chainId || row.req.fp !== row.fp) return '';
    if (typeof row.sig !== 'string' || !verifyJoin(row.req, row.sig)) return '';
    return showCode(joinCode(chainId, row.fp, row.sig));
  }

  function upgrade() {
    return store.upgrade({
      syncOff: deps.syncOff,
      collabOff: deps.collabOff,
      peersFile: deps.peersFile,
    });
  }

  const links = createLinkOps({
    store, peopleStore: deps.peopleStore, relayBase, now,
    defaultName: () => (typeof deps.linkName === 'function' ? deps.linkName() : ''),
  });

  return {
    myLink: links.myLink, peekLink: links.peek, addLink: links.add,
    upgrade, enable, fresh, refresh, preview, approve, deny, cancel, confirmCode, remove, rejoin, reset, status, leave, resetText,
    noteJoin: (fp, handle) => noteNames([{ fp, handle }]),
    keepTrust, removeTrust, keepAll, removeAll, cliName,
    lookupPerson, trustPerson: trustPersonLogin, untrustPerson: untrustPersonLogin,
  };
}

export { RESET_REASON };

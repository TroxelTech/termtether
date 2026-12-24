
import { signCollab, signCollabV2, verifyCollab, verifyCollabV2, publicKeyFingerprint } from './identity.mjs';
import { canonicalJson, chooseCopy, entryHash, parseCanonical, verifyChain } from './chain-core.mjs';

export const HELLO_FIELDS = Object.freeze([
  't', 'v', 'role', 'rid', 'handle', 'peer_handle', 'pub', 'fp', 'gist',
  'dtls_self', 'dtls_peer', 'n_o', 'n_j', 'sig',
]);
export const CHECK_NAMES = Object.freeze(['shape', 'binding', 'fingerprint', 'signature', 'gist', 'pin']);

const GIST_RE = /^[0-9a-f]{1,64}$/i;

export function buildHello({ rid, role, handle, peerHandle, dtlsSelf, dtlsPeer, nO, nJ, gist, sign = signCollab, requireGist = true }) {
  const gistOk = typeof gist === 'string' && GIST_RE.test(gist);
  if (requireGist ? !gistOk : (gist != null && gist !== '' && !gistOk)) return null;
  const fields = { rid, role, handle, peer_handle: peerHandle, dtls_self: dtlsSelf, dtls_peer: dtlsPeer, n_o: nO, n_j: nJ };
  const s = sign(fields);
  if (!s || !s.pub || !s.fp || !s.sig) return null;
  return {
    t: 'hello', v: 1, role, rid, handle, peer_handle: peerHandle,
    pub: s.pub, fp: s.fp, gist: gistOk ? gist : null,
    dtls_self: dtlsSelf, dtls_peer: dtlsPeer, n_o: nO, n_j: nJ, sig: s.sig,
  };
}

const miss = (check, reason) => ({ ok: false, check, name: CHECK_NAMES[check], reason });

function shapeOk(h) {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return false;
  const keys = Object.keys(h);
  if (keys.length !== HELLO_FIELDS.length || !HELLO_FIELDS.every((k) => keys.includes(k))) return false;
  if (h.t !== 'hello' || h.v !== 1) return false;
  for (const k of ['role', 'rid', 'handle', 'peer_handle', 'fp', 'dtls_self', 'dtls_peer', 'n_o', 'n_j', 'sig']) {
    if (typeof h[k] !== 'string' || h[k].length === 0 || h[k].length > 256) return false;
  }
  if (h.gist !== null && typeof h.gist !== 'string') return false;
  return !!h.pub && typeof h.pub === 'object' && !Array.isArray(h.pub);
}

export async function checkHello(h, ctx, deps) {
  if (!shapeOk(h)) return miss(0, 'malformed');

  const wantRole = ctx.role === 'open' ? 'join' : 'open';
  if (h.rid !== ctx.rid) return miss(1, 'rid');
  if (h.role !== wantRole) return miss(1, 'role');
  if (h.n_o !== ctx.nO || h.n_j !== ctx.nJ) return miss(1, 'nonce');
  if (h.handle !== ctx.peerHandle) return miss(1, 'handle');
  if (h.peer_handle !== ctx.ownHandle) return miss(1, 'peer-handle');

  if (typeof ctx.remoteDtls !== 'string' || !ctx.remoteDtls || h.dtls_self !== ctx.remoteDtls) return miss(2, 'dtls-self');
  if (typeof ctx.localDtls !== 'string' || !ctx.localDtls || h.dtls_peer !== ctx.localDtls) return miss(2, 'dtls-peer');

  const fields = {
    rid: h.rid, role: h.role, handle: h.handle, peer_handle: h.peer_handle,
    dtls_self: h.dtls_self, dtls_peer: h.dtls_peer, n_o: h.n_o, n_j: h.n_j,
  };
  const verify = typeof deps.verify === 'function' ? deps.verify : verifyCollab;
  if (verify(h.pub, h.sig, fields) !== true) return miss(3, 'bad-signature');
  const keyFp = publicKeyFingerprint(h.pub);
  if (!keyFp || keyFp !== h.fp) return miss(3, 'fp');

  if (deps.requireGist !== false && (h.gist == null || h.gist === '')) return miss(4, 'no-gist');
  let g, pinned = null;
  try {
    pinned = deps.pinnedFor(h.handle, keyFp);
    g = await deps.gist({ gistId: h.gist, pub: h.pub, handle: h.handle, pinned });
  } catch {
    g = { ok: false, reason: 'github-unreachable' };
  }
  if (g && !g.ok && g.reason === 'identity-mismatch' && pinned && typeof deps.onMismatch === 'function') {
    try { deps.onMismatch(h.handle, keyFp); } catch { /* empty */ }
  }
  if (!g || !g.ok) return miss(4, (g && g.reason) || 'github-unreachable');
  if (g.keyFp && g.keyFp !== keyFp) return miss(4, 'identity-mismatch');

  const identity = {
    githubId: g.githubId, githubLogin: g.githubLogin, keyFp, gistId: g.gistId || h.gist, live: g.live === true,
  };
  let decision;
  try {
    decision = await deps.decide({ handle: h.handle, ...identity, graceStart: g.graceStart === true, reason: g.reason || '' });
  } catch {
    decision = null;
  }
  if (!decision || !['ok', 'confirming', 'key-changed', 'owner-changed'].includes(decision.outcome)) {
    return miss(5, (decision && (decision.reason || decision.outcome)) || 'refused');
  }
  return { ok: true, identity, decision };
}


export const HELLO_V2_FIELDS = Object.freeze([...HELLO_FIELDS, 'chain', 'seq', 'head']);
const CHAIN_ID_RE = /^[A-Za-z0-9_-]{43}$/;

function shapeOkV2(h) {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return false;
  const keys = Object.keys(h);
  if (keys.length !== HELLO_V2_FIELDS.length || !HELLO_V2_FIELDS.every((k) => keys.includes(k))) return false;
  if (h.t !== 'hello' || h.v !== 2) return false;
  for (const k of ['role', 'rid', 'handle', 'peer_handle', 'fp', 'dtls_self', 'dtls_peer', 'n_o', 'n_j', 'sig', 'chain', 'head']) {
    if (typeof h[k] !== 'string' || h[k].length === 0 || h[k].length > 256) return false;
  }
  if (!CHAIN_ID_RE.test(h.chain) || !CHAIN_ID_RE.test(h.head)) return false;
  if (!Number.isSafeInteger(h.seq) || h.seq < 1) return false;
  if (h.gist !== null && (typeof h.gist !== 'string' || (h.gist !== '' && !GIST_RE.test(h.gist)))) return false;
  return !!h.pub && typeof h.pub === 'object' && !Array.isArray(h.pub);
}

export function buildHelloV2({
  rid, role, handle, peerHandle, dtlsSelf, dtlsPeer, nO, nJ, gist, chain, seq, head, sign = signCollabV2,
}) {
  if (gist != null && (typeof gist !== 'string' || !GIST_RE.test(gist))) return null;
  const fields = {
    rid, role, handle, peer_handle: peerHandle, dtls_self: dtlsSelf, dtls_peer: dtlsPeer, n_o: nO, n_j: nJ,
    chain, seq, head,
  };
  const s = sign(fields);
  if (!s || !s.pub || !s.fp || !s.sig) return null;
  return {
    t: 'hello', v: 2, role, rid, handle, peer_handle: peerHandle,
    pub: s.pub, fp: s.fp, gist: gist == null ? null : gist,
    dtls_self: dtlsSelf, dtls_peer: dtlsPeer, n_o: nO, n_j: nJ,
    chain, seq, head, sig: s.sig,
  };
}

export function checkHelloV2(h, ctx, deps = {}) {
  if (h && h.t === 'hello' && h.v === 1) return miss(0, 'v1');
  if (!shapeOkV2(h)) return miss(0, 'malformed');

  const wantRole = ctx.role === 'open' ? 'join' : 'open';
  if (h.rid !== ctx.rid) return miss(1, 'rid');
  if (h.role !== wantRole) return miss(1, 'role');
  if (h.n_o !== ctx.nO || h.n_j !== ctx.nJ) return miss(1, 'nonce');
  if (h.handle !== ctx.peerHandle) return miss(1, 'handle');
  if (h.peer_handle !== ctx.ownHandle) return miss(1, 'peer-handle');

  if (typeof ctx.remoteDtls !== 'string' || !ctx.remoteDtls || h.dtls_self !== ctx.remoteDtls) return miss(2, 'dtls-self');
  if (typeof ctx.localDtls !== 'string' || !ctx.localDtls || h.dtls_peer !== ctx.localDtls) return miss(2, 'dtls-peer');

  const fields = {
    rid: h.rid, role: h.role, handle: h.handle, peer_handle: h.peer_handle,
    dtls_self: h.dtls_self, dtls_peer: h.dtls_peer, n_o: h.n_o, n_j: h.n_j,
    chain: h.chain, seq: h.seq, head: h.head,
  };
  const verify = typeof deps.verify === 'function' ? deps.verify : verifyCollabV2;
  if (verify(h.pub, h.sig, fields) !== true) return miss(3, 'bad-signature');
  const keyFp = publicKeyFingerprint(h.pub);
  if (!keyFp || keyFp !== h.fp) return miss(3, 'fp');
  return { ok: true, fp: keyFp, pub: h.pub };
}

function hashAt(lines, seq) {
  if (!Number.isSafeInteger(seq) || seq < 1 || seq > lines.length) return null;
  const parsed = parseCanonical(lines[seq - 1]);
  if (!parsed || !parsed.p) return null;
  const payload = canonicalJson(parsed.p);
  if (payload == null) return null;
  return entryHash(payload);
}

function eldestGithubId(lines) {
  const parsed = parseCanonical(lines[0]);
  const id = parsed && parsed.p && parsed.p.body && parsed.p.body.github_id;
  return Number.isSafeInteger(id) && id >= 1 ? id : null;
}

const held = (reason, extra = {}) => ({ ok: false, outcome: 'held', reason, ...extra });
const refused = (reason, extra = {}) => ({ ok: false, outcome: 'refused', reason, ...extra });

export const HOLD_OWNER_NOTICE = Object.freeze({
  'chain-rollback': 'The copy is shorter than the sequence you pinned.',
  'chain-fork': 'The copy diverges from the entry you pinned.',
  'chain-reset': 'The chain id is not the one you pinned. Trusting that person again drops the pin.',
  'github-unreachable': 'GitHub could not be reached to confirm this chain. The channel tries again.',
});

export function ownerHoldNotice(reason) {
  const bare = String(reason || '').startsWith('peer:') ? String(reason).slice(5) : String(reason || '');
  return HOLD_OWNER_NOTICE[bare] || 'The channel is held until the chain can be checked.';
}

export function peerHoldSentence(reason) {
  const bare = String(reason || '').startsWith('peer:') ? String(reason).slice(5) : String(reason || '');
  return `The peer is holding this channel: ${bare}.`;
}

function copyLists(copies) {
  return [copies && copies.peer, copies && copies.rv, copies && copies.cache]
    .filter((lines) => Array.isArray(lines) && lines.length > 0);
}

function verifiedEldestId(lists, expectChain) {
  for (const lines of lists) {
    const got = verifyChain(lines);
    if (!got.ok || got.chain !== expectChain) continue;
    const id = eldestGithubId(lines);
    if (id != null) return id;
  }
  return null;
}

async function chainProven(proof, picked, githubId, hello) {
  if (typeof proof !== 'function') return { ok: false, reason: 'not-verified' };
  let g;
  try { g = await proof({ lines: picked.lines, active: picked.active, githubId, hello }); }
  catch { g = null; }
  if (!g || g.ok !== true) {
    if (!g || g.reason === 'github-wait') return { ok: false, reason: 'github-unreachable' };
    return { ok: false, reason: 'not-verified' };
  }
  return { ok: true };
}

export async function decideChain({ hello, copies, own, people, blocked, chains, blockedChains, proof, toId = null }) {
  const lists = copyLists(copies);
  const ownMatch = !!(own && own.chain === hello.chain && Array.isArray(own.lines) && own.lines.length > 0);
  if (ownMatch) lists.push(own.lines);
  const hasKey = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
  if (!ownMatch && hasKey(blockedChains, hello.chain)) return refused('blocked', { chain: hello.chain });
  let chainRec = !ownMatch && hasKey(chains, hello.chain) ? chains[hello.chain] : null;

  const eldestId = ownMatch ? null : verifiedEldestId(lists, hello.chain);
  let foldPin = null;
  if (chainRec && toId != null && eldestId != null && String(eldestId) === String(toId) && people && people[String(toId)]) {
    if (Number.isSafeInteger(chainRec.seq)) foldPin = { chain: hello.chain, seq: chainRec.seq, hash: chainRec.hash };
    chainRec = null;
  }
  const chainExtra = chainRec ? { via: 'chain', ...(eldestId != null ? { eldestId } : {}) } : {};
  if (!ownMatch && eldestId != null) {
    const idKey = String(eldestId);
    if (blocked && Object.prototype.hasOwnProperty.call(blocked, idKey)) return refused('blocked', chainRec ? { chain: hello.chain } : { githubId: eldestId });
    if (!chainRec && (!people || !people[idKey])) return refused('not-trusted', { githubId: eldestId });
  }

  let pin = null;
  if (ownMatch) pin = { chain: own.chain, seq: own.seq, hash: own.head };
  else if (chainRec) pin = Number.isSafeInteger(chainRec.seq) ? { chain: hello.chain, seq: chainRec.seq, hash: chainRec.hash } : null;
  else {
    const person0 = eldestId != null && people ? people[String(eldestId)] : null;
    if (person0 && person0.chain === hello.chain && person0.hash && Number.isSafeInteger(person0.seq)) {
      pin = { chain: person0.chain, seq: person0.seq, hash: person0.hash };
    } else if (foldPin && !(person0 && person0.chain)) pin = foldPin;
  }

  const picked = chooseCopy(lists, pin, hello.chain);
  if (!picked.ok) {
    if (picked.rule === 'chain-fork' || picked.rule === 'chain-rollback') return held(picked.rule, chainExtra);
    return refused(picked.rule || 'no-chain');
  }
  if (picked.chain !== hello.chain || hashAt(picked.lines, hello.seq) !== hello.head) return refused('chain');
  const githubId = eldestGithubId(picked.lines);
  if (!githubId && !chainRec) return refused('chain');
  if (!picked.active.includes(hello.fp)) {
    return refused('not-in-chain', { githubId, chain: picked.chain, seq: picked.seq, head: picked.head });
  }

  const pinWrite = { chain: picked.chain, seq: picked.seq, hash: picked.head, active: picked.active, lines: picked.lines };
  if (own && picked.chain === own.chain) {
    return { ok: true, outcome: 'ok', via: 'own', githubId, keyFp: hello.fp, ...pinWrite, pin: false };
  }

  const idKey = String(githubId);
  if (chainRec) {
    if (githubId && hasKey(blocked, idKey)) return refused('blocked', { chain: picked.chain });
    return { ok: true, outcome: 'ok', via: 'chain', githubId: null, eldestId: githubId || null, keyFp: hello.fp, ...pinWrite, pin: true };
  }
  if (blocked && Object.prototype.hasOwnProperty.call(blocked, idKey)) return refused('blocked', { githubId });
  const person = people && people[idKey];
  if (!person) return refused('not-trusted', { githubId });

  if (person.chain && person.chain !== picked.chain) {
    const owned = await chainProven(proof, picked, githubId, hello);
    if (!owned.ok) {
      if (owned.reason === 'github-unreachable') return held('github-unreachable', { githubId });
      return refused('not-verified', { githubId });
    }
    return held('chain-reset', { githubId });
  }
  if (!(person.chain || person.seq || person.hash)) {
    const owned = await chainProven(proof, picked, githubId, hello);
    if (!owned.ok) {
      if (owned.reason === 'github-unreachable') return held('github-unreachable', { githubId });
      return refused(owned.reason, { githubId });
    }
  }

  return {
    ok: true, outcome: 'ok', via: 'person', githubId, keyFp: hello.fp, githubLogin: person.login || '',
    ...pinWrite, pin: true,
  };
}

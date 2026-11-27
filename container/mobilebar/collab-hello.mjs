
import { signCollab, verifyCollab, publicKeyFingerprint } from './identity.mjs';

export const HELLO_FIELDS = Object.freeze([
  't', 'v', 'role', 'rid', 'handle', 'peer_handle', 'pub', 'fp', 'gist',
  'dtls_self', 'dtls_peer', 'n_o', 'n_j', 'sig',
]);
export const CHECK_NAMES = Object.freeze(['shape', 'binding', 'fingerprint', 'signature', 'gist', 'pin']);

const GIST_RE = /^[0-9a-f]{1,64}$/i;

export function buildHello({ rid, role, handle, peerHandle, dtlsSelf, dtlsPeer, nO, nJ, gist, sign = signCollab }) {
  if (typeof gist !== 'string' || !GIST_RE.test(gist)) return null;
  const fields = { rid, role, handle, peer_handle: peerHandle, dtls_self: dtlsSelf, dtls_peer: dtlsPeer, n_o: nO, n_j: nJ };
  const s = sign(fields);
  if (!s || !s.pub || !s.fp || !s.sig) return null;
  return {
    t: 'hello', v: 1, role, rid, handle, peer_handle: peerHandle,
    pub: s.pub, fp: s.fp, gist,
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

  if (h.gist == null || h.gist === '') return miss(4, 'no-gist');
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

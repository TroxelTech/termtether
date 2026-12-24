
import { verify as cryptoVerify } from 'node:crypto';
import { parsePin } from './bootstrap-pin.mjs';

export const PINSET_VERSION = 1;

export const KIND_BOOTSTRAP = 'bootstrap';
export const KIND_FWD = 'fwd';

export const PINSET_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const PINSET_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;
export const PINSET_SEQ_AHEAD_S = 24 * 60 * 60;

const HEX64 = /^[0-9a-f]{64}$/;

// SAFETY: The signature covers the exact published bytes, never a re-serialization, so verification cannot depend on a guess at a canonical form.
function docBytes(raw) {
  return Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
}

function fail(reason, detail) {
  return { ok: false, reason, detail: detail || '', pinset: null };
}

export function verifyPinset({ raw, sig, pub, tier, lastSeq = 0, now = Date.now(), maxAgeMs = PINSET_MAX_AGE_MS, kind = KIND_BOOTSTRAP, skipFreshness = false }) {
  if (!raw || !sig) return fail('no-document');
  if (!pub) return fail('no-verification-key');
  const base = String(tier || '').toLowerCase();
  if (!base) return fail('no-tier');

  // SAFETY: The signature is checked on the raw bytes before any field is parsed, so nothing is read from an unverified document.
  let sigOk = false;
  try {
    sigOk = cryptoVerify('sha256', docBytes(raw), pub, Buffer.from(String(sig), 'base64'));
  } catch (e) {
    return fail('bad-signature', String(e && e.message || e));
  }
  if (!sigOk) return fail('bad-signature');

  let j;
  try { j = JSON.parse(docBytes(raw).toString('utf8')); } catch (e) { return fail('bad-json', String(e && e.message || e)); }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return fail('bad-json');

  // SAFETY: An unknown version is refused: a pin is a restriction, and one this box cannot read must not be relaxed.
  if (j.v !== PINSET_VERSION) return fail('bad-version', `v=${JSON.stringify(j.v)} want ${PINSET_VERSION}`);

  // SAFETY: The signed kind stops a forwarding pin set being replayed as a bootstrap set or the reverse, since one release key signs both.
  const want = String(kind || KIND_BOOTSTRAP);
  const docKind = j.kind == null ? KIND_BOOTSTRAP : String(j.kind);
  if (want !== KIND_BOOTSTRAP && want !== KIND_FWD) return fail('wrong-kind', `verifier kind ${JSON.stringify(want)} is unknown`);
  if (docKind !== want) return fail('wrong-kind', `doc=${JSON.stringify(j.kind == null ? null : j.kind)} want ${want}`);

  // SAFETY: The tier binds the set to one base, so a validly signed set for another tier cannot set this box's pin.
  if (String(j.tier || '').toLowerCase() !== base) return fail('wrong-tier', `doc=${String(j.tier || '')} box=${base}`);

  // SAFETY: seq must increase, so a replayed older set with a good signature cannot roll the pin back.
  const seq = Number(j.seq);
  if (!Number.isSafeInteger(seq) || seq <= 0) return fail('bad-seq', String(j.seq));
  if (seq <= Number(lastSeq || 0)) return fail('stale-seq', `${seq} <= ${Number(lastSeq || 0)}`);

  // SAFETY: The freshness window stops an ancient set landing on a box that has never accepted one; the future-skew cap stops dating around it.
  const issued = Date.parse(String(j.issued || ''));
  if (!Number.isFinite(issued)) return fail('bad-issued', String(j.issued || ''));
  // SAFETY: seq is mint-time unix seconds. One far ahead of issued wedges the ratchet past every later honest mint.
  const issuedSec = Math.floor(issued / 1000);
  if (seq > issuedSec + PINSET_SEQ_AHEAD_S) return fail('seq-ahead', `seq ${seq} is ${seq - issuedSec}s ahead of issued`);
  if (!skipFreshness) {
    if (issued - now > PINSET_FUTURE_SKEW_MS) return fail('issued-in-future', String(j.issued));
    if (now - issued > maxAgeMs) return fail('expired', `issued ${j.issued}, ${Math.round((now - issued) / 86400000)}d old`);
  }

  const pin = parsePin({ tiers: { [base]: { files: Array.isArray(j.files) ? j.files : [] } } }, base);
  if (!pin) return fail('bad-files');
  // SAFETY: A row the parser skipped means this is not the document that was signed; refuse it whole rather than enforce a subset.
  if (pin.files.length !== j.files.length) return fail('bad-files', `${j.files.length} rows, ${pin.files.length} usable`);
  for (const f of j.files) {
    const hashes = [].concat((f && f.sha256) || []);
    if (!hashes.length || !hashes.every((h) => HEX64.test(String(h).toLowerCase()))) return fail('bad-files', `bad sha256 on ${String(f && f.path)}`);
  }

  let sessionJwks = null;
  if (Object.prototype.hasOwnProperty.call(j, 'sessionJwks')) {
    // SAFETY: Session keys are taken only from the bootstrap kind, so the two pin sets can never disagree about which session keys are pinned.
    if (want === KIND_FWD) return fail('bad-session-jwks', 'a forwarding pin set carries no session keys');
    const parsed = parseSessionJwks(j.sessionJwks);
    if (!parsed) return fail('bad-session-jwks');
    sessionJwks = parsed;
  }

  return {
    ok: true, reason: '', detail: '',
    pinset: {
      v: j.v, kind: want, tier: base, seq, issued: String(j.issued), kid: String(j.kid || ''),
      files: pin.files,
      ...(sessionJwks ? { sessionJwks } : {}),
    },
  };
}

export function selectPin({ agentPin, pinset, tier }) {
  const base = String(tier || '').toLowerCase();
  // SAFETY: An accepted set applies only to the tier it names; otherwise the pin shipped inside the signed agent stays the floor.
  if (pinset && String(pinset.tier || '').toLowerCase() === base && pinset.files && pinset.files.length) {
    return { pin: { files: pinset.files }, source: 'pinset', seq: Number(pinset.seq) || 0 };
  }
  if (agentPin && agentPin.files && agentPin.files.length) return { pin: agentPin, source: 'agent', seq: 0 };
  // SAFETY: No usable pin returns null, which every caller treats as fail closed.
  return { pin: null, source: 'none', seq: 0 };
}

export function pinsetEnabled(override) {
  const v = String(override == null ? '' : override).trim();
  if (/^(0|off|false|no)$/i.test(v)) return false;
  return true;
}

export function describeRejection(res, tier, tag = 'pinset') {
  const why = {
    'no-document': 'infra sent no pin set',
    'no-verification-key': 'this install has no source-signing.pub — cannot verify a pin set',
    'no-tier': 'this box has no RELAY_BASE',
    'bad-signature': 'SIGNATURE DID NOT VERIFY against the pinned release key',
    'bad-json': 'the document is not JSON',
    'bad-version': 'unknown document version',
    'wrong-tier': 'the document is for another tier',
    'wrong-kind': 'the document is for another pin (bootstrap vs forwarding)',
    'bad-seq': 'the document has no usable sequence number',
    'seq-ahead': 'the sequence is too far ahead of the time the set was issued',
    'stale-seq': 'the document is older than one this box already accepted (replay)',
    'bad-issued': 'the document has no usable issue time',
    'issued-in-future': 'the document is issued in the future',
    expired: 'the document is past its freshness window',
    'bad-files': 'the file set is unreadable or exceeds the 2-hash window',
    'bad-session-jwks': 'sessionJwks is present but is not a usable JWKS',
  }[res && res.reason] || 'rejected';
  return `[termtether/${tag}] REJECTED a pin set for ${tier}: ${why}${res && res.detail ? ` (${res.detail})` : ''}`
    + ' — keeping the pin this box already enforces. Nothing was widened.';
}

export function maxSeqPath(pinsetFile) {
  const p = String(pinsetFile || '');
  return p.endsWith('.json') ? p.slice(0, -'.json'.length) + '-maxseq.json' : p + '-maxseq.json';
}

function usableSeq(n) {
  const v = Number(n);
  return Number.isSafeInteger(v) && v >= 0 ? v : 0;
}

export function parseMaxSeq(text) {
  let j;
  try { j = JSON.parse(String(text ?? '')); } catch { return 0; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return 0;
  return usableSeq(j.seq);
}

export function formatMaxSeq(seq) {
  const n = usableSeq(seq);
  if (n <= 0) throw new Error('pinset maxSeq is not a usable sequence');
  return JSON.stringify({ seq: n }) + '\n';
}

function planResult(action, fields) {
  return { action, ...fields };
}

// SAFETY: Freshness gates the first accept only. A set already at the ratchet stays in force after the window, so expiry cannot fall back to the agent floor.
export function planPinsetAccept({ raw, sig, pub, tier, kind, maxSeq = 0, now = Date.now(), fromStore = false } = {}) {
  const persisted = usableSeq(maxSeq);
  const newer = verifyPinset({ raw, sig, pub, tier, kind, lastSeq: persisted, now });
  if (newer.ok) {
    return planResult('adopt', {
      ok: true, reason: '', detail: '', pinset: newer.pinset,
      nextMaxSeq: newer.pinset.seq, dropStored: false, persistDoc: true, persistSeq: true,
    });
  }
  // SAFETY: Re-enforce only the seq the ratchet already names, so an older signed set cannot take its place when the window has passed.
  if (newer.reason === 'stale-seq' && persisted > 0) {
    const held = verifyPinset({
      raw, sig, pub, tier, kind, lastSeq: persisted - 1, now, skipFreshness: true,
    });
    if (held.ok && held.pinset.seq === persisted) {
      return planResult('keep', {
        ok: true, reason: '', detail: '', pinset: held.pinset,
        nextMaxSeq: persisted, dropStored: false, persistDoc: false, persistSeq: false,
      });
    }
    return planResult('reject', {
      ok: false, reason: held.reason || 'stale-seq', detail: held.detail || '',
      pinset: null, nextMaxSeq: persisted, dropStored: true, persistDoc: false, persistSeq: false,
    });
  }
  // SAFETY: A couriered replay is not that file. Holding it here would make an expired set the first accept and could pin the ratchet to a far-future seq.
  if (fromStore && persisted === 0 && (newer.reason === 'expired' || newer.reason === 'issued-in-future')) {
    const held = verifyPinset({ raw, sig, pub, tier, kind, lastSeq: 0, now, skipFreshness: true });
    if (held.ok) {
      return planResult('keep', {
        ok: true, reason: '', detail: '', pinset: held.pinset,
        nextMaxSeq: held.pinset.seq, dropStored: false, persistDoc: false, persistSeq: true,
      });
    }
  }
  return planResult('reject', {
    ok: false, reason: newer.reason, detail: newer.detail || '',
    pinset: null, nextMaxSeq: persisted,
    dropStored: true, persistDoc: false, persistSeq: false,
  });
}



export const SESSION_KID_RE = /^[A-Za-z0-9._-]{1,128}$/;

export const PRIVATE_JWK_MEMBERS = Object.freeze(['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k']);
export const hasPrivateJwkMember = (k) => PRIVATE_JWK_MEMBERS.some((m) => Object.prototype.hasOwnProperty.call(k, m));

export function parseSessionJwks(input) {
  let obj = input;
  if (typeof input === 'string') {
    const s = input.trim();
    if (!s) return null;
    try { obj = JSON.parse(s); } catch { return null; }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const keys = obj.keys;
  if (!Array.isArray(keys) || !keys.length) return null;
  const kids = new Set();
  for (const k of keys) {
    if (!k || typeof k !== 'object' || Array.isArray(k)) return null;
    // SAFETY: A session key set carrying private key material is a leak, never a valid set, signed or not: refused whole, so the secret is never written to relay.env.
    if (hasPrivateJwkMember(k)) return null;
    // SAFETY: Only an entirely usable EC key list is accepted; a partly readable list would pin nothing useful.
    if (String(k.kty || '') !== 'EC') return null;
    if (!k.x || !k.y) return null;
    // SAFETY: Session keys are looked up by kid, so two keys with one kid would silently drop one, and a kid
    if (k.kid !== undefined) {
      if (typeof k.kid !== 'string' || !SESSION_KID_RE.test(k.kid) || kids.has(k.kid)) return null;
      kids.add(k.kid);
    }
  }
  return JSON.stringify({ keys });
}

export function sessionPinOptOut(override) {
  const v = String(override == null ? '' : override).trim();
  return /^(0|off|false|no)$/i.test(v);
}

export function planSessionPinApply({ pinset, currentJwks = '', pinKeysEnv = '' } = {}) {
  if (sessionPinOptOut(pinKeysEnv)) {
    return { action: 'skip', reason: 'TT_PIN_KEYS opts out' };
  }
  if (!pinset || !pinset.sessionJwks) {
    return { action: 'skip', reason: 'pin set carries no sessionJwks' };
  }
  const next = parseSessionJwks(pinset.sessionJwks);
  if (!next) return { action: 'skip', reason: 'sessionJwks unusable' };
  const cur = String(currentJwks == null ? '' : currentJwks).trim();
  // SAFETY: Callers pass only a set verified against the release key; nothing here fetches live keys.
  if (cur) {
    const curCompact = parseSessionJwks(cur);
    if (curCompact === next) return { action: 'unchanged', reason: 'already pinned to this set', jwks: next };
    return { action: 'write', reason: 'rotate via signed pin set', jwks: next };
  }
  return { action: 'write', reason: 'pin unpinned box via signed pin set', jwks: next };
}

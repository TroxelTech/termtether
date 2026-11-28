import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash, createPublicKey } from 'node:crypto';

const GH_STUB = "var ttGhApi = function () { return 'https://api.github.com'; }, ttGhRaw = function () { return 'https://gist.githubusercontent.com'; }, _ghApi = ttGhApi, _ghRaw = ttGhRaw;\n";
const ghFunction = (...a) => new Function(...a.slice(0, -1), GH_STUB + a[a.length - 1]);

const BOOT = readFileSync(fileURLToPath(new URL('./bootstrap.js', import.meta.url)), 'utf8');

function slice(from, to, what) {
  const a = BOOT.indexOf(from);
  assert.ok(a >= 0, `could not find start of ${what} — update this extractor if it was renamed`);
  const b = to ? BOOT.indexOf(to, a) : BOOT.length;
  assert.ok(b > a, `could not find end of ${what} — update this extractor if it was renamed`);
  return BOOT.slice(a, b);
}
function fn(sig) {
  const a = BOOT.indexOf('  ' + sig);
  assert.ok(a >= 0, `could not find ${sig} in bootstrap.js — update this extractor if it was renamed`);
  const b = BOOT.indexOf('\n  }\n', a);
  assert.ok(b > a, `unterminated ${sig}`);
  return BOOT.slice(a, b + 4);
}

function store(seed, opts = {}) {
  const m = new Map(Object.entries(seed || {}));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { if (opts.throws) throw new Error('QuotaExceededError'); m.set(k, String(v)); },
    removeItem: (k) => m.delete(k),
    _map: m,
  };
}

const GIST_SRC = slice('  async function fetchGist(id', '  async function verifyBox', 'fetchGist+peekGist');
function gistHarness(fetchImpl) {
  const timers = [];
  const make = ghFunction('fetch', 'AbortController', 'setTimeout', 'clearTimeout', GIST_SRC + '\nreturn { fetchGist, peekGist };');
  const api = make(fetchImpl, AbortController, (f, ms) => { timers.push(ms); if (typeof f === 'function' && ms != null && ms < 1000) { try { f(); } catch (e) {} } return 1; }, () => {}, );
  return { api, timers };
}
const resp = (status, body, headers = {}) => ({
  status, ok: status >= 200 && status < 300,
  headers: { get: (k) => (k.toLowerCase() in headers ? headers[k.toLowerCase()] : null) },
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body ?? {})),
});

const PUB = { kty: 'EC', crv: 'P-256', x: 'X', y: 'Y' };
const gistBody = (o = {}) => ({
  owner: 'owner' in o ? o.owner : { login: 'Alice' },
  files: 'files' in o ? o.files : { 'data.json': { content: JSON.stringify({ k: o.k || PUB, fp: 'SHA256:x' }) } },
});

const HELPERS_SRC = slice('  const GIST_OWNER_TTL_MS', '  function hexSha(buf)', 'gist owner cache helpers');
const VERIFY_SRC = fn('async function verifyBox(att, answerSdp, ownerLogin, nonce) {');
const D_SIG = '  async function discoverAttestGist(login, pub) {';
const D_AT = BOOT.indexOf(D_SIG);
const DISCOVER_SRC = D_AT < 0 ? '' : BOOT.slice(D_AT, BOOT.indexOf('\n  }\n', D_AT) + 4);
const CARRY_SRC = slice('  let _ttCarried = null;', '  // END carried-trust', 'carried-trust block');
assert.ok(VERIFY_SRC.includes('gistChecked'), 'verifyBox body extraction failed');
const HANDLE = 'alice';
const GIST = 'abcdef0123';
const DTLS = 'sha-256 AA:BB:CC:DD';
const NONCE = 'nonce-1';
async function boxKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const pub = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
  const der = createPublicKey({ key: pub, format: 'jwk' }).export({ type: 'spki', format: 'der' });
  return { pair, pub, keyId: JSON.stringify(pub), fp: 'SHA256:' + createHash('sha256').update(der).digest('base64url') };
}
async function attest(key, o = {}) {
  const dtls = o.dtls || DTLS;
  const nonce = o.nonce === undefined ? NONCE : o.nonce;
  const signedDtls = o.signedDtls || dtls;
  const msg = nonce ? signedDtls + '\n' + nonce : signedDtls;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.pair.privateKey, new TextEncoder().encode(msg));
  const att = { alg: 'ES256', pub: key.pub, fp: key.fp, dtls, sig: Buffer.from(sig).toString('base64url'), gist: 'gist' in o ? o.gist : GIST };
  if (nonce !== null) att.nonce = nonce;
  return Object.assign(att, o.patch || {});
}
const sdp = (dtls = DTLS) => 'v=0\r\na=fingerprint:' + dtls + '\r\n';

function verifyHarness(o = {}) {
  const ls = store(o.local); const ss = store(o.session);
  const win = { __TT_OWNER: o.winOwner || '' };
  let now = o.now || 1_700_000_000_000;
  const calls = [];
  let peekGist;
  if (typeof o.peek === 'function') {
    peekGist = async (att) => { calls.push(att && att.gist); return o.peek(att); };
  } else if (o.peek) {
    const peeks = Array.isArray(o.peek) ? o.peek.slice() : [o.peek];
    peekGist = async (att) => { calls.push(att && att.gist); return peeks.length > 1 ? peeks.shift() : peeks[0]; };
  } else {
    const g = gistHarness(o.fetch || (async () => resp(200, gistBody({ k: o.gistKey || PUB, owner: { login: o.gistLogin || 'Alice' } }))));
    peekGist = (att) => { calls.push(att && att.gist); return g.api.peekGist(att); };
  }
  const ttOwnerKey = (h) => 'tt_owner:' + (h || HANDLE);
  const rememberOwner = (login, h) => { const v = String(login || '').trim().toLowerCase(); if (!v) return; ls.setItem(ttOwnerKey(h || HANDLE), v); win.__TT_OWNER = v; };
  const make = ghFunction('fetch', 'sessionStorage', 'localStorage', 'window', 'Date', '_ttValidHandle', 'ttHandle', 'ttOwnerKey', 'ttBoxKey', 'peekGist', 'rememberOwner', '__carried', '__ttk',
    DISCOVER_SRC + '\n' + CARRY_SRC + '\n_ttCarried = __carried || null;\n_ttTtk = __ttk || "";\n' + HELPERS_SRC + '\n' + VERIFY_SRC + '\nreturn { verifyBox, readGistOwnerCache, writeGistOwnerCache, carriedTrust, ttAnchorShape };');
  const api = make(o.listFetch || (async () => resp(200, [])), ss, ls, win, { now: () => now }, (h) => String(h || ''), () => HANDLE, ttOwnerKey, (h) => 'ttbox:' + (h || HANDLE), peekGist, rememberOwner, o.carried, o.ttk || '');
  return { api, ls, ss, win, calls, tick: (ms) => { now += ms; } };
}
const MATCHED = { reached: true, matched: true, owner: 'Alice', why: '' };

test('claim: the client refuses a box unless its signed key, DTLS fingerprint and key pin all agree', async () => {
  const k = await boxKey(); const other = await boxKey();
  const pinned = { peek: MATCHED, local: { 'ttbox:alice': k.keyId } };
  assert.equal((await verifyHarness(pinned).api.verifyBox(await attest(k), sdp(), '', NONCE)).ok, true, 'control: a pinned box that signs its own fingerprint is accepted');
  assert.equal((await verifyHarness(pinned).api.verifyBox(await attest(k), sdp('sha-256 11:22:33:44'), '', NONCE)).reason, 'dtls-mismatch');
  const forged = await attest(other); forged.pub = k.pub;
  assert.equal((await verifyHarness(pinned).api.verifyBox(forged, sdp(), '', NONCE)).reason, 'bad-sig');
  assert.equal((await verifyHarness(pinned).api.verifyBox(await attest(other), sdp(), '', NONCE)).reason, 'key-changed');
});

test('verifyBox: a well-formed attestation from an unpinned box with no owner → needs-trust (nothing is written yet)', async () => {
  const k = await boxKey();
  const h = verifyHarness({ gistKey: k.pub });
  const r = await h.api.verifyBox(await attest(k), sdp(), '', NONCE);
  assert.equal(r.ok, false); assert.equal(r.reason, 'needs-trust');
  assert.equal(r.gistChecked, true, 'a live gist match is reported so the Trust prompt may name the owner');
  assert.equal(h.ls.getItem('ttbox:alice'), null, 'the pin is written by the Trust button, not by the verifier');
  assert.equal(h.ls.getItem('tt_owner:alice'), null);
});

test('verifyBox: hostile attestation shapes all fail closed (ok:false), none throw', async () => {
  const k = await boxKey();
  const good = await attest(k);
  const rows = [
    [null, 'malformed', 'null'],
    [undefined, 'malformed', 'undefined'],
    ['string', 'malformed', 'string'],
    [[], 'malformed', 'array'],
    [{}, 'malformed', 'empty object'],
    [{ ...good, alg: 'none' }, 'malformed', 'alg none'],
    [{ ...good, alg: 'ES384' }, 'malformed', 'alg ES384'],
    [{ ...good, alg: 'es256' }, 'malformed', 'alg lower-case'],
    [{ ...good, pub: undefined }, 'malformed', 'no pub'],
    [{ ...good, pub: 'not-a-jwk' }, /^error:/, 'pub is a string → importKey throws → caught'],
    [{ ...good, pub: { ...k.pub, kty: 'oct' } }, /^error:/, 'kty oct'],
    [{ ...good, pub: { ...k.pub, crv: 'P-384' } }, /^error:/, 'crv mismatch'],
    [{ ...good, pub: { ...k.pub, x: 'AAAA' } }, /^(error:|bad-sig)/, 'corrupt x'],
    [{ ...good, pub: { kty: 'EC', crv: 'P-256' } }, /^error:/, 'no coordinates'],
    [{ ...good, dtls: undefined }, 'malformed', 'no dtls'],
    [{ ...good, dtls: '' }, 'malformed', 'empty dtls'],
    [{ ...good, dtls: { toString: () => DTLS } }, 'bad-sig', 'dtls is an object that stringifies to the right value: fingerprint check passes, signature (over the object string) does not... unless it does — either way not ok'],
    [{ ...good, sig: undefined }, 'malformed', 'no sig'],
    [{ ...good, sig: '' }, 'malformed', 'empty sig'],
    [{ ...good, sig: 'AAAA' }, /^(error:|bad-sig)/, 'sig too short'],
    [{ ...good, sig: '!!!not-base64!!!' }, /^error:/, 'sig not base64 → atob throws → caught'],
    [{ ...good, sig: good.sig.slice(0, -4) + 'AAAA' }, 'bad-sig', 'sig tampered'],
    [{ ...good, nonce: 'other' }, 'nonce-mismatch', 'wrong nonce'],
    [{ ...good, nonce: '' }, 'nonce-missing', 'empty nonce vs real nonce (an empty nonce is no nonce)'],
    [{ ...good, nonce: NONCE + '\n' }, 'nonce-mismatch', 'nonce with trailing newline'],
    [{ ...good, nonce: 0 }, 'nonce-mismatch', 'nonce 0 (number) vs string nonce'],
  ];
  for (const [att, want, why] of rows) {
    const h = verifyHarness({ peek: MATCHED });
    const r = await h.api.verifyBox(att, sdp(), '', NONCE);
    assert.equal(r.ok, false, why);
    if (want instanceof RegExp) assert.match(String(r.reason), want, why);
    else if (why.startsWith('dtls is an object')) assert.ok(r.ok === false, why);
    else assert.equal(r.reason, want, why);
  }
});

test('verifyBox: a signature by a different key over the same message is bad-sig', async () => {
  const k = await boxKey(); const k2 = await boxKey();
  const a = await attest(k2);
  a.pub = k.pub;
  const r = await verifyHarness({ peek: MATCHED }).api.verifyBox(a, sdp(), '', NONCE);
  assert.equal(r.reason, 'bad-sig');
});
test('verifyBox: a signature over a different DTLS fingerprint than the one in the attestation is bad-sig', async () => {
  const k = await boxKey();
  const a = await attest(k, { signedDtls: 'sha-256 11:22:33:44' });
  const r = await verifyHarness({ peek: MATCHED }).api.verifyBox(a, sdp(), '', NONCE);
  assert.equal(r.reason, 'bad-sig');
});

test('verifyBox: SDP fingerprint discipline', async () => {
  const k = await boxKey();
  const a = await attest(k);
  const h = () => verifyHarness({ peek: MATCHED });
  assert.equal((await h().api.verifyBox(a, '', '', NONCE)).reason, 'no-dtls', 'empty SDP');
  assert.equal((await h().api.verifyBox(a, null, '', NONCE)).reason, 'no-dtls', 'null SDP');
  assert.equal((await h().api.verifyBox(a, 'v=0\r\na=setup:active\r\n', '', NONCE)).reason, 'no-dtls', 'SDP without a fingerprint');
  assert.equal((await h().api.verifyBox(a, sdp('sha-256 11:22:33:44'), '', NONCE)).reason, 'dtls-mismatch', 'answer pins a different cert');
  assert.equal((await h().api.verifyBox(a, sdp() + 'a=fingerprint:sha-256 11:22:33:44\r\n', '', NONCE)).reason, 'dtls-mismatch', 'EVERY fingerprint in the answer must match — a second m-section with another cert is refused');
  assert.equal((await h().api.verifyBox(a, sdp('sha-256 aa:bb:cc:dd'), '', NONCE)).reason, 'needs-trust', 'hex case in the SDP is normalized');
  assert.equal((await h().api.verifyBox(a, sdp('SHA-256 AA:BB:CC:DD'), '', NONCE)).reason, 'needs-trust', 'hash-alg case in the SDP is normalized');
  assert.equal((await h().api.verifyBox(a, 'v=0\n a=fingerprint:sha-256 11:22\n' + sdp(), '', NONCE)).reason, 'needs-trust', 'an indented decoy line is not an a= attribute (^ anchors)');
  assert.equal((await h().api.verifyBox(a, sdp('sha-256 AA:BB:CC:DD  trailing junk'), '', NONCE)).reason, 'needs-trust', 'trailing tokens after the hex are ignored');
  assert.equal((await h().api.verifyBox(a, sdp('sha-1 AA:BB:CC:DD'), '', NONCE)).reason, 'dtls-mismatch', 'hash alg is part of the fingerprint');
});

test('verifyBox: an attestation without a nonce is refused (nonce-missing), even from a correctly signing pinned box', async () => {
  const k = await boxKey();
  const att = await attest(k, { nonce: null });
  assert.equal('nonce' in att, false);
  const h = verifyHarness({ peek: MATCHED, local: { 'ttbox:alice': k.keyId, 'tt_owner:alice': 'alice' }, winOwner: 'alice' });
  const r = await h.api.verifyBox(att, sdp(), 'alice', NONCE);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'nonce-missing');
  assert.deepEqual(h.calls, [], 'no gist fetch is spent on an unbound attestation');
  assert.equal(h.ls.getItem('ttbox:alice'), k.keyId, 'the pin is untouched');
  assert.equal(h.ls.getItem('tt_owner:alice'), 'alice', 'the remembered owner is untouched');
});
test('verifyBox: an empty-string nonce is nonce-missing', async () => {
  const k = await boxKey();
  const att = await attest(k, { nonce: null, patch: { nonce: '' } });
  const h = verifyHarness({ peek: MATCHED });
  const r = await h.api.verifyBox(att, sdp(), '', NONCE);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'nonce-missing');
  assert.deepEqual(h.calls, []);
});
test("verifyBox: the caller's nonce is mandatory", async () => {
  const k = await boxKey();
  const att = await attest(k);
  for (const n of ['', undefined]) {
    const h = verifyHarness({ peek: MATCHED });
    const r = await h.api.verifyBox(att, sdp(), '', n);
    assert.equal(r.ok, false, String(n));
    assert.equal(r.reason, 'nonce-missing', String(n));
    assert.deepEqual(h.calls, [], String(n));
  }
});
test('verifyBox: a signature over the bare fingerprint is refused even when the attestation carries our nonce', async () => {
  const k = await boxKey();
  const att = await attest(k, { nonce: null });
  att.nonce = NONCE;
  const r = await verifyHarness({ peek: MATCHED }).api.verifyBox(att, sdp(), '', NONCE);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'bad-sig', 'always verified over dtls\\n<nonce>, never the bare fingerprint');
});

test('verifyBox: gist id must be hex; anything else is "no gist" and is not a confirmation', async () => {
  const k = await boxKey();
  for (const g of ['abc/def', '../x', 'abc?x=1', '', null, 'xyz']) {
    const h = verifyHarness({ peek: MATCHED, winOwner: 'alice' });
    const r = await h.api.verifyBox(await attest(k, { gist: g }), sdp(), 'alice', NONCE);
    assert.equal(r.ok, false, JSON.stringify(g));
    assert.equal(r.reason, 'needs-trust', JSON.stringify(g));
    assert.notEqual(r.gistChecked, true, JSON.stringify(g));
    assert.equal(r.noGistNote, 'This box no longer offers GitHub verification', JSON.stringify(g));
    assert.equal(h.ls.getItem('ttbox:alice'), null, 'no pin is written');
    assert.deepEqual(h.calls, [g], 'peekGist still runs (it rejects the id itself); the verifier does not trust its answer');
  }
});

test('verifyBox with an owned handle: owner compare is case-insensitive but confusable-strict', async () => {
  const k = await boxKey();
  const ok = await verifyHarness({ peek: { ...MATCHED, owner: 'ALICE' } }).api.verifyBox(await attest(k), sdp(), 'alice', NONCE);
  assert.equal(ok.ok, true);
  const bad = await verifyHarness({ peek: { ...MATCHED, owner: 'alıce' } }).api.verifyBox(await attest(k), sdp(), 'alice', NONCE);
  assert.equal(bad.reason, 'owner-mismatch');
  const kelvin = await verifyHarness({ peek: { ...MATCHED, owner: 'aliKe' } }).api.verifyBox(await attest(k), sdp(), 'alike', NONCE);
  assert.equal(kelvin.ok, true, 'toLowerCase folds Kelvin K to k — but peekGist already rejects non-ASCII logins, so this cannot be reached from a live gist');
});

test('verifyBox: end to end over the REAL peekGist — a gist whose key does not match the attesting box fails closed as gist-key-mismatch', async () => {
  const k = await boxKey(); const other = await boxKey();
  const h = verifyHarness({ gistKey: other.pub, winOwner: 'alice' });
  const r = await h.api.verifyBox(await attest(k), sdp(), 'alice', NONCE);
  assert.equal(r.reason, 'gist-key-mismatch');
  assert.equal(h.ls.getItem('ttbox:alice'), null, 'no pin is written on a failure');
});
test('verifyBox: end to end — a matching gist under a different login than the one remembered is owner-mismatch', async () => {
  const k = await boxKey();
  const h = verifyHarness({ gistKey: k.pub, gistLogin: 'mallory', winOwner: 'alice' });
  assert.equal((await h.api.verifyBox(await attest(k), sdp(), 'alice', NONCE)).reason, 'owner-mismatch');
});
test('verifyBox: end to end — first connect with owner known: match pins the key, remembers the owner, reports pinned:true', async () => {
  const k = await boxKey();
  const h = verifyHarness({ gistKey: k.pub, gistLogin: 'Alice' });
  const r = await h.api.verifyBox(await attest(k), sdp(), 'alice', NONCE);
  assert.deepEqual(r, { ok: true, pinned: true, gistChecked: true, fromCache: false, keyId: k.keyId, owner: 'Alice' });
  assert.equal(h.ls.getItem('ttbox:alice'), k.keyId);
  assert.equal(h.ls.getItem('tt_owner:alice'), 'alice');
});

test('poisoned pin: a stored ttbox that is not this box\'s key → key-changed, never a silent accept', async () => {
  const k = await boxKey(); const planted = await boxKey();
  const h = verifyHarness({ peek: MATCHED, local: { 'ttbox:alice': planted.keyId } });
  const r = await h.api.verifyBox(await attest(k), sdp(), '', NONCE);
  assert.equal(r.ok, false); assert.equal(r.reason, 'key-changed');
  for (const junk of ['', 'not json', '{}', '[]', 'null', '{"kty":"EC"}', k.keyId + ' ', k.keyId.toUpperCase()]) {
    const h2 = verifyHarness({ peek: MATCHED, local: { 'ttbox:alice': junk } });
    const r2 = await h2.api.verifyBox(await attest(k), sdp(), '', NONCE);
    assert.equal(r2.ok, false, JSON.stringify(junk));
    assert.equal(r2.reason, junk === '' ? 'needs-trust' : 'key-changed', JSON.stringify(junk));
  }
});
test('poisoned pin: a stored ttbox that IS this box\'s key and no owner → accepted without a gist requirement (TOFU by design — pinned here so it stays deliberate)', async () => {
  const k = await boxKey();
  const h = verifyHarness({ peek: { reached: false, matched: false, owner: '', why: 'unreachable' }, local: { 'ttbox:alice': k.keyId } });
  const r = await h.api.verifyBox(await attest(k), sdp(), '', NONCE);
  assert.deepEqual(r, { ok: true, pinned: false, gistChecked: false, fromCache: false, keyId: k.keyId, owner: '' });
});
test('poisoned memo: sessionStorage owner cache rows that must not satisfy a lookup', async () => {
  const k = await boxKey();
  const now = 1_700_000_000_000;
  const rows = [
    ['not json', 'garbage'],
    ['null', 'null'],
    ['[]', 'array'],
    [JSON.stringify({ keyId: k.keyId, gistId: GIST, owner: 'alice' }), 'no timestamp'],
    [JSON.stringify({ keyId: k.keyId, gistId: GIST, owner: 'alice', at: String(now) }), 'timestamp is a string'],
    [JSON.stringify({ keyId: k.keyId, gistId: GIST, owner: 'alice', at: now + 1 }), 'timestamp in the future (clock rollback)'],
    [JSON.stringify({ keyId: k.keyId, gistId: GIST, owner: 'alice', at: now - 3600_001 }), 'expired by 1ms'],
    [JSON.stringify({ keyId: k.keyId, owner: 'alice', at: now }), 'no gistId'],
    [JSON.stringify({ keyId: k.keyId, gistId: 'other', owner: 'alice', at: now }), 'gistId differs'],
    [JSON.stringify({ keyId: 'other', gistId: GIST, owner: 'alice', at: now }), 'keyId differs'],
    [JSON.stringify({ keyId: k.keyId, gistId: GIST, owner: '', at: now }), 'empty owner'],
  ];
  for (const [raw, why] of rows) {
    const h = verifyHarness({ now, session: { 'tt_gist_owner:alice': raw } });
    assert.equal(h.api.readGistOwnerCache(HANDLE, k.keyId, GIST), null, why);
  }
  const fresh = JSON.stringify({ keyId: k.keyId, gistId: GIST, owner: 'alice', at: now - 1 });
  assert.ok(verifyHarness({ now, session: { 'tt_gist_owner:alice': fresh } }).api.readGistOwnerCache(HANDLE, k.keyId, GIST), 'a fresh, exact row is the only thing that reads back');
});
test('poisoned memo: a valid-looking row is NEVER used without a matching key pin (first connect, changed key)', async () => {
  const k = await boxKey(); const planted = await boxKey();
  const now = 1_700_000_000_000;
  const memo = JSON.stringify({ keyId: k.keyId, gistId: GIST, owner: 'alice', at: now - 1 });
  const first = verifyHarness({ now, peek: { reached: false, matched: false, owner: '', why: 'unreachable' }, winOwner: 'alice', session: { 'tt_gist_owner:alice': memo } });
  assert.match((await first.api.verifyBox(await attest(k), sdp(), 'alice', NONCE)).reason, /^gist-unreachable/);
  assert.deepEqual(first.calls, [GIST], 'the live fetch ran — the memo did not stand in for it');
  const changed = verifyHarness({ now, peek: { reached: false, matched: false, owner: '', why: 'unreachable' }, winOwner: 'alice', local: { 'ttbox:alice': planted.keyId }, session: { 'tt_gist_owner:alice': memo } });
  assert.match((await changed.api.verifyBox(await attest(k), sdp(), 'alice', NONCE)).reason, /^gist-unreachable/);
});
test('poisoned memo: a row whose owner is not a string fails CLOSED (error:), it does not grant', async () => {
  const k = await boxKey();
  const now = 1_700_000_000_000;
  const memo = JSON.stringify({ keyId: k.keyId, gistId: GIST, owner: 12345, at: now - 1 });
  const h = verifyHarness({ now, peek: MATCHED, winOwner: 'alice', local: { 'ttbox:alice': k.keyId }, session: { 'tt_gist_owner:alice': memo } });
  const r = await h.api.verifyBox(await attest(k), sdp(), 'alice', NONCE);
  assert.equal(r.ok, false);
  assert.match(r.reason, /^error:/);
});
test('poisoned anchor: the remembered owner (localStorage) only ever substitutes for a SOFT-failed fetch on an already-pinned key', async () => {
  const k = await boxKey();
  const soft = { reached: false, matched: false, owner: '', why: 'rate-limited' };
  const hard = { reached: false, matched: false, owner: '', why: 'not-found' };
  const a = verifyHarness({ peek: soft, winOwner: 'alice', local: { 'ttbox:alice': k.keyId, 'tt_owner:alice': 'alice' } });
  assert.deepEqual(await a.api.verifyBox(await attest(k), sdp(), 'alice', NONCE), { ok: true, pinned: false, gistChecked: false, fromCache: true, keyId: k.keyId, owner: 'alice' });
  const b = verifyHarness({ peek: hard, winOwner: 'alice', local: { 'ttbox:alice': k.keyId, 'tt_owner:alice': 'alice' } });
  assert.match((await b.api.verifyBox(await attest(k), sdp(), 'alice', NONCE)).reason, /^gist-unreachable:not-found/);
  const c = verifyHarness({ peek: soft, winOwner: 'alice', local: { 'ttbox:alice': k.keyId, 'tt_owner:alice': 'mallory' } });
  assert.match((await c.api.verifyBox(await attest(k), sdp(), 'alice', NONCE)).reason, /^gist-unreachable/);
  const d = verifyHarness({ peek: soft, winOwner: 'alice', local: { 'tt_owner:alice': 'alice' } });
  assert.match((await d.api.verifyBox(await attest(k), sdp(), 'alice', NONCE)).reason, /^gist-unreachable/);
});
test('verifyBox: on owner-mismatch / key-mismatch the memo is dropped so the next attempt cannot reuse it', async () => {
  const k = await boxKey();
  const now = 1_700_000_000_000;
  const memo = JSON.stringify({ keyId: k.keyId, gistId: GIST, owner: 'bob', at: now - 1 });
  const h = verifyHarness({ now, peek: { ...MATCHED, owner: 'mallory' }, winOwner: 'alice', local: { 'ttbox:alice': k.keyId }, session: { 'tt_gist_owner:alice': memo } });
  const r = await h.api.verifyBox(await attest(k), sdp(), 'alice', NONCE);
  assert.equal(r.reason, 'owner-mismatch');
  assert.equal(h.ss.getItem('tt_gist_owner:alice'), null);
  const memo2 = JSON.stringify({ keyId: k.keyId, gistId: GIST, owner: 'alice', at: now - 1 });
  const h2 = verifyHarness({ now, peek: { ...MATCHED, owner: 'mallory' }, winOwner: 'alice', local: { 'ttbox:alice': k.keyId }, session: { 'tt_gist_owner:alice': memo2 } });
  assert.equal((await h2.api.verifyBox(await attest(k), sdp(), 'alice', NONCE)).ok, true);
  assert.deepEqual(h2.calls, [], 'no live fetch on a memo hit');
});
test('verifyBox: a thrown error anywhere inside is a closed failure, never an exception to the caller', async () => {
  const k = await boxKey();
  const r = await verifyHarness({ peek: () => { throw new Error('boom'); } }).api.verifyBox(await attest(k), sdp(), '', NONCE).catch((e) => ({ threw: e }));
  assert.equal(r.threw, undefined, 'verifyBox must not reject');
  assert.equal(r.ok, false);
});



test('fetchGist: response classification (only the LISTED reasons are soft-fails downstream)', async () => {
  const rows = [
    [resp(200, {}), { ok: true }],
    [resp(404, {}), { ok: false, reason: 'not-found' }],
    [resp(410, {}), { ok: false, reason: 'not-found' }],
    [resp(403, {}), { ok: false, reason: 'http-403' }],
    [resp(403, {}, { 'x-ratelimit-limit': '60' }), { ok: false, reason: 'http-403' }],
    [resp(403, {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1788532224', 'x-ratelimit-limit': '60' }), { ok: false, reason: 'rate-limited', resetAt: 1788532224, limit: '60' }],
    [resp(429, {}, { 'x-ratelimit-remaining': '0' }), { ok: false, reason: 'rate-limited', resetAt: 0, limit: '' }],
    [resp(403, {}, { 'retry-after': '7' }), { ok: false, reason: 'secondary-limit', retryAfter: 7 }],
    [resp(429, {}, { 'retry-after': 'soon' }), { ok: false, reason: 'http-429' }],
    [resp(500, {}), { ok: false, reason: 'http-500' }],
    [resp(503, {}), { ok: false, reason: 'http-503' }],
  ];
  for (const [r, want] of rows) {
    const h = gistHarness(async () => r);
    const got = await h.api.fetchGist('abc');
    for (const k of Object.keys(want)) assert.equal(got[k], want[k], `${r.status} ${JSON.stringify(want)} field ${k}`);
  }
});
test('fetchGist: transport failure → unreachable; abort → timeout; a 200 with a non-JSON body is reported as unreachable (GitHub said nothing about the key)', async () => {
  assert.equal((await gistHarness(async () => { throw new TypeError('Failed to fetch'); }).api.fetchGist('abc')).reason, 'unreachable');
  assert.equal((await gistHarness(async () => { const e = new Error('x'); e.name = 'AbortError'; throw e; }).api.fetchGist('abc')).reason, 'timeout');
  assert.equal((await gistHarness(async () => resp(200, 'not json')).api.fetchGist('abc')).reason, 'unreachable');
});
test('fetchGist: arms a 10s abort on the first try and URL-encodes the id', async () => {
  const urls = [];
  const h = gistHarness(async (u) => { urls.push(u); return resp(404, {}); });
  await h.api.fetchGist('abc/../x');
  assert.deepEqual(h.timers, [10000]);
  assert.equal(urls[0], 'https://api.github.com/gists/abc%2F..%2Fx');
});

test('fetchGist: an overall 12s budget caps the multi-leg chain', async () => {
  const realNow = Date.now;
  let t0 = 1_700_000_000_000;
  Date.now = () => t0;
  try {
    const h = gistHarness(async () => { throw new TypeError('Failed to fetch'); });
    const p = h.api.fetchGist('abc');
    t0 += 13000;
    const got = await p;
    assert.equal(got.ok, false);
    assert.equal(got.reason, 'unreachable');
    assert.ok(h.timers.length <= 1, `expected at most the first-leg timer, got ${JSON.stringify(h.timers)}`);
  } finally {
    Date.now = realNow;
  }
});


test('peekGist: the gist id is validated before it becomes a URL (only hex reaches fetch)', async () => {
  let called = 0;
  const h = gistHarness(async () => { called++; return resp(200, gistBody()); });
  for (const bad of ['', null, undefined, 'abc/def', 'abc?x', 'ABC%2F', '../', '0x', 'g']) {
    const r = await h.api.peekGist({ gist: bad, pub: PUB });
    assert.equal(r.why, 'no-id', JSON.stringify(bad));
  }
  assert.equal(called, 0);
  assert.equal((await h.api.peekGist({ gist: 'ABCdef0123', pub: PUB })).matched, true, 'hex of either case is a valid id');
});
test('peekGist: hostile gist bodies never match and never throw', async () => {
  const rows = [
    [gistBody({ files: null }), 'files null'],
    [gistBody({ files: {} }), 'no files'],
    [gistBody({ files: { 'data.json': { content: 'not json' } } }), 'content not JSON'],
    [gistBody({ files: { 'data.json': { content: '{"pub":' + JSON.stringify(PUB) + '}' } } }), 'legacy .pub field (must be .k)'],
    [gistBody({ files: { 'data.json': { content: '{"k":null}' } } }), 'k null'],
    [gistBody({ files: { 'data.json': { content: '{"k":"' + PUB.x + '"}' } } }), 'k is a string'],
    [gistBody({ files: { 'data.json': {} } }), 'no content'],
    [gistBody({ k: { ...PUB, y: 'Z' } }), 'y differs'],
    [gistBody({ k: { ...PUB, crv: 'P-384' } }), 'curve differs'],
    [gistBody({ owner: null }), 'no owner'],
    [gistBody({ owner: 'alice' }), 'owner is a string, not {login}'],
    [gistBody({ owner: { login: '' } }), 'empty login'],
    [gistBody({ owner: { login: '-alice' } }), 'login may not start with a hyphen'],
    [gistBody({ owner: { login: 'a'.repeat(40) } }), 'login longer than GitHub allows (39)'],
    [gistBody({ owner: { login: 'ali ce' } }), 'login with a space'],
    [gistBody({ owner: { login: '<b>alice</b>' } }), 'login with markup'],
    [gistBody({ owner: { login: 'alıce' } }), 'login with a confusable'],
    [{ owner: { login: 'alice' } }, 'no files key at all'],
    [null, 'JSON null body'],
    ['a string', 'string body'],
    [[], 'array body'],
  ];
  for (const [body, why] of rows) {
    const h = gistHarness(async () => resp(200, JSON.stringify(body)));
    const r = await h.api.peekGist({ gist: 'abc', pub: PUB });
    assert.equal(r.reached, true, why);
    assert.equal(r.matched, false, why);
    assert.equal(r.owner, '', why);
  }
});
test('peekGist: a match returns the login exactly as GitHub cased it, and a numeric login stringifies (harmless)', async () => {
  const ok = await gistHarness(async () => resp(200, gistBody())).api.peekGist({ gist: 'abc', pub: PUB });
  assert.deepEqual(ok, { reached: true, matched: true, owner: 'Alice', why: '' });
  const num = await gistHarness(async () => resp(200, gistBody({ owner: { login: 1234 } }))).api.peekGist({ gist: 'abc', pub: PUB });
  assert.equal(num.owner, '1234');
});
test('peekGist: extra fields on the published key do not count; the four JWK coordinates must match exactly', async () => {
  const r = await gistHarness(async () => resp(200, gistBody({ k: { ...PUB, d: 'PRIVATE', ext: true } }))).api.peekGist({ gist: 'abc', pub: PUB });
  assert.equal(r.matched, true);
  const r2 = await gistHarness(async () => resp(200, gistBody())).api.peekGist({ gist: 'abc', pub: { ...PUB, x: 'X ' } });
  assert.equal(r2.matched, false, 'a trailing space in x is a different key');
});
test('peekGist: data.json is preferred; only when absent does the first file count', async () => {
  const body = { owner: { login: 'alice' }, files: { 'z.json': { content: JSON.stringify({ k: { ...PUB, x: 'OTHER' } }) }, 'data.json': { content: JSON.stringify({ k: PUB }) } } };
  assert.equal((await gistHarness(async () => resp(200, body)).api.peekGist({ gist: 'abc', pub: PUB })).matched, true);
  const noData = { owner: { login: 'alice' }, files: { 'z.json': { content: JSON.stringify({ k: PUB }) } } };
  assert.equal((await gistHarness(async () => resp(200, noData)).api.peekGist({ gist: 'abc', pub: PUB })).matched, true);
});

const CTRL = readFileSync(fileURLToPath(new URL('./ctrl-tunnel.js', import.meta.url)), 'utf8');
function toolbarHarness(o = {}) {
  const method = (name) => {
    const one = CTRL.match(new RegExp('^ {8}(?:async )?' + name + '\\([^)]*\\) \\{.*\\}$', 'm'));
    if (one) return one[0];
    const multi = CTRL.match(new RegExp('^ {8}(?:async )?' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n {8}\\}$', 'm'));
    assert.ok(multi, 'could not extract ' + name + ' from ctrl-tunnel.js — update this extractor if it was renamed');
    return multi[0];
  };
  const want = ['_gistOwnerCacheKey', '_readGistOwnerCache', '_writeGistOwnerCache', '_clearGistOwnerCache', '_gistIdKey', '_rememberedGistId', '_dropOwnerAnchor', '_ownerOkKey', '_ownerGraceKey', '_ownerStampFresh', '_writeOwnerLiveOk', '_clearOwnerStamps', '_staleOwnerAllowed', '_storedOwner', '_gistSoftFail', '_discoverAttestGist', '_verifyBox'];
  const present = (name) => CTRL.includes(name + '(');
  const names = want.filter(present);
  assert.ok(names.includes('_verifyBox') && names.includes('_clearGistOwnerCache'), 'verifier extraction lost a required method');
  const body = names.map(method).join('\n');
  assert.ok(body.includes('gistChecked'), '_verifyBox body extraction failed');
  const ls = store(o.local); const ss = store(o.session);
  const win = { __TT_OWNER: o.winOwner || '' };
  let now = o.now || 1_700_000_000_000;
  const calls = [];
  const peeks = Array.isArray(o.peek) ? o.peek.slice() : [o.peek || { reached: false, matched: false, owner: '', why: 'unreachable' }];
  const ttOwnerKey = (h) => 'tt_owner:' + (h || HANDLE);
  const rememberOwner = (login, h) => { const v = String(login || '').trim().toLowerCase(); if (!v) return; ls.setItem(ttOwnerKey(h || HANDLE), v); win.__TT_OWNER = v; };
  const make = ghFunction('fetch', 'sessionStorage', 'localStorage', 'window', 'Date', '_ttValidHandle', 'ttHandle', 'ttOwnerKey', 'ttBoxKey', 'rememberOwner',
    'class V {\n' + body + '\n}\nreturn V;');
  const V = make(o.listFetch || (async () => resp(200, [])), ss, ls, win, { now: () => now }, (h) => String(h || ''), () => HANDLE, ttOwnerKey, (h) => 'ttbox:' + (h || HANDLE), rememberOwner);
  const inst = new V();
  inst._peekGist = async (att) => { calls.push(att && att.gist); return peeks.length > 1 ? peeks.shift() : peeks[0]; };
  return { verify: (...a) => inst._verifyBox(...a), calls, ls, ss, tick: (ms) => { now += ms; } };
}
const bootVerifier = (o) => { const h = verifyHarness(o); return { verify: (...a) => h.api.verifyBox(...a), calls: h.calls, ls: h.ls, ss: h.ss, tick: h.tick }; };
const KEY_MISMATCH = { reached: true, matched: false, owner: '', why: '' };
const SOFT = { reached: false, matched: false, owner: '', why: 'rate-limited' };
const HARD = { reached: false, matched: false, owner: '', why: 'not-found' };

for (const [name, harness] of [['bootstrap.js verifyBox', bootVerifier], ['ctrl-tunnel.js _verifyBox', toolbarHarness]]) {
  test(`${name}: refuses unless the signed key, the DTLS fingerprint and the key pin all agree`, async () => {
    const k = await boxKey(); const other = await boxKey();
    const pinned = () => harness({ peek: MATCHED, local: { 'ttbox:alice': k.keyId } });
    assert.equal((await pinned().verify(await attest(k), sdp(), '', NONCE)).ok, true, 'control');
    assert.equal((await pinned().verify(await attest(k), sdp('sha-256 11:22:33:44'), '', NONCE)).ok, false, 'another fingerprint');
    assert.equal((await pinned().verify(await attest(k), sdp() + 'a=fingerprint:sha-256 11:22:33:44\r\n', '', NONCE)).ok, false, 'a second fingerprint');
    const forged = await attest(other); forged.pub = k.pub;
    assert.equal((await pinned().verify(forged, sdp(), '', NONCE)).ok, false, 'signed by another key');
    assert.equal((await pinned().verify(await attest(other), sdp(), '', NONCE)).ok, false, 'a key that is not the pinned one');
    assert.equal((await pinned().verify(await attest(k, { nonce: null }), sdp(), '', NONCE)).ok, false, 'no nonce');
  });

  test(`${name}: a republished gist rejects a stolen key the client still has pinned`, async () => {
    const stolen = await boxKey();
    const h = harness({ peek: KEY_MISMATCH, winOwner: 'alice', local: { 'ttbox:alice': stolen.keyId, 'tt_owner:alice': 'alice' } });
    const v = await h.verify(await attest(stolen), sdp(), 'alice', NONCE);
    assert.equal(v.ok, false); assert.equal(v.reason, 'gist-key-mismatch');
    assert.deepEqual(h.calls, [GIST], 'the gist was actually fetched');
  });

  test(`${name}: the gist memo lasts at most one hour and is used only on a matching key pin`, async () => {
    const k = await boxKey();
    const h = harness({ peek: [MATCHED, KEY_MISMATCH, KEY_MISMATCH], winOwner: 'alice', local: { 'ttbox:alice': k.keyId, 'tt_owner:alice': 'alice' } });
    assert.equal((await h.verify(await attest(k), sdp(), 'alice', NONCE)).ok, true);
    const hit = await h.verify(await attest(k), sdp(), 'alice', NONCE);
    assert.equal(hit.ok, true); assert.equal(h.calls.length, 1, 'served from the memo');
    assert.equal(hit.gistChecked, false, 'a memo hit is not reported as a live confirmation');
    h.tick(60 * 60 * 1000 + 1000);
    assert.equal((await h.verify(await attest(k), sdp(), 'alice', NONCE)).reason, 'gist-key-mismatch', 'past the hour the live gist decides');
    const memo = JSON.stringify({ keyId: k.keyId, gistId: GIST, owner: 'alice', at: 1_700_000_000_000 - 60_000 });
    const first = harness({ peek: KEY_MISMATCH, session: { 'tt_gist_owner:alice': memo } });
    assert.equal((await first.verify(await attest(k), sdp(), 'alice', NONCE)).ok, false);
    assert.equal(first.calls.length, 1, 'no pin: the memo cannot decide');
  });

  test(`${name}: a blocked GitHub keeps a pinned key accepted for at most 7 days after the last live check`, async () => {
    const k = await boxKey();
    const DAY = 24 * 60 * 60 * 1000; const T0 = 1_700_000_000_000;
    const at = (age) => ({ 'ttbox:alice': k.keyId, 'tt_owner:alice': 'alice', 'tt_ownerok:alice': JSON.stringify({ keyId: k.keyId, at: T0 - age }) });
    const go = async (local) => harness({ now: T0, peek: SOFT, winOwner: 'alice', local }).verify(await attest(k), sdp(), 'alice', NONCE);
    assert.equal((await go(at(6 * DAY))).ok, true, 'inside the bound');
    const late = await go(at(8 * DAY));
    assert.equal(late.ok, false, 'past the bound it fails closed');
    assert.match(late.reason, /^gist-unreachable:/);
    const bare = { 'ttbox:alice': k.keyId, 'tt_owner:alice': 'alice' };
    const first = harness({ now: T0, peek: SOFT, winOwner: 'alice', local: bare });
    assert.equal((await first.verify(await attest(k), sdp(), 'alice', NONCE)).ok, true, 'grace starts');
    first.tick(25 * 60 * 60 * 1000);
    assert.equal((await first.verify(await attest(k), sdp(), 'alice', NONCE)).ok, false, 'grace over');
    const re = harness({ now: T0, peek: [{ reached: true, matched: false, owner: '', why: '' }, SOFT], winOwner: 'alice', local: at(8 * DAY) });
    assert.equal((await re.verify(await attest(k), sdp(), 'alice', NONCE)).reason, 'gist-key-mismatch');
    assert.equal((await re.verify(await attest(k), sdp(), 'alice', NONCE)).ok, false, 'no re-armed grace');
  });

  test(`${name}: a box that withdraws its gist keeps working on a pinned browser; a stolen key cannot dodge a republished gist`, async () => {
    const k = await boxKey();
    const id = JSON.stringify({ keyId: k.keyId, gistId: GIST });
    const pinned = { 'ttbox:alice': k.keyId, 'tt_owner:alice': 'alice', 'tt_gistid:alice': id };
    const omit = async (peek) => {
      const h = harness({ peek, winOwner: 'alice', local: pinned });
      const att = await attest(k, { gist: '' });
      return { h, v: await h.verify(att, sdp(), 'alice', NONCE) };
    };
    const gone = await omit(HARD);
    assert.equal(gone.v.ok, true, 'a 404 of the remembered gist falls back to the pin');
    assert.equal(gone.v.gistChecked, false);
    assert.deepEqual(gone.h.calls, [GIST], 'the remembered id was fetched');
    assert.equal(gone.h.ls.getItem('tt_owner:alice'), null, 'the owner anchor goes with the withdrawn gist');
    assert.equal(gone.h.ls.getItem('tt_gistid:alice'), null);
    assert.equal(gone.h.ls.getItem('ttbox:alice'), k.keyId, 'the pin stays');
    const dodge = await omit(KEY_MISMATCH);
    assert.equal(dodge.v.ok, false);
    assert.equal(dodge.v.reason, 'gist-key-mismatch');
    assert.deepEqual(dodge.h.calls, [GIST]);
    assert.equal(dodge.h.ls.getItem('tt_gistid:alice'), id, 'a mismatch must not erase the id the next attempt fetches');
    const again = await dodge.h.verify(await attest(k, { gist: '' }), sdp(), 'alice', NONCE);
    assert.equal(again.reason, 'gist-key-mismatch', 'leaving the gist out a second time still hits the republished gist');
  });

  test(`${name}: seeing the rotated key does not drop the pinned key's gist id`, async () => {
    const stolen = await boxKey();
    const rotated = await boxKey();
    const id = JSON.stringify({ keyId: stolen.keyId, gistId: GIST });
    const h = harness({
      peek: [MATCHED, KEY_MISMATCH],
      winOwner: 'alice',
      local: { 'ttbox:alice': stolen.keyId, 'tt_owner:alice': 'alice', 'tt_gistid:alice': id },
    });
    const prompted = await h.verify(await attest(rotated, { gist: 'ff00' }), sdp(), 'alice', NONCE);
    assert.equal(prompted.reason, 'key-changed');
    assert.equal(h.ls.getItem('tt_gistid:alice'), id, 'a key this browser has not pinned must not replace the stored gist id');
    const dodge = await h.verify(await attest(stolen, { gist: '' }), sdp(), 'alice', NONCE);
    assert.equal(dodge.reason, 'gist-key-mismatch');
    assert.deepEqual(h.calls, ['ff00', GIST]);
  });

  test(`${name}: a failed fetch proceeds only when soft, pinned and anchored; a 404 fails closed`, async () => {
    const k = await boxKey();
    const anchored = { 'ttbox:alice': k.keyId, 'tt_owner:alice': 'alice' };
    assert.equal((await harness({ peek: SOFT, winOwner: 'alice', local: anchored }).verify(await attest(k), sdp(), 'alice', NONCE)).ok, true, 'soft + pinned + anchored');
    assert.equal((await harness({ peek: HARD, winOwner: 'alice', local: anchored }).verify(await attest(k), sdp(), 'alice', NONCE)).ok, false, 'gist deleted');
    assert.equal((await harness({ peek: SOFT, winOwner: 'alice', local: { 'tt_owner:alice': 'alice' } }).verify(await attest(k), sdp(), 'alice', NONCE)).ok, false, 'no pin');
  });

  test(`${name}: the Trust fingerprint is derived from the verified key; a foreign att.fp is refused`, async () => {
    const box = await boxKey(); const relay = await boxKey();
    const noAnchor = { reached: true, matched: false, owner: '', why: '' };
    const swapped = await attest(relay, { patch: { fp: box.fp } });
    for (const [label, o, owner] of [
      ['first connect, no owner', { peek: noAnchor }, ''],
      ['key changed, no owner', { peek: noAnchor, local: { 'ttbox:alice': box.keyId } }, ''],
      ['owner-anchored', { peek: MATCHED, winOwner: 'alice', local: { 'ttbox:alice': box.keyId, 'tt_owner:alice': 'alice' } }, 'alice'],
    ]) {
      const h = harness(o);
      const r = await h.verify(swapped, sdp(), owner, NONCE);
      assert.equal(r.reason, 'fp-mismatch', label);
      assert.equal(r.fp, undefined, label + ': a refusal carries no fingerprint to show');
      assert.equal(h.calls.length, 0, label + ': refused before any gist fetch');
    }
    let r = await harness({ peek: noAnchor }).verify(await attest(box), sdp(), '', NONCE);
    assert.equal(r.reason, 'needs-trust'); assert.equal(r.fp, box.fp);
    assert.match(r.fp, /^SHA256:[A-Za-z0-9_-]{43}$/);
    r = await harness({ peek: noAnchor }).verify(await attest(box, { patch: { fp: undefined } }), sdp(), '', NONCE);
    assert.equal(r.reason, 'needs-trust'); assert.equal(r.fp, box.fp, 'no att.fp: still derived, nothing taken from the box');
    r = await harness({ peek: noAnchor, local: { 'ttbox:alice': relay.keyId } }).verify(await attest(box), sdp(), '', NONCE);
    assert.equal(r.reason, 'key-changed'); assert.equal(r.fp, box.fp);
    r = await harness({ peek: SOFT, winOwner: 'alice' }).verify(await attest(box), sdp(), 'alice', NONCE);
    assert.equal(String(r.reason).indexOf('gist-unreachable'), 0); assert.equal(r.fp, box.fp);
  });
}

test('ctrl-tunnel.js _verifyBox: the Trust fingerprint is derived from the verified key; a foreign fp is refused', async () => {
  const box = await boxKey(); const relay = await boxKey();
  const swapped = await attest(relay, { patch: { fp: box.fp } });
  const first = toolbarHarness({ peek: KEY_MISMATCH });
  const r = await first.verify(swapped, sdp(), '', NONCE);
  assert.equal(r.reason, 'fp-mismatch', 'relay key + the real box fp, first connect');
  assert.equal(r.fp, undefined, 'a refusal hands no fingerprint to a dialog');
  assert.equal(first.ls.getItem('ttbox:' + HANDLE), null, 'nothing pinned');
  const changed = toolbarHarness({ peek: KEY_MISMATCH, local: { ['ttbox:' + HANDLE]: box.keyId } });
  assert.equal((await changed.verify(swapped, sdp(), '', NONCE)).reason, 'fp-mismatch', 'relay key + the real box fp, key change');
  const shown = await toolbarHarness({ peek: KEY_MISMATCH }).verify(await attest(box), sdp(), '', NONCE);
  assert.equal(shown.reason, 'needs-trust'); assert.equal(shown.fp, box.fp);
  const bare = await toolbarHarness({ peek: KEY_MISMATCH }).verify(await attest(box, { patch: { fp: undefined } }), sdp(), '', NONCE);
  assert.equal(bare.reason, 'needs-trust'); assert.equal(bare.fp, box.fp);
});

test('fresh origin + anchor for THIS key + live gist match under the anchor owner → pinned, no prompt', async () => {
  const k = await boxKey();
  const h = verifyHarness({ gistKey: k.pub, gistLogin: 'Alice', carried: { keyId: k.keyId, owner: 'alice' } });
  const r = await h.api.verifyBox(await attest(k), sdp(), '', NONCE);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.pinned, true); assert.equal(r.carried, true); assert.equal(r.gistChecked, true);
  assert.equal(r.keyId, k.keyId); assert.equal(r.owner, 'Alice');
  assert.equal(h.ls.getItem('ttbox:alice'), k.keyId, 'the pin is written for this origin');
  assert.equal(h.ls.getItem('tt_owner:alice'), 'alice');
});

test('a DIFFERENT key than the anchor is never silent — it is shown as key-changed, nothing written', async () => {
  const k = await boxKey(); const other = await boxKey();
  const h = verifyHarness({ gistKey: other.pub, gistLogin: 'Alice', carried: { keyId: k.keyId, owner: 'alice' } });
  const r = await h.api.verifyBox(await attest(other), sdp(), '', NONCE);
  assert.equal(r.ok, false); assert.equal(r.reason, 'key-changed');
  assert.equal(h.ls.getItem('ttbox:alice'), null); assert.equal(h.ls.getItem('tt_owner:alice'), null);
});

test('same key but an owner mismatch, a key-mismatched gist, or no live gist answer → today\'s prompt', async () => {
  const k = await boxKey();
  const carried = { keyId: k.keyId, owner: 'alice' };
  const cases = [
    [{ peek: { reached: true, matched: true, owner: 'Mallory', why: '' } }, 'gist names another owner'],
    [{ peek: { reached: true, matched: false, owner: '', why: '' } }, 'the gist publishes a different key (revoked)'],
    [{ peek: { reached: false, matched: false, owner: '', why: 'rate-limited' } }, 'GitHub unreachable'],
    [{ peek: { reached: false, matched: false, owner: '', why: 'timeout' } }, 'GitHub timed out'],
    [{ peek: { reached: false, matched: false, owner: '', why: 'not-found' } }, 'gist deleted'],
  ];
  for (const [o, why] of cases) {
    const h = verifyHarness({ ...o, carried });
    const r = await h.api.verifyBox(await attest(k), sdp(), '', NONCE);
    assert.equal(r.ok, false, why);
    assert.equal(r.reason, 'needs-trust', why);
    assert.equal(h.ls.getItem('ttbox:alice'), null, why);
    assert.equal(h.ls.getItem('tt_owner:alice'), null, why);
  }
});

test('a pin on THIS origin always wins over the anchor', async () => {
  const k = await boxKey(); const other = await boxKey();
  const h = verifyHarness({ gistKey: k.pub, gistLogin: 'Alice', local: { 'ttbox:alice': other.keyId }, carried: { keyId: k.keyId, owner: 'alice' } });
  const r = await h.api.verifyBox(await attest(k), sdp(), '', NONCE);
  assert.equal(r.ok, false); assert.equal(r.reason, 'key-changed');
  assert.equal(h.ls.getItem('ttbox:alice'), other.keyId, 'the existing pin is untouched');
});

test('an expected owner (share link) keeps its own path; the anchor does not relax it', async () => {
  const k = await boxKey();
  const h = verifyHarness({ peek: { reached: false, matched: false, owner: '', why: 'rate-limited' }, carried: { keyId: k.keyId, owner: 'alice' } });
  const r = await h.api.verifyBox(await attest(k), sdp(), 'alice', NONCE);
  assert.equal(r.ok, false); assert.match(r.reason, /^gist-unreachable:/, 'still fails closed on an unreachable GitHub');
});

test('carriedTrust and ttAnchorShape, the pure parts', async () => {
  const k = await boxKey();
  const { api } = verifyHarness({ peek: MATCHED });
  const A = { keyId: k.keyId, owner: 'alice' };
  assert.equal(api.carriedTrust(A, k.keyId, true, 'Alice'), 'accept');
  assert.equal(api.carriedTrust(A, k.keyId, false, 'Alice'), '');
  assert.equal(api.carriedTrust(A, k.keyId, 'true', 'Alice'), '', 'only a real true');
  assert.equal(api.carriedTrust(A, k.keyId, true, 'mallory'), '');
  assert.equal(api.carriedTrust(A, k.keyId, true, ''), '');
  assert.equal(api.carriedTrust(A, '{"kty":"EC"}', true, 'Alice'), 'key-changed');
  assert.equal(api.carriedTrust(null, k.keyId, true, 'Alice'), '');
  assert.deepEqual(api.ttAnchorShape({ type: 'tt-anchor', keyId: k.keyId, owner: 'alice' }), A);
  for (const bad of [
    { type: 'tt-anchor', keyId: k.keyId, owner: 'Alice' },
    { type: 'tt-anchor', keyId: k.keyId, owner: 'a--b' },
    { type: 'tt-anchor', keyId: k.keyId, owner: 'alice', x: 1 },
    { type: 'tt-anchor', keyId: k.keyId },
    { type: 'tt-anchor', keyId: JSON.stringify({ ...k.pub, d: 'x' }), owner: 'alice' },
    { type: 'tt-anchor', keyId: JSON.stringify({ crv: 'P-256', kty: 'EC', x: k.pub.x, y: k.pub.y }), owner: 'alice' },
    { type: 'tt-anchor', keyId: { kty: 'EC' }, owner: 'alice' },
    null, 'x',
  ]) assert.equal(api.ttAnchorShape(bad), null, JSON.stringify(bad));
});

test('the connect path reports only live-confirmed keys, and a carried pin shows the owner notice', () => {
  const hook = slice("if (!v.ok) throw new Error('identity: ' + v.reason);", 'await pc.setRemoteDescription', 'post-verify hook');
  assert.match(hook, /if \(v\.carried && v\.pinned\) \{\n\s+try \{ sessionStorage\.setItem\('tt_share_notice:' \+ \(ttHandle\(\) \|\| '\?'\), String\(v\.owner \|\| ''\)\.toLowerCase\(\)\); \} catch \(e\) \{\}/);
  assert.match(hook, /if \(v\.gistChecked === true && v\.keyId && v\.owner\) ttTellKernelTrusted\(v\.keyId, v\.owner\);/);
  const tell = fn('function ttTellKernelTrusted(keyId, owner) {');
  assert.match(tell, /window\.parent\.postMessage\(\{ type: 'tt-trusted', keyId: a\.keyId, owner: a\.owner \}, 'https:\/\/sh\.' \+ base\)/, 'only to the kernel origin, exact shape');
});

const ttkBody = (k) => k.fp.slice('SHA256:'.length);

test('no pin and a matching #ttk= pins with no Trust prompt', async () => {
  const k = await boxKey();
  const h = verifyHarness({ peek: { reached: false, matched: false, owner: '', why: 'unreachable' }, ttk: ttkBody(k) });
  const r = await h.api.verifyBox(await attest(k), sdp(), '', NONCE);
  assert.equal(r.ok, true);
  assert.equal(r.pinned, true);
  assert.equal(r.ttkPinned, true);
  assert.equal(h.ls.getItem('ttbox:alice'), k.keyId);
});

test('no pin and a different #ttk= refuses with no Trust button and writes nothing', async () => {
  const k = await boxKey(); const other = await boxKey();
  const h = verifyHarness({ peek: MATCHED, ttk: ttkBody(other) });
  const r = await h.api.verifyBox(await attest(k), sdp(), '', NONCE);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'ttk-refused');
  assert.equal(h.ls.getItem('ttbox:alice'), null);
  assert.equal(h.ls.getItem('tt_owner:alice'), null);
});

test('an owner anchor still requires the gist, and a matching #ttk= does not skip it', async () => {
  const k = await boxKey();
  const bad = verifyHarness({ peek: { reached: true, matched: false, owner: '', why: '' }, ttk: ttkBody(k) });
  const refused = await bad.api.verifyBox(await attest(k), sdp(), 'alice', NONCE);
  assert.equal(refused.reason, 'gist-key-mismatch');
  assert.equal(bad.ls.getItem('ttbox:alice'), null);
  const down = verifyHarness({ peek: { reached: false, matched: false, owner: '', why: 'timeout' }, ttk: ttkBody(k) });
  const stalled = await down.api.verifyBox(await attest(k), sdp(), 'alice', NONCE);
  assert.match(stalled.reason, /^gist-unreachable:/);
  assert.equal(down.ls.getItem('ttbox:alice'), null);
  const ok = verifyHarness({ peek: MATCHED, ttk: ttkBody(k) });
  const r = await ok.api.verifyBox(await attest(k), sdp(), 'alice', NONCE);
  assert.equal(r.ok, true);
  assert.equal(r.ttkPinned, true);
  assert.equal(ok.ls.getItem('ttbox:alice'), k.keyId);
  assert.equal(ok.ls.getItem('tt_owner:alice'), 'alice');
});

test('a matching #ttk= does not replace a pin, and a different presented key stays key-changed', async () => {
  const k = await boxKey(); const other = await boxKey();
  const held = verifyHarness({ peek: MATCHED, local: { 'ttbox:alice': k.keyId }, ttk: ttkBody(other) });
  const same = await held.api.verifyBox(await attest(k), sdp(), '', NONCE);
  assert.equal(same.ok, true, 'the pin matches the key that answered; #ttk= does not un-pin it here');
  assert.equal(same.ttkPinned, undefined);
  assert.equal(held.ls.getItem('ttbox:alice'), k.keyId);
  const changed = verifyHarness({ peek: MATCHED, local: { 'ttbox:alice': other.keyId }, ttk: ttkBody(k) });
  const r = await changed.api.verifyBox(await attest(k), sdp(), '', NONCE);
  assert.equal(r.reason, 'key-changed');
  assert.equal(changed.ls.getItem('ttbox:alice'), other.keyId, 'the pairing link does not overwrite the pin');
  const owned = verifyHarness({ peek: MATCHED, winOwner: 'alice', local: { 'ttbox:alice': other.keyId, 'tt_owner:alice': 'alice' }, ttk: ttkBody(k) });
  const r2 = await owned.api.verifyBox(await attest(k), sdp(), 'alice', NONCE);
  assert.equal(r2.reason, 'key-changed');
  assert.equal(owned.ls.getItem('ttbox:alice'), other.keyId);
});

test('#ttk= does not bypass a kernel anchor that says the key changed, and a miss beats a carry accept', async () => {
  const k = await boxKey(); const other = await boxKey();
  const prompt = verifyHarness({
    peek: MATCHED, ttk: ttkBody(k),
    carried: { keyId: other.keyId, owner: 'alice' },
  });
  const r = await prompt.api.verifyBox(await attest(k), sdp(), '', NONCE);
  assert.equal(r.reason, 'key-changed');
  assert.equal(prompt.ls.getItem('ttbox:alice'), null, 'not silently pinned');
  const miss = verifyHarness({
    gistKey: k.pub, gistLogin: 'Alice', ttk: ttkBody(other),
    carried: { keyId: k.keyId, owner: 'alice' },
  });
  const r2 = await miss.api.verifyBox(await attest(k), sdp(), '', NONCE);
  assert.equal(r2.reason, 'ttk-refused');
  assert.equal(miss.ls.getItem('ttbox:alice'), null);
});

test('an owner login does not let a matching #ttk= skip a kernel key-changed', async () => {
  const k = await boxKey(); const other = await boxKey();
  const prompt = verifyHarness({
    peek: MATCHED, ttk: ttkBody(k),
    carried: { keyId: other.keyId, owner: 'alice' },
  });
  const r = await prompt.api.verifyBox(await attest(k), sdp(), 'alice', NONCE);
  assert.equal(r.reason, 'key-changed');
  assert.equal(r.ok, false);
  assert.equal(prompt.ls.getItem('ttbox:alice'), null, 'the link does not pin over the kernel anchor');
  assert.equal(prompt.ls.getItem('tt_owner:alice'), null);
  const agreed = verifyHarness({
    peek: MATCHED, ttk: ttkBody(k),
    carried: { keyId: k.keyId, owner: 'alice' },
  });
  const ok = await agreed.api.verifyBox(await attest(k), sdp(), 'alice', NONCE);
  assert.equal(ok.ok, true);
  assert.equal(ok.ttkPinned, true);
  assert.equal(agreed.ls.getItem('ttbox:alice'), k.keyId);
});

test('an upgraded browser with an owner anchor and no stored gist id does not accept an omitted gist', async () => {
  const k = await boxKey();
  const other = await boxKey();
  const urls = [];
  const listFetch = async (url) => {
    const u = String(url);
    urls.push(u);
    if (u.includes('/users/')) {
      return resp(200, [{
        id: GIST, description: '', public: true,
        files: { 'data.json': { filename: 'data.json' } },
      }]);
    }
    return resp(200, {
      owner: { login: 'alice' },
      files: { 'data.json': { content: JSON.stringify({ k: other.pub, fp: 'SHA256:other' }) } },
    });
  };
  for (const harness of [bootVerifier, toolbarHarness]) {
    urls.length = 0;
    const h = harness({
      listFetch,
      peek: MATCHED,
      winOwner: 'alice',
      local: { 'ttbox:alice': k.keyId, 'tt_owner:alice': 'alice' },
    });
    const v = await h.verify(await attest(k, { gist: '' }), sdp(), 'alice', NONCE);
    assert.ok(urls.some((u) => u === 'https://api.github.com/users/alice/gists?per_page=100&page=1'), 'the owner gist list was fetched');
    assert.equal(v.ok, false);
    assert.equal(v.reason, 'gist-key-mismatch');
    assert.equal(h.calls.length, 0, 'the listed key is the refusal');
    assert.equal(h.ls.getItem('tt_owner:alice'), 'alice');
    assert.equal(h.ls.getItem('ttbox:alice'), k.keyId);
    assert.equal(h.ls.getItem('tt_gistid:alice'), null);
  }
});

test('claim: a remembered gist id that 404s is checked against the owner\'s gists, and another published key refuses', async () => {
  const k = await boxKey();
  const other = await boxKey();
  const NEW_ID = 'beef02';
  const urls = [];
  const listFetch = async (url) => {
    const u = String(url);
    urls.push(u);
    if (u.includes('/users/')) {
      return resp(200, [{ id: NEW_ID, description: '', public: true, files: { 'data.json': { filename: 'data.json' } } }]);
    }
    return resp(200, {
      owner: { login: 'alice' },
      files: { 'data.json': { content: JSON.stringify({ k: other.pub, fp: 'SHA256:other' }) } },
    });
  };
  for (const harness of [bootVerifier, toolbarHarness]) {
    urls.length = 0;
    const stored = JSON.stringify({ keyId: k.keyId, gistId: GIST });
    const h = harness({
      listFetch,
      peek: { reached: false, matched: false, owner: '', why: 'not-found' },
      winOwner: 'alice',
      local: { 'ttbox:alice': k.keyId, 'tt_owner:alice': 'alice', 'tt_gistid:alice': stored },
    });
    const v = await h.verify(await attest(k, { gist: '' }), sdp(), 'alice', NONCE);
    assert.deepEqual(h.calls, [GIST], 'the remembered id was fetched first');
    assert.ok(urls.some((u) => u === 'https://api.github.com/users/alice/gists?per_page=100&page=1'), 'the owner gist list was fetched');
    assert.equal(v.ok, false);
    assert.equal(v.reason, 'gist-key-mismatch');
    assert.equal(h.ls.getItem('tt_owner:alice'), 'alice', 'the anchor is not dropped');
    assert.equal(h.ls.getItem('ttbox:alice'), k.keyId);
  }
});

test('ctrl-tunnel.js: the offer nonce is crypto.randomUUID(), with no Math.random fallback', () => {
  const ct = readFileSync(fileURLToPath(new URL('./ctrl-tunnel.js', import.meta.url)), 'utf8');
  const line = ct.split('\n').find((l) => /const _nonce = /.test(l));
  assert.ok(line, 'the offer nonce is still built in ctrl-tunnel.js');
  assert.match(line, /const _nonce = crypto\.randomUUID\(\);/);
  assert.doesNotMatch(line, /Math\.random|Date\.now/);
});

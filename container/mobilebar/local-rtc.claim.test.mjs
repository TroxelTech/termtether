import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../scratch-home.mjs';

const dir = mkdtempSync(join(tmpdir(), 'tt-local-rtc-'));
process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
Object.assign(process.env, { HOME: dir, TT_CONFIG_DIR: dir, TT_IDENTITY_FILE: join(dir, 'box-identity.json'), TT_VOICE: 'off' });
for (const k of ['TT_RTC_MAX_PEERS', 'TT_RTC_MAX_PENDING', 'TT_RTC_BIND', 'TT_TURN_SECRET', 'TT_TURN_URL', 'TT_CF_TURN_KEY_ID', 'TT_CF_TURN_TOKEN', 'TT_SITE_ENV', 'STUN_URL']) delete process.env[k];

const FAKES = {
  'node-datachannel': `
    const F = globalThis.__localRtcFake;
    class PeerConnection {
      constructor(name, cfg) { this.cfg = cfg; this.closed = false; this.cb = {}; F.pcs.push(this); }
      onLocalDescription(f) { this.cb.ld = f; } onLocalCandidate(f) { this.cb.lc = f; }
      onGatheringStateChange(f) { this.cb.g = f; } onStateChange(f) { this.cb.st = f; } onDataChannel(f) { this.cb.dc = f; }
      setRemoteDescription() { this.cb.ld('v=0 fake-answer', 'answer'); this.cb.g('complete'); }
      addRemoteCandidate() {}
      close() { this.closed = true; }
    }
    export default { PeerConnection };`,
  ws: 'export default class WebSocket { constructor() { globalThis.__localRtcFake.ws++; } on() {} send() {} close() {} }',
};
globalThis.__localRtcFake = { pcs: [], ws: 0 };
register('data:text/javascript,' + encodeURIComponent(`const F = ${JSON.stringify(FAKES)};
export async function resolve(s, c, next) {
  if (Object.hasOwn(F, s)) return { url: 'data:text/javascript,' + encodeURIComponent(F[s]), shortCircuit: true };
  return next(s, c);
}`));
const rtc = await import('./rtc.mjs');
const { createLocalOffer, createLocalPeers, offerRefusal, LOCAL_REVOKED, TOKEN_WATCH_MS } = await import('./local-rtc.mjs');
const { ensureToken, rotateToken, deleteSecrets, readToken, ctrlTicket, LOCAL_OWNER_SUB, writeLocalState, newLocalName, mintCode, revokeSessions } = await import('./local-mode.mjs');
const { startLocalModeFromConfig } = await import('./local-server.mjs');
const { createLiveSessions } = await import('./live-revoke.mjs');

const fake = globalThis.__localRtcFake;
class FakeDc {
  constructor(label) { this.label = label; this.sent = []; this.open = true; this.closed = false; }
  getLabel() { return this.label; } isOpen() { return this.open; } bufferedAmount() { return 0; }
  sendMessage(m) { this.sent.push(m); } sendMessageBinary() {}
  onMessage(f) { this.msg = f; } onClosed(f) { this.onclose = f; }
  close() { if (this.closed) return; this.closed = true; this.open = false; if (this.onclose) this.onclose(); }
}
const FP = (b = 'AB') => 'sha-256 ' + Array(32).fill(b).join(':');
const SDP = (b = 'AB') => `v=0\r\na=fingerprint:${FP(b)}\r\n`;
const lastPc = () => fake.pcs[fake.pcs.length - 1];
const openCtrl = (pc) => { const dc = new FakeDc('ctrl'); pc.cb.dc(dc); return dc; };
const openTerm = (pc) => { const dc = new FakeDc('term&cid=c2265&inst=i2265&ws=main'); pc.cb.dc(dc); return dc; };
const sendAuth = (dc, token) => dc.msg(JSON.stringify({ type: 'auth', token }));
const frames = (dc) => dc.sent.map((m) => JSON.parse(m));

let cfg, peers, offer;
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  cfg = mkdtempSync(join(dir, 'cfg-'));
  gate = { ok: true };
  ensureToken(cfg);
  peers = createLocalPeers({ token: () => readToken(cfg) });
  offer = createLocalOffer({ rtc, token: () => readToken(cfg), peers });
  fake.ws = 0;
});
afterEach(() => {
  for (const pc of fake.pcs) if (!pc.closed) pc.cb.st('closed');
  fake.pcs.length = 0;
  mock.timers.reset();
});

let gate;
const admittedNow = () => ({ admitted: readToken(cfg), valid: () => gate.ok });
async function connect(b = 'AB') {
  const ans = await offer({ sdp: SDP(b), candidates: [], nonce: 'n', ...admittedNow() });
  const pc = lastPc();
  return { ans, pc, ctrl: openCtrl(pc) };
}

test('claim 1: a local peer gathers with no ICE servers, and the answer carries its ticket', async () => {
  const { ans, pc } = await connect();
  assert.deepEqual(pc.cfg, { iceServers: [] }, 'no STUN, no TURN');
  assert.equal(ans.sdp, 'v=0 fake-answer');
  assert.match(ans.auth, /^[0-9a-f]{64}$/);
  assert.notEqual(ans.auth, readToken(cfg), 'the page is never handed the token');
  await rtc.handleOffer(SDP('CD'), [], { authorize: () => null });
  assert.ok(lastPc().cfg.iceServers.some((u) => /^stun:/.test(u)));
});

test('claim 2 + 3: the ticket from its own answer opens the ctrl channel as local:owner and releases the held terminal', async () => {
  const { ans, pc, ctrl } = await connect();
  const term = openTerm(pc);
  assert.equal(fake.ws, 0, 'the terminal is held before auth: no ttyd connection yet');
  sendAuth(ctrl, ans.auth);
  assert.deepEqual(frames(ctrl), [{ type: 'auth', ok: true }]);
  assert.equal(fake.ws, 1, 'the held terminal is bridged to ttyd once the peer authenticates');
  assert.equal(pc.closed, false);
  assert.equal(term.closed, false);
  assert.equal(peers.size(), 1, 'and it is tracked for a later rotate/off');
});

test('claim 2: every other first message is refused and the peer closed', async () => {
  const token = readToken(cfg);
  const other = await connect('CD');
  const cases = {
    'the local token itself': token,
    'a ticket for another offer': other.ans.auth,
    'a made-up ticket': 'f'.repeat(64),
    'a ticket under this token for another fingerprint': ctrlTicket(token, FP('EF'), '0'.repeat(64)),
    'an empty string': '',
    'the subject': LOCAL_OWNER_SUB,
  };
  for (const [what, tok] of Object.entries(cases)) {
    const { pc, ctrl } = await connect();
    openTerm(pc);
    sendAuth(ctrl, tok);
    assert.deepEqual(frames(ctrl), [{ type: 'auth', ok: false, why: 'token' }], what);
    assert.equal(pc.closed, true, what);
    assert.equal(ctrl.closed, true, what);
    assert.equal(fake.ws, 0, `${what}: the terminal never reached ttyd`);
  }
  for (const raw of ['not json', JSON.stringify({ type: 'auth' }), JSON.stringify({ type: 'auth', token: 5 }), JSON.stringify({ id: 1, method: 'GET', path: '/__termtether/tmux/list' })]) {
    const { pc, ctrl } = await connect();
    ctrl.msg(raw);
    assert.equal(pc.closed, true, raw);
    assert.equal(frames(ctrl).some((f) => f.ok === true || f.status), false, `${raw}: no auth and no reply to a request before auth`);
  }
  assert.equal(peers.size(), 0, 'none of them was ever live');
});

test('claim 2: a ticket opens its peer once', async () => {
  const a = await connect();
  sendAuth(a.ctrl, a.ans.auth);
  assert.deepEqual(frames(a.ctrl), [{ type: 'auth', ok: true }]);
  const b = await connect();
  assert.notEqual(b.ans.auth, a.ans.auth);
  sendAuth(b.ctrl, a.ans.auth);
  assert.deepEqual(frames(b.ctrl), [{ type: 'auth', ok: false, why: 'token' }]);
  assert.equal(b.pc.closed, true);
  assert.equal(a.pc.closed, false);
});

test('claim 2: a peer that never authenticates is closed by the ctrl auth deadline', async () => {
  const { pc } = await connect();
  mock.timers.tick(10000);
  assert.equal(pc.closed, true);
});

test('claim 2: a ticket minted before `local rotate` or `local off` opens nothing', async () => {
  const a = await connect();
  rotateToken(cfg);
  sendAuth(a.ctrl, a.ans.auth);
  assert.deepEqual(frames(a.ctrl), [{ type: 'auth', ok: false, why: 'token' }], 'rotated between the offer and the auth');
  assert.equal(a.pc.closed, true);
  const b = await connect();
  deleteSecrets(cfg);
  sendAuth(b.ctrl, b.ans.auth);
  assert.deepEqual(frames(b.ctrl), [{ type: 'auth', ok: false, why: 'token' }], 'token deleted between the offer and the auth');
  assert.equal(b.pc.closed, true);
});

test('claim 4: no token, no SDP, or no single DTLS fingerprint: refused before any peer exists', async () => {
  const before = fake.pcs.length;
  const two = `v=0\r\na=fingerprint:${FP('AB')}\r\na=fingerprint:${FP('CD')}\r\n`;
  for (const sdp of ['v=0 no fingerprint', two, 'a=fingerprint:sha-1 AB:CD\r\n', '', undefined, 5, {}]) {
    await assert.rejects(offer({ sdp, candidates: [], ...admittedNow() }), (e) => e.status === 400 && e.code === 'bad-offer', String(sdp));
  }
  const held = admittedNow();
  deleteSecrets(cfg);
  await assert.rejects(offer({ sdp: SDP(), candidates: [], ...held }), (e) => e.status === 403 && e.code === 'session');
  assert.equal(fake.pcs.length, before, 'no PeerConnection was created for any of them');
  assert.deepEqual({ ...offerRefusal(400, 'bad-offer') }, { status: 400, code: 'bad-offer' });
  assert.throws(() => createLocalOffer({ rtc: null, token: () => 'x', peers }), /no rtc/);
});

test('claim 5: `local rotate` closes every live local peer, after telling it why on its ctrl channel', async () => {
  const a = await connect();
  sendAuth(a.ctrl, a.ans.auth);
  const b = await connect('CD');
  sendAuth(b.ctrl, b.ans.auth);
  assert.equal(peers.size(), 2);
  mock.timers.tick(TOKEN_WATCH_MS);
  assert.equal(a.pc.closed, false, 'the token has not changed: nothing is closed');
  assert.equal(peers.size(), 2);
  rotateToken(cfg);
  mock.timers.tick(TOKEN_WATCH_MS);
  for (const p of [a, b]) {
    assert.deepEqual(frames(p.ctrl).at(-1), { type: 'revoked', reason: LOCAL_REVOKED });
    assert.equal(p.pc.closed, false, 'the frame gets a moment to flush');
  }
  mock.timers.tick(300);
  assert.equal(a.pc.closed, true);
  assert.equal(b.pc.closed, true);
  assert.equal(peers.size(), 0);
  const c = await connect('EF');
  sendAuth(c.ctrl, c.ans.auth);
  mock.timers.tick(TOKEN_WATCH_MS * 3);
  assert.equal(c.pc.closed, false);
});

test('claim 5: `local off` (the token is gone) closes them too, and an unreadable token fails closed', async () => {
  const a = await connect();
  sendAuth(a.ctrl, a.ans.auth);
  deleteSecrets(cfg);
  mock.timers.tick(TOKEN_WATCH_MS);
  assert.deepEqual(frames(a.ctrl).at(-1), { type: 'revoked', reason: LOCAL_REVOKED });
  mock.timers.tick(300);
  assert.equal(a.pc.closed, true);

  const closed = [];
  let read = () => 't1';
  const reg = createLocalPeers({ token: () => read(), setTimer: () => ({ unref() {} }), clearTimer: () => {} });
  reg.forToken('t1').track({ close: (why) => closed.push(why) });
  assert.equal(reg.sweep(), 0);
  read = () => { throw new Error('EACCES'); };
  assert.equal(reg.sweep(), 1);
  assert.deepEqual(closed, [LOCAL_REVOKED]);
  assert.equal(reg.size(), 0);
});

test('claim 5: the token watch runs only while a local peer is live, and a peer that ends on its own leaves the registry', async () => {
  let timers = 0;
  const reg = createLocalPeers({ token: () => 't', setTimer: () => { timers++; return { unref() {} }; }, clearTimer: () => { timers--; } });
  assert.equal(timers, 0, 'nothing live: no timer');
  const un1 = reg.forToken('t').track({ close() {} });
  const un2 = reg.forToken('t').track({ close() {} });
  assert.equal(timers, 1, 'one timer for any number of peers');
  un1(); assert.equal(timers, 1);
  un2(); assert.equal(timers, 0, 'the last peer leaving stops it');
  assert.equal(reg.size(), 0);

  const a = await connect();
  sendAuth(a.ctrl, a.ans.auth);
  assert.equal(peers.size(), 1);
  a.pc.cb.st('closed');
  assert.equal(peers.size(), 0);
});

test('claim 6: a local peer is tracked by the local registry only, never the paid live-connection registry', async () => {
  const paid = createLiveSessions();
  const seen = [];
  const spy = { handleOffer: (sdp, c, opts) => { seen.push(opts); return rtc.handleOffer(sdp, c, opts); } };
  const viaSpy = createLocalOffer({ rtc: spy, token: () => readToken(cfg), peers });
  const ans = await viaSpy({ sdp: SDP(), candidates: [], nonce: 'n', ...admittedNow() });
  const ctrl = openCtrl(lastPc());
  sendAuth(ctrl, ans.auth);
  assert.equal(paid.size(), 0);
  assert.equal(peers.size(), 1);
  assert.deepEqual(Object.keys(seen[0]).sort(), ['authorize', 'iceServers', 'live', 'nonce']);
  assert.equal(seen[0].session, undefined, 'no hosted session rides a local peer');
  assert.equal(typeof seen[0].live.track, 'function');
  const { evalSub } = await import('./authz.mjs');
  assert.notEqual(evalSub({ subs: new Set(['github:owner']), owners: new Set(['github:owner']), active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set() }, LOCAL_OWNER_SUB, 1), 'ok');
  const src = readFileSync(fileURLToPath(new URL('./local-rtc.mjs', import.meta.url)), 'utf8');
  assert.doesNotMatch(src, /from '\.\/rtc\.mjs'|node-datachannel'/, 'it never loads rtc.mjs itself: the proxy passes it in only when RTC is on');
});


test('claim 7: an offer names the token it was admitted under; none, a stale one, or no way to re-check gets no peer', async () => {
  const before = fake.pcs.length;
  const token = readToken(cfg);
  const refused = (e) => e.status === 403 && e.code === 'session';
  await assert.rejects(offer({ sdp: SDP() }), refused, 'no admitted token: this module never picks one itself');
  await assert.rejects(offer({ sdp: SDP(), admitted: token }), refused, 'no valid()');
  await assert.rejects(offer({ sdp: SDP(), admitted: '', valid: () => true }), refused);
  await assert.rejects(offer({ sdp: SDP(), admitted: 'f'.repeat(64), valid: () => true }), refused, 'not the current token');
  await assert.rejects(offer({ sdp: SDP(), admitted: token, valid: () => false }), refused, 'the credential no longer passes the gate');
  await assert.rejects(offer({ sdp: SDP(), admitted: token, valid: () => 'yes' }), refused, 'only a literal true passes');
  await assert.rejects(offer({ sdp: SDP(), admitted: token, valid: () => { throw new Error('EIO'); } }), refused, 'a check that throws fails closed');
  rotateToken(cfg);
  await assert.rejects(offer({ sdp: SDP(), admitted: token, valid: () => true }), refused, 'admitted under the token from before a rotate');
  assert.equal(fake.pcs.length, before, 'no PeerConnection for any of them');
});

test('claim 7: a credential that stops being good while the box gathers gets no ticket', async () => {
  for (const [what, end] of [['rotate', () => rotateToken(cfg)], ['off', () => deleteSecrets(cfg)], ['the session ended', () => { gate.ok = false; }]]) {
    gate.ok = true;
    ensureToken(cfg);
    const slow = { handleOffer: async (sdp, c, opts) => { const ans = await rtc.handleOffer(sdp, c, opts); end(); return ans; } };
    const viaSlow = createLocalOffer({ rtc: slow, token: () => readToken(cfg), peers });
    await assert.rejects(viaSlow({ sdp: SDP(), candidates: [], ...admittedNow() }), (e) => e.status === 403 && e.code === 'session', what);
    const pc = lastPc();
    const ctrl = openCtrl(pc);
    sendAuth(ctrl, 'f'.repeat(64));
    assert.equal(pc.closed, true, what);
  }
  assert.equal(peers.size(), 0);
});

test('claim 7: a ticket is refused when the session behind it ended between the offer and the auth', async () => {
  const a = await connect();
  gate.ok = false;
  sendAuth(a.ctrl, a.ans.auth);
  assert.deepEqual(frames(a.ctrl), [{ type: 'auth', ok: false, why: 'token' }]);
  assert.equal(a.pc.closed, true);
  assert.equal(peers.size(), 0);
});

test('claim 7: a session `local rotate` revoked cannot open a terminal through a request it held open', async () => {
  mock.timers.reset();
  const port = await new Promise((r) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const name = newLocalName();
  writeLocalState(cfg, { enabled: true, port, name });
  const authority = `${name}:${port}`;
  const l = await startLocalModeFromConfig({ configDir: cfg, cliName: 'termtether', offer, log: () => {} });
  assert.ok(l, 'the listener bound');
  const send = (method, path, headers = {}, body = null, stall = null) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path, agent: false, headers: { host: authority, ...(body ? { 'content-length': Buffer.byteLength(body) } : {}), ...headers } }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject);
    if (!stall) { r.end(body); return; }
    r.write(body.slice(0, 1));
    setTimeout(() => { stall(); setTimeout(() => r.end(body.slice(1)), 50); }, 150);
  });
  try {
    const red = await send('POST', '/__local/redeem', {}, JSON.stringify({ code: mintCode(cfg) }));
    assert.equal(red.status, 200);
    const cookie = String(red.headers['set-cookie']).split(';')[0];
    const payload = JSON.stringify({ sdp: SDP(), candidates: [], nonce: 'n' });
    const pcs0 = fake.pcs.length;
    const ok = await send('POST', '/__local/rtc/offer', { cookie }, payload, () => {});
    assert.equal(ok.status, 200, ok.body);
    assert.equal(fake.pcs.length, pcs0 + 1);
    const live = openCtrl(lastPc());
    sendAuth(live, JSON.parse(ok.body).auth);
    assert.deepEqual(frames(live), [{ type: 'auth', ok: true }]);

    const pcs1 = fake.pcs.length;
    const stalled = await send('POST', '/__local/rtc/offer', { cookie }, payload, () => rotateToken(cfg));
    assert.equal(stalled.status, 403, `the stalled offer is refused: ${stalled.body}`);
    assert.equal(JSON.parse(stalled.body).auth, undefined, 'no ticket');
    assert.equal(fake.pcs.length, pcs1, 'and no peer was built for it');
    assert.equal((await send('GET', '/__local/check', { cookie })).status, 403, 'a fresh request with that cookie is refused too');
    assert.equal(peers.sweep(), 1, 'and the terminal opened before the rotate is closed by it');
    assert.equal(peers.size(), 0);
    assert.deepEqual(frames(live).at(-1), { type: 'revoked', reason: LOCAL_REVOKED });

    const red2 = await send('POST', '/__local/redeem', {}, JSON.stringify({ code: mintCode(cfg) }));
    const cookie2 = String(red2.headers['set-cookie']).split(';')[0];
    const stalled2 = await send('POST', '/__local/rtc/offer', { cookie: cookie2 }, payload, () => revokeSessions(cfg));
    assert.equal(stalled2.status, 403);
    assert.equal(fake.pcs.length, pcs1);
  } finally { await new Promise((r) => l.close(r)); }
});

test('claim 8: closeAll ends every local peer, under any token, with the revoked frame first', async () => {
  const a = await connect();
  sendAuth(a.ctrl, a.ans.auth);
  rotateToken(cfg);
  const b = await connect('CD');
  sendAuth(b.ctrl, b.ans.auth);
  assert.equal(peers.size(), 2);
  assert.equal(peers.closeAll(), 2);
  assert.equal(peers.size(), 0);
  for (const p of [a, b]) assert.deepEqual(frames(p.ctrl).at(-1), { type: 'revoked', reason: LOCAL_REVOKED });
  mock.timers.tick(300);
  assert.equal(a.pc.closed && b.pc.closed, true);
  assert.equal(peers.closeAll(), 0, 'nothing left: no throw');
});

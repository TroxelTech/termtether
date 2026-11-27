import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createShareRoutes } from './share-routes.mjs';
import { createShareSync, shareFile, addShare } from './share-store.mjs';
import { readJsonBody } from './http-util.mjs';
import { createLiveSessions } from './live-revoke.mjs';
import { evalSub } from './authz.mjs';
import { createEventBus } from './event-bus.mjs';

const quiet = { log() {}, error() {} };

function call(route, method, body) {
  const req = Readable.from(body === undefined ? [] : [JSON.stringify(body)]);
  req.method = method; req.headers = {};
  req.setEncoding = () => {};
  return new Promise((resolve) => {
    const res = { status: 0, headers: {}, writeHead(s, h) { this.status = s; this.headers = h || {}; }, end(b) { resolve({ status: this.status, headers: this.headers, body: b ? JSON.parse(b) : null }); } };
    route(req, res);
  });
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'tt-share-rt-'));
  const file = shareFile(dir);
  const OWNER = 'email:owner@example.io';
  const live = createLiveSessions({ evaluate: evalSub });
  const snapshot = () => ({ subs: new Set([OWNER, ...sync.subs()]), active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set() });
  const sync = createShareSync({ file, log: quiet, onChange: () => live.recheck(snapshot()) });
  const extra = new Set();
  const route = createShareRoutes({ file, sync, owners: () => new Set([OWNER]), allowedNow: () => new Set([...snapshot().subs, ...extra]), readJsonBody, log: quiet, now: () => new Date('2026-10-16T00:00:00Z') });
  return { dir, file, OWNER, live, snapshot, sync, route, extra };
}

test('GET lists the shares with both warnings', async () => {
  const s = setup();
  addShare(s.file, 'github:alice');
  const r = await call(s.route, 'GET');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.shares.map((e) => [e.sub, e.kind]), [['github:alice', 'github']]);
  assert.match(r.body.notes.access, /FULL access/);
  assert.match(r.body.notes.email, /PRIMARY verified GitHub email/);
  rmSync(s.dir, { recursive: true });
});

test('POST add / rm validate, refuse the owner, and answer with the new list', async () => {
  const s = setup();
  let r = await call(s.route, 'POST', { op: 'add', target: 'Carol@Example.io' });
  assert.equal(r.status, 200);
  assert.equal(r.body.sub, 'email:carol@example.io');
  assert.equal(r.body.added, true);
  assert.match(r.body.warn, /PRIMARY/, 'an email share carries the primary-email warning');
  r = await call(s.route, 'POST', { op: 'add', target: 'not an identity' });
  assert.equal(r.status, 400);
  assert.equal(r.body.ok, false);
  r = await call(s.route, 'POST', { op: 'add', target: s.OWNER });
  assert.equal(r.status, 400);
  r = await call(s.route, 'POST', { op: 'grant', target: 'github:x' });
  assert.equal(r.status, 400, 'unknown op');
  r = await call(s.route, 'POST', null);
  assert.equal(r.status, 400, 'no body');
  r = await call(s.route, 'POST', { op: 'rm', target: 'email:carol@example.io' });
  assert.deepEqual([r.status, r.body.removed, r.body.shares.length], [200, true, 0]);
  r = await call(s.route, 'DELETE');
  assert.equal(r.status, 405);
  rmSync(s.dir, { recursive: true });
});

test('kick: a guest gains access on add and loses its OPEN session on rm, before the route answers — no restart', async () => {
  const s = setup();
  const GUEST = 'github:alice';
  assert.equal(evalSub(s.snapshot(), GUEST, 1), 'not-allowed', 'not shared yet');
  await call(s.route, 'POST', { op: 'add', target: 'alice' });
  assert.equal(evalSub(s.snapshot(), GUEST, 1), 'ok', 'live without a restart');
  const closed = [];
  s.live.track({ kind: 'rtc', sub: GUEST, iat: 1, close: (why) => closed.push(['guest', why]) });
  s.live.track({ kind: 'rtc', sub: s.OWNER, iat: 1, close: (why) => closed.push(['owner', why]) });
  await call(s.route, 'POST', { op: 'rm', target: GUEST });
  assert.deepEqual(closed, [['guest', 'not-allowed']], 'only the removed guest is cut, before the route answers');
  assert.equal(s.live.size(), 1);
  rmSync(s.dir, { recursive: true });
});

test('review L1: a removal that leaves the person allowed by TT_ALLOWED_SUBS says so instead of claiming a kick', async () => {
  const s = setup();
  await call(s.route, 'POST', { op: 'add', target: 'github:dave' });
  s.extra.add('github:dave');
  let r = await call(s.route, 'POST', { op: 'rm', target: 'github:dave' });
  assert.deepEqual([r.body.removed, r.body.stillAllowed], [true, true]);
  assert.match(r.body.warn, /STILL allowed by TT_ALLOWED_SUBS/);
  await call(s.route, 'POST', { op: 'add', target: 'github:erin' });
  r = await call(s.route, 'POST', { op: 'rm', target: 'github:erin' });
  assert.equal(r.body.stillAllowed, false);
  assert.match(r.body.warn, /cannot undo/, 'a real kick carries the "not an undo" note');
  const g = await call(s.route, 'GET');
  assert.match(g.body.notes.login, /follows the LOGIN/);
  assert.match(g.body.notes.kick, /cannot undo/);
  rmSync(s.dir, { recursive: true });
});

test('review L2: a kicked guest\'s passthrough event stream is closed with their terminals (real serveEvents)', () => {
  const live = createLiveSessions({ evaluate: evalSub });
  const sse = new Set();
  const { serveEvents } = createEventBus({
    JSON_HEADERS: {}, sseClients: { add: (r) => { sse.add(r); return { ok: true }; }, remove: (r) => sse.delete(r), size: 0 },
    serveWindowsData: () => new Promise(() => {}), pruneNotifsWith: () => {}, notifList: () => [], autoModeOn: () => false,
    readAutoSums: () => ({}), liveSessions: live, ownerSubs: () => new Set(['email:owner@example.io']),
  });
  const open = (sub, tls) => {
    const res = { ended: false, writeHead() {}, write() {}, end() { this.ended = true; } };
    const handlers = {};
    serveEvents({ method: 'GET', socket: { _ttTls: tls }, _ttSubject: sub, _ttIat: 5, on: (ev, f) => { handlers[ev] = f; } }, res);
    return { res, handlers };
  };
  const guest = open('github:carol', true), owner = open('email:owner@example.io', true), tool = open('', false);
  assert.equal(live.size(), 2, 'passthrough streams are tracked; a token-authed local tool is not');
  live.recheck({ subs: new Set(['email:owner@example.io']), active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set() });
  assert.deepEqual([guest.res.ended, owner.res.ended, tool.res.ended], [true, false, false]);
  assert.equal(sse.has(guest.res), false);
  owner.handlers.close();
  assert.equal(live.size(), 0, 'a stream that ends on its own is untracked');
});

test('an MCP-class request may only remove: add and cap are refused as UI-only, before anything is written', async () => {
  const s = setup();
  const mcp = (body) => {
    const req = Readable.from([JSON.stringify(body)]);
    Object.assign(req, { method: 'POST', headers: {}, _ttMcp: true, setEncoding: () => {} });
    return new Promise((resolve) => {
      const res = { status: 0, writeHead(st) { this.status = st; }, end(b) { resolve({ status: this.status, body: JSON.parse(b) }); } };
      s.route(req, res);
    });
  };
  for (const body of [{ op: 'add', target: 'github:octo' }, { op: 'cap', target: 'github:octo', cap: 'notifications', on: true }]) {
    const r = await mcp(body);
    assert.deepEqual([r.status, r.body.code], [403, 'ui-only'], body.op);
  }
  assert.deepEqual((await call(s.route, 'GET')).body.shares, [], 'nothing was added');
  addShare(s.file, 'github:octo');
  const r = await mcp({ op: 'rm', target: 'github:octo' });
  assert.deepEqual([r.status, r.body.removed], [200, true]);
  rmSync(s.dir, { recursive: true });
});

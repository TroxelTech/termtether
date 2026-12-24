import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import '../scratch-home.mjs';
import { callerIsOwner, eventForGuest, RELAYED_NO_CALLER } from './owner-guard.mjs';
import { createEventBus } from './event-bus.mjs';
import { createSseRegistry } from './sse-registry.mjs';
import { createCtrlEvents } from './ctrl-events.mjs';
import { normSub, evalSub } from './authz.mjs';
import { foldSubject } from './ident-fold.mjs';
import { JSON_HEADERS } from './http-util.mjs';
import { routeFor } from './routes.mjs';

const OWNER_SET = new Set([normSub('github:Owner'), 'email:alex@example.io']);
const NOTIFS = [{ win: 'main:1', winName: 'api', kind: 'permission', msg: 'Claude needs your permission to use Bash', ts: 1 }];
const SUMS = { 'main:1': { winName: 'api', summary: 'the owner\'s private summary', kind: 'stop', msg: 'done', ts: 2 } };
const WINDOWS = [{ id: 'main:1', name: 'api' }];

function harness() {
  const sseClients = createSseRegistry();
  const bus = createEventBus({
    sseClients, JSON_HEADERS,
    serveWindowsData: async () => WINDOWS, pruneNotifsWith: () => {}, notifList: () => NOTIFS,
    autoModeOn: () => true, readAutoSums: () => SUMS,
    liveSessions: { track: () => () => {} }, ownerSubs: () => OWNER_SET,
  });
  return { ...bus, sseClients };
}
function subscriber({ tls = false, subject, relayedSub } = {}) {
  const headers = {};
  if (relayedSub !== undefined) headers['x-termtether-sub'] = relayedSub;
  const req = { method: 'GET', headers, socket: { _ttTls: tls }, on() {} };
  if (subject !== undefined) req._ttSubject = subject;
  const res = { status: 0, written: [], writeHead(s) { this.status = s; }, write(l) { this.written.push(l); }, end() {} };
  return { req, res };
}
const frames = (res) => res.written.filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
const settle = () => new Promise((r) => setImmediate(r));

test('owner and guest on the same box: the guest\'s snapshot carries no notifs or summaries', async () => {
  const h = harness();
  const owner = subscriber({ tls: true, subject: 'github:Owner' });
  const guest = subscriber({ tls: true, subject: 'github:friend' });
  h.serveEvents(owner.req, owner.res); h.serveEvents(guest.req, guest.res);
  await settle();
  const [o] = frames(owner.res); const [g] = frames(guest.res);
  assert.equal(o.type, 'snapshot');
  assert.deepEqual(o.notifs, NOTIFS); assert.equal(o.notifCount, 1); assert.deepEqual(o.summaries, SUMS);
  assert.deepEqual(g, { type: 'snapshot', windows: WINDOWS, automode: true }, 'a guest keeps the windows, nothing owner-only');
  assert.equal(guest.res.status, 200, 'the guest still gets a stream — only the owner\'s data is withheld');
});

test('the live stream: notifs lists never reach a guest; an agent event loses its summary and hook text', async () => {
  const h = harness();
  const owner = subscriber({ tls: true, subject: 'email:Alex@example.io' });
  const guest = subscriber({ tls: true, subject: 'github:friend' });
  h.serveEvents(owner.req, owner.res); h.serveEvents(guest.req, guest.res);
  await settle();
  owner.res.written.length = 0; guest.res.written.length = 0;
  h.sseBroadcast({ type: 'notifs', count: 1, notifs: NOTIFS });
  const ev = { type: 'event', win: 'main:1', winName: 'api', kind: 'stop', msg: 'secret hook text', ts: 3, summary: 'secret summary' };
  h.sseBroadcast(ev);
  h.sseBroadcast({ type: 'automode', automode: false });
  h.sseBroadcast({ type: 'openfiles', path: '/tmp', session: 'main' });
  assert.deepEqual(frames(owner.res).map((f) => f.type), ['notifs', 'event', 'automode', 'openfiles']);
  assert.deepEqual(frames(owner.res)[1], ev, 'the owner gets the event whole');
  const g = frames(guest.res);
  assert.deepEqual(g.map((f) => f.type), ['event', 'automode', 'openfiles'], 'no notifs frame for a guest');
  assert.deepEqual(g[0], { type: 'event', win: 'main:1', winName: 'api', kind: 'stop', ts: 3 });
  assert.ok(!guest.res.written.join('').includes('secret'), 'nothing owner-only on the guest\'s wire');
});

test('chat: the owner\'s stream and ctrl channel get the sender and message id; a guest, co-owner or unverified caller gets nothing on either', async () => {
  const events = createCtrlEvents();
  const sseClients = createSseRegistry();
  const h = createEventBus({
    sseClients, JSON_HEADERS,
    serveWindowsData: async () => WINDOWS, pruneNotifsWith: () => {}, notifList: () => NOTIFS,
    autoModeOn: () => true, readAutoSums: () => SUMS,
    liveSessions: { track: () => () => {} }, ownerSubs: () => OWNER_SET, events,
  });
  const owner = subscriber({ tls: true, subject: 'github:Owner' });
  const guests = [subscriber({ tls: true, subject: 'github:friend' }), subscriber({ relayedSub: RELAYED_NO_CALLER }), subscriber({ tls: true })];
  for (const s of [owner, ...guests]) h.serveEvents(s.req, s.res);
  await settle();
  const ctrl = { owner: [], friend: [], none: [] };
  events.subscribe((f) => ctrl.owner.push(f), 'github:owner');
  events.subscribe((f) => ctrl.friend.push(f), 'github:friend');
  events.subscribe((f) => ctrl.none.push(f), '');
  for (const s of [owner, ...guests]) s.res.written.length = 0;
  h.sseBroadcast({ type: 'chat', what: 'message', from: 7, id: '01JABC', text: 'secret words' });
  h.sseBroadcast({ type: 'chat', what: 'presence' });
  h.sseBroadcast({ type: 'social', state: 'on' });
  assert.deepEqual(frames(owner.res).map((f) => f.type + ':' + (f.what || '')), ['chat:message', 'chat:presence', 'social:']);
  for (const g of guests) assert.deepEqual(g.res.written, [], 'a guest stream carries no chat or social frame');
  assert.deepEqual(ctrl.owner, [{ type: 'box-event', what: 'chat', kind: 'message', from: 7, id: '01JABC' }, { type: 'box-event', what: 'chat', kind: 'presence' }]);
  assert.deepEqual(ctrl.friend, []);
  assert.deepEqual(ctrl.none, []);
});

test('relayed subscribers are judged the same way; no verified caller is a guest (fail closed)', async () => {
  const h = harness();
  const relayedOwner = subscriber({ relayedSub: 'tag-irrelevant-here', subject: 'github:owner' });
  const relayedNone = subscriber({ relayedSub: RELAYED_NO_CALLER });
  const tlsNoSubject = subscriber({ tls: true });
  const padded = subscriber({ tls: true, subject: ' github:owner ' });
  const all = [relayedOwner, relayedNone, tlsNoSubject, padded];
  for (const s of all) h.serveEvents(s.req, s.res);
  await settle();
  assert.ok(frames(relayedOwner.res)[0].notifs, 'the relayed owner gets the full snapshot');
  for (const s of [relayedNone, tlsNoSubject, padded]) {
    const [f] = frames(s.res);
    assert.equal(f.notifs, undefined); assert.equal(f.summaries, undefined); assert.equal(f.notifCount, undefined);
  }
});

test('a token-authed local tool (no relay header, plaintext) is the owner, as the route guard says', async () => {
  const h = harness();
  const tool = subscriber({});
  h.serveEvents(tool.req, tool.res);
  await settle();
  assert.deepEqual(frames(tool.res)[0].notifs, NOTIFS);
});

test('the registry hands an unmarked stream, or a broadcast with no guest frame, nothing', () => {
  const reg = createSseRegistry();
  const s = { writableLength: 0, written: [], write(l) { this.written.push(l); }, end() {} };
  reg.add(s);
  reg.broadcast('data: {"type":"notifs"}\n\n');
  assert.deepEqual(s.written, []);
});

test('eventForGuest is an allowlist: unknown types and unknown fields do not reach a guest', () => {
  assert.equal(eventForGuest({ type: 'brand-new', secret: 1 }), null);
  assert.equal(eventForGuest({ type: 'notifs', count: 2, notifs: [] }), null);
  assert.deepEqual(eventForGuest({ type: 'automode', automode: true, extra: 'x' }), { type: 'automode', automode: true });
  assert.equal(eventForGuest(null), null);
  assert.equal(eventForGuest({ type: 'constructor' }), null, 'prototype keys are not event types');
});

test('the owner-only guard and evalSub normalize a subject identically', () => {
  const az = { subs: new Set([...OWNER_SET, 'github:friend']), owners: OWNER_SET, active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set() };
  for (const sub of ['github:Owner', 'github:owner', ' github:owner', 'github:owner\n', 'EMAIL:alex@example.io', 'github:friend', '', 'github:оwner']) {
    const allowedAsOwner = evalSub(az, sub, 200) === 'ok' && OWNER_SET.has(foldSubject(sub));
    assert.equal(callerIsOwner({ tls: true, subject: sub, owners: OWNER_SET }), allowedAsOwner, JSON.stringify(sub));
  }
  assert.equal(evalSub(az, ' github:friend', 200), 'not-allowed', 'evalSub does not trim');
  assert.equal(callerIsOwner({ tls: true, subject: ' github:owner', owners: OWNER_SET }), false, 'neither does the guard');
});

test('proxy.mjs serves /events from event-bus.mjs, and keeps no handler body of its own', () => {
  const PROXY = readFileSync(new URL('./proxy.mjs', import.meta.url), 'utf8');
  assert.match(PROXY, /import \{ createEventBus \} from '\.\/event-bus\.mjs';/);
  assert.match(PROXY, /function sseBroadcast\(obj\) \{ eventBus\.sseBroadcast\(obj\); \}/);
  assert.match(PROXY, /function serveEvents\(req, res\) \{ return eventBus\.serveEvents\(req, res\); \}/);
  assert.equal(routeFor('/__termtether/events')?.name, 'serveEvents');
  assert.doesNotMatch(PROXY, /sseClients\.add\(|sseClients\.broadcast\(/, 'the bus logic lives in event-bus.mjs only');
  const wiring = PROXY.match(/const eventBus = createEventBus\(\{[\s\S]*?\n\}\);/);
  assert.ok(wiring, 'proxy.mjs builds the bus');
  assert.match(wiring[0], /\bownerSubs\b/, 'from the owner set the route guard uses');
  assert.match(wiring[0], /alerts: boxAlerts\b/, 'and wires the ctrl alerts feed');
});

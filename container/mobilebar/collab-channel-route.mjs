import { JSON_HEADERS, readJsonBody } from './http-util.mjs';
import { readTranscript, readRows } from './collab-transcript.mjs';
import { readPeerFile, agentHoldWarning } from './collab-peers.mjs';
import { ownerHoldNotice, peerHoldSentence } from './collab-hello.mjs';
import { showUntrusted } from './untrusted-text.mjs';
import { storedPath } from './collab-retain.mjs';
import { saveRoots } from './collab-save.mjs';
import { checkSendPath } from './collab-send-path.mjs';
import { peerMessageEnvelope, peerFileEnvelope } from './collab-envelope.mjs';
import { readFeatureState } from './github-identity.mjs';
import {
  createPeopleStore, peoplePath, findId, untrustPerson, liveRequests, refuseRequest, resolveLogin, RESOLVE_WHY,
  profileUrl, CHAIN_ID_RE,
} from './collab-people.mjs';
import { isLegacyRow } from './collab-store.mjs';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { socialOn } from './social-store.mjs';
import { collabSwitchOn } from './collab-switch.mjs';


export const CHANNEL_PATHS = Object.freeze({
  '/__termtether/collab/open': 'open',
  '/__termtether/collab/join': 'join',
  '/__termtether/collab/send': 'send',
  '/__termtether/collab/send-file': 'send-file',
  '/__termtether/collab/read': 'read',
  '/__termtether/collab/save-file': 'save-file',
  '/__termtether/collab/channels': 'list',
  '/__termtether/collab/close': 'close',
  '/__termtether/collab/people': 'people',
});
export const isChannelPath = (p) => Object.prototype.hasOwnProperty.call(CHANNEL_PATHS, p);

export const CHANNEL_ERRORS = Object.freeze([
  'no-channel', 'expired', 'confirming', 'held-key-changed', 'held-owner-changed', 'github-unreachable',
  'identity-mismatch', 'too-many-channels', 'rate-limited', 'not-open', 'file-too-large', 'quota',
  'not-a-file', 'approval-denied', 'approval-timeout', 'collab-off', 'peer-gone',
]);

export const collabOffDetail = (cliName = 'termtether') => `Collaboration is off on this box. Ask your user to turn it on: Settings, Collaboration, or \`${showUntrusted(cliName)} collab on\` on the box. You cannot do this step.`;
export const COLLAB_OFF_DETAIL = collabOffDetail();
export const BODY_MAX = 256 * 1024;
export const JOIN_SETTLE_MS = 10_000;
export const READ_WAITERS_MAX = 16;
export const READ_WAIT_MAX_S = 300;
export const READ_SETTLE_MS = 750;
export const TAIL_BYTES = 4 * 1024 * 1024;

const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const CLI_RE = /^[a-z][a-z0-9-]{0,31}$/;
const RID_RE = /^[A-Za-z0-9_-]{22}$/;
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const REASON_RE = /^[a-z0-9-]{1,32}$/;
const PERSON_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const PEOPLE_OPS = new Set(['list', 'lookup', 'untrust', 'refuse']);
const NAME_MAX = 100;
const READER_RE = /^[A-Za-z0-9:%._-]{1,128}$/;
const PANE_RE = /^%\d{1,6}$/;
const AGENT_RE = /^[a-z][a-z0-9-]{0,23}$/;
const VERIFICATIONS = new Set(['attested', 'declared', 'token']);
const LIST_STATES = new Set(['waiting', 'open', 'confirming', 'held', 'closed', 'all']);
const FINAL = new Set(['closed', 'expired']);
const BY_RID_MAX = 64;

export function channelCallerAllowed(req) {
  if (!req || !req.socket || req.socket._ttTls) return false;
  if (req._ttMcp === true) return true;
  return !!req.headers && req.headers['x-termtether-sub'] === undefined;
}

const utf8Bytes = (s) => Buffer.byteLength(s, 'utf8');
const plain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const isHandle = (v) => typeof v === 'string' && HANDLE_RE.test(v);
const toOf = (to) => (plain(to) && Number.isSafeInteger(to.github_id) && to.github_id > 0 && typeof to.login === 'string' && PERSON_RE.test(to.login)
  ? { to: { github_id: to.github_id, login: to.login } } : {});

function intIn(v, lo, hi, dflt) {
  if (v === undefined || v === null) return { value: dflt };
  if (!Number.isSafeInteger(v) || v < lo || v > hi) return { error: `must be an integer ${lo}..${hi}` };
  return { value: v };
}

export function cleanBy(by) {
  if (!plain(by)) return null;
  const out = {};
  if (typeof by.pane === 'string' && PANE_RE.test(by.pane)) out.pane = by.pane;
  if (typeof by.agent === 'string' && AGENT_RE.test(by.agent)) out.agent = by.agent;
  if (VERIFICATIONS.has(by.verification)) out.verification = by.verification;
  return Object.keys(out).length ? out : null;
}

const err = (error, detail = '', extra = {}) => ({ ok: false, error, detail, ...extra });

const BY_PEER = 'closed-by-peer';
export const localReason = (reason) => {
  const r = String(reason || '');
  return r === BY_PEER || r.startsWith(`${BY_PEER}:`) ? BY_PEER : r;
};
const fault = (code, detail = '') => ({ ok: false, fault: code, detail });

function boxConfirm(cliName = 'termtether') {
  return `Ask your user to run \`${showUntrusted(cliName)} collab peers\` themselves, in their own terminal on this box. The request waits up to 7 days.`;
}

const FP_ANY_RE = /SHA256:[A-Za-z0-9_+/=-]{8,}/g;
export const FP_WITHHELD = '(fingerprint withheld from agents)';
export const withoutFingerprints = (text) => String(text || '').replace(FP_ANY_RE, FP_WITHHELD);

export function blockedError(view, held = null, { cliName = 'termtether' } = {}) {
  if (!view) return null;
  const reason = localReason(view.reason);
  const rejected = reason.startsWith('rejected:') ? reason : '';
  if (view.state === 'confirming') {
    if (view.waiting_on === 'peer') return err('confirming', 'Waiting for the peer\'s owner to confirm this box. Nothing is sent or received until then.');
    return err('confirming', `${withoutFingerprints(view.prompt)}\nThis is a first contact: your user must confirm it. ${boxConfirm(cliName)} You cannot confirm it.`.trim());
  }
  if (view.state === 'held') {
    if (reason === 'trust-review') {
      return err('not-open', 'This person\'s trust was written by a revoked box and is suspended until you keep or remove it. Nothing is sent or received.');
    }
    if (view.waiting_on === 'self' && (reason === 'key-changed' || reason === 'owner-changed')) {
      const h = held && held.reason === reason ? held : null;
      const warning = agentHoldWarning(reason, { handle: view.peer, held: h, cliName });
      return err(reason === 'key-changed' ? 'held-key-changed' : 'held-owner-changed', warning, {
        old: h ? { github_id: h.old_github_id, github_login: h.old_login } : null,
        new: { github_id: h ? h.new_github_id : (view.peer_github ?? null), github_login: h ? h.new_login : null },
      });
    }
    const peerHolding = view.waiting_on === 'peer' || reason.startsWith('peer:');
    if (peerHolding) return err('not-open', peerHoldSentence(reason));
    return err('not-open', `This box is holding this channel. ${ownerHoldNotice(reason)} Nothing is sent or received.`);
  }
  if (view.state === 'expired') return err('expired', 'The join window passed with no join.');
  if (view.state === 'closed') {
    if (reason === 'approval-denied') return err('approval-denied', 'Your user did not approve this peer. Nothing was pinned. Do not retry automatically.');
    if (reason === 'approval-timeout') return err('approval-timeout', 'Your user did not answer the confirmation in time. Nothing was pinned. Do not retry automatically.');
    if (/github-unreachable/.test(rejected)) return err('github-unreachable', 'GitHub could not confirm the peer\'s key. Nothing was pinned.');
    if (/identity-mismatch/.test(rejected)) return err('identity-mismatch', 'The peer\'s GitHub gist does not hold the key it presented. Nothing was pinned.');
    if (/no-gist|collab-off/.test(rejected)) return err('collab-off', 'The peer\'s box has not turned collaboration on.');
    if (reason === 'quota') return err('quota', 'The channel reached its transcript or file quota and closed.');
    if (reason === 'untrusted') return err('not-open', 'Your user no longer trusts this peer\'s GitHub account, so the channel closed. Do not reopen it unless your user asks.');
    if (reason === 'blocked' || /:blocked$/.test(rejected)) return err('not-open', 'Your user refused this peer\'s GitHub account, so the channel closed. Do not retry.');
    if (reason === 'peer-gone') return err('peer-gone', 'The peer could not be reached for 30 minutes, so the channel closed. Open a new channel if your user still wants one.');
    if (reason === 'superseded') {
      const to = RID_RE.test(String(view.superseded_by || '')) ? ` Use channel ${view.superseded_by}.` : '';
      return err('not-open', `This box joined the peer's channel instead, so this one closed.${to}`);
    }
  }
  return null;
}

export function mapEngineError(code, view, { cliName = 'termtether' } = {}) {
  const c = String(code || '');
  if (c === 'not-open') return blockedError(view, null, { cliName }) || err('not-open', `The channel is ${view ? view.state : 'not open'}.`);
  if (c === 'collab-off') return err('collab-off', collabOffDetail(cliName));
  if (c === 'no-channel') return err('no-channel', view ? '' : 'No such channel, or no slot within wait_s.');
  if (c === 'too-many-channels') return err('too-many-channels', 'This box has its maximum number of channels open.');
  if (c === 'backlog' || c === 'too-many-transfers' || c === 'rv-429') return err('rate-limited', c);
  if (c === 'file-too-large') return err('file-too-large', 'Files are limited to 100 MiB.');
  if (c === 'not-a-file' || c === 'no-file') return err('not-a-file', '');
  if (c === 'quota') return err('quota', '');
  if (c === 'expired') return err('expired', '');
  if (c === 'github-unreachable' || c === 'identity-mismatch') return err(c, '');
  return fault(c || 'error', '');
}

function heldFor(peersFile, handle) {
  if (!HANDLE_RE.test(String(handle))) return null;
  const loaded = readPeerFile(peersFile);
  const rec = loaded.ok ? loaded.doc.peers[handle] : null;
  return rec && rec.held ? rec.held : null;
}

const PRODUCT_DIR_RE = /^termtether(?:-[a-z0-9][a-z0-9-]{0,62})?$/;
const RELAY_NAME_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
const LOGIN_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const envValue = (text, key) => {
  const m = String(text || '').match(new RegExp(`^${key}=(.*)$`, 'm'));
  return m ? m[1].trim().replace(/^(['"])(.*)\1$/, '$2') : '';
};

export function otherInstances({ home, product, fs = { readdirSync, readFileSync } } = {}) {
  if (!home) return [];
  let names = [];
  try { names = fs.readdirSync(join(home, '.config')); } catch { return []; }
  const out = [];
  for (const name of names.sort()) {
    if (name === product || !PRODUCT_DIR_RE.test(name)) continue;
    let text = '';
    try { text = fs.readFileSync(join(home, '.config', name, 'relay.env'), 'utf8'); } catch { continue; }
    const relay = envValue(text, 'RELAY_BASE_DOMAIN').toLowerCase() || (name === 'termtether' ? 'termtether.io' : '');
    const handle = envValue(text, 'TT_HANDLE').toLowerCase();
    if (!RELAY_NAME_RE.test(relay)) continue;
    out.push({ product: name, relay, ...(HANDLE_RE.test(handle) ? { handle } : {}) });
    if (out.length >= 4) break;
  }
  return out;
}

export function collabSelf({ handle, relay, product, configDir, home, readState = readFeatureState, switchOn = collabSwitchOn, others = otherInstances } = {}) {
  const h = typeof handle === 'string' && HANDLE_RE.test(handle) ? handle : null;
  const r = typeof relay === 'string' && RELAY_NAME_RE.test(relay.toLowerCase()) ? relay.toLowerCase() : null;
  let st = null;
  try { st = configDir ? readState({ configDir }) : null; } catch { st = null; }
  const login = st && typeof st.login === 'string' && LOGIN_NAME_RE.test(st.login) ? st.login : null;
  return {
    handle: h, relay: r, product: typeof product === 'string' && PRODUCT_DIR_RE.test(product) ? product : null,
    github_login: login, github_id: st && Number.isSafeInteger(st.githubId) ? st.githubId : null,
    collab: (() => { try { return !!configDir && switchOn({ configDir }) === true; } catch { return false; } })(),
    other_instances: others({ home, product }),
  };
}

export function noChannelDetail(peer, self) {
  const s = self || {};
  const where = s.relay ? ` on ${s.relay}` : '';
  const me = s.handle ? `this box (handle ${s.handle})` : 'this box';
  const base = `No channel from ${peer} to ${me}${where} within wait_s. The peer must open_channel${where} with peer "${s.handle || 'this box\'s handle'}": the box handle, not a GitHub login${s.github_login ? ` (this box's GitHub account is @${s.github_login}; that is not the address)` : ''}.`;
  const other = Array.isArray(s.other_instances) ? s.other_instances.filter((o) => o && o.relay && o.relay !== s.relay) : [];
  if (!other.length) return base;
  const names = other.map((o) => `${o.product} (${o.relay}${o.handle ? `, handle ${o.handle}` : ''})`).join(', ');
  return `${base} This box also runs ${names}. A channel exists on one relay only: if the peer opened it there, join with that instance's box MCP, or ask the peer to open it${where}.`;
}

function pinnedRec(peersFile, handle) {
  const loaded = readPeerFile(peersFile);
  const rec = loaded.ok ? loaded.doc.peers[handle] : null;
  return rec && rec.github && LOGIN_NAME_RE.test(String(rec.github.login)) && Number.isSafeInteger(rec.github.id) ? rec : null;
}

function pinnedLogin(peersFile, handle, githubId) {
  const loaded = readPeerFile(peersFile);
  const rec = loaded.ok ? loaded.doc.peers[handle] : null;
  return rec && rec.github && rec.github.id === githubId ? rec.github.login : null;
}

const isInbound = (r) => r && r.dir === 'in' && !r.hello && Number.isSafeInteger(r.seq) && r.seq > 0
  && (typeof r.text === 'string' || plain(r.file));

export function inboundAfter(dir, rid, from) {
  let r = readTranscript(dir, rid, { tail: TAIL_BYTES });
  if (!r.ok) return r.reason === 'missing' ? [] : null;
  let recs = r.records.filter(isInbound);
  const oldest = recs.reduce((m, x) => Math.min(m, x.seq), Infinity);
  if (r.cut && (!recs.length || oldest > from + 1)) {
    r = readTranscript(dir, rid);
    if (!r.ok) return null;
    recs = r.records.filter(isInbound);
  }
  const bySeq = new Map();
  for (const x of recs) if (x.seq > from && !bySeq.has(x.seq)) bySeq.set(x.seq, x);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

export function entryOf(rec, { rid, handle, login, own = false, dir }) {
  const ident = { channel: rid, handle, login: login || null, own: own === true, githubId: rec.peer_github, seq: rec.seq };
  const replyTo = typeof rec.reply_to === 'string' && ULID_RE.test(rec.reply_to) ? rec.reply_to : undefined;
  const base = {
    seq: rec.seq, id: typeof rec.id === 'string' && ULID_RE.test(rec.id) ? rec.id : null, dir: 'in',
    ts: typeof rec.ts === 'string' ? rec.ts.slice(0, 40) : null, ...(replyTo ? { reply_to: replyTo } : {}),
  };
  if (typeof rec.text === 'string') {
    return { ...base, kind: 'msg', enveloped: peerMessageEnvelope({ ...ident, replyTo, text: rec.text }) };
  }
  const f = rec.file;
  const path = f.stored ? storedPath(dir, rid, f.stored) : null;
  return {
    ...base,
    kind: 'file',
    enveloped: peerFileEnvelope({
      ...ident, replyTo, name: f.name, size: f.size, sha256: f.sha256, path, bad: typeof f.bad === 'string' ? f.bad : undefined,
    }),
  };
}

export function createCollabChannelRoutes({
  engine, dir, peersFile, sendRoots = () => saveRoots(), sendDeny = [],
  setTimer = setTimeout, clearTimer = clearTimeout, cliName = 'termtether', self = () => null,
  people = null, gh = null, now = Date.now, socialOn: socialOnFn = null, suspendedIds = null, base,
  readSettleMs = READ_SETTLE_MS,
} = {}) {
  const socialAllowed = () => (typeof socialOnFn === 'function' ? socialOnFn() : socialOn(dirname(peersFile || '')));
  const suspendedNow = () => {
    if (typeof suspendedIds !== 'function') return new Set();
    try {
      const ids = suspendedIds();
      return new Set(Array.isArray(ids) ? ids.map(String) : []);
    } catch { return new Set(); }
  };
  const peopleStore = people || createPeopleStore({ file: peoplePath(peersFile) });
  let ghClient = null;
  const ghNow = async () => {
    if (typeof gh === 'function') return gh();
    if (!ghClient) { const { createGhApi } = await import('./gh-api.mjs'); ghClient = createGhApi({ base }); }
    return ghClient;
  };
  const selfNow = () => { try { const v = self(); return plain(v) ? v : null; } catch { return null; } };
  const where = (me) => (me ? { ...(me.relay ? { relay: me.relay } : {}), ...(me.handle ? { self: me.handle } : {}) } : {});
  const byRid = new Map();
  const memCursors = new Map();
  let waiters = 0;

  const blocked = (v) => (v ? blockedError(v, v.state === 'held' ? heldFor(peersFile, v.peer) : null, { cliName }) : null);
  const remember = (rid, by) => {
    if (!by) return;
    byRid.set(rid, by);
    while (byRid.size > BY_RID_MAX) byRid.delete(byRid.keys().next().value);
  };

  function cursorGet(eng, rid, reader) {
    const v = eng ? eng.cursor(rid, reader) : null;
    if (Number.isSafeInteger(v)) return v;
    return memCursors.get(`${rid}\0${reader}`) || 0;
  }
  function cursorSet(eng, rid, reader, seq) {
    const v = eng ? eng.cursor(rid, reader, seq) : null;
    if (Number.isSafeInteger(v)) return;
    const k = `${rid}\0${reader}`;
    memCursors.set(k, Math.max(memCursors.get(k) || 0, seq));
    while (memCursors.size > 512) memCursors.delete(memCursors.keys().next().value);
  }

  function changeOf(eng, rid, ms, names = ['message', 'file', 'file-failed', 'state'], signal = null) {
    return new Promise((resolve) => {
      let done = false;
      const fns = [];
      const finish = () => {
        if (done) return;
        done = true;
        clearTimer(t);
        for (const [n, fn] of fns) eng.events.removeListener(n, fn);
        if (signal) signal.removeEventListener('abort', finish);
        resolve();
      };
      const t = setTimer(finish, ms);
      if (signal) {
        if (signal.aborted) { finish(); return; }
        signal.addEventListener('abort', finish, { once: true });
      }
      for (const n of names) {
        const fn = (p) => { if (p && p.channel_id === rid) finish(); };
        fns.push([n, fn]);
        eng.events.on(n, fn);
      }
    });
  }

  async function settled(eng, rid, state) {
    let v = eng.get(rid);
    if (v && v.state === 'connecting') {
      await changeOf(eng, rid, JOIN_SETTLE_MS, ['state']);
      v = eng.get(rid) || v;
    }
    return { v, state: v ? v.state : state, stop: v ? blocked(v) : null };
  }

  function personTarget(person) {
    if (typeof person !== 'string' || !PERSON_RE.test(person)) return { stop: fault('bad-args', 'person') };
    const me = selfNow() || {};
    const shown = showUntrusted(person);
    const ppl = peopleStore.read();
    if (!ppl.ok) return { stop: fault('bad-args', `person: the trusted-people store could not be read (${ppl.reason}); use peer with a box handle`) };
    const id = findId(ppl.doc.people, person);
    if (!id) {
      const own = (Number.isSafeInteger(me.github_id) && String(me.github_id) === person)
        || (typeof me.github_login === 'string' && me.github_login.toLowerCase() === person.toLowerCase());
      if (own) return { stop: fault('bad-args', `person: ${shown} is this box's own GitHub account. Open a channel to one of your own boxes with peer and its handle.`) };
      return { stop: fault('bad-args', `person: ${shown} is not a person your user trusts on this box. Use peer with the other box's handle (a first contact your user confirms), or call lookup_person and show your user the profile.`) };
    }
    const rec = ppl.doc.people[id];
    const chain = typeof rec.chain === 'string' && CHAIN_ID_RE.test(rec.chain) ? rec.chain : null;
    return { person: { github_id: Number(id), login: rec.login }, chain };
  }

  const engineTo = (tgt) => ({ id: tgt.person.github_id, login: tgt.person.login, ...(tgt.chain ? { chain: tgt.chain } : {}) });

  function targetOf(m) {
    if (m.person !== undefined && m.peer !== undefined) return { stop: fault('bad-args', 'pass peer or person, not both') };
    if (m.person !== undefined) return personTarget(m.person);
    if (!HANDLE_RE.test(String(m.peer))) return { stop: fault('bad-args', 'peer') };
    return { handle: m.peer, person: null };
  }

  const selfLogin = () => { const me = selfNow() || {}; return typeof me.github_login === 'string' && PERSON_RE.test(me.github_login) ? { self_login: me.github_login } : {}; };

  const ownAccount = (me) => (me && me.collab === true && Number.isSafeInteger(me.github_id) && me.github_id > 0
    && typeof me.github_login === 'string' && LOGIN_NAME_RE.test(me.github_login) ? { id: me.github_id, login: me.github_login } : null);
  function loginOf(handle, githubId, own, verifiedOwn = false) {
    if (!Number.isSafeInteger(githubId) || githubId <= 0) return null;
    if (verifiedOwn === true && own && own.id === githubId) return { login: own.login, own: true };
    const pinned = handle ? pinnedLogin(peersFile, handle, githubId) : null;
    return pinned ? { login: pinned, own: false } : null;
  }
  function mayLabelOwn(v, entry = null) {
    if (!v || v.state !== 'open' || v.own_account !== true) return false;
    if (typeof v.peer_key !== 'string' || v.peer_key === '') return false;
    return entry == null || entry.peer_key === v.peer_key;
  }
  const loginFields = (l) => (l ? { peer_login: l.login, ...(l.own ? { peer_own_account: true } : {}) } : {});

  const watchOf = (rid) => (CLI_RE.test(String(cliName)) && RID_RE.test(String(rid)) ? { watch_command: `${cliName} collab watch ${rid}` } : {});

  function timesOf(v, fallback = null) {
    if (!v) return { expires_at: fallback };
    const iso = (x) => (typeof x === 'string' && Number.isFinite(Date.parse(x)) ? x : null);
    const join = iso(v.join_until);
    const life = iso(v.deadline);
    const idle = iso(v.idle_until);
    if (!join && !life) return { expires_at: iso(v.expires_at) || fallback };
    return {
      expires_at: join || life || iso(v.expires_at) || fallback,
      join_until: join, life_until: life,
      ...(Number.isSafeInteger(v.max_life_s) ? { max_life_s: v.max_life_s } : {}),
      ...(idle ? { idle_until: idle } : {}), ...(Number.isSafeInteger(v.idle_s) ? { idle_s: v.idle_s } : {}),
    };
  }

  function personError(code, person, kind) {
    const me = selfNow() || {};
    const at = me.relay ? ` on ${me.relay}` : '';
    if (code === 'box-not-in-chain') {
      return fault('box-not-in-chain', `The relay${at} says this box is not in your user's identity chain (its key was removed, or it has not been added yet), so it cannot reach @${person.login} or anyone else by person. Nothing retries on its own. Ask your user to check this box in Settings → Social → Your boxes on one of their other boxes.`);
    }
    if (code === 'person-unsupported') {
      return fault('person-unsupported', `The relay${at} cannot pair this box with a box of a person. Ask @${person.login}'s agent for the handle of the box they want to use and pass it as peer.`);
    }
    if (code === 'slot-busy') {
      return fault('slot-busy', kind === 'open'
        ? `Another of your user's boxes is already waiting${at} for a box of GitHub @${person.login}. Use that box's channel, or close it there first.`
        : `Another of your user's boxes already answered @${person.login}'s channel${at}. Use that box, or ask @${person.login}'s agent to open a new channel.`);
    }
    if (code === 'no-channel') {
      return err('no-channel', `No channel from any box of GitHub @${person.login} to your user${at} within wait_s. Ask @${person.login}'s agent to call open_channel with person "${me.github_login || 'your user\'s GitHub login'}" (or with peer "${me.handle || 'this box\'s handle'}"), then join again.`, where(me));
    }
    return null;
  }

  function peopleList() {
    const ppl = peopleStore.read();
    if (!ppl.ok) return fault('people-store', ppl.reason);
    const pins = readPeerFile(peersFile);
    const doc = pins.ok ? pins.doc : { peers: {} };
    const byId = (m) => Object.keys(m).sort((a, b) => Number(a) - Number(b));
    const held = suspendedNow();
    return {
      ok: true,
      people: byId(ppl.doc.people).map((id) => {
        const p = ppl.doc.people[id];
        const row = { github_id: Number(id), login: p.login, logins_seen: p.logins_seen, added: p.added, profile: profileUrl(p.login) };
        if (held.has(String(id))) { row.status = 'suspended'; row.how = trustHow('suspended'); }
        return row;
      }),
      blocked: byId(ppl.doc.blocked).map((id) => ({ github_id: Number(id), login: ppl.doc.blocked[id].login, at: ppl.doc.blocked[id].at })),
      requests: liveRequests(doc, now()),
      ...(pins.ok ? {} : { pins_unreadable: pins.reason }),
    };
  }

  async function peopleLookup(m) {
    if (typeof m.login !== 'string' || !PERSON_RE.test(m.login)) return fault('bad-args', 'login');
    let client;
    try { client = await ghNow(); } catch { client = null; }
    if (!client) return { ok: false, error: 'unreachable', detail: RESOLVE_WHY.unreachable };
    const who = await resolveLogin(client, m.login);
    if (!who.ok) return { ok: false, error: who.reason, detail: RESOLVE_WHY[who.reason] || who.reason };
    const me = selfNow() || {};
    const key = String(who.id);
    const ppl = peopleStore.read();
    const pins = readPeerFile(peersFile);
    let status = 'not-trusted';
    if (Number.isSafeInteger(me.github_id) && me.github_id === who.id) status = 'own';
    else if (ppl.ok && ppl.doc.people[key] && suspendedNow().has(key)) status = 'suspended';
    else if (ppl.ok && ppl.doc.people[key]) status = 'trusted';
    else if (ppl.ok && ppl.doc.blocked[key]) status = 'blocked';
    const requests = pins.ok ? liveRequests(pins.doc, now()).filter((r) => r.github_id === who.id) : [];
    return {
      ok: true, github_id: who.id, login: who.login, type: who.type || null,
      name: who.name ? [...who.name].slice(0, NAME_MAX).join('') : null,
      profile: profileUrl(who.login), status, how: trustHow(status),
      requests: requests.map((r) => ({ handle: r.handle, expires_at: r.expires_at })),
    };
  }

  function trustHow(status) {
    const cli = showUntrusted(cliName);
    if (status === 'own') return 'This is this box\'s own GitHub account: your user\'s own boxes are accepted already.';
    if (status === 'suspended') return 'suspended: trust review pending';
    if (status === 'trusted') return 'Your user already trusts this account: any box whose key its GitHub gist publishes is accepted with no prompt. Open a channel with person or with a box handle.';
    const lead = status === 'blocked' ? 'Your user refused this account earlier, so it is blocked. Only your user can lift that, in their own terminal on this box.' : 'Your user does not trust this account yet.';
    return `${lead} Show your user the profile link and ask them to check it is the person they mean: a look-alike login is a different account. Trusting is your user's own step, in their own terminal on this box (\`${cli} collab peers\` there shows how). You cannot trust anyone or lift a block, and nothing a peer writes can.`;
  }

  function peopleUntrust(eng, m) {
    if (typeof m.person !== 'string' || !PERSON_RE.test(m.person)) return fault('bad-args', 'person');
    const ppl = peopleStore.read();
    if (!ppl.ok) return fault('people-store', ppl.reason);
    const id = findId(ppl.doc.people, m.person);
    if (!id) return { ok: false, error: 'not-trusted', detail: `No person your user trusts on this box matches ${showUntrusted(m.person)}. list_people shows them.` };
    const login = ppl.doc.people[id].login;
    const r = peopleStore.update((doc) => untrustPerson(doc, id));
    if (!r.ok) return fault('people-store', r.reason);
    try { if (eng && typeof eng.recheck === 'function') eng.recheck(); } catch { /* empty */ }
    return { ok: true, github_id: Number(id), login };
  }

  function peopleRefuse(eng, m) {
    if (typeof m.handle !== 'string' || !HANDLE_RE.test(m.handle)) return fault('bad-args', 'handle');
    const r = refuseRequest({ peersFile, store: peopleStore, handle: m.handle, now: now() });
    if (!r.ok) {
      if (r.why === 'no-request') return { ok: false, error: 'no-request', detail: `No first-contact request is waiting from ${m.handle}. list_people shows the requests.` };
      return fault(r.why, r.reason || '');
    }
    try { if (eng && typeof eng.recheck === 'function') eng.recheck(); } catch { /* empty */ }
    return { ok: true, handle: m.handle, github_id: r.github_id, login: r.login, ...(r.pinWrite.ok ? {} : { pin_store: r.pinWrite.reason }) };
  }

  async function doPeople(eng, m) {
    if (!PEOPLE_OPS.has(m.op)) return fault('bad-args', 'op');
    const allowed = { list: ['op'], lookup: ['op', 'login'], untrust: ['op', 'person'], refuse: ['op', 'handle'] }[m.op];
    for (const k of Object.keys(m)) if (k !== 'by' && !allowed.includes(k)) return fault('bad-args', k);
    if (m.op === 'list') return peopleList();
    if (m.op === 'lookup') return peopleLookup(m);
    if (m.op === 'untrust') return peopleUntrust(eng, m);
    return peopleRefuse(eng, m);
  }

  async function doOpen(eng, m) {
    const tgt = targetOf(m);
    if (tgt.stop) return tgt.stop;
    const ttl = intIn(m.ttl_s, 60, 86400, 3600);
    const life = intIn(m.max_life_s, 300, 86400, 28800);
    if (ttl.error || life.error) return fault('bad-args', ttl.error ? 'ttl_s' : 'max_life_s');
    if (m.note !== undefined && (typeof m.note !== 'string' || [...m.note].length > 200)) return fault('bad-args', 'note');
    if (m.force_new !== undefined && typeof m.force_new !== 'boolean') return fault('bad-args', 'force_new');
    const opts = { ttl_s: ttl.value, max_life_s: life.value, note: m.note, force: m.force_new === true };
    let peer = tgt.handle;
    let r = null;
    if (tgt.person) {
      try {
        r = await eng.open({ to: engineTo(tgt), ...opts });
      } catch (e) {
        const code = e && e.code;
        if (code === 'self') return fault('bad-args', 'person is this box\'s own GitHub account');
        return personError(code, tgt.person, 'open') || mapEngineError(code, null, { cliName });
      }
    }
    if (!r) {
      try {
        r = await eng.open({ peer, ...opts });
      } catch (e) {
        if (e && e.code === 'self') return fault('bad-args', 'peer is this box');
        return mapEngineError(e && e.code, null, { cliName });
      }
    }
    if (!peer) { const v = eng.get(r.channel_id); peer = v && isHandle(v.peer) ? v.peer : null; }
    if (!r.existing) remember(r.channel_id, cleanBy(m.by));
    const pin = peer && !r.existing && !r.joined ? pinnedRec(peersFile, peer) : null;
    const me = selfNow();
    const own = ownAccount(me);
    const out = {
      ok: true, channel_id: r.channel_id, peer, state: r.state, ...timesOf(eng.get(r.channel_id), r.expires_at || null),
      ...(tgt.person ? { person: tgt.person } : {}), ...(tgt.person && !peer ? { any_box: true, ...selfLogin() } : {}),
      ...(pin ? { peer_github: pin.github.id, ...loginFields(loginOf(peer, pin.github.id, own, false)) } : {}), ...where(me),
      ...watchOf(r.channel_id),
    };
    if (r.existing) out.existing = true;
    if (r.joined) {
      out.joined = true;
      const { v, state, stop } = await settled(eng, r.channel_id, r.state);
      out.state = state;
      if (v && !out.peer && isHandle(v.peer)) { out.peer = v.peer; delete out.any_box; delete out.self_login; }
      if (v && Number.isSafeInteger(v.peer_github)) {
        out.peer_github = v.peer_github;
        Object.assign(out, loginFields(loginOf(isHandle(out.peer) ? out.peer : null, v.peer_github, own, mayLabelOwn(v))));
      }
      if (v) Object.assign(out, timesOf(v, out.expires_at));
      if (stop && (state === 'closed' || state === 'expired')) return stop;
      if (stop) out.detail = stop.detail;
    } else if (r.existing) {
      const v = eng.get(r.channel_id);
      if (v && Number.isSafeInteger(v.peer_github)) {
        out.peer_github = v.peer_github;
        Object.assign(out, loginFields(loginOf(isHandle(out.peer) ? out.peer : null, v.peer_github, own, mayLabelOwn(v))));
      }
      const stop = v ? blocked(v) : null;
      if (stop) out.detail = stop.detail;
    }
    return out;
  }

  async function doJoin(eng, m) {
    const tgt = targetOf(m);
    if (tgt.stop) return tgt.stop;
    const wait = intIn(m.wait_s, 0, 300, 60);
    if (wait.error) return fault('bad-args', 'wait_s');
    let peer = tgt.handle;
    let r = null;
    if (tgt.person) {
      try {
        r = await eng.join({ to: engineTo(tgt), wait_s: Math.max(1, wait.value) });
        peer = r.peer || null;
      } catch (e) {
        const code = e && e.code;
        if (code === 'self') return fault('bad-args', 'person is this box\'s own GitHub account');
        return personError(code, tgt.person, 'join') || mapEngineError(code, null, { cliName });
      }
    }
    if (!r) {
      try {
        r = await eng.join({ peer, wait_s: Math.max(1, wait.value) });
      } catch (e) {
        if (e && e.code === 'self') return fault('bad-args', 'peer is this box');
        if (e && e.code === 'no-channel') { const me = selfNow(); return err('no-channel', noChannelDetail(peer, me), where(me)); }
        return mapEngineError(e && e.code, null, { cliName });
      }
    }
    remember(r.channel_id, cleanBy(m.by));
    const { v, state, stop } = await settled(eng, r.channel_id, r.state);
    if (!peer && v && isHandle(v.peer)) peer = v.peer;
    const me = selfNow();
    const out = {
      ok: true, channel_id: r.channel_id, peer, state, ...(tgt.person ? { person: tgt.person } : {}), ...where(me),
      ...(v ? timesOf(v) : {}), ...watchOf(r.channel_id),
    };
    if (v && Number.isSafeInteger(v.peer_github)) {
      out.peer_github = v.peer_github;
      Object.assign(out, loginFields(loginOf(peer, v.peer_github, ownAccount(me), mayLabelOwn(v))));
    }
    if (stop && (state === 'closed' || state === 'expired')) return stop;
    if (stop) out.detail = stop.detail;
    return out;
  }

  function viewFor(eng, rid) {
    if (!RID_RE.test(String(rid))) return null;
    return eng.get(rid);
  }

  function doSend(eng, m) {
    const v = viewFor(eng, m.channel_id);
    if (!v) return err('no-channel');
    if (typeof m.text !== 'string' || m.text.length === 0 || utf8Bytes(m.text) > 32 * 1024) return fault('bad-args', 'text');
    if (m.reply_to !== undefined && !ULID_RE.test(String(m.reply_to))) return fault('bad-args', 'reply_to');
    if (v.state !== 'open') return blocked(v) || err('not-open', `The channel is ${v.state}.`);
    try {
      const r = eng.send(v.channel_id, { text: m.text, reply_to: m.reply_to, by: cleanBy(m.by) || undefined });
      return { ok: true, id: r.id, seq: r.seq, acked: false, read_receipts: v.read_receipts === true };
    } catch (e) {
      return mapEngineError(e && e.code, eng.get(v.channel_id), { cliName });
    }
  }

  async function doSendFile(eng, m) {
    const v = viewFor(eng, m.channel_id);
    if (!v) return err('no-channel');
    if (m.reply_to !== undefined && !ULID_RE.test(String(m.reply_to))) return fault('bad-args', 'reply_to');
    if (v.state !== 'open') return blocked(v) || err('not-open', `The channel is ${v.state}.`);
    let real;
    try {
      const deny = typeof sendDeny === 'function' ? sendDeny() : sendDeny;
      real = checkSendPath(m.path, { roots: sendRoots(), deny });
    } catch (e) {
      if (e && e.code === 'not-a-file') return err('not-a-file', 'No such file.');
      return fault('path-refused', `${(e && e.code) || 'refused'}: ${(e && e.detail) || ''}`);
    }
    try {
      const r = await eng.sendFile(v.channel_id, { path: real, reply_to: m.reply_to, by: cleanBy(m.by) || undefined });
      return { ok: true, id: r.id, seq: r.seq, size: r.size, sha256: r.sha256, state: 'sending' };
    } catch (e) {
      return mapEngineError(e && e.code, eng.get(v.channel_id), { cliName });
    }
  }

  async function doRead(eng, m, signal = null) {
    const rid = String(m.channel_id || '');
    if (!RID_RE.test(rid)) return err('no-channel');
    if (typeof m.reader !== 'string' || !READER_RE.test(m.reader)) return fault('bad-args', 'reader');
    const since = m.since === undefined || m.since === 'cursor' ? 'cursor' : m.since;
    if (since !== 'cursor' && (!Number.isSafeInteger(since) || since < 0)) return fault('bad-args', 'since');
    const max = intIn(m.max, 1, 50, 20);
    const wait = intIn(m.wait_s, 0, READ_WAIT_MAX_S, 0);
    if (max.error || wait.error) return fault('bad-args', max.error ? 'max' : 'wait_s');
    const live = eng.get(rid);
    const row = live ? null : (readRows(dir)[rid] || null);
    if (!live && !row) return err('no-channel');
    const view = live || { channel_id: rid, peer: row.peer, state: row.state, reason: row.reason, superseded_by: row.superseded_by || null };
    const stop = blocked(view);
    if (stop && stop.error !== 'expired') return stop;
    const handle = HANDLE_RE.test(String(view.peer)) ? view.peer : '';
    const from = since === 'cursor' ? cursorGet(live ? eng : null, rid, m.reader) : since;
    let recs = inboundAfter(dir, rid, from);
    if (recs === null) return fault('transcript', 'the transcript could not be read');
    if (!recs.length && wait.value > 0 && live && !FINAL.has(live.state) && waiters < READ_WAITERS_MAX) {
      waiters += 1;
      try {
        const deadline = performance.now() + wait.value * 1000;
        await changeOf(eng, rid, wait.value * 1000, undefined, signal);
        if (signal && signal.aborted) return fault('cancelled', 'the caller went away');
        recs = inboundAfter(dir, rid, from) || [];
        let lastNew = performance.now();
        while (recs.length && recs.length < max.value && !FINAL.has((eng.get(rid) || view).state)) {
          const t = performance.now();
          const ms = Math.min(deadline - t, lastNew + readSettleMs - t);
          if (ms <= 0) break;
          await changeOf(eng, rid, ms, undefined, signal);
          if (signal && signal.aborted) return fault('cancelled', 'the caller went away');
          const next = inboundAfter(dir, rid, from);
          if (next && next.length > recs.length) { recs = next; lastNew = performance.now(); }
        }
      } finally { waiters -= 1; }
    }
    const take = recs.slice(0, max.value);
    const cursor = take.length ? take[take.length - 1].seq : from;
    if (take.length) cursorSet(live ? eng : null, rid, m.reader, cursor);
    const logins = new Map();
    const own = take.length ? ownAccount(selfNow()) : null;
    const subject = eng.get(rid);
    const loginFor = (id, verifiedOwn) => {
      const k = `${id}:${verifiedOwn}`;
      if (!logins.has(k)) logins.set(k, loginOf(handle, id, own, verifiedOwn));
      return logins.get(k);
    };
    const entries = take.map((rec) => {
      const l = loginFor(rec.peer_github, mayLabelOwn(subject, rec));
      return entryOf(rec, { rid, handle, login: l ? l.login : null, own: !!(l && l.own), dir });
    });
    const state = (eng.get(rid) || view).state;
    return { ok: true, entries, cursor, more: recs.length > take.length, state };
  }

  function doSaveFile(eng, m) {
    const rid = String(m.channel_id || '');
    if (!RID_RE.test(rid)) return err('no-channel');
    if (!Number.isSafeInteger(m.seq) || m.seq < 1) return fault('bad-args', 'seq');
    if (typeof m.dest !== 'string' || !m.dest) return fault('bad-args', 'dest');
    try {
      const r = eng.saveFile(rid, { seq: m.seq, dest: m.dest });
      return { ok: true, path: r.path, size: r.size, sha256: r.sha256 };
    } catch (e) {
      const c = e && e.code;
      if (c === 'no-channel') return err('no-channel');
      if (c === 'no-file') return err('not-a-file', 'No received file at that seq.');
      return fault('dest-refused', `${c || 'refused'}: ${(e && e.detail) || ''}`);
    }
  }

  function doList(eng, m) {
    const want = m.state === undefined ? 'open' : m.state;
    if (!LIST_STATES.has(want)) return fault('bad-args', 'state');
    if (m.reader !== undefined && (typeof m.reader !== 'string' || !READER_RE.test(m.reader))) return fault('bad-args', 'reader');
    const views = eng.list();
    const me = selfNow();
    const own = ownAccount(me);
    const seen = new Set(views.map((v) => v.channel_id));
    if (want === 'closed' || want === 'all') {
      for (const [rid, r] of Object.entries(readRows(dir))) {
        const legacy = !seen.has(rid) && isLegacyRow(r);
        if (seen.has(rid) || !RID_RE.test(rid) || (!FINAL.has(r.state) && !legacy)) continue;
        views.push({
          ...(legacy ? { legacy: true } : {}),
          ...(r.to ? { to: r.to } : {}),
          channel_id: rid, role: r.role, peer: r.peer, state: legacy ? 'closed' : r.state, reason: legacy ? 'legacy-needs-reopen' : (r.reason || null), opened: r.opened,
          expires_at: r.expires_at || null, deadline: r.deadline || null, peer_github: r.peer_github ?? null, seq_in: r.seq_in || 0,
          last_ack: r.last_ack || 0, seq_out: r.seq_out || 0, transfers: [], cursors: r.cursors, superseded_by: r.superseded_by || null,
          read_receipts: r.read_receipts === true, peer_read: r.peer_read || 0,
          ...(typeof r.relay === 'string' && RELAY_NAME_RE.test(r.relay) ? { relay: r.relay } : {}),
        });
      }
    }
    const match = (s) => want === 'all' || s === want || (want === 'closed' && s === 'expired');
    const rows = views.filter((v) => match(v.state)).map((v) => {
      const stop = blocked(v);
      const read = m.reader ? (v.cursors ? (Number.isSafeInteger(v.cursors[m.reader]) ? v.cursors[m.reader] : 0) : cursorGet(eng, v.channel_id, m.reader)) : 0;
      const login = loginOf(isHandle(v.peer) ? v.peer : null, v.peer_github, own, mayLabelOwn(v));
      return {
        channel_id: v.channel_id, role: v.role, peer: isHandle(v.peer) ? v.peer : null, peer_github: Number.isSafeInteger(v.peer_github) ? v.peer_github : null,
        ...loginFields(login), ...toOf(v.to),
        state: v.state, ...(v.reason ? { reason: localReason(v.reason).slice(0, 64) } : {}), ...(v.legacy ? { legacy: true } : {}),
        ...(typeof v.relay === 'string' && RELAY_NAME_RE.test(v.relay) ? { relay: v.relay } : {}),
        opened: v.opened || null, ...(FINAL.has(v.state) ? { expires_at: v.expires_at || null } : timesOf(v, v.expires_at || null)),
        unread: Math.max(0, (Number(v.seq_in) || 0) - read), last_ack: Number(v.last_ack) || 0,
        seq_out: Number.isSafeInteger(v.seq_out) && v.seq_out >= 0 ? v.seq_out : 0,
        ...(v.read_receipts === true ? { read_receipts: true, peer_read: Number.isSafeInteger(v.peer_read) && v.peer_read > 0 ? v.peer_read : 0 } : {}),
        transfers: Array.isArray(v.transfers) ? v.transfers : [],
        ...(RID_RE.test(String(v.superseded_by || '')) ? { superseded_by: v.superseded_by } : {}),
        ...(stop ? { warning: stop.detail || stop.error, error: stop.error } : {}),
      };
    });
    return { ok: true, channels: rows, ...where(me) };
  }

  function doClose(eng, m) {
    const v = viewFor(eng, m.channel_id);
    if (!v) return err('no-channel');
    if (m.reason !== undefined && (typeof m.reason !== 'string' || [...m.reason].length > 100)) return fault('bad-args', 'reason');
    const reason = typeof m.reason === 'string' && REASON_RE.test(m.reason) ? m.reason : 'closed';
    try { eng.close(v.channel_id, reason); } catch (e) { return mapEngineError(e && e.code, v, { cliName }); }
    return { ok: true, state: 'closed' };
  }

  const OPS = {
    open: doOpen, join: doJoin, send: doSend, 'send-file': doSendFile, read: doRead,
    'save-file': doSaveFile, list: doList, close: doClose, people: doPeople,
  };

  const reply = (res, status, body) => {
    try { res.writeHead(status, { ...JSON_HEADERS }); res.end(JSON.stringify(body)); } catch { /* empty */ }
  };

  function serve(req, res, path) {
    const p = path || String(req.url || '').split('?')[0];
    const op = CHANNEL_PATHS[p];
    if (!op) return reply(res, 404, { ok: false, error: 'not found' });
    if (!channelCallerAllowed(req)) return reply(res, 403, { ok: false, code: 'local-only' });
    if (req.method !== 'POST') { res.writeHead(405, { ...JSON_HEADERS, allow: 'POST' }); return res.end('{"ok":false,"error":"method"}'); }
    if (!socialAllowed()) return reply(res, 403, { ok: false, error: 'social-off' });
    if (String(req.url || '').includes('?')) return reply(res, 400, { ok: false, code: 'query' });
    const eng = engine();
    if (!eng && op !== 'people') return reply(res, 503, fault('engine-off', 'Collaboration channels are not running on this box.'));
    return new Promise((resolve) => {
      readJsonBody(req, res, (m) => {
        if (!plain(m)) { reply(res, 400, { ok: false, code: 'bad-request' }); resolve(); return; }
        // SAFETY: `by` (pane, agent, verification) is what the box MCP daemon derived from its own socket
        if (req._ttMcp !== true) delete m.by;
        const gone = new AbortController();
        if (typeof res.on === 'function') res.on('close', () => { if (!res.writableFinished) gone.abort(); });
        Promise.resolve()
          .then(() => OPS[op](eng, m, gone.signal))
          .then((out) => reply(res, 200, out), () => reply(res, 200, fault('internal')))
          .then(resolve);
      }, BODY_MAX).then((ran) => { if (!ran) resolve(); });
    });
  }

  return { serve, by: (rid) => byRid.get(rid) || null };
}

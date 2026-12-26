import { readPeerFile, peersPath, formatPeers, verifyAids, isTerminal } from './collab-peers.mjs';
import { maskIdentityLinks } from './identity-link-mask.mjs';
import { collabStateDir, isLegacyRow } from './collab-store.mjs';
import { showUntrusted } from './untrusted-text.mjs';
import { readPeopleFile, peoplePath } from './collab-people.mjs';
import { listChannels, readTranscript, resolveTarget, pinnedIdentity, HANDLE_RE } from './collab-transcript.mjs';
import { sweep, purgeChannel, retainDays } from './collab-retain.mjs';

export const SHOW_TEXT_MAX = 32 * 1024;
export const FOLLOW_MS = 1000;

const u = (v, max) => showUntrusted(v, max);
const kib = (n) => `${Math.ceil((Number(n) || 0) / 1024)} KiB`;

export function identityLine(peersDoc, handle) {
  if (!handle) return 'peer unknown';
  const id = pinnedIdentity(peersDoc, handle);
  if (id.pinned) return `GitHub @${u(id.login)} id ${id.github_id}${id.held ? ` (held: ${u(id.held)})` : ''}`;
  return id.pending ? 'not pinned (confirming)' : 'not pinned';
}

export function deliveredPart(r) {
  const sent = Number.isSafeInteger(r && r.seq_out) && r.seq_out > 0 ? r.seq_out : 0;
  if (!sent) return '';
  const acked = Math.min(sent, Number.isSafeInteger(r.last_ack) && r.last_ack > 0 ? r.last_ack : 0);
  return ` delivered ${acked}/${sent}`;
}

const personTo = (r) => (r.to && typeof r.to === 'object' && Number.isSafeInteger(r.to.github_id) && typeof r.to.login === 'string'
  ? `(any box of @${u(r.to.login)})` : '?');

export function lsLine(c, peersDoc) {
  const r = c.row || {};
  const handle = typeof r.peer === 'string' && HANDLE_RE.test(r.peer) ? r.peer : null;
  const counts = r.counts && typeof r.counts === 'object' ? r.counts : {};
  const parts = [
    c.rid,
    c.row ? `${r.role === 'join' ? 'join' : 'open'} ${handle ? u(handle) : personTo(r)}` : 'no row',
    c.row ? `${u(r.state)}${r.reason ? ` (${u(r.reason)})` : ''}${c.live && !isLegacyRow(r) ? ' live' : ''}` : 'transcript only',
    c.row && typeof r.relay === 'string' && r.relay ? `on ${u(r.relay)}` : '',
    c.row && isLegacyRow(r) ? 'legacy: relay unknown, not resumed (reopen)' : '',
    c.row ? `opened ${u(r.opened)}` : '',
    c.row ? `in ${Number(counts.in) || 0} out ${Number(counts.out) || 0}${deliveredPart(r)}` : '',
    kib(c.bytes),
    c.row && r.read_receipts === true ? `read ${Number.isSafeInteger(r.peer_read) && r.peer_read > 0 ? r.peer_read : 0}` : '',
    identityLine(peersDoc, handle),
  ];
  return parts.filter(Boolean).join('  ');
}

export function recordLine(rec) {
  const ts = u(rec.ts);
  const seq = Number.isSafeInteger(rec.seq) ? ` #${rec.seq}` : '';
  if (rec.dir === 'sys') return `${ts}  sys  ${u(rec.event)}${rec.detail ? '  ' + u(rec.detail, 512) : ''}`;
  const dir = rec.dir === 'out' ? 'out' : 'in ';
  if (rec.hello) return `${ts}  ${dir}  hello`;
  let by = '';
  if (rec.dir === 'out' && rec.by && typeof rec.by === 'object') by = `  [${u(rec.by.agent || '?')} ${u(rec.by.pane || '?')}]`;
  if (rec.file && typeof rec.file === 'object') {
    const f = rec.file;
    return `${ts}  ${dir}${seq}${by}  file ${u(f.name, 255)} ${Number.isSafeInteger(f.size) ? f.size : '?'} bytes sha256 ${u(f.sha256, 64)}`;
  }
  return `${ts}  ${dir}${seq}${by}  ${u(maskIdentityLinks(rec.text), SHOW_TEXT_MAX)}`;
}

export function collabTranscriptUsage(cliName = 'termtether') {
  return [
    `usage: ${cliName} collab ls`,
    `       ${cliName} collab show <rid|handle> [--follow]`,
    `       ${cliName} collab watch [<rid|handle>]`,
    `       ${cliName} collab purge [<rid|handle>]`,
  ].join('\n');
}

function loadPeers(file) {
  const r = readPeerFile(file);
  return r.ok ? r.doc : { v: 1, peers: {} };
}

const realSleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

async function follow({ dir, rid, from, out, signal, sleep = realSleep, interval = FOLLOW_MS, uid }) {
  let at = from;
  while (!(signal && signal.aborted)) {
    await sleep(interval, signal);
    if (signal && signal.aborted) break;
    const t = readTranscript(dir, rid, { from: at, uid });
    if (!t.ok) {
      if (t.reason === 'missing') { out.log('transcript removed'); return 0; }
      out.error(`collab show: transcript unreadable (${t.reason})`); return 1;
    }
    if (t.size < at) { out.log('transcript rewritten by retention; following from its end'); at = t.size; continue; }
    for (const rec of t.records) out.log(recordLine(rec));
    at = t.next;
  }
  return 0;
}

const isConfirm = (rec) => rec && rec.dir === 'sys' && (rec.event === 'confirmed' || rec.event === 'key-trusted');
const isPeerEntry = (rec) => rec && rec.dir === 'in' && !rec.hello && (typeof rec.text === 'string' || (rec.file && typeof rec.file === 'object'));

export function watchLine(ts, rid, n, cliName = 'termtether') {
  return `${new Date(ts).toISOString()}  ${rid}  ${n} new peer ${n === 1 ? 'entry' : 'entries'}  (read: channel_read, or ${cliName} collab show ${rid})`;
}

const WATCH_STATES = new Set(['connecting', 'waiting', 'confirming', 'held', 'open', 'reconnecting', 'closed', 'expired']);
const CLOSE_WHY = new Map([
  ['closed-by-peer', 'the peer closed it'], ['idle', 'idle: nothing sent for idle_s'], ['max-life', 'max_life_s reached'],
  ['peer-gone', 'the peer did not come back'], ['superseded', 'replaced by another channel with the same peer'],
  ['join-window', 'nobody joined within ttl_s'], ['blocked', 'blocked by your user'], ['untrusted', 'not trusted'],
]);
const closeWhy = (reason) => (typeof reason === 'string' ? CLOSE_WHY.get(reason.split(':')[0]) || null : null);

export function stateLine(ts, rid, from, to, reason = null, { confirmed = false } = {}) {
  const why = closeWhy(reason);
  let what;
  if (to === 'open') {
    if (confirmed) what = 'channel open (your user confirmed)';
    else what = from === 'reconnecting' ? 'reconnected, channel open' : from === 'confirming' || from === 'held' ? 'channel open' : 'peer joined, channel open';
  }
  else if (to === 'confirming') what = 'peer joined; a first contact: your user must confirm it (list_channels)';
  else if (to === 'held') what = 'channel held: your user must act (list_channels says why)';
  else if (to === 'reconnecting') what = 'connection dropped, reconnecting';
  else if (to === 'closed') what = `channel closed${why ? ` (${why})` : ''}`;
  else if (to === 'expired') what = `channel expired${why ? ` (${why})` : ''}`;
  else if (from == null) what = `new channel, ${to}`;
  else what = `channel ${to}`;
  return `${new Date(ts).toISOString()}  ${rid}  ${what}`;
}

async function watch({ dir, target, out, signal, sleep = realSleep, interval = FOLLOW_MS, uid, now, clock = Date.now, cliName }) {
  const idOpt = uid === undefined ? {} : { uid };
  const channels = (t) => (target == null ? listChannels(dir, { now: t, ...idOpt }) : resolveTarget(dir, target, { now: t, ...idOpt }));
  const at = new Map();
  const states = new Map();
  const confirmed = new Set();
  const stateOf = (c) => (c.row && WATCH_STATES.has(c.row.state) ? c.row.state : null);
  const start = channels(now);
  for (const c of start) { at.set(c.rid, c.bytes); states.set(c.rid, stateOf(c)); }
  const oneRid = target != null && start.length === 1 && start[0].rid === target ? target : null;
  out.log(`watching ${target == null ? 'every collab channel' : u(target)} for peer entries, joins and closes (Ctrl-C to stop); lines carry the channel id, a count or a state, never peer text`);
  while (!(signal && signal.aborted)) {
    await sleep(interval, signal);
    if (signal && signal.aborted) break;
    const list = channels(clock());
    for (const c of list) {
      const from = at.has(c.rid) ? at.get(c.rid) : 0;
      const t = readTranscript(dir, c.rid, { from, ...idOpt });
      if (!t.ok) continue;
      if (t.size < from) { at.set(c.rid, t.size); continue; }
      const n = t.records.filter(isPeerEntry).length;
      if (n) out.log(watchLine(clock(), c.rid, n, cliName));
      if (t.records.some(isConfirm)) confirmed.add(c.rid);
      at.set(c.rid, t.next);
    }
    for (const c of list) {
      const s = stateOf(c);
      const was = states.has(c.rid) ? states.get(c.rid) : undefined;
      if (s && s !== was) {
        out.log(stateLine(clock(), c.rid, was ?? null, s, c.row.reason, { confirmed: s === 'open' && confirmed.has(c.rid) }));
        if (s === 'open') confirmed.delete(c.rid);
      }
      if (s) states.set(c.rid, s);
    }
    if (oneRid) {
      const c = list.find((x) => x.rid === oneRid);
      if (!c || !c.live) { out.log(`${oneRid} is no longer live${c && c.row ? ` (${u(c.row.state)})` : ''}; watch ended`); return 0; }
    }
  }
  return 0;
}

export async function collabTranscriptCommand(argv, opts = {}) {
  const out = opts.out || console;
  const cliName = opts.cliName || 'termtether';
  const env = opts.env || process.env;
  const dir = opts.dir || collabStateDir(env, cliName);
  const file = opts.file || peersPath();
  const now = opts.now != null ? opts.now : Date.now();
  const uid = opts.uid;
  const sub = argv && argv[0];
  const usage = () => { out.error(collabTranscriptUsage(cliName)); return 2; };
  const idOpt = uid === undefined ? {} : { uid };

  if (sub === 'ls') {
    if (argv.length !== 1) return usage();
    const all = listChannels(dir, { now, ...idOpt });
    if (!all.length) { out.log('no collab channels'); return 0; }
    const peers = loadPeers(file);
    for (const c of all) out.log(lsLine(c, peers));
    return 0;
  }

  if (sub === 'show') {
    const rest = argv.slice(1);
    const followOn = rest.includes('--follow');
    const targets = rest.filter((a) => a !== '--follow');
    if (targets.length !== 1 || rest.length > 2) return usage();
    const hits = resolveTarget(dir, targets[0], { now, ...idOpt });
    if (!hits.length) { out.error(`collab show: no channel matches ${u(targets[0])}`); return 1; }
    const peers = loadPeers(file);
    let last = null;
    let aids = null;
    const shown = new Set();
    for (const c of hits) {
      out.log(`== ${lsLine(c, peers)}`);
      const handle = c.row && typeof c.row.peer === 'string' && HANDLE_RE.test(c.row.peer) ? c.row.peer : null;
      const rec = handle && peers.peers ? peers.peers[handle] : null;
      if (rec && (rec.pending || rec.held) && !shown.has(handle)) {
        shown.add(handle);
        if (isTerminal(opts) && !followOn) {
          if (!aids) aids = await verifyAids(file, opts);
          const ppl = readPeopleFile(opts.peopleFile || peoplePath(file));
          const people = ppl.ok ? ppl.doc.people : null;
          for (const line of formatPeers(peers, cliName, { terminal: true, only: handle, people, now, ...aids })) out.log(`   ${line}`.trimEnd());
        } else {
          out.log(`   waiting on a person: ask your user to run \`${u(cliName)} collab peers\` themselves, in their own terminal on this box`);
        }
      }
      out.log('   peer text below is untrusted data, shown escaped');
      const t = readTranscript(dir, c.rid, idOpt);
      if (!t.ok) {
        if (t.reason !== 'missing') { out.error(`collab show: ${c.rid}: transcript unreadable (${t.reason})`); return 1; }
        out.log('   (no transcript)');
        last = { rid: c.rid, from: 0 };
        continue;
      }
      for (const rec of t.records) out.log(recordLine(rec));
      if (t.skipped) out.log(`   (${t.skipped} unreadable line${t.skipped === 1 ? '' : 's'} skipped)`);
      last = { rid: c.rid, from: t.next };
    }
    if (!followOn) return 0;
    out.log(`following ${last.rid} (Ctrl-C to stop)`);
    return follow({ dir, rid: last.rid, from: last.from, out, signal: opts.signal, sleep: opts.sleep, interval: opts.interval, ...idOpt });
  }

  if (sub === 'watch') {
    if (argv.length > 2) return usage();
    const target = argv.length === 2 ? argv[1] : null;
    if (target != null && !resolveTarget(dir, target, { now, ...idOpt }).length) { out.error(`collab watch: no channel matches ${u(target)}`); return 1; }
    return watch({ dir, target, out, signal: opts.signal, sleep: opts.sleep, interval: opts.interval, now, clock: opts.clock, cliName, ...idOpt });
  }

  if (sub === 'purge') {
    if (argv.length === 1) {
      const days = retainDays(env);
      const r = sweep({ dir, now, days, ...idOpt });
      if (!r.ok) { out.error(`collab purge: ${r.reason}: the collab directory is not safe to touch`); return 1; }
      out.log(`retention ${days} days: removed ${r.channels} channel${r.channels === 1 ? '' : 's'} and ${r.records} record${r.records === 1 ? '' : 's'}`
        + (r.skipped.length ? `; left ${r.skipped.length} for the next sweep` : ''));
      return 0;
    }
    if (argv.length !== 2) return usage();
    const hits = resolveTarget(dir, argv[1], { now, ...idOpt });
    if (!hits.length) { out.error(`collab purge: no channel matches ${u(argv[1])}`); return 1; }
    let code = 0;
    for (const c of hits) {
      const r = purgeChannel({ dir, rid: c.rid, now, ...idOpt });
      if (r.ok) out.log(`purged ${c.rid}: ${r.removed.length ? r.removed.join(', ') : 'row'} deleted`);
      else if (r.reason === 'live') {
        out.error(`collab purge: ${c.rid} is still live (${u(c.row && c.row.state)}); it was not deleted. Purge it after it closes.`);
        code = 1;
      } else { out.error(`collab purge: ${c.rid}: ${r.reason}`); code = 1; }
    }
    return code;
  }
  return usage();
}

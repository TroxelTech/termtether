import { createHash } from 'node:crypto';
import {
  FILE_MAX_BYTES, CHANNEL_RECV_MAX_BYTES, QUARANTINE_MAX_BYTES,
  createPartial, writeAt, finalizePartial, discardPartial, removeStored, quarantineBytes, sweepPartials,
} from './collab-quarantine.mjs';
import { readChunk, closeSource } from './collab-file-source.mjs';
import { decodeChunk, chunkFrame, fileEndFrame, fileBadFrame, resumeFrame, CHUNK_RAW_MAX } from './collab-wire.mjs';

export const TRANSFERS_MAX = 2;
export const FILE_BUF_HIGH = 8 * 1024 * 1024;
export const CHUNKS_PER_TURN = 32;
export const DRAIN_POLL_MS = 15;
const CLOSED_IDS_MAX = 256;

export const DEFAULT_LIMITS = Object.freeze({ file: FILE_MAX_BYTES, channel: CHANNEL_RECV_MAX_BYTES, total: QUARANTINE_MAX_BYTES });

export function createTransfers(ctx) {
  const limits = { ...DEFAULT_LIMITS, ...(ctx.limits || {}) };
  const uid = ctx.uid;

  function init(ch) {
    ch.seqSeen = ch.seqSeen || 0;
    ch.doneAbove = new Set();
    ch.filesIn = new Map();
    ch.filesOut = new Map();
    ch.filesInBytes = ch.filesInBytes || 0;
    ch.closedIds = new Set();
    ch.badToSend = [];
    ch.preparing = 0;
  }

  const closeId = (ch, id) => {
    ch.closedIds.add(id);
    if (ch.closedIds.size > CLOSED_IDS_MAX) ch.closedIds.delete(ch.closedIds.values().next().value);
  };
  const reserved = (ch) => [...ch.filesIn.values()].reduce((a, t) => a + (t.size - t.received), 0);
  const inFlight = (ch) => [...ch.filesIn.values()].reduce((a, t) => a + t.size, 0);
  const reservedAll = () => ctx.channels().reduce((a, c) => a + (c.filesIn ? reserved(c) : 0), 0);
  const peerFields = (ch) => ({ peer: ch.peer, peer_github: ch.identity.githubId, peer_key: ch.identity.keyFp });

  function badRecord(ch, { seq, id, name, size, sha256 }, reason) {
    const file = { bad: String(reason).slice(0, 64) };
    if (name != null) file.name = name;
    if (size != null) file.size = size;
    if (sha256 != null) file.sha256 = sha256;
    return ctx.record(ch, { dir: 'in', seq, id, ...peerFields(ch), file });
  }

  function refuseIn(ch, f, reason) {
    closeId(ch, f.id);
    ctx.sendFrame(ch, fileBadFrame(f.id, reason));
    if (!badRecord(ch, f, reason)) return;
    ctx.markDone(ch, f.seq);
  }

  function failIn(ch, t, reason, { tell = true } = {}) {
    discardPartial(t);
    ch.filesIn.delete(t.id);
    closeId(ch, t.id);
    if (tell) ctx.sendFrame(ch, fileBadFrame(t.id, reason));
    ctx.emit('file-failed', { channel_id: ch.rid, dir: 'in', seq: t.seq, id: t.id, reason });
    if (!badRecord(ch, t, reason)) return;
    ctx.markDone(ch, t.seq);
  }

  function onFile(ch, f) {
    if (f.seq <= ch.seqSeen) {
      const t = ch.filesIn.get(f.id);
      if (t && t.seq === f.seq) {
        if (t.size !== f.size || t.sha256 !== f.sha256 || t.name !== f.name) { failIn(ch, t, 'changed'); ctx.reject(ch, 'file-changed'); return; }
        ctx.sendFrame(ch, resumeFrame(t.id, t.received));
        return;
      }
      ctx.ack(ch);
      return;
    }
    if (f.seq !== ch.seqSeen + 1) { ctx.reject(ch, 'out-of-order'); return; }
    ch.seqSeen = f.seq;
    if (ch.filesIn.has(f.id) || ch.filesOut.has(f.id) || ch.closedIds.has(f.id)) { refuseIn(ch, f, 'dup-id'); return; }
    if (f.size > limits.file) { refuseIn(ch, f, 'too-large'); return; }
    if (ch.filesIn.size >= TRANSFERS_MAX) { refuseIn(ch, f, 'too-many'); return; }
    if (ch.filesInBytes + inFlight(ch) + f.size > limits.channel) { refuseIn(ch, f, 'quota'); return; }
    if (quarantineBytes(ctx.dir) + reservedAll() + f.size > limits.total) { refuseIn(ch, f, 'quota'); return; }
    const p = createPartial(ctx.dir, ch.rid, f.seq, f.name, { uid });
    if (!p.ok) { refuseIn(ch, f, 'store'); return; }
    const t = {
      id: f.id, seq: f.seq, name: f.name, size: f.size, sha256: f.sha256, mime: f.mime || null, replyTo: f.reply_to || null,
      fd: p.fd, partial: p.partial, final: p.final, stored: p.stored, received: 0, hash: createHash('sha256'),
    };
    ch.filesIn.set(t.id, t);
    ctx.persist(ch);
    ctx.armIdle(ch);
    ctx.sendFrame(ch, resumeFrame(t.id, 0));
  }

  function inFor(ch, id) {
    const t = ch.filesIn.get(id);
    if (t) return t;
    if (!ch.closedIds.has(id)) ctx.reject(ch, 'unknown-file');
    return null;
  }

  function onChunk(ch, f) {
    const t = inFor(ch, f.id);
    if (!t) return;
    const buf = decodeChunk(f.data);
    if (!buf) { failIn(ch, t, 'malformed'); return; }
    if (f.off !== t.received) { failIn(ch, t, 'out-of-order'); ctx.reject(ch, 'chunk-order'); return; }
    if (t.received + buf.length > t.size) { failIn(ch, t, 'over-size'); return; }
    if (!writeAt(t.fd, buf, f.off)) { failIn(ch, t, 'store'); return; }
    t.hash.update(buf);
    t.received += buf.length;
    ctx.armIdle(ch);
  }

  function onFileEnd(ch, f) {
    const t = inFor(ch, f.id);
    if (!t) return;
    if (t.received !== t.size) { failIn(ch, t, 'size'); return; }
    if (t.hash.digest('hex') !== t.sha256) { failIn(ch, t, 'hash'); return; }
    if (!finalizePartial(t)) { failIn(ch, t, 'store'); return; }
    ch.filesIn.delete(t.id);
    closeId(ch, t.id);
    const file = { name: t.name, size: t.size, sha256: t.sha256, stored: t.stored, ...(t.mime ? { mime: t.mime } : {}) };
    const rec = { dir: 'in', seq: t.seq, id: t.id, ...peerFields(ch), file, ...(t.replyTo ? { reply_to: t.replyTo } : {}) };
    if (!ctx.record(ch, rec)) { removeStored(t.final); return; }
    // SAFETY: only a finished file is charged to the channel's quota. A partial is charged while it is in
    ch.filesInBytes += t.size;
    ctx.markDone(ch, t.seq);
    ctx.armIdle(ch);
    ctx.emit('file', {
      channel_id: ch.rid, peer: ch.peer, peer_github: ch.identity.githubId, peer_key: ch.identity.keyFp,
      seq: t.seq, id: t.id, name: t.name, size: t.size, sha256: t.sha256, path: t.final, reply_to: t.replyTo,
    });
  }

  function addOutbound(ch, t) {
    ch.filesOut.set(t.id, { ...t, phase: 'announce', off: 0, sentMax: 0 });
  }

  function abortOut(ch, t, reason, { tell = true } = {}) {
    closeSource(t.fd);
    t.fd = null;
    ch.filesOut.delete(t.id);
    closeId(ch, t.id);
    if (tell) ctx.sendFrame(ch, fileBadFrame(t.id, reason));
    ctx.note(ch, 'file-bad', `out seq=${t.seq} ${reason}`);
    ctx.emit('file-failed', { channel_id: ch.rid, dir: 'out', seq: t.seq, id: t.id, reason });
  }

  function onAnnounced(ch, f) {
    const t = ch.filesOut.get(f.id);
    if (!t) {
      ctx.sendFrame(ch, fileBadFrame(f.id, 'aborted'));
      ctx.note(ch, 'file-bad', `out seq=${f.seq} aborted`);
      return;
    }
    if (t.phase === 'announce') t.phase = 'await-resume';
  }

  function onResume(ch, f) {
    const t = ch.filesOut.get(f.id);
    if (!t) { if (!ch.closedIds.has(f.id)) ctx.reject(ch, 'unknown-file'); return; }
    if (t.phase !== 'await-resume') { ctx.reject(ch, 'out-of-order'); return; }
    if (f.off > t.size || f.off > t.sentMax) { abortOut(ch, t, 'bad-resume'); ctx.reject(ch, 'bad-resume'); return; }
    t.off = f.off;
    t.phase = 'streaming';
    pumpFiles(ch);
  }

  const bufferedOf = (ch) => {
    try { return ch.link && typeof ch.link.buffered === 'function' ? Number(ch.link.buffered()) || 0 : 0; } catch { return 0; }
  };

  function pumpFiles(ch) {
    ctx.untimer(ch, 'fpump');
    if (ch.trustReview || ch.state !== 'open' || !ch.link) return;
    let budget = CHUNKS_PER_TURN;
    let sent = false;
    for (;;) {
      const live = [...ch.filesOut.values()].filter((t) => t.phase === 'streaming');
      if (!live.length) break;
      if (bufferedOf(ch) > FILE_BUF_HIGH) { ctx.timer(ch, 'fpump', DRAIN_POLL_MS, () => pumpFiles(ch)); break; }
      if (budget <= 0) { ctx.timer(ch, 'fpump', 0, () => pumpFiles(ch)); break; }
      for (const t of live) {
        if (t.off >= t.size) {
          if (!ctx.sendFrame(ch, fileEndFrame(t.id))) return;
          t.phase = 'end-sent';
          continue;
        }
        const want = Math.min(CHUNK_RAW_MAX, t.size - t.off);
        const bytes = readChunk(t.fd, t.off, want);
        if (!bytes || bytes.length !== want) { abortOut(ch, t, 'read-error'); continue; }
        if (!ctx.sendFrame(ch, chunkFrame(t.id, t.off, bytes))) return;
        t.off += bytes.length;
        t.sentMax = Math.max(t.sentMax, t.off);
        budget -= 1;
        sent = true;
      }
    }
    if (sent) ctx.armIdle(ch);
  }

  function onAcked(ch, seq) {
    for (const t of [...ch.filesOut.values()]) {
      if (t.seq > seq) continue;
      if (t.phase !== 'end-sent' && t.sentMax < t.size) { abortOut(ch, t, 'acked-early', { tell: false }); continue; }
      closeSource(t.fd);
      t.fd = null;
      ch.filesOut.delete(t.id);
      closeId(ch, t.id);
      ctx.note(ch, 'file-done', `out seq=${t.seq} ${t.size} bytes`);
      ctx.emit('file-sent', { channel_id: ch.rid, seq: t.seq, id: t.id, size: t.size, sha256: t.sha256 });
    }
  }

  function onFileBad(ch, f) {
    const tin = ch.filesIn.get(f.id);
    if (tin) { failIn(ch, tin, `peer:${f.reason}`, { tell: false }); return; }
    const tout = ch.filesOut.get(f.id);
    if (tout) { abortOut(ch, tout, `peer:${f.reason}`, { tell: false }); return; }
    if (!ch.closedIds.has(f.id)) ctx.reject(ch, 'unknown-file');
  }

  function onDrop(ch) {
    if (!ch.filesOut) return;
    ctx.untimer(ch, 'fpump');
    for (const t of ch.filesOut.values()) t.phase = 'announce';
  }

  function onOpen(ch) {
    for (const id of ch.badToSend.splice(0)) ctx.sendFrame(ch, fileBadFrame(id, 'receiver-restart'));
    pumpFiles(ch);
  }

  function onFinish(ch) {
    if (!ch.filesIn) return;
    for (const t of ch.filesIn.values()) discardPartial(t);
    for (const t of ch.filesOut.values()) closeSource(t.fd);
    ch.filesIn.clear();
    ch.filesOut.clear();
    ch.badToSend = [];
  }

  function onShutdown(ch) {
    if (!ch.filesIn) return;
    for (const t of ch.filesIn.values()) discardPartial(t);
    for (const t of ch.filesOut.values()) closeSource(t.fd);
  }

  function restore(ch, row) {
    const seen = Number.isSafeInteger(row.seq_seen) && row.seq_seen >= ch.seqIn ? row.seq_seen : ch.seqIn;
    ch.seqSeen = seen;
    ch.filesInBytes = Number.isSafeInteger(row.files_in_bytes) && row.files_in_bytes >= 0 ? row.files_in_bytes : 0;
    const lost = Array.isArray(row.files_in) ? row.files_in.filter((x) => x && Number.isSafeInteger(x.seq) && typeof x.id === 'string' && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(x.id)) : [];
    sweepPartials(ctx.dir, ch.rid, { uid });
    for (const x of lost) {
      closeId(ch, x.id);
      ch.badToSend.push(x.id);
      ctx.record(ch, { dir: 'in', seq: x.seq, id: x.id, peer: ch.peer, file: { bad: 'receiver-restart' } });
    }
    ch.seqIn = seen;
  }

  function restoreOutbound(ch, frames) {
    for (const f of frames) if (f.t === 'file') closeId(ch, f.id);
  }

  const rowFields = (ch) => ({
    seq_seen: ch.seqSeen,
    files_in: ch.filesIn ? [...ch.filesIn.values()].map((t) => ({ seq: t.seq, id: t.id })) : [],
    files_in_bytes: ch.filesInBytes || 0,
  });

  const view = (ch) => (ch.filesIn ? [
    ...[...ch.filesOut.values()].map((t) => ({ dir: 'out', id: t.id, seq: t.seq, size: t.size, sent: t.sentMax, phase: t.phase })),
    ...[...ch.filesIn.values()].map((t) => ({ dir: 'in', id: t.id, seq: t.seq, size: t.size, received: t.received, stored: t.stored })),
  ] : []);

  const inFlightOut = (ch) => ch.filesOut.size + ch.preparing;

  function onFrame(ch, f) {
    switch (f.t) {
      case 'file': onFile(ch, f); return;
      case 'chunk': onChunk(ch, f); return;
      case 'file_end': onFileEnd(ch, f); return;
      case 'file_bad': onFileBad(ch, f); return;
      case 'resume': onResume(ch, f); return;
      default: ctx.reject(ch, 'unknown-type');
    }
  }

  return {
    limits, init, onFrame, addOutbound, onAnnounced, onAcked, onDrop, onOpen, onFinish, onShutdown, restore, restoreOutbound,
    rowFields, view, inFlightOut, pumpFiles,
  };
}

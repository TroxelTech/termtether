
export const CAPS_LABEL = 'collab-caps';
export const READ_RECEIPTS_KEY = 'collab.readReceipts';
export const CAP_READ = 'read';
export const CAPS_FRAME_MAX = 256;
export const CAPS_MAX = 8;
const CAP_RE = /^[a-z][a-z0-9-]{0,15}$/;

export const capsFrame = (caps) => JSON.stringify({ t: 'caps', v: 1, caps: [...caps] });
export const readFrame = (seq) => JSON.stringify({ t: 'read', v: 1, seq });

const exactKeys = (o, keys) => {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => k.includes(x));
};

export function parseCapsFrame(raw) {
  if (typeof raw !== 'string' || raw.length > CAPS_FRAME_MAX) return null;
  let o;
  try { o = JSON.parse(raw); } catch { return null; }
  if (!o || typeof o !== 'object' || Array.isArray(o) || o.v !== 1) return null;
  if (o.t === 'caps') {
    if (!exactKeys(o, ['t', 'v', 'caps']) || !Array.isArray(o.caps) || o.caps.length > CAPS_MAX) return null;
    if (!o.caps.every((c) => typeof c === 'string' && CAP_RE.test(c))) return null;
    return { t: 'caps', caps: [...new Set(o.caps)] };
  }
  if (o.t === 'read') {
    if (!exactKeys(o, ['t', 'v', 'seq']) || !Number.isSafeInteger(o.seq) || o.seq < 0) return null;
    return { t: 'read', seq: o.seq };
  }
  return null;
}

export function maxCursor(cursors) {
  let m = 0;
  if (!cursors || typeof cursors !== 'object') return 0;
  for (const v of Object.values(cursors)) if (Number.isSafeInteger(v) && v > m) m = v;
  return m;
}

export function acceptRead(seq, { negotiated, seqOut, peerRead }) {
  if (!negotiated || !Number.isSafeInteger(seq) || seq < 0) return null;
  if (seq > (Number(seqOut) || 0) || seq <= (Number(peerRead) || 0)) return null;
  return seq;
}


export function parseRtp(buf) {
  if (!buf || buf.length < 12) return null;
  const b0 = buf[0], b1 = buf[1];
  if ((b0 >> 6) !== 2) return null;
  const pt = b1 & 0x7f;
  if (pt >= 72 && pt <= 76) return null;
  const cc = b0 & 0x0f;
  let off = 12 + cc * 4;
  if (buf.length < off) return null;
  if (b0 & 0x10) {
    if (buf.length < off + 4) return null;
    off += 4 + ((buf[off + 2] << 8) | buf[off + 3]) * 4;
    if (buf.length < off) return null;
  }
  let end = buf.length;
  if (b0 & 0x20) {
    const pad = buf[buf.length - 1];
    if (pad < 1 || pad > end - off) return null;
    end -= pad;
  }
  return {
    pt,
    marker: !!(b1 & 0x80),
    seq: (buf[2] << 8) | buf[3],
    ts: ((buf[4] << 24) | (buf[5] << 16) | (buf[6] << 8) | buf[7]) >>> 0,
    ssrc: ((buf[8] << 24) | (buf[9] << 16) | (buf[10] << 8) | buf[11]) >>> 0,
    payload: buf.subarray(off, end),
  };
}

export function createRtpSender({ pt, ssrc, samples, rand = Math.random }) {
  let seq = Math.floor(rand() * 0x10000) & 0xffff;
  let ts = Math.floor(rand() * 0x100000000) >>> 0;
  let first = true;
  return {
    packet(payload) {
      const p = Buffer.alloc(12 + payload.length);
      p[0] = 0x80;
      p[1] = (pt & 0x7f) | (first ? 0x80 : 0);
      first = false;
      p.writeUInt16BE(seq, 2);
      p.writeUInt32BE(ts, 4);
      p.writeUInt32BE(ssrc >>> 0, 8);
      Buffer.from(payload.buffer, payload.byteOffset, payload.length).copy(p, 12);
      seq = (seq + 1) & 0xffff;
      ts = (ts + samples) >>> 0;
      return p;
    },
  };
}

export const MAX_VOICE_SDP = 16 * 1024;
export function audioSection(sdp) {
  const s = String(sdp || '');
  if (!s || s.length > MAX_VOICE_SDP) return null;
  const parts = s.split(/\r?\nm=/);
  const sec = parts.slice(1).find((p) => p.startsWith('audio '));
  if (!sec) return null;
  const mid = (/\r?\na=mid:([A-Za-z0-9_.-]{1,32})\r?(?:\n|$)/.exec(sec) || [])[1] || '';
  if (!mid) return null;
  let opusPt = -1, pcmuPt = -1;
  for (const m of sec.matchAll(/a=rtpmap:(\d{1,3}) ([A-Za-z0-9-]+)\/(\d+)/g)) {
    const pt = Number(m[1]), name = m[2].toLowerCase();
    if (pt > 127) continue;
    if (name === 'opus' && m[3] === '48000' && opusPt < 0) opusPt = pt;
    if (name === 'pcmu' && m[3] === '8000' && pcmuPt < 0) pcmuPt = pt;
  }
  const mline = (/^audio \d+ \S+ ([\d ]+)/.exec(sec) || [])[1] || '';
  if (pcmuPt < 0 && mline.split(' ').includes('0')) pcmuPt = 0;
  if (opusPt < 0) return null;
  return { mid, opusPt, pcmuPt };
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = (r & 0x80000000) ? ((r << 1) ^ 0x04c11db7) : (r << 1);
    t[i] = r >>> 0;
  }
  return t;
})();
export function oggCrc(buf) {
  let crc = 0;
  for (let i = 0; i < buf.length; i++) crc = ((crc << 8) ^ CRC[((crc >>> 24) ^ buf[i]) & 0xff]) >>> 0;
  return crc >>> 0;
}

export function oggPage({ data, granule = 0n, serial, seq, bos = false, eos = false }) {
  const segs = [];
  let n = data.length;
  while (n >= 255) { segs.push(255); n -= 255; }
  segs.push(n);
  if (segs.length > 255) throw new Error('ogg packet too large for one page');
  const h = Buffer.alloc(27 + segs.length);
  h.write('OggS', 0, 'ascii');
  h[4] = 0;
  h[5] = (bos ? 0x02 : 0) | (eos ? 0x04 : 0);
  h.writeBigInt64LE(BigInt(granule), 6);
  h.writeUInt32LE(serial >>> 0, 14);
  h.writeUInt32LE(seq >>> 0, 18);
  h.writeUInt32LE(0, 22);
  h[26] = segs.length;
  for (let i = 0; i < segs.length; i++) h[27 + i] = segs[i];
  const page = Buffer.concat([h, Buffer.from(data.buffer, data.byteOffset, data.length)]);
  page.writeUInt32LE(oggCrc(page), 22);
  return page;
}

export function opusSamples(pkt) {
  if (!pkt || !pkt.length) return 0;
  const toc = pkt[0];
  const cfg = toc >> 3;
  let per;
  if (cfg < 12) per = [480, 960, 1920, 2880][cfg & 3];
  else if (cfg < 16) per = [480, 960][cfg & 1];
  else per = [120, 240, 480, 960][cfg & 3];
  const code = toc & 3;
  let frames = code === 0 ? 1 : (code === 3 ? (pkt.length > 1 ? pkt[1] & 0x3f : 0) : 2);
  const total = per * frames;
  return total > 5760 ? 0 : total;
}

export function createOggOpusWriter({ serial = (Math.random() * 0x100000000) >>> 0 } = {}) {
  let seq = 0, granule = 0n, ended = false;
  const head = Buffer.alloc(19);
  head.write('OpusHead', 0, 'ascii');
  head[8] = 1;
  head[9] = 1;
  head.writeUInt16LE(0, 10);
  head.writeUInt32LE(48000, 12);
  head.writeInt16LE(0, 16);
  head[18] = 0;
  const vendor = Buffer.from('termtether', 'ascii');
  const tags = Buffer.alloc(8 + 4 + vendor.length + 4);
  tags.write('OpusTags', 0, 'ascii');
  tags.writeUInt32LE(vendor.length, 8);
  vendor.copy(tags, 12);
  tags.writeUInt32LE(0, 12 + vendor.length);
  return {
    header() {
      return Buffer.concat([
        oggPage({ data: head, granule: 0n, serial, seq: seq++, bos: true }),
        oggPage({ data: tags, granule: 0n, serial, seq: seq++ }),
      ]);
    },
    packet(opus) {
      if (ended) return null;
      const n = opusSamples(opus);
      if (!n) return null;
      granule += BigInt(n);
      return oggPage({ data: opus, granule, serial, seq: seq++ });
    },
    end() {
      if (ended) return null;
      ended = true;
      return oggPage({ data: Buffer.alloc(0), granule, serial, seq: seq++, eos: true });
    },
  };
}

export function muLaw(sample) {
  let s = sample | 0;
  const sign = s < 0 ? 0x80 : 0;
  if (sign) s = -s;
  if (s > 32635) s = 32635;
  s += 0x84;
  let exp = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exp > 0; exp--, mask >>= 1);
  const man = (s >> (exp + 3)) & 0x0f;
  return (~(sign | (exp << 4) | man)) & 0xff;
}

export const PCMU_FRAME = 160;
export function createPcmuFramer() {
  let rest = Buffer.alloc(0);
  return {
    push(chunk) {
      const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      const whole = Math.floor(buf.length / (2 * PCMU_FRAME)) * 2 * PCMU_FRAME;
      const out = [];
      for (let off = 0; off < whole; off += 2 * PCMU_FRAME) {
        const f = Buffer.alloc(PCMU_FRAME);
        for (let i = 0; i < PCMU_FRAME; i++) f[i] = muLaw(buf.readInt16LE(off + 2 * i));
        out.push(f);
      }
      rest = Buffer.from(buf.subarray(whole));
      return out;
    },
  };
}

const CID_OK = /^[A-Za-z0-9._-]{1,64}$/;
const turnOpts = (m) => ({ say: m.say === true, auto: m.auto === true, pauseMs: Number.isFinite(m.pauseMs) ? m.pauseMs : null });
export function parseVoiceFrame(m) {
  if (!m || typeof m !== 'object' || m.type !== 'voice') return null;
  if (m.op === 'stop') return { op: 'stop' };
  if (m.op === 'rec') return typeof m.on === 'boolean' ? { op: 'rec', on: m.on, ...turnOpts(m) } : null;
  if (m.op !== 'offer') return null;
  if (typeof m.sdp !== 'string' || !m.sdp || m.sdp.length > MAX_VOICE_SDP) return null;
  const cid = typeof m.cid === 'string' && CID_OK.test(m.cid) ? m.cid : '';
  if (!cid) return null;
  const candidates = [];
  if (Array.isArray(m.candidates)) {
    for (const c of m.candidates.slice(0, 32)) {
      if (!c || typeof c.candidate !== 'string' || c.candidate.length > 512) continue;
      const mid = typeof c.mid === 'string' && c.mid.length <= 32 ? c.mid : '';
      candidates.push({ candidate: c.candidate, mid });
    }
  }
  const menu = m.menu === true;
  return { op: 'offer', sdp: m.sdp, candidates, cid, menu, rec: menu ? m.rec === true : true, ...turnOpts(m) };
}

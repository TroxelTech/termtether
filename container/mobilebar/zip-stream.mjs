import { opendir } from 'node:fs/promises';
import { closeSync, fstatSync, lstatSync, read as readCb, constants as FS } from 'node:fs';
import { promisify } from 'node:util';
import { createDeflateRaw, crc32 } from 'node:zlib';
import { Readable } from 'node:stream';
import { once } from 'node:events';
import { openJailed } from './fs-jail.mjs';
import { LIST_MAX_ENTRIES } from './zip-list.mjs';

const readAsync = promisify(readCb);
const FILE_MODE = 0o100644;
const DIR_MODE = 0o040755;
const CHUNK = 64 * 1024;
const STORE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif', 'mp3', 'aac', 'ogg', 'opus', 'flac',
  'm4a', 'mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'wmv', 'zip', 'jar', 'apk', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp',
  'epub', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'lz4', '7z', 'rar', 'br', 'woff', 'woff2', 'pdf']);
const SNIFF_MIN = 4096;
const SNIFF_BITS = 7.5;
export function shouldStore(rel, sample) {
  const b = Buffer.isBuffer(rel) ? rel : Buffer.from(String(rel));
  const dot = b.lastIndexOf(0x2e);
  if (dot >= 0 && dot > b.lastIndexOf(0x2f) + 1 && STORE_EXT.has(b.subarray(dot + 1).toString('latin1').toLowerCase())) return true;
  if (!sample || sample.length < SNIFF_MIN) return false;
  const hist = new Uint32Array(256);
  for (let i = 0; i < sample.length; i++) hist[sample[i]]++;
  let bits = 0;
  for (let i = 0; i < 256; i++) {
    if (!hist[i]) continue;
    const p = hist[i] / sample.length;
    bits -= p * Math.log2(p);
  }
  return bits >= SNIFF_BITS;
}
const SLASH = Buffer.from('/');
const OPEN_FLAGS = FS.O_RDONLY | FS.O_NONBLOCK | FS.O_NOFOLLOW;

function abortError() {
  return Object.assign(new Error('cancelled'), { code: 'ABORT' });
}
function fail(e) {
  if (e && e.code === 'ABORT') throw e;
  const code = (e && e.code) || 'ZIP';
  const message = (e && (e.reason || e.message)) || 'zip failed';
  throw Object.assign(new Error(message), { code });
}
function asPath(buf) {
  try {
    const s = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    if (Buffer.from(s).equals(buf)) return s;
  } catch (e) { /* empty */ }
  return buf;
}
function utf8Bit(name) {
  try { new TextDecoder('utf-8', { fatal: true }).decode(name); return 0x0800; } catch (e) { return 0; }
}
function dosStamp(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : 0);
  if (d.getFullYear() < 1980) return { time: 0, date: (1 << 5) | 1 };
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >>> 1),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}
function u16(b, o, v) { b.writeUInt16LE(v & 0xffff, o); }
function u32(b, o, v) { b.writeUInt32LE(v >>> 0, o); }
function localHeader(name, meta) {
  const b = Buffer.alloc(30 + name.length);
  u32(b, 0, 0x04034b50);
  u16(b, 4, 20);
  u16(b, 6, meta.flags);
  u16(b, 8, meta.method);
  u16(b, 10, meta.time);
  u16(b, 12, meta.date);
  u16(b, 26, name.length);
  name.copy(b, 30);
  return b;
}
function dataDesc(crc, comp, uncomp) {
  const b = Buffer.alloc(16);
  u32(b, 0, 0x08074b50);
  u32(b, 4, crc);
  u32(b, 8, comp);
  u32(b, 12, uncomp);
  return b;
}
function cdHeader(e) {
  const b = Buffer.alloc(46 + e.name.length);
  u32(b, 0, 0x02014b50);
  u16(b, 4, (3 << 8) | 20);
  u16(b, 6, 20);
  u16(b, 8, e.flags);
  u16(b, 10, e.method);
  u16(b, 12, e.time);
  u16(b, 14, e.date);
  u32(b, 16, e.crc);
  u32(b, 20, e.comp);
  u32(b, 24, e.uncomp);
  u16(b, 28, e.name.length);
  u32(b, 38, (e.mode & 0xffff) << 16);
  u32(b, 42, e.offset);
  e.name.copy(b, 46);
  return b;
}
function eocd(count, cdSize, cdOff) {
  const classic = (n, size, off) => {
    const b = Buffer.alloc(22);
    u32(b, 0, 0x06054b50);
    u16(b, 8, n);
    u16(b, 10, n);
    u32(b, 12, size);
    u32(b, 16, off);
    return b;
  };
  if (count <= 0xffff && cdSize <= 0xffffffff && cdOff <= 0xffffffff) return classic(count, cdSize, cdOff);
  const b = Buffer.alloc(56 + 20 + 22);
  u32(b, 0, 0x06064b50);
  b.writeBigUInt64LE(44n, 4);
  u16(b, 12, (3 << 8) | 20);
  u16(b, 14, 20);
  b.writeBigUInt64LE(BigInt(count), 24);
  b.writeBigUInt64LE(BigInt(count), 32);
  b.writeBigUInt64LE(BigInt(cdSize), 40);
  b.writeBigUInt64LE(BigInt(cdOff), 48);
  u32(b, 56, 0x07064b50);
  b.writeBigUInt64LE(BigInt(cdOff + cdSize), 64);
  u32(b, 72, 1);
  classic(0xffff, 0xffffffff, 0xffffffff).copy(b, 76);
  return b;
}
function classify(ent, abs) {
  const kind = ent.isSymbolicLink() ? 'link'
    : ent.isDirectory() ? 'dir'
    : ent.isFile() ? 'file'
    : (ent.isFIFO() || ent.isSocket() || ent.isCharacterDevice() || ent.isBlockDevice()) ? 'other' : '';
  if (kind) return kind;
  let st = null;
  try { st = lstatSync(abs); } catch (e) { return 'other'; }
  if (st.isSymbolicLink()) return 'link';
  if (st.isDirectory()) return 'dir';
  if (st.isFile()) return 'file';
  return 'other';
}
function raceAbort(signal, value) {
  if (signal.aborted) return Promise.reject(abortError());
  const work = Promise.resolve(value);
  return new Promise((resolve, reject) => {
    const fn = () => { signal.listeners.delete(fn); reject(abortError()); };
    signal.listeners.add(fn);
    const drop = () => signal.listeners.delete(fn);
    work.then(
      (v) => { drop(); if (signal.aborted) reject(abortError()); else resolve(v); },
      (e) => { drop(); reject(e); },
    );
  });
}
async function* generate(opts, signal) {
  const parent = String(opts.parent);
  const base = String(opts.base);
  const jail = opts.jail || '';
  const beforeOpen = opts.beforeOpen;
  const maxEntries = opts.maxEntries || LIST_MAX_ENTRIES;
  const parentBuf = Buffer.from(parent);
  const baseBuf = Buffer.from(base);
  const absOf = (rel) => Buffer.concat([parentBuf, SLASH, rel]);
  const cd = [];
  let offset = 0;
  let fd = -1;
  let deflater = null;
  const closeFd = () => { if (fd >= 0) { const n = fd; fd = -1; try { closeSync(n); } catch (e) { /* empty */ } } };
  const take = (chunk) => { offset += chunk.length; return chunk; };
  const note = () => {
    if (cd.length >= maxEntries) throw Object.assign(new Error(`more than ${maxEntries} entries`), { code: 'ZIP' });
  };
  const emptyStored = (rel) => {
    note();
    const flags = utf8Bit(rel);
    const stamp = dosStamp(0);
    const localOff = offset;
    const rec = { name: rel, flags, method: 0, time: stamp.time, date: stamp.date, crc: 0, comp: 0, uncomp: 0, offset: localOff, mode: FILE_MODE };
    cd.push(rec);
    return take(localHeader(rel, rec));
  };
  const dirHeader = (rel) => {
    note();
    let st = null;
    try { st = lstatSync(asPath(absOf(rel))); } catch (e) { st = null; }
    const name = rel.length && rel[rel.length - 1] === 0x2f ? rel : Buffer.concat([rel, SLASH]);
    const stamp = dosStamp(st && st.mtimeMs);
    const flags = utf8Bit(name);
    const localOff = offset;
    const rec = { name, flags, method: 0, time: stamp.time, date: stamp.date, crc: 0, comp: 0, uncomp: 0, offset: localOff, mode: DIR_MODE };
    cd.push(rec);
    return take(localHeader(name, rec));
  };
  async function* emitFile(rel, abs) {
    if (signal.aborted) throw abortError();
    const path = asPath(abs);
    if (beforeOpen) await raceAbort(signal, Promise.resolve().then(() => beforeOpen(path)));
    if (signal.aborted) throw abortError();
    note();
    let opened;
    try { opened = openJailed(jail, path, OPEN_FLAGS); } catch (e) { fail(e); }
    if (!opened.ok) fail(opened);
    fd = opened.fd;
    let st;
    try { st = fstatSync(fd); } catch (e) { fail(e); }
    if (!st.isFile()) fail(Object.assign(new Error('not a regular file'), { code: 'EINVAL' }));
    const stamp = dosStamp(st.mtimeMs);
    const flags = utf8Bit(rel) | 0x0008;
    const localOff = offset;
    let crc = 0, uncomp = 0, comp = 0;
    let finished = false;
    let method = 8;
    try {
      let n = 0;
      let buf = Buffer.allocUnsafe(CHUNK);
      if (signal.aborted) throw abortError();
      try { ({ bytesRead: n } = await raceAbort(signal, readAsync(fd, buf, 0, CHUNK, null))); } catch (e) { fail(e); }
      let first = n > 0 ? buf.subarray(0, n) : null;
      if (first && shouldStore(rel, first)) method = 0;
      yield take(localHeader(rel, { flags, method, time: stamp.time, date: stamp.date }));
      let def = null;
      const pending = [];
      let defError = null;
      let defEnded = false;
      if (method === 8) {
        def = createDeflateRaw({ level: 1 });
        deflater = def;
        def.on('data', (c) => pending.push(c));
        def.on('end', () => { defEnded = true; });
        def.on('error', (e) => { defError = e; });
      }
      while (n > 0) {
        const slice = n === CHUNK ? first : Buffer.from(first);
        crc = crc32(slice, crc);
        uncomp += n;
        if (uncomp > 0xffffffff) fail(Object.assign(new Error('entry too large'), { code: 'ZIP' }));
        if (def) {
          const ok = def.write(slice);
          if (defError) fail(defError);
          while (pending.length) { const c = pending.shift(); comp += c.length; yield take(c); }
          if (!ok) {
            await raceAbort(signal, once(def, 'drain'));
            while (pending.length) { const c = pending.shift(); comp += c.length; yield take(c); }
          }
        } else {
          comp += n;
          yield take(slice);
        }
        if (signal.aborted) throw abortError();
        buf = Buffer.allocUnsafe(CHUNK);
        try { ({ bytesRead: n } = await raceAbort(signal, readAsync(fd, buf, 0, CHUNK, null))); } catch (e) { fail(e); }
        first = buf.subarray(0, n);
      }
      if (def) {
        const done = new Promise((resolve, reject) => {
          if (defEnded) return resolve();
          if (defError) return reject(defError);
          def.once('end', resolve);
          def.once('error', reject);
        });
        def.end();
        await raceAbort(signal, done);
        while (pending.length) { const c = pending.shift(); comp += c.length; yield take(c); }
        if (defError) fail(defError);
      }
      if (comp > 0xffffffff) fail(Object.assign(new Error('entry too large'), { code: 'ZIP' }));
      finished = true;
    } finally {
      if (deflater && !finished) { try { deflater.destroy(); } catch (e) { /* empty */ } }
      deflater = null;
      closeFd();
    }
    yield take(dataDesc(crc, comp, uncomp));
    cd.push({ name: rel, flags, method, time: stamp.time, date: stamp.date, crc, comp, uncomp, offset: localOff, mode: FILE_MODE });
  }
  try {
    yield dirHeader(baseBuf);
    if (Array.isArray(opts.entries)) {
      for (const name of opts.entries) {
        if (signal.aborted) throw abortError();
        const leaf = Buffer.isBuffer(name) ? name : Buffer.from(String(name));
        if (leaf.length === 0 || leaf.includes(0x2f) || leaf.includes(0x5c) || leaf.includes(0x00)
            || leaf.equals(Buffer.from('.')) || leaf.equals(Buffer.from('..'))) {
          fail(Object.assign(new Error('bad synthetic entry name'), { code: 'ZIP' }));
        }
        yield emptyStored(Buffer.concat([baseBuf, SLASH, leaf]));
      }
    }
    const stack = Array.isArray(opts.entries) ? [] : [baseBuf];
    while (stack.length) {
      if (signal.aborted) throw abortError();
      const rel = stack.pop();
      let dir;
      try { dir = await raceAbort(signal, opendir(asPath(absOf(rel)), { bufferSize: 64, encoding: 'buffer' })); }
      catch (e) { if (e && e.code === 'ABORT') throw e; continue; }
      const subdirs = [];
      for await (const ent of dir) {
        if (signal.aborted) throw abortError();
        const childRel = Buffer.concat([rel, SLASH, Buffer.from(ent.name)]);
        const childAbs = absOf(childRel);
        const kind = classify(ent, asPath(childAbs));
        if (kind === 'link' || kind === 'other') continue;
        if (kind === 'dir') { yield dirHeader(childRel); subdirs.push(childRel); continue; }
        if (kind !== 'file') continue;
        yield* emitFile(childRel, childAbs);
      }
      for (let i = 0; i < subdirs.length; i++) stack.push(subdirs[i]);
    }
    const cdOff = offset;
    let cdSize = 0;
    for (let i = 0; i < cd.length; i++) {
      const rec = cdHeader(cd[i]);
      cdSize += rec.length;
      yield rec;
    }
    yield eocd(cd.length, cdSize, cdOff);
  } finally {
    if (deflater) { try { deflater.destroy(); } catch (e) { /* empty */ } }
    closeFd();
  }
}

export function createZipStream(opts) {
  const signal = { aborted: false, listeners: new Set() };
  let gen;
  let pumping = false;
  const stream = new Readable({
    read() { pump(); },
    destroy(err, cb) {
      signal.aborted = true;
      for (const fn of signal.listeners) { try { fn(); } catch (e) { /* empty */ } }
      signal.listeners.clear();
      setImmediate(() => {
        Promise.resolve(gen && gen.return()).then(() => cb(err), () => cb(err));
      });
    },
  });
  gen = generate(opts || {}, signal);
  function pump() {
    if (pumping) return;
    pumping = true;
    (async () => {
      try {
        while (!stream.destroyed) {
          const step = await gen.next();
          if (stream.destroyed) return;
          if (step.done) { stream.push(null); return; }
          if (!stream.push(step.value) || stream.destroyed) return;
        }
      } catch (e) {
        if (stream.destroyed || (e && e.code === 'ABORT')) return;
        stream.destroy(e);
      } finally {
        pumping = false;
      }
    })();
  }
  return stream;
}


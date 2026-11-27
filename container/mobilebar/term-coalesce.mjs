export const OUTPUT = 0x30;
export const COALESCE_MAX = 16 * 1024;

export function createOutputCoalescer({
  sendBinary, sendText, isOpen = () => true, max = COALESCE_MAX, defer = setImmediate, cancel = clearImmediate,
}) {
  let parts = [];
  let bytes = 0;
  let timer = null;
  const stats = { framesIn: 0, framesOut: 0 };

  const out = (send, m) => {
    if (!isOpen()) return;
    stats.framesOut++;
    try { send(m); } catch {}
  };

  function flush() {
    if (timer !== null) { cancel(timer); timer = null; }
    if (!parts.length) return;
    const p = parts, n = bytes;
    parts = []; bytes = 0;
    if (p.length === 1) return out(sendBinary, p[0]);
    const buf = Buffer.allocUnsafe(n + 1);
    buf[0] = OUTPUT;
    let at = 1;
    for (const f of p) at += f.copy(buf, at, 1);
    out(sendBinary, buf);
  }

  function push(data, isBinary) {
    stats.framesIn++;
    if (!isBinary) { flush(); return out(sendText, data.toString()); }
    const b = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (b.length === 0 || b[0] !== OUTPUT) { flush(); return out(sendBinary, b); }
    const n = b.length - 1;
    if (parts.length && bytes + n > max) flush();
    parts.push(b);
    bytes += n;
    if (bytes >= max) flush();
    else if (timer === null) timer = defer(flush);
  }

  return { push, flush, stats };
}

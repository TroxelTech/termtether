
export const SSE_HEARTBEAT_MS = 25000;
export const SSE_MAX_CLIENTS = 64;
export const SSE_STALLED_BEATS = 3;
export const SSE_MAX_LIFETIME_MS = 12 * 60 * 60 * 1000;
export const SSE_REFUSE_RETRY_S = 5;

export const SSE_CLOSE_STALLED = 'stalled';
export const SSE_CLOSE_WRITE_ERROR = 'write-error';
export const SSE_CLOSE_LIFETIME = 'lifetime';
export const SSE_CLOSE_SHUTDOWN = 'shutdown';

const pendingBytes = (sink) => {
  const n = sink && sink.writableLength;
  return typeof n === 'number' && n > 0 ? n : 0;
};

export function createSseRegistry(opts = {}) {
  const max = opts.max ?? SSE_MAX_CLIENTS;
  const stalledBeats = opts.stalledBeats ?? SSE_STALLED_BEATS;
  const maxLifetimeMs = opts.maxLifetimeMs ?? SSE_MAX_LIFETIME_MS;
  const clock = opts.now ?? (() => Date.now());
  const onClose = opts.onClose ?? (() => {});

  const entries = new Map();

  function close(sink, reason) {
    entries.delete(sink);
    try { sink.end(); } catch (e) { /* empty */ }
    if (reason !== SSE_CLOSE_LIFETIME) { try { sink.destroy && sink.destroy(); } catch (e) { /* empty */ } }
    try { onClose(sink, reason); } catch (e) { /* empty */ }
    return reason;
  }

  function reapDead() {
    const closed = [];
    for (const [sink, st] of [...entries]) {
      if (st.stalls >= stalledBeats) closed.push({ sink, reason: close(sink, SSE_CLOSE_STALLED) });
    }
    return closed;
  }

  return {
    get size() { return entries.size; },
    has(sink) { return entries.has(sink); },

    add(sink, { guest = true } = {}) {
      if (entries.has(sink)) return { ok: true, reaped: [] };
      let reaped = [];
      if (entries.size >= max) {
        reaped = reapDead();
        if (entries.size >= max) return { ok: false, reason: 'capacity', retryAfter: SSE_REFUSE_RETRY_S, reaped };
      }
      entries.set(sink, { openedAt: clock(), stalls: 0, guest: guest !== false });
      return { ok: true, reaped };
    },

    remove(sink) { return entries.delete(sink); },

    broadcast(line, guestLine = null) {
      let delivered = 0;
      for (const [sink, st] of [...entries]) {
        const out = st.guest ? guestLine : line;
        if (out == null) continue;
        try { sink.write(out); delivered++; } catch (e) { close(sink, SSE_CLOSE_WRITE_ERROR); }
      }
      return delivered;
    },

    beat(line = ': hb\n\n') {
      const now = clock();
      const closed = [];
      for (const [sink, st] of [...entries]) {
        if (now - st.openedAt >= maxLifetimeMs) { closed.push({ sink, reason: close(sink, SSE_CLOSE_LIFETIME) }); continue; }
        if (pendingBytes(sink) > 0) st.stalls++; else st.stalls = 0;
        if (st.stalls >= stalledBeats) { closed.push({ sink, reason: close(sink, SSE_CLOSE_STALLED) }); continue; }
        try { sink.write(line); } catch (e) { closed.push({ sink, reason: close(sink, SSE_CLOSE_WRITE_ERROR) }); }
      }
      return closed;
    },

    closeAll(reason = SSE_CLOSE_SHUTDOWN) {
      const n = entries.size;
      for (const sink of [...entries.keys()]) close(sink, reason);
      return n;
    },
  };
}

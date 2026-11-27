
const MAX_LIVE = 64;

function idKey(id) {
  if (typeof id === 'string' && id.length <= 200) return `s:${id}`;
  if (typeof id === 'number' && Number.isFinite(id)) return `n:${id}`;
  return '';
}

export function cancelledRequestId(msg) {
  if (!msg || typeof msg !== 'object' || msg.method !== 'notifications/cancelled') return undefined;
  const p = msg.params;
  return p && typeof p === 'object' ? p.requestId : undefined;
}

export function createCancelTable() {
  const live = new Map();
  let closed = false;
  return {
    begin(id) {
      const ac = new AbortController();
      if (closed) { ac.abort(); return ac.signal; }
      const key = idKey(id);
      if (key && live.size < MAX_LIVE) live.set(key, ac);
      return ac.signal;
    },
    end(id, signal) {
      const key = idKey(id);
      const ac = key ? live.get(key) : null;
      if (ac && ac.signal === signal) live.delete(key);
    },
    cancel(id) {
      const key = idKey(id);
      const ac = key ? live.get(key) : null;
      if (!ac) return false;
      live.delete(key);
      ac.abort();
      return true;
    },
    cancelAll() {
      closed = true;
      for (const ac of live.values()) ac.abort();
      live.clear();
    },
    size() { return live.size; },
  };
}

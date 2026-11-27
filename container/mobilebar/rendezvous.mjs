
export function shouldReconnectRendezvous(code, reason) {
  const why = Buffer.isBuffer(reason) ? reason.toString() : String(reason ?? '');
  return !(code === 1000 && why === 'replaced');
}

export const HANDSHAKE_TIMEOUT_MS = 15000;
export const CONNECT_WATCHDOG_MS = 20000;

export function armConnectWatchdog(ws, { ms = CONNECT_WATCHDOG_MS, log = () => {} } = {}) {
  const t = setTimeout(() => {
    log(`[termtether/signal] connect timed out after ${Math.round(ms / 1000)}s — retrying`);
    try { ws.terminate(); } catch (e) {}
  }, ms);
  if (t.unref) t.unref();
  return () => clearTimeout(t);
}


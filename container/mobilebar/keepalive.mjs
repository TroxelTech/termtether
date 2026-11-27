export const KEEPALIVE_REQUEST = 'ping';
export const KEEPALIVE_RESPONSE = 'pong';

export const HEARTBEAT_MS = 10000;
export const LIVENESS_EVERY = 3;

export function createHeartbeatCadence(every = LIVENESS_EVERY) {
  const n = Math.max(1, Math.floor(every) || 1);
  let i = 0;
  return { next() { i = (i + 1) % n; return i === 0; } };
}

export function createRendezvousLiveness() {
  let alive = true, edgePong = false;
  return {
    onProtocolPong() { edgePong = true; },
    onKeepaliveResponse() { alive = true; },
    tick() {
      if (!alive) return { terminate: true, edgeOnly: edgePong };
      alive = false; edgePong = false;
      return { terminate: false };
    },
  };
}

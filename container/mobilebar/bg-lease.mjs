
export const BG_LEASE_MS = 30 * 60 * 1000;
export const APP_LEASE = Object.freeze({ termMs: 5 * 60 * 1000, renewGapMs: 60 * 1000, maxMs: 2 * 60 * 60 * 1000 });

export function bgLeaseMax(maxPeers) {
  const n = Math.floor(Number(maxPeers) / 2);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function createLeasePool(max) {
  let held = 0;
  const cap = Math.max(0, Math.floor(Number(max) || 0));
  return {
    acquire() { if (held >= cap) return false; held++; return true; },
    release() { if (held > 0) held--; },
    held: () => held,
    max: () => cap,
  };
}

export function parseLeaseFrame(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const keys = Object.keys(m);
  if (keys.length === 3 && keys.includes('type') && keys.includes('app') && keys.includes('ui') && m.type === 'bg' && m.app === true && m.ui === true) return 'ui';
  if (keys.length === 2 && keys.includes('type') && keys.includes('app') && m.type === 'bg' && m.app === true) return 'app';
  if (keys.length !== 1 || keys[0] !== 'type') return null;
  return m.type === 'bg' || m.type === 'fg' ? m.type : null;
}

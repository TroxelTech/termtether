
export const WS_REASON_CAP = 32;
export const WS_REASON_OTHER = 'other';
const LABEL = /^[a-z0-9-]{1,24}$/;

const own = (m, k) => Object.prototype.hasOwnProperty.call(m, k);
const count = (n) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

export function wsReasonKey(map, raw) {
  if (raw == null || raw === '') raw = 'unknown';
  if (typeof raw !== 'string' && typeof raw !== 'number') return WS_REASON_OTHER;
  const label = String(raw);
  if (!LABEL.test(label)) return WS_REASON_OTHER;
  if (own(map, label)) return label;
  const named = Object.keys(map).filter((k) => k !== WS_REASON_OTHER).length;
  return named < WS_REASON_CAP - 1 ? label : WS_REASON_OTHER;
}

export function tallyWsReason(stats, raw) {
  const map = stats.wsReasons && typeof stats.wsReasons === 'object' && !Array.isArray(stats.wsReasons)
    ? stats.wsReasons : (stats.wsReasons = {});
  const k = wsReasonKey(map, raw);
  map[k] = count(own(map, k) ? map[k] : 0) + 1;
  return k;
}

export function boundWsReasons(map) {
  const out = {};
  if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
  for (const [k, v] of Object.entries(map)) {
    const n = count(v);
    if (!n) continue;
    const key = k === WS_REASON_OTHER ? k : wsReasonKey(out, k);
    out[key] = (own(out, key) ? out[key] : 0) + n;
  }
  return out;
}

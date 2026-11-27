
export const PUSH_REFUSED_CAP = 12;
export const PUSH_REFUSED_OTHER = 'other';
export const PUSH_REFUSED_IP = 'ip-literal';
export const PUSH_REFUSED_PRIVATE = 'private-name';

const DNS_NAME = /^(?=.{1,64}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const PRIVATE_SUFFIXES = ['.local', '.localhost', '.lan', '.home', '.internal', '.intranet', '.corp', '.arpa', '.localdomain', '.test', '.invalid', '.example'];
const FIXED = new Set([PUSH_REFUSED_OTHER, PUSH_REFUSED_IP, PUSH_REFUSED_PRIVATE]);

const own = (m, k) => Object.prototype.hasOwnProperty.call(m, k);
const count = (n) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

export function pushRefusedLabel(host) {
  if (typeof host !== 'string') return PUSH_REFUSED_OTHER;
  const h = host.toLowerCase();
  if (h.startsWith('[') || h.includes(':') || IPV4.test(h)) return PUSH_REFUSED_IP;
  if (h === 'localhost' || PRIVATE_SUFFIXES.some((s) => h.endsWith(s))) return PUSH_REFUSED_PRIVATE;
  return DNS_NAME.test(h) ? h : PUSH_REFUSED_OTHER;
}

function capKey(map, label) {
  if (own(map, label) || label === PUSH_REFUSED_OTHER) return label;
  const named = Object.keys(map).filter((k) => k !== PUSH_REFUSED_OTHER).length;
  return named < PUSH_REFUSED_CAP - 1 ? label : PUSH_REFUSED_OTHER;
}

export const pushRefusedKey = (map, host) => capKey(map, pushRefusedLabel(host));

export function tallyPushRefused(stats, host) {
  const map = stats.pushRefused && typeof stats.pushRefused === 'object' && !Array.isArray(stats.pushRefused)
    ? stats.pushRefused : (stats.pushRefused = {});
  const k = pushRefusedKey(map, host);
  map[k] = count(own(map, k) ? map[k] : 0) + 1;
  return k;
}

export function boundPushRefused(map) {
  const out = {};
  if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
  for (const [k, v] of Object.entries(map)) {
    const n = count(v);
    if (!n) continue;
    const key = capKey(out, FIXED.has(k) ? k : pushRefusedLabel(k));
    out[key] = (own(out, key) ? out[key] : 0) + n;
  }
  return out;
}

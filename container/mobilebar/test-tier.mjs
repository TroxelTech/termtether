
export const TEST_TIER_BASE = 'termtether.test';

export function isTestTierBase(base) {
  return String(base == null ? '' : base).trim().toLowerCase() === TEST_TIER_BASE;
}

export function envBase(env = process.env) {
  return String((env && env.RELAY_BASE_DOMAIN) || '').trim();
}

export function isTestTierHost(host) {
  const h = String(host == null ? '' : host).trim().toLowerCase().replace(/\.$/, '');
  return h === TEST_TIER_BASE || h.endsWith('.' + TEST_TIER_BASE);
}

export const TEST_GITHUB = Object.freeze({
  web: 'https://github.' + TEST_TIER_BASE,
  api: 'https://api.github.' + TEST_TIER_BASE,
  raw: 'https://gist.github.' + TEST_TIER_BASE,
});

export const TEST_TURN_HOST = 'turn.' + TEST_TIER_BASE;
export const TEST_STUN_URLS = Object.freeze([`stun:${TEST_TURN_HOST}:3478`]);
export const TEST_TURN_URLS = Object.freeze([`turn:${TEST_TURN_HOST}:3478?transport=udp`, `turn:${TEST_TURN_HOST}:3478?transport=tcp`]);

function iceHost(u) {
  const m = /^(stun|stuns|turn|turns):([^?]*)(\?transport=(udp|tcp))?$/i.exec(String(u || '').trim());
  if (!m) return '';
  const hp = m[2];
  if (!hp || /[@/\s[\]]/.test(hp)) return '';
  const host = hp.replace(/:\d{1,5}$/, '');
  return /^[a-z0-9.-]+$/i.test(host) ? host : '';
}

export function testTierIceUrls(list) {
  const arr = Array.isArray(list) ? list : String(list == null ? '' : list).split(',');
  return arr.map((s) => String(s).trim()).filter((u) => isTestTierHost(iceHost(u)));
}

export function testTierTurn(base, env = {}) {
  if (!isTestTierBase(base)) return null;
  const username = String(env.TT_TEST_TURN_USER || '').trim();
  const credential = String(env.TT_TEST_TURN_PASS || '');
  if (!username || !credential) return null;
  const raw = String(env.TT_TEST_TURN_URLS || '').trim();
  const urls = testTierIceUrls(raw ? raw : [...TEST_TURN_URLS]).filter((u) => /^turns?:/i.test(u));
  return urls.length ? { urls, username, credential } : null;
}

export function stunUrls(base, env = {}, publicDefault = []) {
  const set = String(env.STUN_URL || '');
  if (set) return set.split(',').map((s) => s.trim()).filter(Boolean);
  return isTestTierBase(base) ? [...TEST_STUN_URLS] : [...publicDefault];
}


export const PUBLIC_GITHUB = Object.freeze({ web: 'https://github.com', api: 'https://api.github.com', raw: 'https://gist.githubusercontent.com' });
export const PUBLIC_STUN = Object.freeze(['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478']);

export const TEST_TIER_BASE = 'termtether.test';
export const TEST_GITHUB = Object.freeze({
  web: 'https://github.' + TEST_TIER_BASE,
  api: 'https://api.github.' + TEST_TIER_BASE,
  raw: 'https://gist.github.' + TEST_TIER_BASE,
});
export const TEST_TURN_HOST = 'turn.' + TEST_TIER_BASE;
export const TEST_STUN_URLS = Object.freeze([`stun:${TEST_TURN_HOST}:3478`]);
export const TEST_TURN_URLS = Object.freeze([`turn:${TEST_TURN_HOST}:3478?transport=udp`, `turn:${TEST_TURN_HOST}:3478?transport=tcp`]);

function tier(row) {
  return Object.freeze({
    apex: '', subdomains: false, bootstrapPin: true, pinOptOut: true, github: PUBLIC_GITHUB, stun: PUBLIC_STUN,
    turn: 'minted', iceHostApex: '', testIssuer: false, pageEndpoints: false, ...row,
  });
}

export const SELF_HOSTED = tier({ id: 'self-hosted', bootstrapPin: false });

export const TIERS = Object.freeze([
  tier({ id: 'prod', apex: 'termtether.io', pinOptOut: false }),
  tier({ id: 'qa', apex: 'qa.termtether.io', subdomains: true, pinOptOut: false }),
  tier({ id: 'dev', apex: 'termtether.dev', subdomains: true, pinOptOut: false }),
  tier({
    id: 'test', apex: TEST_TIER_BASE, github: TEST_GITHUB, stun: TEST_STUN_URLS, turn: 'static', iceHostApex: TEST_TIER_BASE,
    testIssuer: true, pageEndpoints: true,
  }),
]);

const norm = (base) => String(base == null ? '' : base).trim().toLowerCase();

const baseName = (base) => norm(base).replace(/:\d{1,5}$/, '').replace(/\.$/, '');

export function tierPolicy(base) {
  const b = baseName(base);
  if (!b) return SELF_HOSTED;
  return TIERS.find((t) => b === t.apex || (t.subdomains && b.endsWith('.' + t.apex))) || SELF_HOSTED;
}

export function envBase(env = process.env) {
  return String((env && env.RELAY_BASE_DOMAIN) || '').trim();
}

export function isHostUnder(host, apex) {
  const a = norm(apex);
  const h = norm(host).replace(/\.$/, '');
  return !!a && (h === a || h.endsWith('.' + a));
}

function iceHost(u) {
  const m = /^(stun|stuns|turn|turns):([^?]*)(\?transport=(udp|tcp))?$/i.exec(String(u || '').trim());
  if (!m) return '';
  const hp = m[2];
  if (!hp || /[@/\s[\]]/.test(hp)) return '';
  const host = hp.replace(/:\d{1,5}$/, '');
  return /^[a-z0-9.-]+$/i.test(host) ? host : '';
}

export function iceUrlsUnder(list, apex) {
  const arr = Array.isArray(list) ? list : String(list == null ? '' : list).split(',');
  return arr.map((s) => String(s).trim()).filter((u) => isHostUnder(iceHost(u), apex));
}

export function staticTurn(policy, env = {}) {
  if (!policy || policy.turn !== 'static') return null;
  const username = String(env.TT_TEST_TURN_USER || '').trim();
  const credential = String(env.TT_TEST_TURN_PASS || '');
  if (!username || !credential) return null;
  const raw = String(env.TT_TEST_TURN_URLS || '').trim();
  const urls = iceUrlsUnder(raw ? raw : [...TEST_TURN_URLS], policy.iceHostApex).filter((u) => /^turns?:/i.test(u));
  return urls.length ? { urls, username, credential } : null;
}

export function stunUrls(policy, env = {}) {
  const set = String(env.STUN_URL || '');
  if (set) return set.split(',').map((s) => s.trim()).filter(Boolean);
  return [...policy.stun];
}

export function pageEndpoints(policy) {
  if (!policy || !policy.pageEndpoints) return null;
  return { ghApi: policy.github.api, ghRaw: policy.github.raw, stun: [...policy.stun] };
}

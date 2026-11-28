const TEST_IDP_HOST_RE = /^id-test\./i;
export const TEST_TIER_BASE = 'termtether.test';
export const TEST_APEXES = [TEST_TIER_BASE];

export function isTestIdpIssuer(iss) {
  let host = '';
  try { host = new URL(String(iss || '')).hostname.toLowerCase().replace(/\.+$/, ''); } catch { return false; }
  return TEST_IDP_HOST_RE.test(host) || host === TEST_TIER_BASE || host.endsWith('.' + TEST_TIER_BASE);
}
export const mayPinIssuer = (iss, relayBase) => !isTestIdpIssuer(iss) || TEST_APEXES.includes(String(relayBase || '').trim().toLowerCase());

import { TEST_TIER_BASE, isHostUnder, tierPolicy } from './tier-policy.mjs';

const TEST_IDP_HOST_RE = /^id-test\./i;

export function isTestIdpIssuer(iss) {
  let host = '';
  try { host = new URL(String(iss || '')).hostname.toLowerCase().replace(/\.+$/, ''); } catch { return false; }
  return TEST_IDP_HOST_RE.test(host) || isHostUnder(host, TEST_TIER_BASE);
}
export const mayPinIssuer = (iss, relayBase) => !isTestIdpIssuer(iss) || tierPolicy(relayBase).testIssuer;

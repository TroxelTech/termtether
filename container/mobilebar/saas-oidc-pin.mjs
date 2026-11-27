import { authzTier } from './authz-sig.mjs';

export const SAAS_OIDC = Object.freeze({
  'termtether.io': Object.freeze({
    issuer: 'https://troxeltech.cloudflareaccess.com',
    aud: '63832aecce243f421da00f07c7332b8e22e4fc69e996c63cfbf5455cbd509b6e',
    bindJwk: '{"kty":"EC","crv":"P-256","x":"lfbEcY3cc9zWa8nsnk8ylxZLjafvtLUtCbZ-bSveWi8","y":"uMxV9g1UXjUcOXC23HgVTfstujJssve9CSkGbZzNXFs","kid":"tt-hdn-prod-2"}',
  }),
  'termtether.dev': Object.freeze({
    issuer: 'https://troxeltech.cloudflareaccess.com',
    aud: 'c7e915c740a4f40d49921a3473ddc2f8afb6768aaccd8625c9c1f08a00e6e61c',
    bindJwk: '{"kty":"EC","crv":"P-256","x":"z6cp_F3IcbOPUW85LJubRAP_VHuyaslJF7Y_7W9elhE","y":"0tTEVZTOYTd-K3asGeus8IjDvaOU3gKNXJh9Kn_xnDU","kid":"tt-hdn-dev"}',
  }),
});

const BIND_FIELDS = ['kty', 'crv', 'x', 'y', 'kid'];

export function tierKey(base) {
  const b = authzTier(base);
  return Object.hasOwn(SAAS_OIDC, b) ? b : '';
}

export function pairMatches(base, issuer, aud) {
  const key = tierKey(base);
  if (!key) return true;
  const t = SAAS_OIDC[key];
  return String(issuer ?? '') === t.issuer && String(aud ?? '') === t.aud;
}

function jwkObject(text) {
  let j;
  try { j = JSON.parse(String(text ?? '').trim()); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  return j;
}

export function bindFill(base, served) {
  const raw = String(served ?? '').trim();
  const key = tierKey(base);
  if (!key) return { saas: false, fill: !!raw, value: raw };
  if (!raw) return { saas: true, fill: false, value: '' };
  const j = jwkObject(raw);
  if (!j || Object.hasOwn(j, 'd')) return { saas: true, fill: false, value: '' };
  const baked = jwkObject(SAAS_OIDC[key].bindJwk);
  if (!baked || Object.hasOwn(baked, 'd')) return { saas: true, fill: false, value: '' };
  for (const f of BIND_FIELDS) {
    if (typeof j[f] !== 'string' || j[f] !== baked[f]) return { saas: true, fill: false, value: '' };
  }
  return { saas: true, fill: true, value: SAAS_OIDC[key].bindJwk };
}

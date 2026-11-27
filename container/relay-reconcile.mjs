
export const NEVER_RECONCILE = Object.freeze([
  'TT_OWNER',
  'TT_CONNECTOR_CRED',
  'TT_ALLOWED_SUBS',
  'TT_SHARING_LOCKED',
  'TT_SESSION_JWKS',
]);

export const PIN_REFUSAL = Object.freeze({
  key: 'TT_SESSION_JWKS',
  reason: 'reconcile never fetches live auth.<base> JWKS. Session-key pin for existing '
    + 'boxes is applied from a signed pin set verified with the release key '
    + 'during update / pinset adopt — see pinset.planSessionPinApply. This refuse line means the '
    + 'box is still unpinned and the signed set has not written TT_SESSION_JWKS yet.',
})

const RULES = [
  {
    key: 'TT_BROKER_HOST',
    from: 'RELAY_BASE_DOMAIN in relay.env',
    derive: ({ relay }) => (relay.RELAY_BASE_DOMAIN ? `broker.${relay.RELAY_BASE_DOMAIN}` : null),
  },
  {
    key: 'TT_LISTEN_PORT',
    from: 'LISTEN_PORT in this product\'s mobilebar LaunchDaemon',
    derive: ({ plistEnv }) => portOrNull(plistEnv.LISTEN_PORT),
  },
];

function portOrNull(v) {
  const s = String(v == null ? '' : v).trim();
  return /^\d+$/.test(s) && Number(s) > 0 && Number(s) < 65536 ? s : null;
}

export function reconcilePlan({ relay = {}, plistEnv = {} } = {}) {
  const writes = Object.create(null);
  const notes = [];
  const refused = [];
  for (const rule of RULES) {
    if (NEVER_RECONCILE.includes(rule.key)) {
      refused.push({ key: rule.key, reason: 'authorization/identity state — never written by an update' });
      continue;
    }
    const have = relay[rule.key];
    if (have != null && String(have).trim() !== '') continue;
    let v = null;
    try { v = rule.derive({ relay, plistEnv }); } catch { v = null; }
    if (v == null || String(v).trim() === '') continue;
    writes[rule.key] = String(v).trim();
    notes.push(`${rule.key} <- ${rule.from}`);
  }
  if (!(relay.TT_SESSION_JWKS && String(relay.TT_SESSION_JWKS).trim())) refused.push(PIN_REFUSAL);
  return { writes, notes, refused };
}

export function reconcileReport({ writes = {}, notes = [], refused = [] } = {}, { verbose = false } = {}) {
  const lines = [];
  const keys = Object.keys(writes);
  if (keys.length) {
    lines.push(`  ↻ relay.env brought forward from local state: ${keys.join(', ')}`);
    for (const n of notes) lines.push(`      ${n}`);
  }
  if (verbose) {
    for (const r of refused) lines.push(`  · ${r.key} is NOT set by an update — ${r.reason}`);
  }
  return lines;
}

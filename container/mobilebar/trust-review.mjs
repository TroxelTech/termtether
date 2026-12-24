
import { COLLAB_PEOPLE_NS, resolvePeople, peopleValueOk } from './sync-collab-people.mjs';
import { COLLAB_CHAINS_NS, resolveChains, chainValueOk } from './sync-collab-chains.mjs';

export const TRUST_GRANT_NS = Object.freeze([COLLAB_PEOPLE_NS, COLLAB_CHAINS_NS]);

const GRANTS = {
  [COLLAB_PEOPLE_NS]: { resolve: resolvePeople, grants: (v) => v.state === 'trusted' && peopleValueOk(v) },
  [COLLAB_CHAINS_NS]: { resolve: resolveChains, grants: (v) => (v.state === 'added' || v.state === 'pin') && chainValueOk(v) },
};

function rowOf(ns, key, best, why, lift) {
  const val = best.val;
  const unblocked = lift ? { unblocked: { name: lift.name, at: lift.at } } : {};
  if (ns === COLLAB_PEOPLE_NS) return { ns, key, githubId: key, login: val.login, by: best.by, val, why };
  if (best.del) return { ns, key, chain: key, name: lift.name, by: best.by, ...unblocked, why };
  if (val.state === 'pin') return { ns, key, githubId: val.gh, chain: key, pin: true, by: best.by, val, why };
  return { ns, key, chain: key, name: val.name, by: best.by, val, ...unblocked, why };
}

const FP_RE = /^SHA256:[A-Za-z0-9_-]{43}$/;

function parsed(line) {
  try { return JSON.parse(line); }
  catch { return null; }
}

export function revokedKeyFps(lines, active) {
  const live = new Set(Array.isArray(active) ? active : []);
  const fps = new Set();
  for (const line of Array.isArray(lines) ? lines : []) {
    const row = parsed(line);
    const body = row && row.p && row.p.body;
    const type = row && row.p && row.p.type;
    if (!body || typeof body !== 'object') continue;
    let fp = '';
    if ((type === 'eldest' || type === 'box.add') && body.key && typeof body.key.fp === 'string') fp = body.key.fp;
    else if (type === 'box.revoke' && typeof body.fp === 'string') fp = body.fp;
    if (FP_RE.test(fp)) fps.add(fp);
  }
  for (const fp of live) fps.delete(fp);
  return [...fps];
}

function asSet(value) {
  if (value instanceof Set) return value;
  return new Set(Array.isArray(value) ? value : []);
}

export function flaggedTrusts(doc, { active, revoked, priorActive, self, lifted } = {}) {
  const live = asSet(active);
  if (typeof self === 'string' && !live.has(self)) return [];
  const bad = asSet(revoked);
  const prior = asSet(priorActive);
  if (!doc || !doc.ns) return [];
  const out = [];
  for (const ns of TRUST_GRANT_NS) {
    const recs = doc.ns[ns];
    if (!recs || typeof recs !== 'object') continue;
    const rule = GRANTS[ns];
    for (const key of Object.keys(recs).sort()) {
      const entry = recs[key];
      if (!entry || !Array.isArray(entry.vs) || entry.vs.length < 1) continue;
      const best = rule.resolve(entry.vs);
      if (!best) continue;
      const lift = ns === COLLAB_CHAINS_NS && lifted && Object.prototype.hasOwnProperty.call(lifted, key)
        && lifted[key] && lifted[key].by === best.by ? lifted[key] : null;
      const grant = !best.del && best.val && rule.grants(best.val);
      if (!grant && !(lift && best.del)) continue;
      const revokedWriter = bad.has(best.by) && !live.has(best.by);
      const dropped = prior.has(best.by) && !live.has(best.by);
      if (!revokedWriter && !dropped) continue;
      out.push(rowOf(ns, key, best, revokedWriter ? 'revoked' : 'reset', lift && (best.del || best.val.state === 'added') ? lift : null));
    }
  }
  return out;
}

export function isSuspendedRecord(doc, ns, key, opts) {
  const spec = opts instanceof Set || Array.isArray(opts) ? { revoked: opts } : (opts || {});
  return flaggedTrusts(doc, spec).some((row) => row.ns === ns && row.key === String(key));
}

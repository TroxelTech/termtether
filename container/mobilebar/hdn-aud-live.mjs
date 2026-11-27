
export const SEC_ORIGIN = /^https:\/\/sec-[0-9a-f]{32}\.([a-z0-9.-]+)$/;

export function hdnAudShapeOk(v, base) {
  if (typeof v !== 'string') return false;
  const b = String(base || '').trim().toLowerCase().replace(/\.$/, '');
  if (!b) return false;
  const m = SEC_ORIGIN.exec(v);
  return !!m && m[1] === b;
}

export function createHdnAudLive({ initial = '', base = '', source = 'default', persist = () => {}, log = console.log, warn = console.error } = {}) {
  let cur = String(initial || '').trim();
  const operator = source === 'process' || source === 'site.env';
  let lastNoted = null;
  const noteOnce = (key, msg) => { if (lastNoted !== key) { lastNoted = key; warn(msg); } };
  return {
    get: () => cur,
    offer(oidc) {
      const raw = oidc && typeof oidc === 'object' ? oidc.hdnAud : undefined;
      const v = typeof raw === 'string' ? raw.trim() : '';
      if (!v) return { outcome: 'absent' };
      if (v === cur) { lastNoted = null; return { outcome: 'same' }; }
      if (!hdnAudShapeOk(v, base)) {
        noteOnce('bad:' + v, `[termtether/oidc] /__authz served an hdn-bind origin that is not https://sec-<label>.${base} (${JSON.stringify(v.slice(0, 120))}) — ignored; still enforcing ${cur || '(none)'}`);
        return { outcome: 'refused' };
      }
      if (operator) {
        noteOnce('op:' + v, `[termtether/oidc] /__authz says this box's origin moved to ${v}, but TT_HDN_AUD is set in ${source} — keeping ${cur || '(none)'}; update that override or sign-ins from the new origin are refused`);
        return { outcome: 'operator' };
      }
      const prev = cur;
      cur = v;
      lastNoted = null;
      try { persist(v); }
      catch (e) { warn(`[termtether/oidc] adopted hdn-bind origin ${v} but could not write relay.env (${e && e.message}) — enforced in memory; \`termtether update\` will persist it`); }
      log(`[termtether/oidc] hdn-bind origin moved ${prev || '(none)'} -> ${v} (from /__authz; e.g. an owner device revoke rotated the origin label) — enforced now, no restart needed`);
      return { outcome: 'adopted', value: v, previous: prev };
    },
  };
}

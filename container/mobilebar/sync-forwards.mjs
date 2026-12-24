
import { canon, defaultResolve } from './sync-version.mjs';
import { fwdRuleKey, RULE_KEY_RE, validName, validPath } from './fwd-store.mjs';
import { parseTarget, LOCAL_HOST } from './fwd-target.mjs';

export const FWD_RULES_NS = 'fwd.rules';

export const ARRIVE = 'live';

export const NOTICE_CAP = 5;
const WRITE_TRIES = 3;
const RETRYABLE = new Set(['store-busy', 'store-lock-lost']);
const FIELDS = 'host,name,path,port,scheme';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const ruleKey = fwdRuleKey;

export function fwdRuleValueOk(v) {
  if (!isObj(v) || Object.keys(v).sort().join(',') !== FIELDS) return false;
  if (!Number.isInteger(v.port) || v.port < 1 || v.port > 65535) return false;
  if (v.scheme !== 'http' && v.scheme !== 'https') return false;
  if (typeof v.name !== 'string' || validName(v.name) !== v.name) return false;
  if (typeof v.path !== 'string' || validPath(v.path) !== v.path) return false;
  if (typeof v.host !== 'string') return false;
  const t = parseTarget(v.host === LOCAL_HOST ? String(v.port) : `${v.host}:${v.port}`);
  return !!t && t.host === v.host && t.port === v.port;
}

export const fwdRulesRules = Object.freeze({
  maxKeys: 256, maxValueBytes: 1024, keepTombstones: false,
  keyOk: (k) => typeof k === 'string' && RULE_KEY_RE.test(k),
  valueOk: fwdRuleValueOk,
  resolve: defaultResolve,
});

export function ruleOf(e) {
  return { host: e.host, port: e.port, scheme: e.scheme || 'http', name: e.name || '', path: e.path || '/' };
}

const shown = (rule) => {
  if (!rule) return 'a forward';
  if (rule.name) return rule.name;
  return rule.host === LOCAL_HOST ? `localhost:${rule.port}` : `${rule.host}:${rule.port}`;
};

const REASON = {
  denied: 'this box never forwards that port',
  unresolved: 'this box could not resolve that host',
  full: 'this box already has the most HTTP forwards it keeps',
  unreadable: 'this box\'s forwarding list is unreadable',
  failed: 'this box refused it',
};
export const reasonText = (why) => REASON[why] || REASON.failed;

export function describeFwdRule(r, box) {
  if (!r) return null;
  const x = shown(r.rule);
  if (r.did === 'added') {
    return r.rule && r.rule.host !== LOCAL_HOST
      ? `Box ${box} added the HTTP forward "${x}". This box now forwards ${r.rule.host}:${r.rule.port} as this box reaches it.`
      : `Box ${box} added the HTTP forward "${x}". This box now forwards its own port ${r.rule && r.rule.port} to you and anyone allowed on this box.`;
  }
  if (r.did === 'changed') return `Box ${box} changed the HTTP forward "${x}".`;
  if (r.did === 'removed') return `Box ${box} removed the HTTP forward "${x}". Its links and shared links on this box stopped working.${r.unsaved ? ' This box could not save that, so a restart would bring it back: stop it again in Settings → HTTP forwarding.' : ''}`;
  if (r.did === 'failed') return `Box ${box} added "${x}", but this box is not forwarding it: ${reasonText(r.why)}.`;
  if (r.did === 'held') return `Box ${box} added the HTTP forward "${x}". It is waiting in Settings → HTTP forwarding until you forward it here.`;
  return null;
}

function capped(notices) {
  if (notices.length <= NOTICE_CAP) return notices;
  const keep = NOTICE_CAP - 1;
  return [
    ...notices.slice(0, keep),
    { tag: 'tt-fwd-sync:more', text: `${notices.length - keep} more changes to HTTP forwards from your other boxes. Settings → HTTP forwarding lists them.` },
  ];
}

const boxName = (wordsOf, fp) => {
  try { const w = fp && wordsOf(fp); if (typeof w === 'string' && w) return w; } catch { /* empty */ }
  return 'another of your boxes';
};

export function fwdRuleChangeWriter(syncStore, mod, { onWrite = () => {}, onRefused = () => {}, tries = WRITE_TRIES } = {}) {
  const write = (fn) => {
    for (let i = 1; ; i++) {
      try { return fn(); } catch (e) {
        if (i >= tries || !RETRYABLE.has(e && e.code)) throw e;
      }
    }
  };
  return (ev) => {
    if (!ev || (ev.actor !== 'owner' && ev.actor !== 'mcp') || ev.nosync === true || !RULE_KEY_RE.test(String(ev.key || ''))) {
      return { ok: true, wrote: 0, refused: [] };
    }
    const key = ev.key;
    const refused = [];
    let wrote = 0;
    try {
      const cur = syncStore.get(mod.ns, key);
      if (ev.after) {
        const val = ruleOf(ev.after);
        if (!(cur && !cur.del && canon(cur.val) === canon(val))) { write(() => syncStore.set(mod.ns, key, val)); wrote = 1; }
      } else if (cur && !cur.del) {
        write(() => syncStore.delete(mod.ns, key));
        wrote = 1;
      }
    } catch { refused.push(key); }
    if (wrote) { try { onWrite(); } catch { /* empty */ } }
    const out = { ok: refused.length === 0, wrote, refused };
    if (refused.length) { try { onRefused(out); } catch { /* empty */ } }
    return out;
  };
}

async function applyOne(fwd, { key, after }, { arrive, self }) {
  const from = after.by && after.by !== self ? after.by : null;
  if (after.del) return fwd.applySynced({ key, del: true, from });
  if (!fwdRuleValueOk(after.val) || ruleKey(after.val.host, after.val.port) !== key) return { did: 'refused' };
  return fwd.applySynced({ key, rule: after.val, from, held: arrive === 'held' });
}

export async function applyFwdRuleChanges(fwd, changes, { notify = () => {}, wordsOf = () => '', arrive = ARRIVE, self = '' } = {}) {
  const list = Array.isArray(changes) ? changes : [];
  const remote = list.filter((c) => c && c.local !== true && c.ns === FWD_RULES_NS && c.after);
  const notices = [];
  const results = [];
  let refused = 0, failed = null;
  for (const change of remote) {
    const key = String(change.key);
    let r;
    try { r = await applyOne(fwd, { key, after: change.after }, { arrive, self }); }
    catch (e) { failed ||= { e }; continue; }
    if (!r || r.did === 'refused') { refused += 1; continue; }
    results.push({ key, ...r });
    const text = describeFwdRule(r, boxName(wordsOf, change.after.by));
    if (text) notices.push({ tag: `tt-fwd-sync:${key}`, text });
  }
  const out = capped(notices);
  for (const n of out) notify(n);
  if (failed) throw failed.e;
  return { results, notices: out, refused };
}

export async function reconcileFwdRules(fwd, syncStore, { notify = () => {}, wordsOf = () => '', arrive = ARRIVE, self = '' } = {}) {
  if (!fwd || !syncStore) throw new TypeError('fwd.rules: reconcile needs the forwards and the store');
  const skip = new Set(fwd.store.nosync() || []);
  const results = [];
  const notices = [];
  for (const key of syncStore.view(FWD_RULES_NS).keys()) {
    if (skip.has(key) || fwd.store.byKey(key)) continue;
    const rec = syncStore.get(FWD_RULES_NS, key);
    if (!rec || rec.del) continue;
    const r = await applyOne(fwd, { key, after: rec }, { arrive, self });
    if (!r || r.did === 'refused') continue;
    results.push({ key, ...r });
    if (r.did === 'added') notices.push({ tag: `tt-fwd-sync:${key}`, text: describeFwdRule(r, boxName(wordsOf, rec.by)) });
  }
  const out = capped(notices);
  for (const n of out) notify(n);
  return { results, notices: out };
}

export async function seedFwdRules(syncStore, mod) {
  const local = await mod.readLocal();
  const seeded = [];
  const refused = [];
  for (const [key, value] of local) {
    if (syncStore.get(FWD_RULES_NS, key)) continue;
    try { if (syncStore.set(FWD_RULES_NS, key, value)) seeded.push(key); }
    catch { refused.push(key); }
  }
  return { seeded, refused };
}

export function createFwdRulesModule({ fwd, notify = () => {}, wordsOf = () => '', self = '', arrive = ARRIVE } = {}) {
  if (!fwd || !fwd.store || typeof fwd.store.list !== 'function' || typeof fwd.applySynced !== 'function') {
    throw new TypeError('fwd.rules: forward store and applySynced required');
  }
  const opts = { notify, wordsOf, arrive, self };
  return Object.freeze({
    ns: FWD_RULES_NS,
    arrive,
    readLocal: async () => {
      const skip = new Set(fwd.store.nosync() || []);
      const map = new Map();
      for (const e of fwd.store.list()) {
        const key = ruleKey(e.host, e.port);
        if (!skip.has(key)) map.set(key, ruleOf(e));
      }
      return map;
    },
    applyRemote: (changes) => applyFwdRuleChanges(fwd, changes, opts),
    reconcile: (syncStore) => reconcileFwdRules(fwd, syncStore, opts),
  });
}

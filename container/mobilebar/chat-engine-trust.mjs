
const ID_RE = /^[1-9][0-9]{0,15}$/;

const idOk = (n) => Number.isSafeInteger(n) && n >= 1 && ID_RE.test(String(n));

function suspendedSet(fn) {
  if (typeof fn !== 'function') return new Set();
  try {
    const ids = fn();
    return new Set((Array.isArray(ids) ? ids : []).map(String).filter((s) => ID_RE.test(s)));
  } catch { return new Set(); }
}

function heldBlocks(doc, fn) {
  const out = { ...(doc.blocked_chains || {}) };
  const lifted = doc.lifted_chains || {};
  if (typeof fn !== 'function' || !Object.keys(lifted).length) return out;
  try {
    const ids = fn();
    for (const id of Array.isArray(ids) ? ids : []) if (Object.hasOwn(lifted, String(id))) out[String(id)] = lifted[String(id)];
  } catch { /* empty */ }
  return out;
}

export function createChatTrust({ peopleStore, suspendedIds, ownGithubId = () => null }) {
  function read() {
    let r;
    try { r = peopleStore.read(); } catch { r = { ok: false }; }
    if (!r || !r.ok || !r.doc) return { ok: false, contacts: [], people: null, blocked: null, blockedChains: null };
    const own = (() => { try { return ownGithubId(); } catch { return null; } })();
    const drop = suspendedSet(suspendedIds);
    const blocked = r.doc.blocked || {};
    const people = {};
    for (const [key, rec] of Object.entries(r.doc.people || {})) {
      if (!ID_RE.test(key) || drop.has(key) || Object.hasOwn(blocked, key)) continue;
      if (own != null && String(own) === key) continue;
      people[key] = rec;
    }
    const contacts = Object.keys(people).map(Number).filter(idOk).sort((a, b) => a - b);
    return { ok: true, contacts, people, blocked, blockedChains: heldBlocks(r.doc, suspendedIds) };
  }
  return {
    read,
    allowed(id) {
      if (!idOk(id)) return false;
      return read().contacts.includes(id);
    },
  };
}

export function writePersonPin(peopleStore, githubId, pin) {
  const key = String(githubId);
  let conflict = false;
  let wrote;
  try {
    wrote = peopleStore.update((doc) => {
      const rec = doc.people[key];
      if (!rec) { conflict = true; return null; }
      const seq = Number.isSafeInteger(rec.seq) ? rec.seq : 0;
      if (rec.chain && (rec.chain !== pin.chain || seq > pin.seq)) { conflict = true; return null; }
      if (rec.chain === pin.chain && seq === pin.seq && rec.hash === pin.hash) return null;
      return { ...doc, people: { ...doc.people, [key]: { ...rec, chain: pin.chain, seq: pin.seq, hash: pin.hash } } };
    });
  } catch { return { ok: false, reason: 'people-store-write' }; }
  if (!wrote || !wrote.ok || conflict) return { ok: false, reason: conflict ? 'pin-conflict' : 'people-store-write' };
  return { ok: true };
}

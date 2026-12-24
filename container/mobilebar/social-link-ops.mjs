import { buildLink, buildCodeLink, parseLink, cleanLinkName } from './identity-link.mjs';
import { addChainPerson, chainStanding } from './collab-people.mjs';
import { verifyChain, parseCanonical } from './chain-core.mjs';
import { fpBytes, wordList, qrMatrix } from './fp-shared.mjs';

const BASE_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+$/;

export function wordsOfChain(chain) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(String(chain == null ? '' : chain))) return '';
  const b = fpBytes(chain);
  if (!b) return '';
  const list = wordList();
  const words = [];
  for (let w = 0; w < 8; w++) {
    let v = 0;
    for (let k = 0; k < 11; k++) { const bit = w * 11 + k; v = (v << 1) | ((b[bit >> 3] >> (7 - (bit & 7))) & 1); }
    words.push(list[v]);
  }
  return words.join(' ');
}

function seen(lines, chain, rec) {
  if (!Array.isArray(lines) || !lines.length || !rec || rec.seq == null) return null;
  const v = verifyChain(lines);
  if (!v.ok || v.chain !== chain) return null;
  const eldest = parseCanonical(lines[0]);
  const ctime = eldest && eldest.p && Number.isSafeInteger(eldest.p.ctime) ? eldest.p.ctime : null;
  return { since: ctime != null ? new Date(ctime).toISOString() : null };
}

export function createLinkOps(deps) {
  const now = () => (typeof deps.now === 'function' ? deps.now() : Date.now());
  const site = () => {
    const base = String((typeof deps.relayBase === 'function' ? deps.relayBase() : deps.relayBase) || '').trim().toLowerCase();
    return BASE_RE.test(base) ? base : '';
  };
  const ownChain = () => {
    const cur = deps.store.readState();
    return cur && cur.state === 'on' && typeof cur.chain === 'string' ? cur.chain : null;
  };
  const peopleDoc = () => {
    try {
      const r = deps.peopleStore && deps.peopleStore.read();
      return r && r.ok ? r.doc : null;
    } catch { return null; }
  };

  function myLink({ kind = 'link', name } = {}) {
    if (kind !== 'code' && kind !== 'link') return { ok: false, reason: 'link-kind' };
    const chain = ownChain();
    if (!chain) return { ok: false, reason: 'social-off' };
    const host = site();
    if (!host) return { ok: false, reason: 'no-site' };
    let shown = cleanLinkName(name);
    if (name === undefined) shown = cleanLinkName(typeof deps.defaultName === 'function' ? deps.defaultName() : '') || '';
    else if (shown === null) return { ok: false, reason: 'link-name' };
    const parts = { site: host, chain, name: shown };
    const link = kind === 'code' ? buildCodeLink(parts, (text) => !!qrMatrix(text)) : buildLink(parts);
    if (!link) return { ok: false, reason: 'no-site' };
    const qr = kind === 'code' ? qrMatrix(link) : null;
    return { ok: true, kind, link, name: parts.name, words: wordsOfChain(chain), ...(qr ? { qr } : {}) };
  }

  function check(text) {
    const parsed = parseLink(text);
    if (!parsed.ok) return { ok: false, reason: parsed.reason === 'malformed' ? 'link-malformed' : 'not-a-link' };
    const mine = ownChain();
    if (!mine) return { ok: false, reason: 'social-off' };
    if (parsed.chain === mine) return { ok: false, reason: 'link-own' };
    const doc = peopleDoc();
    if (!doc) return { ok: false, reason: 'no-store' };
    const standing = chainStanding(doc, parsed.chain);
    const card = { chain: parsed.chain, name: parsed.name, words: wordsOfChain(parsed.chain) };
    if (standing === 'blocked') return { ok: false, reason: 'link-blocked', ...card };
    if (standing) return { ok: false, reason: 'link-already', ...card };
    return { ok: true, ...card, parsed };
  }

  function peek(text) {
    const c = check(text);
    if (!c.ok) return c;
    return { ok: true, chain: c.chain, name: c.name, words: c.words, connected: false };
  }

  function add(text, expectChain) {
    const c = check(text);
    if (!c.ok) return c;
    if (expectChain !== undefined && expectChain !== c.chain) return { ok: false, reason: 'link-changed' };
    let why = null;
    const wrote = deps.peopleStore.update((doc) => {
      const r = addChainPerson(doc, { chain: c.chain, name: c.name, via: 'link', now: new Date(now()).toISOString() });
      if (!r.doc) { why = r.why; return null; }
      return r.doc;
    });
    if (why) return { ok: false, reason: why === 'blocked' ? 'link-blocked' : 'link-already', chain: c.chain, name: c.name, words: c.words };
    if (!wrote || !wrote.ok) return { ok: false, reason: 'no-store' };
    return { ok: true, chain: c.chain, name: c.name, words: c.words };
  }

  function people() {
    const doc = peopleDoc();
    if (!doc || !doc.chains) return [];
    return Object.keys(doc.chains).sort((a, b) => (doc.chains[a].added < doc.chains[b].added ? -1 : 1)).map((chain) => {
      const rec = doc.chains[chain];
      let lines = [];
      try { lines = typeof deps.store.readPeer === 'function' ? deps.store.readPeer(chain) : []; } catch { lines = []; }
      const got = seen(lines, chain, rec);
      return {
        chain, name: rec.name, via: rec.via, added: rec.added, words: wordsOfChain(chain),
        connected: rec.seq != null, ...(got && got.since ? { since: got.since } : {}),
      };
    });
  }

  return { myLink, peek, add, people };
}

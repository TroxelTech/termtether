
import { parseCanonical, verifyChain } from './chain-core.mjs';
import { CHAT_MSG_V2, boxFpOk, convFor } from './chat-msg.mjs';
import { hlcSkewed } from './chat-hlc.mjs';
import { openSignedLine, verifyChatSignature } from './chat-sign.mjs';

function fail(rule) {
  return { ok: false, rule };
}

function suspendedSet(value) {
  if (value == null) return new Set();
  const list = value instanceof Set ? [...value] : value;
  if (!Array.isArray(list)) return null;
  const out = new Set();
  for (const fp of list) {
    if (!boxFpOk(fp)) return null;
    out.add(fp);
  }
  return out;
}

function chainPubs(lines) {
  const chain = verifyChain(lines);
  if (!chain.ok) return null;
  const eldest = parseCanonical(lines[0]);
  if (!eldest || !eldest.p || !eldest.p.body) return null;
  const pubs = new Map();
  for (const line of lines) {
    const parsed = parseCanonical(line);
    const p = parsed && parsed.p;
    if (!p || (p.type !== 'eldest' && p.type !== 'box.add')) continue;
    const key = p.body && p.body.key;
    if (key && typeof key.fp === 'string' && key.pub) pubs.set(key.fp, key.pub);
  }
  return { chain, pubs, githubId: eldest.p.body.github_id, chainId: chain.chain, active: new Set(chain.active) };
}

function bindConv(message, pair) {
  if (!Array.isArray(pair) || pair.length !== 2) return fail('conv');
  if (message.author !== pair[0] && message.author !== pair[1]) return fail('author');
  const expect = convFor(message.v, pair);
  if (expect == null || message.conv !== expect) return fail('conv');
  return null;
}

const pairOf = (o) => (o.pair !== undefined ? o.pair : o.githubIds);

function openAndChain(line, chainLines) {
  const opened = openSignedLine(line);
  if (!opened.ok) return opened;
  const known = chainPubs(chainLines);
  if (!known) return fail('chain');
  const author = opened.message.v === CHAT_MSG_V2 ? known.chainId : known.githubId;
  if (opened.message.author !== author) return fail('author');
  return { ok: true, opened, known };
}

export function verifyChatMessage(line, opts) {
  const o = opts || {};
  const got = openAndChain(line, o.chainLines);
  if (!got.ok) return got;
  const { opened, known } = got;
  const fp = opened.message.box;
  const pub = known.pubs.get(fp);
  if (!pub) return fail('not-active');
  if (!known.active.has(fp)) return fail('revoked');
  const sig = verifyChatSignature(pub, line);
  if (!sig.ok) return fail('sig');
  const suspended = suspendedSet(o.suspendedKeys);
  if (suspended == null) return fail('shape');
  if (suspended.has(fp)) return fail('suspended');
  const bound = bindConv(opened.message, pairOf(o));
  if (bound) return bound;
  if (!Number.isSafeInteger(o.now) || o.now < 0) return fail('hlc');
  if (hlcSkewed(opened.message.hlc, o.now)) return fail('hlc-skew');
  return { ok: true, message: opened.message, chain: known.chain.chain, head: known.chain.head };
}

export function verifyChatRecord(line, opts) {
  const o = opts || {};
  const got = openAndChain(line, o.chainLines);
  if (!got.ok) return got;
  const { opened, known } = got;
  const pub = known.pubs.get(opened.message.box);
  if (!pub) return fail('not-active');
  const sig = verifyChatSignature(pub, line);
  if (!sig.ok) return fail('sig');
  const bound = bindConv(opened.message, pairOf(o));
  if (bound) return bound;
  return { ok: true, message: opened.message, chain: known.chain.chain, head: known.chain.head };
}

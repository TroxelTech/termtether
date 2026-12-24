
import { createHash } from 'node:crypto';

export const JOIN_CODE_DOMAIN = 'tt-chain-v1 join-code';
export const JOIN_CODE_DIGITS = 6;
export const JOIN_CODE_TRIES = 3;

const ID_RE = /^[A-Za-z0-9_-]{43}$/;
const FP_RE = /^SHA256:[A-Za-z0-9_-]{43}$/;
const SIG_RE = /^[A-Za-z0-9_-]{86}$/;

export function joinCode(chain, fp, sig) {
  if (typeof chain !== 'string' || !ID_RE.test(chain)) return null;
  if (typeof fp !== 'string' || !FP_RE.test(fp)) return null;
  if (typeof sig !== 'string' || !SIG_RE.test(sig)) return null;
  const digest = createHash('sha256').update(`${JOIN_CODE_DOMAIN}\n${chain}\n${fp}\n${sig}`, 'utf8').digest();
  const n = digest.readBigUInt64BE(0) % (10n ** BigInt(JOIN_CODE_DIGITS));
  return n.toString().padStart(JOIN_CODE_DIGITS, '0');
}

export function normalizeCode(typed) {
  if (typeof typed !== 'string' || typed.length > 32) return null;
  const digits = typed.replace(/[\s-]/g, '');
  return /^[0-9]{6}$/.test(digits) ? digits : null;
}

export function codeLike(text) {
  const s = String(text == null ? '' : text);
  return (s.match(/[0-9]/g) || []).length >= 6 || /code/i.test(s);
}

export function showCode(code) {
  return typeof code === 'string' && /^[0-9]{6}$/.test(code) ? `${code.slice(0, 3)} ${code.slice(3)}` : '';
}

export function addedJoin(lines, fp) {
  for (const line of Array.isArray(lines) ? lines : []) {
    let parsed;
    try { parsed = JSON.parse(line); }
    catch { continue; }
    const p = parsed && parsed.p;
    if (!p || p.type !== 'box.add' || !p.body || !p.body.key || p.body.key.fp !== fp) continue;
    const join = p.body.join;
    if (!join || !join.req || typeof join.sig !== 'string') return null;
    return { chain: join.req.chain, sig: join.sig };
  }
  return null;
}

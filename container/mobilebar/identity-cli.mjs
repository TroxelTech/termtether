import { readFileSync, existsSync } from 'node:fs';
import { createPrivateKey, createPublicKey, createHash } from 'node:crypto';
import { qrMatrix, fpWords } from './fp-shared.mjs';

const HANDLE_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const BASE_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export function readBoxFingerprint(file) {
  if (!existsSync(file)) return { error: 'no box identity yet at ' + file + ' — the agent creates it the first time it starts', missing: true };
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return { error: 'cannot read ' + file + ': ' + e.message }; }
  let pub;
  try { pub = createPublicKey(createPrivateKey({ key: raw && raw.priv, format: 'jwk' })); } catch (e) { return { error: 'the identity file holds no usable key: ' + e.message }; }
  const fp = 'SHA256:' + createHash('sha256').update(pub.export({ type: 'spki', format: 'der' })).digest('base64url');
  const storedFp = raw && typeof raw.fp === 'string' ? raw.fp : '';
  return { fp, storedMismatch: !!storedFp && storedFp !== fp };
}

export function pairingUrl({ base, handle, fp }) {
  const b = String(base || '').toLowerCase(), h = String(handle || '');
  const m = /^SHA256:([A-Za-z0-9_-]{43})$/.exec(String(fp || ''));
  if (!m || !HANDLE_RE.test(h) || !BASE_RE.test(b)) return '';
  return 'https://sh.' + b + '/' + h + '#ttk=' + m[1];
}

export function qrHalfBlocks(m, { quiet = 2, invert = false } = {}) {
  if (!m) return [];
  const n = m.length, dim = n + quiet * 2;
  const dark = (r, c) => { const rr = r - quiet, cc = c - quiet; return rr >= 0 && cc >= 0 && rr < n && cc < n && m[rr][cc] === 1; };
  const drawn = (r, c) => (r >= dim ? false : (invert ? dark(r, c) : !dark(r, c)));
  const lines = [];
  for (let r = 0; r < dim; r += 2) {
    let s = '';
    for (let c = 0; c < dim; c++) {
      const t = drawn(r, c), b = drawn(r + 1, c);
      s += t && b ? '█' : (t ? '▀' : (b ? '▄' : ' '));
    }
    lines.push(s);
  }
  return lines;
}

const FLAGS = new Set(['--words', '--qr', '--pair', '--json', '--invert']);

export function identityCommand(args, { file, base, handle, cliName = 'termtether', verb = 'identity', out = console.log, err = console.error } = {}) {
  const a = (args || []).filter((x) => x !== 'identity' && x !== 'fingerprint');
  const bad = a.filter((x) => !FLAGS.has(x));
  const me = cliName + ' ' + (verb === 'fingerprint' ? 'fingerprint' : 'identity');
  if (bad.length) { err('usage: ' + me + ' [--words | --qr | --pair | --json] [--invert]'); return 2; }
  const k = readBoxFingerprint(file);
  if (k.error) { err(me + ': ' + k.error); return 1; }
  const words = fpWords(k.fp);
  const url = pairingUrl({ base, handle, fp: k.fp });
  const qr = url ? qrHalfBlocks(qrMatrix(url), { invert: a.includes('--invert') }) : [];
  if (a.includes('--json')) {
    out(JSON.stringify({ fingerprint: k.fp, words, pairingUrl: url || null, handle: url ? handle : null }));
    return 0;
  }
  if (k.storedMismatch) err('warning: the fp stored in ' + file + ' does not match its key — showing the fingerprint of the key itself');
  if (a.includes('--words')) { out(words.join(' ')); return 0; }
  const noLink = () => err(me + ': not enrolled: on https://' + (base || '<base>') + '/dashboard press + Add a box (or reinstall/replace on the tile) and run its command here');
  const tooLong = () => err(me + ': the pairing link is too long for a QR; use the link itself');
  if (a.includes('--qr')) {
    if (!url) { noLink(); return 1; }
    if (!qr.length) { tooLong(); return 1; }
    for (const l of qr) out(l);
    return 0;
  }
  if (a.includes('--pair')) {
    if (!url) { noLink(); return 1; }
    out('Open this link on the device you want to connect, or scan the code:');
    out('');
    out('  ' + url);
    out('');
    if (qr.length) for (const l of qr) out(l); else tooLong();
    out('');
    out('A browser with no pin pins this key when the link matches. It shows these words: ' + words.join(' '));
    out('A browser that already has a pin shows whether that pin matches, and does not replace a different one.');
    out('The link carries only this box\'s key fingerprint. It grants no access.');
    return 0;
  }
  out('box identity');
  out('  words        ' + words.join(' '));
  out('  fingerprint  ' + k.fp);
  out('  pairing link ' + (url || '(not enrolled — no handle yet)'));
  if (qr.length) { out(''); for (const l of qr) out(l); }
  else if (url) tooLong();
  out('');
  out('Compare the words or the fingerprint with your browser: the Trust prompt, or the fingerprint on the desktop status bar or in Settings.');
  return 0;
}

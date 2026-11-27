import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const CARD_PARTS = Object.freeze(['fp-qr.js', 'fp-words.js', 'conn-card.js']);

export function readCard(dir) {
  const parts = [];
  for (const f of CARD_PARTS) {
    try { parts.push(readFileSync(join(dir, f))); } catch { return null; }
  }
  return Buffer.concat(parts.flatMap((p, i) => (i ? [Buffer.from('\n'), p] : [p])));
}

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { TOOLBAR_PARTS, SHELL_PARTS, LAZY_PARTS, CT_PARTS } from './toolbar-parts.mjs';
import { CARD_PARTS } from './card-parts.mjs';

const here = (n) => readFileSync(fileURLToPath(new URL('./' + n, import.meta.url)), 'utf8');

export const HANDLE_KEYS_SRC = here('handle-keys.js');
export const CARD_SRC = CARD_PARTS.map(here).join('\n');
export const CARD_ONLY_SRC = here('conn-card.js');
export const CTRL_TUNNEL_SRC = [...CT_PARTS, 'ctrl-tunnel.js'].map(here).join('\n');
export const CTRL_TUNNEL_ONLY_SRC = here('ctrl-tunnel.js');
export const TOOLBAR_ONLY_SRC = here('toolbar.js');
export const SHELL_SRC = SHELL_PARTS.map(here).join('\n');
export const TOOLBAR_SRC = [...TOOLBAR_PARTS, ...LAZY_PARTS].map(here).join('\n');
export const UI_SRC = [HANDLE_KEYS_SRC, CARD_SRC, TOOLBAR_SRC].join('\n');

try {
  const iaPath = fileURLToPath(new URL('./settings-ia.js', import.meta.url));
  if (!globalThis.__ttSettingsIa && existsSync(iaPath)) (0, eval)(readFileSync(iaPath, 'utf8'));
} catch (e) { /* empty */ }

export function cssTemplate(src, name) {
  const head = 'const ' + name + ' = `';
  const at = src.indexOf(head);
  if (at < 0) throw new Error(`could not find the ${name} template`);
  const end = src.indexOf('`;', at + head.length);
  if (end < 0) throw new Error(`the ${name} template never closes`);
  const pieces = [...src.slice(at + head.length - 1, end + 1).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
  const body = pieces.join('');
  if (body.includes('${')) throw new Error(`the ${name} template gained interpolation; this reader assumes it is literal`);
  return body;
}

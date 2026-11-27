
export const THEMES = Object.freeze(['default', 'amoled', 'light']);
export const KEYMAP_KEYS = Object.freeze(['bar', 'list', 'snippets', 'pane', 'file', 'last']);
export const ORDER_ROWS = Object.freeze(['tmux', 'ess']);
export const MAX_PREF_STR = 40;
export const MAX_ORDER_ITEMS = 40;

export function validTheme(t) { return typeof t === 'string' && THEMES.includes(t); }

const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);

export function cleanKeymap(km) {
  if (!isObj(km)) return null;
  const clean = {};
  for (const k of KEYMAP_KEYS) if (typeof km[k] === 'string' && km[k].length <= MAX_PREF_STR) clean[k] = km[k];
  const kmv = Number(km.kmv);
  if (Number.isInteger(kmv) && kmv > 0 && kmv < 1000) clean.kmv = kmv;
  return clean;
}

export function cleanOrder(o) {
  if (!isObj(o)) return null;
  const clean = {};
  for (const k of ORDER_ROWS) {
    if (Array.isArray(o[k])) clean[k] = o[k].filter((s) => typeof s === 'string').slice(0, MAX_ORDER_ITEMS).map((s) => s.slice(0, MAX_PREF_STR));
  }
  return clean;
}

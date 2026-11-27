
export const STOCK_STATUS_STYLE = 'bg=colour234,fg=colour252';

export const THEME_STATUS_STYLE = Object.freeze({
  default: 'bg=#0e0e0e,fg=#e3e3e3',
  amoled: 'bg=#000000,fg=#e6e6e6',
  light: STOCK_STATUS_STYLE,
});

export function statusStyleFor(theme) {
  const k = Object.prototype.hasOwnProperty.call(THEME_STATUS_STYLE, theme) ? theme : 'default';
  return THEME_STATUS_STYLE[k];
}

export function normStyle(s) {
  return String(s || '').toLowerCase().split(',').map((p) => p.trim()).filter(Boolean).sort().join(',');
}

const OWNED = new Set([STOCK_STATUS_STYLE, ...Object.values(THEME_STATUS_STYLE)].map(normStyle));

export function isOwnedStatusStyle(cur) { return OWNED.has(normStyle(cur)); }

export function statusThemeEnabled(env) {
  const v = String((env || {}).TT_TMUX_STATUS_THEME || '').trim().toLowerCase();
  return !['0', 'off', 'false', 'no'].includes(v);
}

export function planStatusStyle({ cur, theme, mode } = {}) {
  if (cur == null) return '';
  const want = statusStyleFor(theme);
  const c = normStyle(cur);
  if (c === normStyle(want)) return '';
  if (!isOwnedStatusStyle(cur)) return '';
  if (mode === 'reconcile' && c !== normStyle(STOCK_STATUS_STYLE)) return '';
  return want;
}

export function createStatusThemer({ run, theme, env = {} } = {}) {
  const apply = async (mode, name) => {
    if (!statusThemeEnabled(env)) return '';
    const t = name || theme();
    const r = await run(['show-options', '-gv', 'status-style']);
    const style = planStatusStyle({ cur: r && r.ok ? r.out.trim() : null, theme: t, mode });
    if (!style) return '';
    const w = await run(['set-option', '-g', 'status-style', style]);
    return w && w.ok ? style : '';
  };
  return {
    set: (name) => apply('set', name),
    reconcile: () => apply('reconcile'),
  };
}


export function withoutBoxArg(url, key) {
  const s = String(url || '');
  const q = s.indexOf('?');
  const base = q < 0 ? s : s.slice(0, q);
  const re = new RegExp(`^arg=${key}:`, 'i');
  const parts = (q < 0 ? '' : s.slice(q + 1)).split('&').filter((p) => {
    if (!p) return false;
    let d;
    try { d = decodeURIComponent(p); } catch { return false; }
    return !re.test(d);
  });
  return { base, parts };
}

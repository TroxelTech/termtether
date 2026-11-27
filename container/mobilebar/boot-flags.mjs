
export const BOOT_FLAG = 'TT_BOOT_NEXT';

export const bootFlagOn = (env = process.env) => /^(1|true|yes|on)$/i.test(String((env && env[BOOT_FLAG]) || ''));

export function bootFlagged(src, on, name = 'source') {
  const text = String(src);
  const lines = text.split('\n');
  const out = [];
  let part = 'none';
  let opened = 0;
  lines.forEach((ln, i) => {
    const where = `${name}:${i + 1}`;
    if (ln.startsWith('//#')) {
      const d = ln.trimEnd();
      if (d === '//#if ' + BOOT_FLAG) {
        if (part !== 'none') throw new Error(`[boot-flags] ${where}: nested #if (opened at line ${opened})`);
        part = 'new'; opened = i + 1;
      } else if (d === '//#else') {
        if (part !== 'new') throw new Error(`[boot-flags] ${where}: #else outside an #if`);
        part = 'old';
      } else if (d === '//#endif') {
        if (part === 'none') throw new Error(`[boot-flags] ${where}: #endif without #if`);
        part = 'none';
      } else {
        throw new Error(`[boot-flags] ${where}: unknown directive ${JSON.stringify(d)}`);
      }
      return;
    }
    if (ln.startsWith('//+')) {
      if (part !== 'new') throw new Error(`[boot-flags] ${where}: "//+" line outside the #if section`);
      if (/\r(?!$)|[\u2028\u2029]/.test(ln)) throw new Error(`[boot-flags] ${where}: "//+" line holds a lone CR, U+2028 or U+2029`);
      if (on) out.push(ln.slice(3));
      return;
    }
    if (part === 'new') throw new Error(`[boot-flags] ${where}: every line of the #if section starts with "//+"`);
    if (part === 'old' && on) return;
    out.push(ln);
  });
  if (part !== 'none') throw new Error(`[boot-flags] ${name}: #if at line ${opened} is never closed`);
  return out.join('\n');
}

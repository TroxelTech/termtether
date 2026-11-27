import { opendir, lstat } from 'node:fs/promises';

export const LIST_MAX_ENTRIES = 100000;
export const LIST_MAX_MS = 60 * 1000;

export async function archiveNames(parent, base, caps) {
  const c = caps || {};
  const maxEntries = c.maxEntries || LIST_MAX_ENTRIES, maxMs = c.maxMs || LIST_MAX_MS;
  const clock = c.now || Date.now, t0 = clock();
  const P = Buffer.from(parent), SL = Buffer.from('/'), b = Buffer.from(base);
  const at = (rel) => Buffer.concat([P, SL, rel]);
  const names = [b], stack = [b];
  let links = 0, skipped = 0;
  while (stack.length) {
    if (c.aborted && c.aborted()) return { ok: false, reason: 'cancelled' };
    const rel = stack.pop();
    let h; try { h = await opendir(at(rel), { bufferSize: 64, encoding: 'buffer' }); } catch (e) { continue; }
    try {
      for await (const ent of h) {
        const r = Buffer.concat([rel, SL, ent.name]);
        let kind = ent.isSymbolicLink() ? 'link' : ent.isDirectory() ? 'dir' : ent.isFile() ? 'file'
          : (ent.isFIFO() || ent.isSocket() || ent.isCharacterDevice() || ent.isBlockDevice()) ? 'other' : '';
        if (!kind) {
          const st = await lstat(at(r)).catch(() => null);
          kind = !st ? 'other' : st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other';
        }
        if (kind === 'link') { links++; continue; }
        if (kind === 'other' || ent.name.includes(10) || ent.name.includes(13)) { skipped++; continue; }
        names.push(r);
        if (kind === 'dir') stack.push(r);
        if (names.length > maxEntries) return { ok: false, reason: `more than ${maxEntries} entries` };
        if (clock() - t0 > maxMs) return { ok: false, reason: 'too large to list in time' };
      }
    } catch (e) { /* empty */ }
  }
  return { ok: true, names, links, skipped };
}

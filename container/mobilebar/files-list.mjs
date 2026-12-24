import { opendir, readdir, stat, lstat, readlink, realpath } from 'node:fs/promises';
import nodePath from 'node:path';
import { within } from './fs-jail.mjs';
import { viewKind } from './path-view.mjs';

const SCAN_MAX = 100_000;
const SORT_CHUNK = 5000;
const SNIFF_MAX = 2 * 1024 * 1024;
const VIEWS = new Set(['image', 'media', 'pdf', 'markdown', 'text']);
const GONE = new Set(['ENOENT', 'ENOTDIR', 'ELOOP', 'ENAMETOOLONG']);
const turn = () => new Promise((r) => setImmediate(r));
const collate = new Intl.Collator().compare;
const byRow = (a, b) => (a.dir === b.dir ? collate(a.name, b.name) : (a.dir ? -1 : 1));

export function lsEntry(name, s, target) {
  const file = s.isFile();
  const e = { name, dir: s.isDirectory(), size: file ? s.size : 0 };
  if (typeof s.mtimeMs === 'number') e.mtime = Math.round(s.mtimeMs);
  if (file && target !== null) {
    const k = viewKind(target === undefined ? name : target);
    if (VIEWS.has(k.kind)) {
      e.view = k.kind;
      if (k.kind === 'image' || k.kind === 'media') e.mime = k.mime;
    } else if (k.kind === 'sniff' && s.size <= SNIFF_MAX) e.sniff = true;
  }
  return e;
}

async function readNames(dir, max) {
  const out = [];
  const h = await opendir(dir, { bufferSize: 512 });
  try {
    for await (const d of h) {
      out.push({ name: d.name, dir: d.isDirectory(), link: d.isSymbolicLink() });
      if (out.length >= max) break;
    }
    return out;
  } catch (e) {
    return (await readdir(dir)).slice(0, max).map((name) => ({ name, dir: false, link: null }));
  }
}

async function breaksInside(root, dir, path) {
  let at; try { at = await readlink(path); } catch (e) { return false; }
  if (at[0] !== '/') at = dir + '/' + at;
  for (;;) {
    at = at.replace(/\/+$/, '');
    const cut = at.lastIndexOf('/');
    if (cut < 0) return false;
    const base = at.slice(cut + 1);
    at = at.slice(0, cut) || '/';
    let real;
    try { real = await realpath(at); } catch (e) { if (e.code === 'ENOENT' && at !== '/') continue; return false; }
    if (!within(root, real)) return false;
    try { await lstat(real + '/' + base); return false; } catch (e) { return e.code === 'ENOENT'; }
  }
}

async function rowOf(dir, ent, root, statOf) {
  const path = nodePath.join(dir, ent.name);
  let link = ent.link;
  if (link === null) { try { link = (await lstat(path)).isSymbolicLink(); } catch (e) { link = false; } }
  const bare = { name: ent.name, dir: false, size: 0, ...(link ? { link: true } : {}) };
  const unseen = (e) => (e.code === 'ENOENT' && !ent.name.includes('\ufffd') ? null : { ...bare, dir: ent.dir, noread: true });
  if (!link) { try { return lsEntry(ent.name, await statOf(path)); } catch (e) { return unseen(e); } }
  let target = null;
  try { target = await realpath(path); } catch (e) {
    try { await lstat(path); } catch (e2) { return unseen(e2); }
    if (root) return (await breaksInside(root, dir, path)) ? { ...bare, broken: true } : bare;
  }
  if (root && !within(root, target)) return bare;
  try { return { ...lsEntry(ent.name, await statOf(root ? target : path), target), link: true }; } catch (e) {
    return { ...bare, ...(GONE.has(e.code) ? { broken: true } : { noread: true }) };
  }
}

async function each(list, conc, work) {
  let i = 0;
  const lane = async () => { while (i < list.length) await work(list[i++]); };
  await Promise.all(Array.from({ length: Math.min(conc, list.length) }, lane));
}

export async function listFolder(dir, { root = '', limit = 5000, conc = 32, scanMax = SCAN_MAX, stat: statOf = stat } = {}) {
  const names = await readNames(dir, scanMax);
  let gone = 0;
  const fill = async (ent) => {
    ent.row = await rowOf(dir, ent, root, statOf);
    if (ent.row) ent.dir = ent.row.dir; else gone++;
  };
  await each(names.filter((n) => n.link !== false).slice(0, limit), conc, fill);
  let kept = [];
  for (let i = 0; i < names.length; i += SORT_CHUNK) {
    kept = kept.concat(names.slice(i, i + SORT_CHUNK).filter((n) => n.row !== null)).sort(byRow).slice(0, limit);
    await turn();
  }
  await each(kept.filter((n) => n.row === undefined), conc, fill);
  const entries = kept.map((n) => n.row).filter(Boolean), total = names.length - gone;
  return { entries, total, truncated: entries.length < total };
}

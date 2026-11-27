import { realpathSync } from 'node:fs';
import { isAbsolute, sep } from 'node:path';
import { homeDirs, homePathRefusal } from './collab-path-deny.mjs';

const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;
export const SEND_PATH_MAX = 4096;

class PathError extends Error {
  constructor(code, detail = '') { super(code); this.code = code; this.detail = detail; }
}

const within = (p, root) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

function belowRoot(p, roots) {
  const root = roots.find((r) => within(p, r));
  if (!root) return null;
  return p.slice(root.length).split(sep).filter(Boolean);
}

export function checkSendPath(path, { roots = [], deny = [], realpath = realpathSync, homes = homeDirs(undefined, realpath), platform = process.platform } = {}) {
  if (typeof path !== 'string' || path.length === 0 || path.length > SEND_PATH_MAX || path.includes('\0')) {
    throw new PathError('bad-path', 'not a path');
  }
  if (!isAbsolute(path)) throw new PathError('bad-path', 'not absolute');
  if (UNSAFE_CHARS.test(path)) throw new PathError('bad-path', 'control or bidi character');
  if (path.split('/').some((s) => s === '.' || s === '..')) throw new PathError('bad-path', 'dot segment');
  let real;
  try { real = realpath(path); } catch { throw new PathError('not-a-file', 'no such file'); }
  const realRoots = [];
  for (const r of roots) { try { realRoots.push(realpath(r)); } catch { /* empty */ } }
  if (!realRoots.length) throw new PathError('outside-roots', 'no allowed root');
  const named = belowRoot(path, [...roots, ...realRoots]);
  const resolved = belowRoot(real, realRoots);
  if (!named || !resolved) throw new PathError('outside-roots', 'not under an allowed root');
  if (named.some((s) => s.startsWith('.')) || resolved.some((s) => s.startsWith('.'))) {
    throw new PathError('hidden-path', 'a hidden file or directory');
  }
  const measured = [...homes, ...roots, ...realRoots];
  const sys = homePathRefusal(path, { homes: measured, platform }) || homePathRefusal(real, { homes: measured, platform });
  if (sys) throw new PathError('denied', sys);
  for (const d of deny) {
    if (typeof d !== 'string' || !d) continue;
    let rd = d;
    try { rd = realpath(d); } catch { /* empty */ }
    if (within(real, rd) || within(path, d)) throw new PathError('denied', 'inside TermTether config, state or install');
  }
  return real;
}

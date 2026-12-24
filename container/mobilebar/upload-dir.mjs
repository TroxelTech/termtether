import { statSync, mkdirSync, accessSync, constants as FS } from 'node:fs';
import nodePath from 'node:path';
import { HOME, CONFIG_DIR } from './config.mjs';
import { jailPath, fsJailRoot } from './fs-jail.mjs';
import { settingSpec, settingsFile, readStore, coerceValue, operatorValue, SCOPE_PRODUCT } from './settings.mjs';

export const UPLOAD_DIR_KEY = 'files.uploadDir';

export const expandHome = (p, home = HOME) => (p === '~' || p.startsWith('~/') ? home + p.slice(1) : p);

export function uploadDir({ env = process.env, home = HOME, configDir = CONFIG_DIR } = {}) {
  const spec = settingSpec(UPLOAD_DIR_KEY);
  const op = operatorValue(spec, env);
  const own = coerceValue(spec, readStore(settingsFile(SCOPE_PRODUCT, { configDir }))[UPLOAD_DIR_KEY]);
  return nodePath.resolve(expandHome(op !== undefined ? op : own.ok ? own.value : spec.default, home));
}

const WHY = { EACCES: 'permission denied', EPERM: 'permission denied', EROFS: 'that disk is read-only', ENOTDIR: 'part of that path is a file', ENAMETOOLONG: 'the path is too long', ENOSPC: 'the disk is full' };

export function checkUploadDir(value, { home = HOME, jail = fsJailRoot(process.env, home), make = false } = {}) {
  const v = jailPath(jail, expandHome(String(value), home));
  if (!v.ok) return { ok: false, error: v.reason };
  let st = null;
  try { st = statSync(v.path); } catch (e) {
    if (e.code !== 'ENOENT') return { ok: false, error: 'Can\'t use that folder: ' + (WHY[e.code] || 'it can\'t be read') + '.' };
    if (!make) return { ok: true, path: v.path };
    try { mkdirSync(v.path, { recursive: true, mode: 0o700 }); st = statSync(v.path); } catch (e2) {
      return { ok: false, error: 'Can\'t create that folder: ' + (WHY[e2.code] || 'it could not be made') + '.' };
    }
  }
  if (!st.isDirectory()) return { ok: false, error: 'That is a file, not a folder.' };
  try { accessSync(v.path, FS.W_OK | FS.X_OK); } catch (e) { return { ok: false, error: 'TermTether can\'t write to that folder: ' + (WHY[e.code] || 'not allowed') + '.' }; }
  return { ok: true, path: v.path };
}

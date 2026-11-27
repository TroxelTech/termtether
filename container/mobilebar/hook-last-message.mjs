import * as nodeFs from 'node:fs';
import { join } from 'node:path';

export const HOOK_DIR_REL = join('.local', 'state', 'termtether-agent-hooks');
export const LAST_MAX = 64 * 1024;
export const MTIME_SLACK_MS = 2000;
export const HOOK_PANE_FMT = '#{pane_id}|#{@tt_agent_kind}|#{@tt_agent_ts}';

const PANE_RE = /^%(\d{1,6})$/;
const TS_RE = /^\d{1,16}$/;
const ENDED = new Set(['finished', 'failed']);

export function parseHookPane(line) {
  const [pane = '', kind = '', ts = ''] = String(line || '').trim().split('|');
  if (!PANE_RE.test(pane) || !ENDED.has(kind) || !TS_RE.test(ts)) return null;
  const n = Number(ts);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return { pane, kind, ts: n };
}

function trustedDir(dir, fs, uid) {
  let st;
  try { st = fs.lstatSync(dir); } catch { return false; }
  if (!st.isDirectory()) return false;
  if (uid != null && st.uid !== uid) return false;
  return (st.mode & 0o077) === 0;
}

export function readHookLastMessage({ home, paneInfo, fs = nodeFs, uid = typeof process.getuid === 'function' ? process.getuid() : null } = {}) {
  if (!home || !paneInfo) return null;
  const m = PANE_RE.exec(String(paneInfo.pane || ''));
  if (!m) return null;
  const dir = join(home, HOOK_DIR_REL);
  const lastDir = join(dir, 'last');
  if (!trustedDir(dir, fs, uid) || !trustedDir(lastDir, fs, uid)) return null;
  const file = join(lastDir, `${m[1]}.txt`);
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size === 0) return null;
    if (uid != null && st.uid !== uid) return null;
    if (st.mtimeMs + MTIME_SLACK_MS < paneInfo.ts) return null;
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(st.size, LAST_MAX));
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const text = buf.subarray(0, n).toString('utf8');
      return text.trim() ? text : null;
    } finally { fs.closeSync(fd); }
  } catch {
    return null;
  }
}

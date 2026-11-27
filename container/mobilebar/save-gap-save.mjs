import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SAVE_OUTCOME_FILE } from './save-gap.mjs';

export const SAVE_WAIT_MS = 25000;
export const SAVE_POLL_MS = 400;
const SAFE_HOME = /^\/[A-Za-z0-9._/-]*$/;

export function saveScriptPath(home) {
  const h = String(home || '').replace(/\/+$/, '');
  if (!h || !SAFE_HOME.test(h) || h.split('/').includes('..')) return '';
  return `${h}/.tmux/plugins/tmux-resurrect/scripts/save.sh`;
}

export function saveNowArgs(home) {
  const script = saveScriptPath(home);
  return script ? ['run-shell', '-b', `'${script}' quiet`] : null;
}

function outcomeStamp(dir) {
  try { const s = statSync(join(dir, SAVE_OUTCOME_FILE)); return `${s.ino}:${s.mtimeMs}:${s.size}`; } catch { return ''; }
}

export function makeSaveNow({ dir, home, run, exists = existsSync, stamp = outcomeStamp,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), waitMs = SAVE_WAIT_MS, pollMs = SAVE_POLL_MS, clock = Date.now }) {
  let inflight = null;
  async function once() {
    const args = saveNowArgs(home);
    if (!args) return { result: 'failed', error: 'no usable home directory' };
    if (!exists(saveScriptPath(home))) return { result: 'failed', error: 'tmux-resurrect is not installed' };
    const before = stamp(dir);
    const err = await new Promise((resolve) => { try { run(args, (e) => resolve(e || null)); } catch (e) { resolve(e); } });
    if (err) return { result: 'failed', error: 'tmux could not start the save' };
    const until = clock() + waitMs;
    while (clock() < until) {
      await sleep(pollMs);
      if (stamp(dir) !== before) return { result: 'saved' };
    }
    return { result: 'unconfirmed' };
  }
  return function saveNow() {
    if (!inflight) inflight = once().finally(() => { inflight = null; });
    return inflight;
  };
}

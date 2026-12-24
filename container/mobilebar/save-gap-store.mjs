import { readFileSync } from 'node:fs';
import { writeFileAtomic } from './http-util.mjs';
import { join } from 'node:path';
import { SAVE_OUTCOME_FILE, parseSaveOutcome, saveGap, parseDismissal, dismissDecision, dismissalRecord, dismissedAt } from './save-gap.mjs';

export const DISMISS_FILE = 'termtether-save-gap-dismissed.json';

const readText = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };

export function readSaveOutcome(dir) { return parseSaveOutcome(readText(join(dir, SAVE_OUTCOME_FILE))); }

export function readDismissal(dir) { return parseDismissal(readText(join(dir, DISMISS_FILE))); }

export function readSaveGapView(dir) {
  const gap = saveGap(readSaveOutcome(dir));
  if (!gap) return null;
  const { panes: _panes, ...view } = gap;
  return { ...view, dismissedAt: dismissedAt(gap, readDismissal(dir)) };
}

export function dismissSaveGap(dir, key, via, now = new Date()) {
  const gap = saveGap(readSaveOutcome(dir));
  const d = dismissDecision(gap, key);
  if (d !== 'write') return { result: d, gap: readSaveGapView(dir) };
  const path = join(dir, DISMISS_FILE);
  writeFileAtomic(path, dismissalRecord(gap, via, now), { mode: 0o600 });
  return { result: 'dismissed', gap: readSaveGapView(dir) };
}

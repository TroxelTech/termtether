import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { SAVE_OUTCOME_FILE, parseSaveOutcome, saveGap, parseDismissal, dismissDecision, dismissalRecord, dismissedAt } from './save-gap.mjs';

export const DISMISS_FILE = 'termtether-save-gap-dismissed.json';

const readText = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };

export function readSaveOutcome(dir) { return parseSaveOutcome(readText(join(dir, SAVE_OUTCOME_FILE))); }

export function readDismissal(dir) { return parseDismissal(readText(join(dir, DISMISS_FILE))); }

export function readSaveGapView(dir) {
  const gap = saveGap(readSaveOutcome(dir));
  if (!gap) return null;
  return { ...gap, dismissedAt: dismissedAt(gap, readDismissal(dir)) };
}

export function dismissSaveGap(dir, key, via, now = new Date()) {
  const gap = saveGap(readSaveOutcome(dir));
  const d = dismissDecision(gap, key);
  if (d !== 'write') return { result: d, gap: readSaveGapView(dir) };
  const path = join(dir, DISMISS_FILE);
  const tmp = `${path}.tmp.${process.pid}`;
  try {
    writeFileSync(tmp, dismissalRecord(gap, via, now), { mode: 0o600 });
    renameSync(tmp, path);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* empty */ }
    throw e;
  }
  return { result: 'dismissed', gap: readSaveGapView(dir) };
}

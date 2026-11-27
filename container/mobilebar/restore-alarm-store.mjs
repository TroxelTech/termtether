import { readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { HISTORY_FILE, foldHistory, ackDecision, ackLine } from './restore-alarm.mjs';

export function historyPath(dir) { return join(dir, HISTORY_FILE); }

export function readAlarm(dir) {
  let text = '';
  try { text = readFileSync(historyPath(dir), 'utf8'); } catch { /* empty */ }
  return foldHistory(text);
}

export function ackAlarm(dir, key, via, now = new Date()) {
  const cur = readAlarm(dir);
  const d = ackDecision(cur, key == null && cur ? cur.key : key);
  if (d !== 'write') return { result: d, alarm: cur };
  const line = ackLine(cur, via, now);
  appendFileSync(historyPath(dir), line);
  let after = readAlarm(dir);
  if (after && after.lastAt <= cur.lastAt) {
    appendFileSync(historyPath(dir), line);
    after = readAlarm(dir);
  }
  return { result: 'acked', alarm: after, acked: cur };
}

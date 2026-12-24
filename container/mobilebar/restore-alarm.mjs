
export const HISTORY_FILE = 'termtether-restore-history.jsonl';
export const ACK_FLAG = '--ack-restore';
export const HISTORY_MAX_LINES = 400;
export const HISTORY_KEEP_LINES = 200;
const MAX_LOST_NAMES = 20;

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; };
const str = (v) => (typeof v === 'string' ? v : '');

export function runVerdict(run) {
  if (!run || str(run.note) === 'no-map' || num(run.mapEntries) === 0) return 'none';
  if (num(run.failed) > 0 || num(run.skippedMissingPane) > 0) return 'lost';
  return num(run.resumed) > 0 && num(run.unconfirmed) === 0 ? 'ok' : 'none';
}

export function runLostPanes(run) {
  return num(run.skippedMissingPane) + num(run.failed);
}

export function alarmKey(a) {
  return a ? [a.since, a.lastAt, a.runs, a.lostPanes].join('|') : '';
}

function parseLine(line) {
  const s = String(line || '').trim();
  if (!s) return null;
  try {
    const j = JSON.parse(s);
    return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
  } catch { return null; }
}

export function foldHistory(text) {
  let a = null;
  for (const line of String(text || '').split('\n')) {
    const j = parseLine(line);
    if (!j) continue;
    if (typeof j.ack === 'string') {
      if (a && typeof j.through === 'string' && a.lastAt <= j.through) a = null;
      continue;
    }
    const v = runVerdict(j);
    if (v === 'ok') { a = null; continue; }
    if (v === 'none') continue;
    const at = str(j.at);
    if (!a) a = { since: at, lastAt: at, runs: 0, lostPanes: 0, lostSessions: [], key: '' };
    a.lastAt = at;
    a.runs += 1;
    a.lostPanes += runLostPanes(j);
    for (const n of Array.isArray(j.lostSessions) ? j.lostSessions : []) {
      if (typeof n === 'string' && n && !a.lostSessions.includes(n) && a.lostSessions.length < MAX_LOST_NAMES) a.lostSessions.push(n);
    }
    a.key = alarmKey(a);
  }
  return a;
}

export function ackLine(alarm, via, now = new Date()) {
  return JSON.stringify({ ack: alarm.key, through: alarm.lastAt, at: now.toISOString(), via: via === 'ui' ? 'ui' : 'cli' }) + '\n';
}

export function ackDecision(alarm, key) {
  if (!alarm) return 'none';
  return key === alarm.key ? 'write' : 'stale';
}

export function alarmSummary(a) {
  if (!a) return '';
  const panes = `${a.lostPanes} pane${a.lostPanes === 1 ? '' : 's'}`;
  const runs = a.runs > 1 ? ` across ${a.runs} restores` : '';
  const names = a.lostSessions.length ? ` (${a.lostSessions.join(', ')})` : '';
  return `Restore lost ${panes}${runs}${names}`;
}

export function alarmView(a) {
  if (!a) return { alarm: null };
  return { alarm: { since: a.since, lastAt: a.lastAt, runs: a.runs, lostPanes: a.lostPanes, lostSessions: a.lostSessions.slice(), key: a.key, summary: alarmSummary(a) } };
}

export function alarmReport(a, { cliName = 'termtether', platform = 'linux' } = {}) {
  if (platform === 'darwin') return { lines: [], alarm: false };
  if (!a) return { lines: ['  ✓ restore alarm: clear (no unacknowledged lost panes).'], alarm: false };
  const when = a.runs > 1 ? `between ${a.since || 'unknown time'} and ${a.lastAt || 'unknown time'}` : `at ${a.lastAt || 'unknown time'}`;
  return {
    lines: [
      `  ✗ restore alarm: ${alarmSummary(a)} ${when}. Acknowledge it in the TermTether page or run \`${cliName} doctor ${ACK_FLAG}\`.`,
      '  (doctor stays failing until it is acknowledged or a later restore brings every pane back; a restore with nothing to resume does not clear it)',
    ],
    alarm: true,
  };
}

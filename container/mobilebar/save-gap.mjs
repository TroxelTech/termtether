
export const SAVE_OUTCOME_FILE = 'termtether-save-outcome.json';
const MAX_TARGETS = 20;

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; };

export function parseSaveOutcome(raw) {
  if (raw == null || raw === '') return null;
  let j;
  try { j = JSON.parse(String(raw)); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j) || j.kind !== 'resurrect-save') return null;
  return {
    at: typeof j.at === 'string' ? j.at : '',
    claudePanes: num(j.claudePanes),
    saved: num(j.saved),
    pending: num(j.pending),
    unsaved: num(j.unsaved),
    unsavedTargets: Array.isArray(j.unsavedTargets)
      ? j.unsavedTargets.filter((x) => typeof x === 'string' && x !== '').slice(0, MAX_TARGETS)
      : [],
  };
}

export function saveGapKey(outcome) {
  return outcome ? JSON.stringify([outcome.at, outcome.unsavedTargets]) : '';
}

export function dismissDecision(gap, key) {
  if (!gap) return 'none';
  return typeof key === 'string' && key !== '' && key === gap.key ? 'write' : 'stale';
}

export function parseDismissal(raw) {
  if (raw == null || raw === '') return null;
  let j;
  try { j = JSON.parse(String(raw)); } catch { return null; }
  if (!j || typeof j !== 'object' || typeof j.key !== 'string' || !j.key) return null;
  return { key: j.key, at: typeof j.at === 'string' ? j.at : '', via: j.via === 'cli' ? 'cli' : 'ui' };
}

export function dismissalRecord(gap, via, now = new Date()) {
  return JSON.stringify({ key: gap.key, at: now.toISOString(), via: via === 'cli' ? 'cli' : 'ui' }) + '\n';
}

export function dismissedAt(gap, dismissal) {
  return gap && dismissal && dismissal.key === gap.key ? (dismissal.at || 'unknown time') : '';
}

export function saveGap(outcome) {
  if (!outcome || outcome.unsaved <= 0) return null;
  const panes = `${outcome.unsaved} of ${outcome.claudePanes} claude pane${outcome.claudePanes === 1 ? '' : 's'}`;
  const where = outcome.unsavedTargets.length ? ` (${outcome.unsavedTargets.join(', ')})` : '';
  return {
    at: outcome.at,
    claudePanes: outcome.claudePanes,
    saved: outcome.saved,
    unsaved: outcome.unsaved,
    unsavedTargets: outcome.unsavedTargets.slice(),
    key: saveGapKey(outcome),
    summary: `Last save could not map ${panes} to a conversation${where} — they would not resume after a reboot`,
  };
}

export function saveGapReport(outcome, { platform = 'linux', logPath = '', dismissal = null } = {}) {
  if (platform === 'darwin') return { lines: [], alarm: false };
  if (!outcome) return { lines: ['  resurrect save: no save outcome recorded yet (written on the next tmux-resurrect save).'], alarm: false };
  const gap = saveGap(outcome);
  const when = outcome.at || 'unknown time';
  if (!gap) {
    const fresh = outcome.pending ? ` (${outcome.pending} new pane(s) with no transcript yet)` : '';
    return { lines: [`  ✓ resurrect save: ${outcome.saved} of ${outcome.claudePanes} claude pane(s) mapped to a conversation at ${when}${fresh}.`], alarm: false };
  }
  const log = logPath ? ` See ${logPath} for why each one was not saved.` : '';
  const hidden = dismissedAt(gap, dismissal);
  const note = hidden ? ` (dismissed in the page at ${hidden}; doctor still reports it)` : '';
  return {
    lines: [
      `  ✗ resurrect save: ${gap.summary}. Saved at ${when}.${note}${log}`,
      '  (clears on the next save that maps every pane; a pane whose title watcher died is re-attached once its conversation is confirmed)',
    ],
    alarm: true,
  };
}

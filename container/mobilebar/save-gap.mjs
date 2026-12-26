import { createHash } from 'node:crypto';

export const SAVE_OUTCOME_FILE = 'termtether-save-outcome.json';
const MAX_TARGETS = 20;

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; };

const text = (v) => typeof v === 'string' && v !== '';
const list = (v, ok) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && ok(x)) : []);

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
    unsavedPanes: list(j.unsavedPanes, (p) => text(p.target) && text(p.reason))
      .map((p) => ({ target: p.target, reason: p.reason, who: text(p.who) ? p.who : '', since: text(p.since) ? p.since : '' })),
    shared: list(j.shared, (p) => text(p.target) && text(p.with)).slice(0, MAX_TARGETS).map((p) => ({ target: p.target, with: p.with })),
  };
}

export function hooksSilent(outcome) {
  return !!outcome && outcome.unsaved > 0 && outcome.unsavedPanes.length === outcome.unsaved
    && outcome.unsavedPanes.every((p) => p.reason === 'no-hook');
}

function gapPanes(outcome) {
  const ids = outcome.unsavedPanes.map((p) => (p.who && p.since ? `${p.who} ${p.reason} ${p.since}` : ''));
  return ids.length === outcome.unsaved && ids.every(Boolean) ? ids.sort() : [];
}

export function saveGapKey(outcome) {
  if (!outcome) return '';
  const ids = gapPanes(outcome);
  return ids.length ? createHash('sha256').update(JSON.stringify(ids)).digest('hex') : JSON.stringify([outcome.at, outcome.unsavedTargets]);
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
  return { key: j.key, panes: Array.isArray(j.panes) ? j.panes.filter(text) : [], at: typeof j.at === 'string' ? j.at : '', via: j.via === 'cli' ? 'cli' : 'ui' };
}

export function dismissalRecord(gap, via, now = new Date()) {
  return JSON.stringify({ key: gap.key, panes: gap.panes, at: now.toISOString(), via: via === 'cli' ? 'cli' : 'ui' }) + '\n';
}

export function dismissedAt(gap, dismissal) {
  if (!gap || !dismissal) return '';
  const seen = dismissal.key === gap.key || (gap.panes.length > 0 && gap.panes.every((p) => dismissal.panes.includes(p)));
  return seen ? (dismissal.at || 'unknown time') : '';
}

const some = (names) => names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
const STOPPED = 'Claude stopped there without closing, or runs behind another program. Run `claude --resume` there to keep the conversation, or close the pane.';
const UNKNOWN = 'TermTether can\'t tell which conversation is open there. Run `termtether update`, then quit Claude there and reopen it with `claude --resume`.';

function gapHelp(outcome) {
  const of = (stopped) => outcome.unsavedPanes.filter((p) => (p.reason === 'stopped') === stopped).map((p) => p.target);
  if (outcome.unsavedPanes.length !== outcome.unsaved) return `${some(outcome.unsavedTargets) || 'some panes'}: the log that \`termtether doctor\` names says why.`;
  return [[of(true), STOPPED], [of(false), UNKNOWN]].filter(([t]) => t.length).map(([t, why]) => `${some(t)}: ${why}`).join(' ');
}

export function saveGap(outcome) {
  if (!outcome || outcome.unsaved <= 0) return null;
  const panes = `${outcome.unsaved} of ${outcome.claudePanes} Claude pane${outcome.claudePanes === 1 ? '' : 's'}`;
  const where = outcome.unsavedTargets.length ? ` (${outcome.unsavedTargets.join(', ')})` : '';
  if (hooksSilent(outcome)) {
    return {
      at: outcome.at, claudePanes: outcome.claudePanes, saved: outcome.saved, unsaved: outcome.unsaved,
      unsavedTargets: outcome.unsavedTargets.slice(),
      panes: gapPanes(outcome),
      key: saveGapKey(outcome),
      cause: 'hooks',
      summary: 'TermTether\'s Claude hooks aren\'t reporting on this box',
      short: 'Claude hooks not reporting',
      help: `So ${panes} would not reopen after a restart${where}. Re-install the hooks with \`termtether update\` (the fix \`termtether doctor\` offers).`,
    };
  }
  return {
    at: outcome.at,
    claudePanes: outcome.claudePanes,
    saved: outcome.saved,
    unsaved: outcome.unsaved,
    unsavedTargets: outcome.unsavedTargets.slice(),
    panes: gapPanes(outcome),
    key: saveGapKey(outcome),
    summary: `${panes} would not reopen after a restart${where}`,
    help: gapHelp(outcome),
  };
}

export function saveGapReport(outcome, { platform = 'linux', logPath = '', dismissal = null } = {}) {
  if (platform === 'darwin') return { lines: [], alarm: false };
  if (!outcome) return { lines: ['  resurrect save: no save outcome recorded yet (written on the next tmux-resurrect save).'], alarm: false };
  const gap = saveGap(outcome);
  const when = outcome.at || 'unknown time';
  const shared = outcome.shared.map((p) => `  ${p.target}: its conversation is saved through ${p.with}. After a restart it opens there, and ${p.target} comes back as a shell.`);
  if (!gap) {
    const fresh = outcome.pending ? ` (${outcome.pending} new pane(s) with no transcript yet)` : '';
    return { lines: [`  ✓ resurrect save: ${outcome.saved} of ${outcome.claudePanes} claude pane(s) mapped to a conversation at ${when}${fresh}.`, ...shared], alarm: false };
  }
  const log = logPath ? ` See ${logPath} for why each one was not saved.` : '';
  const hidden = dismissedAt(gap, dismissal);
  const note = hidden ? ` (dismissed in the page at ${hidden}; doctor still reports it)` : '';
  return {
    lines: [
      `  ✗ resurrect save: ${gap.summary}. Saved at ${when}.${note}${log}`,
      `  ${gap.help}`,
      ...shared,
    ],
    alarm: true,
  };
}

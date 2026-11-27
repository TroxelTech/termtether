
export const OUTCOME_FILE = 'termtether-restore-outcome.json';
const MAX_LOST_NAMES = 20;

const RESURRECT_SCRIPTS = '/tmux-resurrect/scripts/';
function runsScript(name, args) {
  const a = Array.isArray(args) ? args : [];
  const hit = (v) => typeof v === 'string' && v.endsWith(RESURRECT_SCRIPTS + name);
  if (hit(a[0])) return true;
  const base = String(a[0] || '').split('/').pop();
  return (base === 'bash' || base === 'sh') && hit(a[1]);
}
export function staleSpinnerPids(procs) {
  const list = Array.isArray(procs) ? procs : [];
  const byPid = new Map(list.map((p) => [Number(p && p.pid), p]));
  const out = [];
  for (const p of list) {
    if (!p || !runsScript('tmux_spinner.sh', p.args)) continue;
    const parent = byPid.get(Number(p.ppid));
    if (parent && (runsScript('restore.sh', parent.args) || runsScript('save.sh', parent.args))) continue;
    out.push(Number(p.pid));
  }
  return out;
}
export function staleSpinnerLines(pids) {
  const n = Array.isArray(pids) ? pids.length : 0;
  if (!n) return [];
  return [
    `  ⚠ restore spinner: ${n} tmux-resurrect spinner(s) running with no restore or save behind them (pid ${pids.join(', ')}) — tmux's status line keeps saying "Restoring..." though nothing is restoring.`,
    '    Opening or reloading a terminal tab stops it (termtether-attach reaps it); or: kill ' + pids.join(' '),
  ];
}

const ageOrUnknown = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : -1);

export function parseOutcome(raw) {
  if (raw == null || raw === '') return null;
  let j;
  try { j = JSON.parse(String(raw)); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const num = (k) => {
    const n = Number(j[k]);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };
  return {
    at: typeof j.at === 'string' ? j.at : '',
    kind: typeof j.kind === 'string' ? j.kind : 'conversation-resume',
    platform: typeof j.platform === 'string' ? j.platform : '',
    mapEntries: num('mapEntries'),
    resumed: num('resumed'),
    skippedMissingPane: num('skippedMissingPane'),
    skippedMissingTranscript: num('skippedMissingTranscript'),
    failed: num('failed'),
    notReady: num('notReady'),
    unverified: num('unverified'),
    stale: num('stale'),
    stuck: num('stuck'),
    restoreAgeS: ageOrUnknown(j.restoreAgeS),
    verified: j.verified === true,
    note: typeof j.note === 'string' ? j.note : '',
    lostSessions: Array.isArray(j.lostSessions)
      ? j.lostSessions.filter((x) => typeof x === 'string' && x !== '').slice(0, MAX_LOST_NAMES)
      : [],
  };
}

export function outcomeLostPanes(outcome) {
  if (!outcome || outcome.note === 'no-map' || outcome.mapEntries === 0) return false;
  return outcome.failed > 0 || outcome.skippedMissingPane > 0;
}

function lostSummary(o) {
  const parts = [];
  if (o.skippedMissingPane > 0) parts.push(`${o.skippedMissingPane} pane(s) did not come back`);
  const notReady = o.notReady || 0;
  const unverified = o.unverified || 0;
  const stale = o.stale || 0;
  const stuck = o.stuck || 0;
  const refused = Math.max(0, o.failed - notReady - unverified - stale - stuck);
  const mins = Math.floor(Math.max(0, o.restoreAgeS ?? 0) / 60);
  if (stuck > 0) parts.push(`the restore hung for ${mins} min and was stopped before it resumed anything (${stuck} pane(s))`);
  if (stale > 0) parts.push(`${stale} pane(s) were not resumed: the restore finished ${mins} min after it started (it was stuck), too late to type into panes that may be in use`);
  if (refused > 0) parts.push(`${refused} pane(s) refused claude --resume`);
  if (notReady > 0) parts.push(`${notReady} pane(s) never showed an idle shell, so nothing was typed (a pager or prompt in front?)`);
  if (unverified > 0) parts.push(`${unverified} pane(s) got claude --resume but claude never came up`);
  const names = o.lostSessions && o.lostSessions.length ? `; sessions: ${o.lostSessions.join(', ')}` : '';
  return parts.join(', ') + names;
}

export function isPhantomTmuxArgv(args) {
  if (!Array.isArray(args)) return false;
  const i = args.indexOf('-S');
  if (i < 0) return false;
  const next = args[i + 1];
  return next == null || next === '';
}

export function restoreOutcomeReport({ outcome = null, platform = 'linux', outcomePath = '', phantom = false } = {}) {
  const lines = [];
  const isMac = platform === 'darwin';
  const pathNote = outcomePath ? ` (${outcomePath})` : '';

  if (isMac) {
    lines.push('  restore outcome: layout/snapshot only on macOS — conversation resume is Linux-only.');
    if (outcome) {
      lines.push(`  (unexpected outcome file present${pathNote}; ignored on macOS)`);
    } else {
      lines.push('  no conversation-resume outcome file — that is expected on this platform.');
    }
    return { lines, degraded: false };
  }

  if (!outcome) {
    lines.push(`  restore outcome: none recorded yet${pathNote || ''}.`);
    lines.push(`  (the post-restore hook writes ${OUTCOME_FILE} after continuum/resurrect runs; open a terminal or wait for @continuum-boot)`);
    if (phantom) {
      lines.push('  (a `tmux -S ""` server is running — its restore writes this file beside that server\'s @resurrect-dir, not this path)');
    }
    return { lines, degraded: false };
  }

  const when = outcome.at || 'unknown time';
  if (outcome.note === 'no-map' || outcome.mapEntries === 0) {
    lines.push(`  restore outcome: ran at ${when} — nothing to resume (no claude map entries).`);
    return { lines, degraded: false };
  }

  const how = outcome.verified ? 'claude verified in the foreground' : 'send-keys delivered; not verified';
  const counts = `    map entries: ${outcome.mapEntries}  resumed: ${outcome.resumed} (${how})  missing pane: ${outcome.skippedMissingPane}  missing transcript: ${outcome.skippedMissingTranscript}  failed: ${outcome.failed}`;
  if (outcomeLostPanes(outcome)) {
    lines.push(`  ⚠ restore outcome: ran at ${when} — ${lostSummary(outcome)}.`);
    lines.push(counts);
    return { lines, degraded: true };
  }
  lines.push(`  restore outcome: ran at ${when}`);
  lines.push(counts);
  if (outcome.resumed === 0) {
    lines.push(`  nothing resumed: ${outcome.skippedMissingTranscript} pane(s) came back without a transcript to resume (not a lost pane).`);
  } else {
    lines.push(outcome.verified
      ? `  ✓ ${outcome.resumed} conversation(s) resumed (claude seen running in each pane).`
      : `  ✓ ${outcome.resumed} resume command(s) delivered (send-keys; conversation resume not verified).`);
  }
  return { lines, degraded: false };
}

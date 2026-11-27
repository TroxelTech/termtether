
export function shimPaths(installRoot) {
  const dir = `${String(installRoot).replace(/\/+$/, '')}/bin`;
  return { shim: `${dir}/node`, record: `${dir}/node.path` };
}

export function nodeFromUnit(text) {
  const m = /^ExecStart=[-@:+!]*(\S+)/m.exec(String(text ?? ''));
  return m ? m[1] : null;
}

export function nodeFromWrapper(text) {
  const m = /^exec\s+"?([^"\s]+)"?\s+"?[^"\s]*\/termtether\.mjs"?/m.exec(String(text ?? ''));
  return m ? m[1] : null;
}

export function nodeFromPlist(xml) {
  const m = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(String(xml ?? ''));
  return m ? m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : null;
}

export function rewriteNodeExec(text, kind, shim) {
  const s = String(text ?? '');
  if (kind === 'unit') return s.replace(/^(ExecStart=[-@:+!]*)\S+/m, `$1${shim}`);
  if (kind === 'wrapper') return s.replace(/^(exec\s+)"?[^"\s]+"?(?=\s+"?[^"\s]*\/termtether\.mjs)/m, `$1"${shim}"`);
  throw new Error(`rewriteNodeExec: unknown kind ${kind}`);
}

export function nodeShimState({ execs = [], shim = '', shimOk = false, recorded = '', exists = () => false } = {}) {
  const defs = execs.map((e) => {
    if (!e.path) return { ...e, state: 'unknown' };
    if (e.path === shim) return { ...e, state: shimOk ? 'shim' : 'gone' };
    return { ...e, state: exists(e.path) ? 'baked' : 'gone' };
  });
  const usesShim = defs.some((d) => d.state === 'shim');
  const recordedGone = usesShim && (!recorded || !exists(recorded));
  return { defs, usesShim, recorded, recordedGone, shim, shimOk };
}

export function nodeShimPlan(st, { node = '' } = {}) {
  const gone = st.defs.filter((d) => d.state === 'gone');
  const rewrite = gone.filter((d) => d.kind === 'unit' || d.kind === 'wrapper').map(({ what, kind }) => ({ what, kind }));
  const repairCmd = gone.some((d) => d.kind === 'plist');
  const willUseShim = st.usesShim || rewrite.length > 0;
  const record = Boolean(node) && willUseShim && (st.recordedGone || !st.recorded || rewrite.length > 0) && node !== st.recorded;
  return {
    record: record ? node : '',
    rewrite,
    needsShim: rewrite.length > 0 && !st.shimOk,
    restart: rewrite.some((d) => d.kind === 'unit'),
    repairCmd,
  };
}

export function nodeShimReport(st, plan, { cliName = 'termtether', isMac = false, done = { recorded: false, rewritten: [], failed: [] } } = {}) {
  const lines = [];
  let degraded = false;
  const remedy = isMac ? `${cliName} repair` : `${cliName} update`;
  for (const d of st.defs) {
    const fixed = done.rewritten?.includes(d.what);
    if (d.state === 'shim') lines.push(`  ✓ node: ${d.what} runs the stable shim (${st.shim})`);
    else if (d.state === 'unknown') lines.push(`  ? node: could not read ${d.what}`);
    else if (d.state === 'baked') {
      lines.push(`  ! node: ${d.what} runs a fixed node path (${d.path}); it breaks if node moves.`);
      lines.push(`      \`${remedy}\` moves it onto the stable shim.`);
    } else if (fixed) lines.push(`  ✓ node: ${d.what} ran ${d.path}, which is gone — now runs the stable shim (repaired)`);
    else {
      degraded = true;
      lines.push(`  ✗ node: ${d.what} runs ${d.path}, which is GONE — the service cannot start.`);
      if (d.kind === 'plist') lines.push(`      Fix:  ${cliName} repair      (as you, NOT under sudo; it asks for sudo itself)`);
      else if (done.failed?.includes(d.what)) lines.push(`      repair failed — run \`${remedy}\`, or re-run the installer`);
    }
  }
  if (plan.record && done.recorded) {
    lines.push(st.recorded && st.recordedGone
      ? `  ✓ node: ${st.recorded} is gone — recorded ${plan.record} for the shim (repaired)`
      : `  ✓ node: recorded ${plan.record} for the shim`);
  } else if (st.recordedGone) {
    lines.push(`  ! node: the shim's node (${st.recorded || 'none recorded'}) is gone; it is falling back on each start — could not record a replacement`);
  } else if (st.usesShim && st.recorded) {
    lines.push(`  ✓ node: the shim runs ${st.recorded}`);
  }
  return { lines, degraded };
}

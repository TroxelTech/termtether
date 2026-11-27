
function revokeDay(at) {
  if (at === undefined || at === null || at === '') return '';
  const t = Date.parse(String(at));
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : '';
}

function whenClause(n, first, lastAt, appHost) {
  const day = revokeDay(first);
  const last = n > 1 ? revokeDay(lastAt) : '';
  const back = ` (to bring one back before then, revoke this box at ${appHost})`;
  return !day ? ''
    : last && last !== day ? `; revoked automatically one by one, the oldest on or after ${day} and the last on or after ${last}${back}`
      : `; revoked automatically on or after ${day}${back}`;
}

export function supersededLine({ superseded, supersededRevokeAt, supersededLastRevokeAt, handle, appHost } = {}) {
  const n = Number(superseded);
  if (!Number.isFinite(n) || n <= 0) return null;
  return `  superseded ${n} box(es) on "${handle}": no longer serving${whenClause(n, supersededRevokeAt, supersededLastRevokeAt, appHost)}`;
}

const count = (v) => {
  if (v === undefined || v === null || v === '') return -1;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : -1;
};

export function hasBoxKinds(p) {
  return !!p && count(p.supersededSameBox) >= 0 && count(p.supersededOtherBox) >= 0 && count(p.supersededUnknown) >= 0;
}

export function enrollLines(p, { handle, appHost, retired = null } = {}) {
  if (!hasBoxKinds(p)) return [];
  const same = count(p.supersededSameBox), other = count(p.supersededOtherBox), unknown = count(p.supersededUnknown);
  const out = [];
  const r = Number.isSafeInteger(retired) && retired > 0 ? retired : 0;
  if (same > 0) {
    if (r > 0) out.push(`  revoked ${r === 1 ? 'the previous session' : `${r} previous sessions`} of this box on "${handle}": ${r === 1 ? 'its old credential no longer works' : 'their old credentials no longer work'}`);
    else out.push(`  ${same === 1 ? 'the previous session' : `${same} previous sessions`} of this box on "${handle}": no longer serving, revoked automatically 30 days after ${same === 1 ? 'it was' : 'they were'} replaced`);
  }
  const rest = other + unknown;
  if (rest > 0) {
    const useAfter = r > 0 && p.afterRetireRevokeAt;
    const when = whenClause(rest, useAfter ? p.afterRetireRevokeAt : p.supersededRevokeAt, useAfter ? p.afterRetireLastRevokeAt : p.supersededLastRevokeAt, appHost);
    const lines = [];
    if (other > 0) lines.push(`  ${other === 1 ? 'another box' : `${other} other boxes`} on "${handle}" ${other === 1 ? 'is' : 'are'} switched off but may still be running: the relay refuses ${other === 1 ? 'it' : 'them'}`);
    if (unknown > 0) lines.push(`  superseded ${unknown} unknown box(es) on "${handle}": no longer serving`);
    lines[lines.length - 1] += when;
    out.push(...lines);
  }
  return out;
}

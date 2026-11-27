import { showUntrusted } from './untrusted-text.mjs';

const KEYS = [['TT_OIDC_ISSUER', 'issuer'], ['TT_OIDC_AUD', 'aud']];

const str = (v) => String(v == null ? '' : v).trim();

export function trustRootChanges(current = {}, offered = {}) {
  const out = [];
  for (const [key, field] of KEYS) {
    const from = str(current && current[key]), to = str(offered && offered[field]);
    if (from && to && from !== to) out.push({ key, field, from, to });
  }
  return out;
}

// SAFETY: Offered values come from infra and are escaped, so terminal escapes cannot make them display like the pinned value.
const sideBySide = (changes) => changes.flatMap((c) => [
  `    ${c.field.padEnd(6)} pinned:   ${showUntrusted(c.from)}`, `    ${''.padEnd(6)} offered:  ${showUntrusted(c.to)}`]);

export function promptText(changes) {
  return [
    '\n  TermTether\'s answer would CHANGE this box\'s OIDC trust root (whose sign-ins count as the owner):',
    ...sideBySide(changes),
    '  Accept it only if you know TermTether moved its identity provider. Accept the new trust root? [y/N] ',
  ].join('\n');
}

// SAFETY: A served issuer/aud that differs from the pinned one needs a yes on the box: an approval routed through infra proves who approved, not which IdP infra names.
export async function confirmChange(changes, confirm = {}) {
  if (!changes.length) return true;
  const { accept = false, ask = null } = confirm || {};
  if (accept === true) return true;
  // SAFETY: Background runs have no human to ask, so they refuse the change.
  if (typeof ask !== 'function') return false;
  try { return (await ask(promptText(changes))) === true; } catch { return false; }
}

export function refusalLines(changes, { handle = '<handle>', cliName = 'termtether', restartHint = '' } = {}) {
  return [
    '\n✗ login REFUSED to re-pin: TermTether\'s answer names a different OIDC trust root for this box.',
    ...sideBySide(changes),
    '  The pinned issuer and aud were kept, and the proxy was not restarted onto the new ones.',
    '  This box is NOT serving right now: approving the code superseded its previous enrolment, and the',
    '  running proxy still holds that one. The new credential is saved, so restarting the proxy brings the',
    `  box back on the kept trust root${restartHint ? `:  ${restartHint}` : '.'}`,
    `  If TermTether really moved its identity provider, confirm it on this box:  ${cliName} login ${handle} --accept-new-oidc`,
    '  If it did not, do not confirm: something answering for TermTether is trying to choose whose sign-ins count as you.',
  ];
}

import { verifiedSubs } from './gh-owner.mjs';
import { foldIdentity } from './ident-fold.mjs';
import { showUntrusted as shown } from './untrusted-text.mjs';

const norm = (s) => foldIdentity(String(s == null ? '' : s).trim());

export function incomingPin({ owner, ownerEmail } = {}) {
  return ownerEmail ? 'email:' + norm(ownerEmail) : (owner ? norm(owner) : '');
}

export function pinnedIdentity(current, rec) {
  const ids = new Set();
  const cur = norm(current);
  if (cur) ids.add(cur);
  let linked = 0;
  if (rec && Number.isSafeInteger(rec.github_id) && rec.github_id > 0) {
    const gh = new Set(verifiedSubs(rec));
    gh.add(`github:${rec.github_id}`);
    if (rec.login) gh.add(`github:${norm(rec.login)}`);
    for (const s of gh) ids.add(s);
    linked = gh.size;
  }
  return { ids, current: cur, linked, login: rec && rec.login ? String(rec.login) : '' };
}

export function describePinned(p) {
  const head = p.current ? shown(p.current) : '(no TT_OWNER)';
  return p.linked ? `${head} (+${p.linked} GitHub identit${p.linked === 1 ? 'y' : 'ies'} of linked ${shown(p.login)})` : head;
}

export function ownerChangeWarning({ pinned, incoming, guests = null, cliName = 'termtether' }) {
  const inc = norm(incoming), lines = [];
  if (!pinned.linked && inc.startsWith('email:')) {
    lines.push(`  Same person? If ${shown(inc)} is a verified email on the GitHub account of the pinned owner, run \`${cliName} owner link\``,
      '  instead: the box then counts it as its owner too, nothing is replaced, and nobody loses access.');
  }
  if (guests === null) {
    lines.push(`  ! A new owner starts with nobody else let in. Who has access now could not be read: ${cliName} share ls`);
    return lines;
  }
  const losing = [...new Set(guests.map((s) => norm(s)).filter(Boolean))].filter((s) => s !== inc).length;
  if (losing) {
    lines.push(`  ! A new owner starts with nobody else let in: ${losing} ${losing === 1 ? 'person' : 'people'} this box is shared with would lose access.`,
      `    The old list is kept beside shares.json, and the new owner can add each one back with \`${cliName} share add\``,
      '    (the commands are printed after the change).');
  }
  return lines;
}

export function preflightNote(p, { enrolled = false } = {}) {
  if (!p.ids.size) {
    return enrolled ? '  ! this box is already enrolled but has NO pinned owner (TT_OWNER is missing).\n'
      + '    login will show you the owner TermTether names and pin it only if you confirm it here.' : '';
  }
  return `  this box's owner is pinned to ${describePinned(p)};\n  a login that names a different owner will be refused unless you confirm it here.`;
}

export async function decide({ current, rec, incoming, enrolled = false, accept = false, ask = null, guests = null, cliName = 'termtether' }) {
  const p = pinnedIdentity(current, rec);
  const inc = norm(incoming);
  const confirm = async (q) => {
    if (accept) return true;
    if (typeof ask !== 'function') return false;
    try { return (await ask(q)) === true; } catch { return false; }
  };
  const out = (action, pin, extra = {}) => ({ action, pin, dropLink: false, backfill: false, pinned: p, ...extra });
  if (!p.ids.size) {
    // SAFETY: Infra may choose the owner only on a box that was never enrolled; an enrolled box that lost its pin must confirm on the box.
    if (!enrolled) return out('first', inc, { backfill: true });
    if (!inc) return out('refuse', '', { reason: 'no-owner' });
    return (await confirm(`  This enrolled box has no pinned owner. Pin ${shown(inc)}, the owner TermTether names? [y/N] `))
      ? out('adopt', inc) : out('refuse', '', { reason: 'unpinned' });
  }
  const linkedPin = p.current ? '' : (rec && rec.github_id ? `github:${rec.github_id}` : '');
  if (!inc) return out('keep', linkedPin);
  // SAFETY: github:<login> is a mutable, cached name; a match only through it pins the immutable github:<id>, so a later rename and squat cannot become the owner.
  const viaLogin = !!(rec && rec.login) && inc === `github:${norm(rec.login)}` && inc !== linkedPin;
  if (p.ids.has(inc)) return out('same', p.current ? '' : (viaLogin ? linkedPin : inc));
  // SAFETY: A different owner named by infra is refused unless confirmed on the box; infra must never re-choose who owns it.
  const warn = ownerChangeWarning({ pinned: p, incoming: inc, guests, cliName });
  if (!(await confirm([...warn, `  Replace the pinned owner ${describePinned(p)} with ${shown(inc)}? [y/N] `].join('\n')))) return out('refuse', '', { reason: 'different', warn });
  // SAFETY: A link that does not cover the new owner is dropped, so the previous owner's verified emails do not stay in the owner set.
  return out('change', inc, { dropLink: p.linked > 0 && !pinnedIdentity('', rec).ids.has(inc) });
}

// SAFETY: Only an explicit y or yes confirms; EOF, empty or anything else is no.
export const isYes = (answer) => /^(y|yes)$/i.test(String(answer == null ? '' : answer).trim());

export function refusalLines({ pinned, incoming, handle, reason = 'different', cliName = 'termtether', warn = [] }) {
  const tail = [
    `  Note: approving the code made this a new enrolment for "${handle}", so this box's previous one is`,
    '  superseded (still credentialed, not serving). Make it live again from the dashboard, or re-run login.',
  ];
  if (reason === 'no-owner') {
    return ['\n✗ login REFUSED: this enrolled box has no pinned owner, and TermTether\'s answer named none.',
      '  Nothing on this box was changed. Re-run login; if it keeps happening, report it.', ...tail];
  }
  if (reason === 'unpinned') {
    return ['\n✗ login REFUSED: this box is already enrolled but has no pinned owner, so it is not a first use.',
      `    owner TermTether names:  ${shown(norm(incoming))}`,
      '  Nothing on this box was changed: the credential and the running proxy are as they were.',
      `  If that is you, confirm it on this box:  ${cliName} login ${handle} --accept-new-owner`, ...tail];
  }
  return [
    `\n✗ login REFUSED: TermTether's answer names a different owner for this box.`,
    `    pinned owner:  ${describePinned(pinned)}`,
    `    new owner:     ${shown(norm(incoming))}`,
    '  Nothing on this box was changed: the credential, the owner pin and the running proxy are as they were.',
    ...warn,
    `  If the owner really is changing, confirm it on this box:  ${cliName} login ${handle} --accept-new-owner`,
    '  If it is not, do not confirm: something answering for TermTether named an owner you did not approve.',
    ...tail,
  ];
}

export { readOwnerRecord, removeOwnerRecord } from './gh-owner-store.mjs';
export { relayEnvRefusal } from './login-preflight.mjs';

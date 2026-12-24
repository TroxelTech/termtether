import { lstatSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { settleGuests } from './enroll-guests.mjs';
export { leftBlocks, whoIsLetIn } from './enroll-guests.mjs';
import { inspectOwnerFile } from './gh-owner-store.mjs';
import { withConfigLock, COMMAND_WAIT_MS } from './config-lock.mjs';

const credTag = (cred) => createHash('sha256').update('termtether/leaving-link\0' + String(cred || '')).digest('hex').slice(0, 16);
const leavingName = (linkFile, cred) => `${linkFile}.leaving-${credTag(cred)}`;

const leftovers = (linkFile) => {
  const prefix = basename(linkFile) + '.leaving-';
  try { return readdirSync(dirname(linkFile)).filter((f) => f.startsWith(prefix)); } catch { return []; }
};
const there = (file) => { try { lstatSync(file); return true; } catch (e) { if (e && e.code === 'ENOENT') return false; throw e; } };

export function enrollmentState(linkFile, readRelay) {
  const { owner, cred } = readRelay();
  const link = inspectOwnerFile(linkFile);
  return JSON.stringify([owner, credTag(cred), link.record ? link.record.github_id : link.refused || (there(linkFile) ? 'unreadable' : null)]);
}

export function recoverLink(linkFile, readCred, { waitMs = COMMAND_WAIT_MS } = {}) {
  if (!leftovers(linkFile).length) return false;
  return withConfigLock(dirname(linkFile), () => {
    const names = leftovers(linkFile);
    if (!names.length) return false;
    const keep = leavingName(linkFile, readCred());
    let restored = false;
    for (const f of names) {
      const p = join(dirname(linkFile), f);
      // SAFETY: put back only while relay.env still holds the credential the link was used with; once the new enrollment is saved, the previous owner's link is deleted and never returns.
      if (p === keep && !there(linkFile)) { renameSync(p, linkFile); restored = true; } else unlinkSync(p);
    }
    return restored;
  }, { waitMs, strict: true });
}

export function commitEnrollment(o) {
  try { return withConfigLock([dirname(o.linkFile), o.guests.configDir, dirname(o.relayFile)], () => commitLocked(o), { waitMs: o.waitMs ?? COMMAND_WAIT_MS, strict: true }); }
  catch (e) { return { ok: false, why: `could not save the new enrollment: ${e.configLock ? e.message : `${e.code || e.message} (locking ${o.guests.configDir})`}; nothing was changed` }; }
}

function commitLocked({ guests, linkFile, dropLink, before, readRelay, save, cred }) {
  const undo = [];
  let kept = [], unsure = false;
  let what = 'could not read the current enrollment';
  try {
    // SAFETY: one read of relay.env decides everything below, and a failed one stops here: it must not pass for "no owner" or "nobody let in".
    const cur = readRelay();
    if (before === null || enrollmentState(linkFile, () => cur) !== before) {
      return { ok: false, why: 'the owner, the GitHub link or the enrollment of this box changed while this command was running; nothing was changed. Run it again' };
    }
    // SAFETY: a renamed link is a change of owner that was killed part way: while it is there, "no link" may be a link-only box's only record of its owner. Running again puts it right first (recoverLink).
    const left = leftovers(linkFile);
    if (left.length) {
      return { ok: false, why: `a change of owner that did not finish left ${join(dirname(linkFile), left[0])}; nothing was changed. Run it again` };
    }
    what = `could not update who this box is shared with (${join(guests.configDir, 'shares.json')})`;
    const g = settleGuests({ ...guests, enrolled: !!cur.cred, allowed: cur.allowed, owner: guests.owner || cur.owner });
    undo.push(g.undo);
    kept = g.kept || [];
    const leaving = leavingName(linkFile, cur.cred), lines = [...g.lines];
    // SAFETY: a link file the box refuses (say group-writable) names nobody now, but a later chmod would make it trusted again. It goes too, unless the owner pinned in relay.env stays the same.
    const bad = !dropLink && (guests.changed || !cur.owner) && there(linkFile) ? inspectOwnerFile(linkFile) : null;
    const drop = dropLink || !!(bad && !bad.record);
    if (drop) {
      what = `could not remove the previous owner's GitHub link (${linkFile})`;
      renameSync(linkFile, leaving);
      undo.push(() => renameSync(leaving, linkFile));
      if (!dropLink) lines.push(`  ! removed the GitHub link file: it ${bad.refused || 'could not be read'}, so this box did not trust it. Link yours with \`${guests.cliName} owner link\`.`);
    }
    what = 'could not save the new enrollment';
    try { save(g.allowed); } catch (e) {
      let now;
      try { now = readRelay().cred; } catch { unsure = true; throw e; }
      if (now !== cred) throw e;
    }
    if (drop) {
      try { unlinkSync(leaving); } catch (e) { lines.push(`  ! could not delete the previous owner's old GitHub link: ${e.code || e.message}. It is no longer used. Delete ${leaving}`); }
    }
    return { ok: true, lines };
  } catch (e) {
    const why = `${what}: ${e.code || e.message}; `;
    // SAFETY: not known which owner relay.env names now, so nobody gets access back here. The next command reads it and puts the link right.
    if (unsure) return { ok: false, why: why + 'and relay.env cannot be read to see whether it was saved. Run the same command again' };
    const left = [];
    for (const u of undo.reverse()) { try { u(); } catch (e2) { left.push(e2.code || e2.message); } }
    return { ok: false, why: why + (left.length ? `the new enrollment was not saved, but putting the files back failed too (${left.join(', ')}). Run the same command again` : kept.length ? `the new enrollment was not saved. Already done, and it stays:\n${kept.join('\n')}` : 'nothing was changed') };
  }
}

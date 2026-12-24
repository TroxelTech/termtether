import { addShare, removeShare, setShareRole, parseShareRole, parseShareTarget, readShares, SHARE_ROLES, SHARE_EMAIL_NOTE, SHARE_ACCESS_NOTE, SHARE_LOGIN_NOTE, SHARE_KICK_NOTE, SHARE_CAP_NOTIFICATIONS, MAX_SHARES } from './share-store.mjs';
import { readOwnerRecord } from './gh-owner-store.mjs';
import { verifiedSubs } from './gh-owner.mjs';
import { normSub } from './authz.mjs';
import { shellWord } from './untrusted-text.mjs';

export function ownersFor({ pinned = '', ownerFile = '' } = {}) {
  const subs = new Set();
  const p = normSub(pinned || '');
  if (p) subs.add(p);
  if (ownerFile) { try { for (const s of verifiedSubs(readOwnerRecord(ownerFile, { log: { error() {} } }))) subs.add(s); } catch { /* empty */ } }
  return subs;
}

export function allowedSubsFrom(csv) { return new Set(String(csv || '').split(',').map(normSub).filter(Boolean)); }

const ROLE_WORDS = SHARE_ROLES.join('|');
export const SHARE_USAGE_LINE = (cli) => `usage: ${cli} share <add [--role ${ROLE_WORDS}] [--notify] <who> | role <who> <${ROLE_WORDS}> | rm <who> | ls>`;
const USAGE = (cli) => `${SHARE_USAGE_LINE(cli)}\n  <who> is email:<address> or github:<login> (a bare address or login works too)\n  --role sets what they may do for someone new; the default is standard (today's full guest access).\n  To change the role of someone already shared, use share role <who> <role>\n  --notify lets that guest subscribe to this box's notifications (not the pin alarm or sign-out-all)`;

export function parseShareCommandArgs(argv) {
  const words = [];
  let notify = false;
  let role = '';
  const list = (argv || []).map(String);
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === '--notify') notify = true;
    else if (a === '--role' || a.startsWith('--role=')) {
      const v = a === '--role' ? list[++i] : a.slice('--role='.length);
      if (role) return { ok: false, why: '--role given twice' };
      const r = parseShareRole(v);
      if (!r.ok) return r;
      role = r.role;
    } else if (a.startsWith('-')) return { ok: false, why: 'unknown option' };
    else words.push(a);
  }
  const sub = words[0] || '';
  if (sub === 'role') {
    if (role || notify) return { ok: false, why: 'share role takes <who> <role>, no options' };
    if (words[2] === undefined) return { ok: false, why: `say the role: ${SHARE_ROLES.join(', ')}` };
    const r = parseShareRole(words[2]);
    if (!r.ok) return r;
    return { ok: true, sub, target: words[1] || '', notify, role: r.role, extra: words.slice(3) };
  }
  if (role && sub !== 'add') return { ok: false, why: '--role goes with share add (or use share role <who> <role>)' };
  return { ok: true, sub, target: words[1] || '', notify, role, extra: words.slice(2) };
}

export function shareCommand(sub, target, { file, cliName = 'termtether', owners = new Set(), alsoAllowed = new Set(), out = console, now, notify = false, role = '' } = {}) {
  if (notify && sub !== 'add') { out.error(USAGE(cliName)); return 2; }
  if (role && sub !== 'add' && sub !== 'role') { out.error(USAGE(cliName)); return 2; }
  if (sub === 'ls' || sub === 'list' || !sub) {
    const cur = readShares(file);
    if (cur.refused) {
      out.error(`  ✗ ${file} ${cur.refused} — IGNORED: this box allows no guests until it is fixed.`);
      out.error('    someone other than you could have written it. Check it, remove it, and share again.');
      return 1;
    }
    if (!cur.shares.length) out.log(`  Not shared with anyone. Add someone: \`${cliName} share add github:<login>\``);
    else {
      out.log(`  Shared with ${cur.shares.length} of at most ${MAX_SHARES}:`);
      for (const e of cur.shares) {
        const flags = e.caps && e.caps[SHARE_CAP_NOTIFICATIONS] ? '   notifications' : '';
        out.log(`    ${e.sub}   ${e.role}${e.added ? `   (since ${e.added.slice(0, 10)})` : ''}${flags}`);
      }
      if (cur.shares.some((e) => e.sub.startsWith('email:'))) out.log(`\n  ${SHARE_EMAIL_NOTE}`);
    }
    return 0;
  }
  if (sub !== 'add' && sub !== 'rm' && sub !== 'remove' && sub !== 'role') { out.error(USAGE(cliName)); return 2; }
  if (!target) { out.error(USAGE(cliName)); return 2; }
  if (sub === 'role') {
    if (!role) { out.error(USAGE(cliName)); return 2; }
    let rr;
    try { rr = setShareRole(file, target, role); }
    catch (e) { out.error(`  ${cliName} share: could not write ${file}: ${e && e.code ? e.code : e && e.message}`); return 1; }
    if (!rr.ok) { out.error(`  ${cliName} share: ${rr.why}`); return 1; }
    out.log(rr.changed ? `  ${rr.sub} is now ${rr.role} (was ${rr.from}). Their open sessions reconnect within a few seconds.` : `  ${rr.sub} is already ${rr.role}.`);
    if (rr.role === 'read-only') out.log('  Links to forwarded apps that they made keep working. To stop them: Settings → People with access, on their row.');
    return 0;
  }
  if (sub === 'add' && role) {
    const t = parseShareTarget(target), want = parseShareRole(role);
    if (t.ok && want.ok) {
      const cur = readShares(file);
      const have = cur.refused ? null : cur.shares.find((e) => e.sub === t.sub);
      if (have && have.role !== want.role) {
        out.error(`  ${cliName} share: ${t.sub} is already shared as ${have.role}. To change their role: ${cliName} share role ${shellWord(t.sub)} ${want.role}`);
        return 1;
      }
    }
  }
  let r;
  const caps = notify ? { [SHARE_CAP_NOTIFICATIONS]: true } : undefined;
  try { r = sub === 'add' ? addShare(file, target, { owners, ...(now ? { now } : {}), ...(caps ? { caps } : {}), ...(role ? { role } : {}) }) : removeShare(file, target); }
  catch (e) { out.error(`  ${cliName} share: could not write ${file}: ${e && e.code ? e.code : e && e.message}`); return 1; }
  if (!r.ok) { out.error(`  ${cliName} share: ${r.why}`); return 1; }
  if (sub === 'add') {
    out.log(r.added ? `  Shared this box with ${r.sub} as ${r.role}.` : (r.changed ? `  Updated the share with ${r.sub} (${r.role}).` : `  Already shared with ${r.sub} (${r.role}).`));
    out.log(`  ${SHARE_ACCESS_NOTE}`);
    out.log(`  ${r.kind === 'email' ? SHARE_EMAIL_NOTE : SHARE_LOGIN_NOTE}`);
    if (notify) out.log('  Notifications are on for them (not the pin alarm or sign-out-all).');
    if (r.added) out.log('  The running box picks this up within a few seconds — no restart. Tell them yourself: no one is notified.');
  } else {
    out.log(r.removed ? `  Stopped sharing with ${r.sub}. Their open sessions close within a few seconds.` : `  Not shared with ${r.sub} — nothing to remove.`);
    if (alsoAllowed.has(r.sub)) out.log(`  ! ${r.sub} is STILL allowed by TT_ALLOWED_SUBS in relay.env — remove it there to cut them off.`);
    if (r.removed) out.log(`  ${SHARE_KICK_NOTE}`);
  }
  return 0;
}

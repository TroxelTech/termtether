import { dirname } from 'node:path';
import { createGhApi, OWNER_CLIENT_ID, OWNER_SCOPE, scopeCoversEmails } from './gh-api.mjs';
import { runDeviceFlow, DeviceFlowError } from './gh-device-flow.mjs';
import { linkRecord, ownerReport, verifiedSubs } from './gh-owner.mjs';
import { readOwnerRecord, inspectOwnerFile, writeOwnerRecord, removeOwnerRecord, ownerFileStat, OWNER_FILE_NAME } from './gh-owner-store.mjs';
import { createOwnerSync } from './gh-owner-sync.mjs';
import { foldIdentity } from './ident-fold.mjs';
import { withConfigLock, COMMAND_WAIT_MS } from './config-lock.mjs';

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function ownerDoctorReport({ file, cliName = 'termtether', now = Date.now() } = {}) {
  const st = ownerFileStat(file);
  if (!st) return ownerReport(null, { now, cliName });
  const { record, refused } = inspectOwnerFile(file);
  if (refused) {
    return { degraded: true, lines: [
      `  ✗ GitHub owner: ${OWNER_FILE_NAME} ${refused} — IGNORED (the box acts as not linked; only the pinned TT_OWNER counts).`,
      `    someone other than you could have written it. Remove it and re-link: \`${cliName} owner unlink && ${cliName} owner link\`.`,
    ] };
  }
  return ownerReport(record, { now, cliName, mode: st.mode });
}

export function pinMatch(pinned, rec) {
  const pin = pinned ? foldIdentity(String(pinned).trim()) : '';
  if (!pin) return { ok: false, why: 'this box has no pinned owner (TT_OWNER) to check the GitHub account against' };
  const m = /^github:(\d+)$/.exec(pin);
  if (m) return String(rec.github_id) === m[1] ? { ok: true } : { ok: false, why: `the pinned owner is ${pin}, but you approved as ${rec.login} (id ${rec.github_id})` };
  if (/^email:/.test(pin)) {
    return verifiedSubs(rec).has(pin) ? { ok: true } : { ok: false, why: `the pinned owner ${pin} is not a verified email on ${rec.login} (id ${rec.github_id})` };
  }
  return { ok: false, why: `the pinned owner ${pin} is not a GitHub id or email, so it cannot be matched to ${rec.login}` };
}

export async function ownerLink({ file, cliName, pinned = '', pinnedNow = null, force = false, fromLogin = false, base, api = createGhApi({ base }), sleep = realSleep, now = Date.now, out = console }) {
  out.log('\n  Link this box to your GitHub account, so every VERIFIED email on it counts as the owner.');
  out.log('  This talks to github.com directly — TermTether never sees the token.');
  let got;
  try {
    got = await runDeviceFlow({
      api, clientId: OWNER_CLIENT_ID, scope: OWNER_SCOPE, sleep, now,
      onCode: ({ verification_uri, user_code, expires_in }) => {
        out.log(`\n  On any device, open:  ${verification_uri}`);
        out.log(`  and enter this code:  ${user_code}`);
        out.log(`  (sign in as the GitHub account that owns this box; the code lasts about ${Math.round(expires_in / 60)} minutes)\n  waiting for approval…`);
      },
    });
  } catch (e) {
    const code = e instanceof DeviceFlowError ? e.code : 'error';
    out.error(`\n  owner link failed: ${e.message}`);
    if (code === 'device_flow_disabled') out.error('  the GitHub OAuth app needs "Enable Device Flow" switched on.');
    return 1;
  }
  if (!scopeCoversEmails(got.scope)) {
    out.error(`\n  owner link failed: GitHub granted "${got.scope || '(none)'}" — reading your verified emails needs user:email.`);
    return 1;
  }
  const user = await api.user(got.token);
  if (user.kind !== 'ok') { out.error(`\n  owner link failed: GitHub /user answered ${user.kind}${user.status ? ' ' + user.status : ''}.`); return 1; }
  const emails = await api.emails(got.token);
  if (emails.kind !== 'ok') { out.error(`\n  owner link failed: GitHub /user/emails answered ${emails.kind}${emails.status ? ' ' + emails.status : ''}.`); return 1; }
  let rec;
  try { rec = linkRecord({ token: got.token, scope: got.scope, user, emails }, now()); }
  catch (e) { out.error(`\n  owner link failed: ${e.message}`); return 1; }
  const match = pinMatch(pinned, rec);
  if (!match.ok && !(force && !fromLogin)) {
    out.error(`\n  owner link REFUSED: ${match.why}.`);
    out.error('  Every verified email on the approving account would become an owner of this box, so it must be the');
    out.error('  account that owns it. Nothing was saved and the token was discarded.');
    if (fromLogin) out.error(`  If you approved as the wrong account, run \`${cliName} owner link\` and approve as the right one.`);
    else out.error(`  Wrong account? Sign in to github.com as the right one and re-run. Deliberately linking a different account: \`${cliName} owner link --force\`.`);
    return 1;
  }
  try {
    const moved = withConfigLock(dirname(file), () => {
      // SAFETY: the approval takes minutes. If this box got another owner meanwhile, the account checked above is not checked against that one, so it is not linked.
      if (pinnedNow && pinnedNow() !== pinned) return true;
      const prev = readOwnerRecord(file);
      if (prev && prev.github_id !== rec.github_id) {
        out.log(`  ! replacing the link to ${prev.login} (id ${prev.github_id}) with ${rec.login} (id ${rec.github_id})`);
      }
      writeOwnerRecord(file, rec);
      return false;
    }, { waitMs: COMMAND_WAIT_MS });
    if (moved) { out.error(`\n  owner link failed: this box's owner changed while you were approving. Nothing was saved. Run \`${cliName} owner link\` again.`); return 1; }
  }
  catch (e) { out.error(`\n  owner link failed: ${e.configLock ? e.message : `could not save ${file}: ${e.code || e.message}`}`); return 1; }
  const n = verifiedSubs(rec).size;
  out.log(`\n  ✓ linked to GitHub ${rec.login} (id ${rec.github_id}) — ${n} verified email(s) now count as the owner.`);
  if (!match.ok) out.log(`  ! --force: ${match.why}; linked anyway. The pinned owner still counts too.`);
  if (!n) out.log('  ! that account has no verified email yet — only the pinned owner counts until it does.');
  out.log(`  saved to ${file} (mode 600). Undo: \`${cliName} owner unlink\`.`);
  return 0;
}

export async function ownerRefresh({ file, cliName, base, api = createGhApi({ base }), out = console }) {
  if (!readOwnerRecord(file)) { out.error(`  not linked — run \`${cliName} owner link\` first.`); return 1; }
  const sync = createOwnerSync({ file, api, log: out });
  const { event } = await sync.refresh({ force: true });
  for (const l of ownerDoctorReport({ file, cliName }).lines) out.log(l);
  return (event === 'updated' || event === 'not-modified') ? 0 : 1;
}

export function ownerUnlink({ file, cliName, out = console }) {
  const prev = readOwnerRecord(file);
  let removed;
  try { removed = withConfigLock(dirname(file), () => removeOwnerRecord(file), { waitMs: COMMAND_WAIT_MS }); }
  catch (e) { out.error(`  owner unlink failed: ${e.configLock ? e.message : `could not remove ${file}: ${e.code || e.message}`}`); return 1; }
  if (!removed) { out.log('  not linked — nothing to do.'); return 0; }
  out.log(`  ✓ unlinked${prev ? ` GitHub ${prev.login} (id ${prev.github_id})` : ''}; the owner is the pinned TT_OWNER only again.`);
  out.log('  The running proxy drops the GitHub-verified emails within seconds and re-checks open sessions.');
  out.log('  The token is no longer on this box. To revoke it on GitHub too: https://github.com/settings/applications');
  out.log('  (revoking the app there signs out every box linked with it — re-link the others afterwards).');
  return 0;
}

export async function ownerCommand(sub, opts) {
  const { cliName = 'termtether', out = console } = opts;
  if (sub === 'link') return ownerLink(opts);
  if (sub === 'refresh') return ownerRefresh(opts);
  if (sub === 'unlink') return ownerUnlink(opts);
  if (sub === 'status' || !sub) {
    const r = ownerDoctorReport(opts);
    for (const l of r.lines) out.log(l);
    return r.degraded ? 1 : 0;
  }
  out.error(`usage: ${cliName} owner <link | refresh | unlink | status>`);
  return 2;
}

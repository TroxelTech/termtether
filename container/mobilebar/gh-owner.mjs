
import { foldIdentity } from './ident-fold.mjs';

export const RECORD_VERSION = 1;
export const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
export const EARLY_REFRESH_MIN_MS = 60 * 1000;
export const STALE_AFTER_MS = 2 * 60 * 60 * 1000;

export function emailSub(addr) {
  const s = foldIdentity(String(addr == null ? '' : addr).trim());
  if (!s || /\s/.test(s)) return null;
  const at = s.lastIndexOf('@');
  if (at <= 0 || at === s.length - 1) return null;
  return 'email:' + s;
}

export function normalizeEmails(rows) {
  if (!Array.isArray(rows)) return null;
  const out = [];
  for (const r of rows) {
    if (!r || typeof r.email !== 'string' || !emailSub(r.email)) continue;
    out.push({ email: r.email.trim(), verified: r.verified === true });
  }
  return out;
}

export function verifiedSubs(record) {
  const out = new Set();
  if (!record || !Array.isArray(record.emails)) return out;
  for (const e of record.emails) {
    // SAFETY: Only addresses GitHub marks verified enter the owner set: anyone can add an unverified address to their own account, and a tampered "true" string is not true.
    if (!e || e.verified !== true) continue;
    const s = emailSub(e.email);
    if (s) out.add(s);
  }
  return out;
}

export function ownerSubs(pinned, record) {
  const out = verifiedSubs(record);
  if (pinned) out.add(foldIdentity(pinned));
  return out;
}

const sameId = (a, b) => a != null && b != null && String(a) === String(b);

export function applyRefresh(record, { user, emails } = {}, now = Date.now()) {
  if (!record) return { record, event: 'kept' };
  // SAFETY: A frozen set stays frozen until a human re-links on the box; no refresh can thaw it.
  if (record.frozen) return { record, event: 'frozen' };
  const fail = (kind) => ({ record: { ...record, lastError: { kind, at: now } }, event: 'kept' });
  if (!user) return fail('transient');
  // SAFETY: A revoked token keeps the last-known set (no lockout); unlinking on the box, not revoking on GitHub, is what drops it.
  if (user.kind === 'unauthorized' || (emails && emails.kind === 'unauthorized')) {
    return { record: { ...record, tokenStatus: 'revoked', lastError: { kind: 'unauthorized', at: now } }, event: 'revoked' };
  }
  let next = { ...record };
  if (user.kind === 'ok') {
    const id = user.body && user.body.id;
    // SAFETY: The link is bound to GitHub's numeric account id; a token answering as another account freezes the set instead of adopting that account's emails.
    if (!sameId(id, record.github_id)) {
      return { record: { ...record, frozen: { at: now, seenId: id == null ? null : String(id) } }, event: 'id-mismatch' };
    }
    if (typeof user.body.login === 'string' && user.body.login) next.login = user.body.login;
    next.userEtag = user.etag || null;
  } else if (user.kind !== 'not-modified') {
    return fail(user.kind);
  }
  if (!emails) return fail('transient');
  if (emails.kind === 'not-modified') {
    return { record: { ...next, tokenStatus: 'ok', refreshedAt: now, lastError: null }, event: 'not-modified' };
  }
  if (emails.kind !== 'ok') return fail(emails.kind);
  const rows = normalizeEmails(emails.body);
  if (!rows) return fail('malformed');
  return {
    record: { ...next, emails: rows, etag: emails.etag || null, tokenStatus: 'ok', refreshedAt: now, lastError: null },
    event: 'updated',
  };
}

export function linkRecord({ token, scope, user, emails }, now = Date.now()) {
  const id = user && user.body && user.body.id;
  // SAFETY: A link without a numeric account id is refused, since the id is what binds the set to one account.
  if (id == null || !/^\d+$/.test(String(id))) throw new Error('GitHub /user returned no numeric id');
  const rows = normalizeEmails(emails && emails.body);
  if (!rows) throw new Error('GitHub /user/emails returned no list');
  return {
    v: RECORD_VERSION,
    github_id: Number(id),
    login: String(user.body.login || ''),
    token: String(token),
    scope: String(scope || ''),
    emails: rows,
    etag: (emails && emails.etag) || null,
    userEtag: (user && user.etag) || null,
    linkedAt: now,
    refreshedAt: now,
    tokenStatus: 'ok',
    lastError: null,
    frozen: null,
  };
}

// SAFETY: Never exposes the token or the address list, only a count.
export function publicView(record) {
  if (!record) return { linked: false };
  return {
    linked: true,
    login: record.login || '',
    github_id: record.github_id,
    verified: verifiedSubs(record).size,
    refreshedAt: record.refreshedAt || 0,
    tokenStatus: record.tokenStatus || 'ok',
    frozen: record.frozen ? { at: record.frozen.at, seenId: record.frozen.seenId } : null,
    lastError: record.lastError ? record.lastError.kind : null,
  };
}

function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 90 * 60) return `${Math.round(s / 60)}m ago`;
  if (s < 48 * 3600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function ownerReport(record, { now = Date.now(), cliName = 'termtether', mode = null } = {}) {
  if (!record) {
    return { degraded: false, lines: [
      `  - GitHub owner: not linked — owner is the pinned TT_OWNER only.`,
      `    run \`${cliName} owner link\` so every verified email on your GitHub account counts as you.`,
    ] };
  }
  const v = publicView(record);
  const lines = [];
  let degraded = false;
  const who = `${v.login || '?'} (id ${v.github_id})`;
  const age = v.refreshedAt ? ago(now - v.refreshedAt) : 'never';
  if (v.frozen) {
    degraded = true;
    lines.push(`  ✗ !!! GitHub owner: ${who} — the token now answers as a DIFFERENT account (id ${v.frozen.seenId ?? '?'}).`);
    lines.push(`    owner set FROZEN at ${v.verified} verified email(s) since ${ago(now - v.frozen.at)}; nothing from that account is adopted.`);
    lines.push(`    if you meant to switch accounts: \`${cliName} owner link\`; otherwise \`${cliName} owner unlink\` and revoke the token on GitHub.`);
  } else if (v.tokenStatus === 'revoked') {
    degraded = true;
    lines.push(`  ✗ GitHub owner: ${who} — token REVOKED or expired (GitHub said 401).`);
    lines.push(`    still accepting the last-known ${v.verified} verified email(s) (refreshed ${age}); run \`${cliName} owner link\` to restore refreshes.`);
    lines.push(`    if YOU did not revoke it, or your GitHub account may be compromised: \`${cliName} owner unlink\` NOW — while`);
    lines.push(`    revoked, the cached set (including any address an attacker verified before the revoke) stays in force.`);
  } else {
    lines.push(`  ✓ GitHub owner: ${who} — ${v.verified} verified email(s), refreshed ${age}, token ok`);
    if (v.refreshedAt && now - v.refreshedAt > STALE_AFTER_MS) {
      lines.push(`    ! no successful refresh for ${age.replace(' ago', '')}${v.lastError ? ` (last error: ${v.lastError})` : ''} — the cached set stays in force; is the proxy running?`);
    }
  }
  // SAFETY: The record holds a GitHub token, so any group or other permission bit is reported as degraded.
  if (mode != null && (mode & 0o077)) {
    degraded = true;
    lines.push(`  ✗ github-owner.json is mode ${(mode & 0o777).toString(8)} — it holds a GitHub token and must be 600.`);
  }
  return { degraded, lines };
}

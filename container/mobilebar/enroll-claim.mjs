import { foldIdentity } from './ident-fold.mjs';
import { pinnedIdentity, describePinned } from './owner-tofu.mjs';
import { showUntrusted as shown } from './untrusted-text.mjs';

const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

export function isEmail(v) {
  const s = String(v == null ? '' : v);
  return s.length <= 254 && EMAIL_RE.test(s);
}

export function normalizeOwner(raw) {
  let v = String(raw == null ? '' : raw).trim();
  if (!v) return { ok: false, reason: 'empty' };
  if (/^github:/i.test(v)) return { ok: false, reason: 'github' };
  if (/^email:/i.test(v)) v = v.slice(6);
  if (!isEmail(v)) return { ok: false, reason: 'invalid' };
  return { ok: true, pin: 'email:' + foldIdentity(v) };
}

export function hostLabel(h) {
  return String(h == null ? '' : h).trim().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 63);
}

const addr = (pin) => String(pin).replace(/^email:/, '');

export function parseLoginArgs(args) {
  const out = { handle: undefined, owner: undefined, acceptNewOwner: false, acceptNewOidc: false, acceptBindChange: false, error: '' };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--accept-new-owner') out.acceptNewOwner = true;
    else if (a === '--accept-new-oidc') out.acceptNewOidc = true;
    else if (a === '--accept-bind-change') out.acceptBindChange = true;
    else if (a === '--owner') {
      const v = args[i + 1];
      if (v == null || v.startsWith('--')) { out.error = '--owner needs an email address'; return out; }
      out.owner = v; i++;
    } else if (a.startsWith('--owner=')) out.owner = a.slice(8);
    else if (!a.startsWith('--') && out.handle === undefined) out.handle = a;
  }
  return out;
}

export function ownerRequest({ flag, env, current, linked = false, enrolled = false }) {
  if (flag != null) return { value: String(flag), source: '--owner' };
  const e = String(env == null ? '' : env).trim();
  if (!e || String(current == null ? '' : current).trim() || linked || enrolled) return { value: '', source: '' };
  return { value: e, source: 'TT_OWNER' };
}

export function ownerHintStep({ hint, req = { value: '', source: '' }, current = '', rec = null, tty = false, cliName = 'termtether', handle = '' } = {}) {
  if ((req && req.value) || !isEmail(hint)) return { action: 'use', owner: req };
  if (pinnedIdentity(current, rec).ids.size) return { action: 'use', owner: { value: String(hint), source: 'owner_hint' } };
  const owner = { value: String(hint), source: '--owner' };
  const h = shown(handle);
  const who = shown(owner.value);
  if (tty) {
    return { action: 'ask', question: `  Set up this machine as TermTether box ${h}.\n  Only ${who} will be able to open it through TermTether (local and SSH logins are not changed). Continue? [y/N] `, yes: owner, lines: [
      '  Not enrolled. Nothing was changed.',
      `  Enroll later:  ${cliName} enroll --session   (or name the owner: --owner you@example.com)`,
    ] };
  }
  return { action: 'refuse', lines: [
    `\n✗ enroll needs an owner: nobody is at a terminal here to confirm who will own ${h}.`,
    `  The setup command names ${who}. Only that account would be able to sign in.`,
    `  If that is right, run:  ${cliName} enroll --session --owner ${who}`,
    '  Nothing on this box was changed, and the setup session is kept.',
  ] };
}

export const hintYes = (answer) => /^(y|yes)$/i.test(String(answer == null ? '' : answer).trim());

function ownerFlagLines({ reason, raw, source, cliName, handle }) {
  const what = source === 'TT_OWNER' ? 'TT_OWNER' : '--owner';
  const head = reason === 'github'
    ? `\n✗ login REFUSED: ${what} must be an email address; a new github: owner pin is no longer accepted.`
    : `\n✗ login REFUSED: ${what} is not an email address: ${shown(raw)}`;
  return [head, '  Nothing on this box was changed.', `  Run:  ${cliName} login ${handle} --owner you@example.com`];
}

export function decideClaim({ current = '', rec = null, owner = { value: '', source: '' }, accept = false, tty = false, enrolled = false, cliName = 'termtether', handle = '' } = {}) {
  const p = pinnedIdentity(current, rec);
  const linkedId = rec && Number.isSafeInteger(rec.github_id) && rec.github_id > 0 ? `github:${rec.github_id}` : '';
  const P = p.current || linkedId;
  const base = { action: 'claim', pin: '', changeFrom: '', accepts: [], write: '', writeApprover: false, confirmAfter: false, dropLink: false, changed: false, pinned: p, backfill: false };
  const claim = (extra) => ({ ...base, ...extra });
  if (owner && owner.value) {
    const n = normalizeOwner(owner.value);
    if (!n.ok) return { action: 'refuse', lines: ownerFlagLines({ reason: n.reason, raw: owner.value, source: owner.source, cliName, handle }) };
    const X = n.pin;
    if (!p.ids.size) return claim({ pin: X, write: X });
    if (p.ids.has(X)) return claim({ pin: X, write: p.current ? '' : X });
    // SAFETY: A different owner moves only with a yes typed on this box; without one nothing is written and infra is never asked.
    const change = claim({ pin: X, changeFrom: P, write: X, changed: true, dropLink: p.linked > 0 && !pinnedIdentity('', rec).ids.has(X) });
    // SAFETY: --accept-new-owner confirms only an owner a person typed; infra's owner_hint always meets the question.
    const hinted = owner.source === 'owner_hint';
    if (accept && !hinted) return change;
    const lines = [
      hinted
        ? '\n✗ enroll REFUSED: the setup command names a different owner than the one pinned on this box.'
        : `\n✗ login REFUSED: ${owner.source === 'TT_OWNER' ? 'TT_OWNER' : '--owner'} names a different owner than the one pinned on this box.`,
      `    pinned owner:  ${describePinned(p)}`,
      `    new owner:     ${shown(X)}`,
      '  Nothing on this box was changed, and TermTether was not contacted.',
      ...(hinted && accept ? ['  --accept-new-owner only confirms an owner named with --owner, not the one the setup command names.'] : []),
      hinted
        ? `  If the owner really is changing, confirm it on this box:  ${cliName} enroll --session --owner ${shown(addr(X))} --accept-new-owner`
        : `  If the owner really is changing, confirm it on this box:  ${cliName} login ${handle} --owner ${addr(X)} --accept-new-owner`,
    ];
    if (tty) return { action: 'ask', question: `  Replace the pinned owner ${describePinned(p)} with ${shown(X)}? [y/N] `, yes: change, lines };
    return { action: 'refuse', lines };
  }
  if (p.ids.size) {
    if (p.current.startsWith('email:')) return claim({ pin: p.current });
    const emails = [...p.ids].filter((s) => s.startsWith('email:'));
    if (!emails.length) {
      return { action: 'probe', lines: [
        `\n✗ login REFUSED: this box's owner is pinned to ${describePinned(p)}, and the browser approval signs in by email.`,
        '  Nothing on this box was changed.',
        `  Name the owner's email and confirm the change on this box:  ${cliName} login ${handle} --owner you@example.com --accept-new-owner`,
      ] };
    }
    return claim({ accepts: emails, writeApprover: !p.current });
  }
  if (tty) return claim({ confirmAfter: true, writeApprover: true, backfill: !enrolled });
  return { action: 'probe', lines: [
    `\n✗ login needs an owner: nobody is at a terminal here to confirm who approves ${handle}.`,
    `  Name the account that should own ${handle} and run:`,
    `    ${cliName} login ${handle} --owner you@example.com`,
    '  (or set TT_OWNER=you@example.com). Nothing on this box was changed.',
  ] };
}

export function startBody({ handle, claim, label, os, agent, proof }) {
  const b = { handle, pin: claim.pin || '', label: hostLabel(label), os: String(os || ''), agent: String(agent || '') };
  if (claim.changeFrom) b.change_from = claim.changeFrom;
  if (proof && proof.box_key && typeof proof.box_sig === 'string' && Number.isSafeInteger(proof.box_sig_at)) {
    const k = proof.box_key;
    b.box_key = { kty: k.kty, crv: k.crv, x: k.x, y: k.y };
    b.box_sig = proof.box_sig;
    b.box_sig_at = proof.box_sig_at;
  }
  return b;
}

export function classifyStart({ http, body }) {
  const b = body && typeof body === 'object' ? body : null;
  if (http === 200 && b && typeof b.request_id === 'string' && b.request_id && b.user_code && b.verification_uri_complete) return { kind: 'new' };
  if ((http === 400 || http === 429) && b && b.status === 'error') {
    const why = http === 429 ? (b.reason ? shown(b.reason) : 'too many sign-in attempts; wait a few minutes') : `TermTether refused the request: ${shown(b.reason || 'error')}`;
    return { kind: 'refuse', lines: [`\nlogin failed: ${why}`] };
  }
  return { kind: 'legacy' };
}

export function approveLines({ start, handle, claim }) {
  const who = claim.pin ? ` as ${shown(addr(claim.pin))}` : '';
  const mins = Math.max(1, Math.round((Number(start.expires_in) || 600) / 60));
  return [
    '',
    '  Click on the link to verify your account access:',
    `  ${shown(start.verification_uri_complete)}`,
    `\n  On any device (phone or laptop), sign in${who} — the account that should own ${handle}.`,
    `\n  Your code:  ${shown(start.user_code)}`,
    `  The page must show ${handle}. It will ask you to pick this code out of three, or to type it (it does not show the code then).`,
    `\n  The link is good for about ${mins} minutes.\n  Waiting for your confirmation…`,
  ];
}

export function pollStep({ http, body }, { cliName = 'termtether', handle = '' } = {}) {
  const p = body && typeof body === 'object' ? body : null;
  if (!p || http === 0 || http >= 500 || p.status === 'blip') return { kind: 'blip' };
  if (p.status === 'pending' || p.status === 'slow_down') return { kind: 'wait' };
  if (p.status === 'authorized') return { kind: 'authorized' };
  const again = `  run \`${cliName} login ${handle}\` for a fresh one.`;
  if (p.status === 'denied') return { kind: 'stop', lines: ['\nlogin failed: approval refused in the browser.', '  Nothing on this box was changed.'] };
  if (p.status === 'expired') return { kind: 'stop', lines: ['\nlogin failed: the code expired.', again] };
  if (p.status === 'error') {
    const lines = [`\nlogin failed: ${shown(p.reason || 'error')}`];
    if (p.terms_url) lines.push(`  ${shown(p.terms_url)}`);
    return { kind: 'stop', lines };
  }
  return { kind: 'stop', lines: [`\nlogin failed: unexpected answer ${shown(p.status || '(none)')}`] };
}

export function approverVerdict(claim, approverRaw, { handle = '' } = {}) {
  const raw = String(approverRaw == null ? '' : approverRaw).trim();
  const n = /^email:/i.test(raw) ? normalizeOwner(raw) : { ok: false };
  const tail = [
    `  Nothing on this box was changed. Approving made this a new enrolment for "${handle}", so this box's`,
    '  previous one (if any) was superseded. Re-run login; if it keeps happening, report it.',
  ];
  if (!n.ok) return { ok: false, lines: [`\n✗ login REFUSED: TermTether's answer named no valid approver (${shown(raw || '(none)')}).`, ...tail] };
  const a = n.pin;
  // SAFETY: The approver must be the owner this box claimed before it asked; infra cannot substitute another account.
  const allowed = claim.pin ? [claim.pin] : claim.accepts;
  if (allowed.length && !allowed.includes(a)) {
    return { ok: false, outsidePin: true, lines: [
      '\n✗ login REFUSED: the approval came from a different account than the owner this box asked for.',
      `    expected:  ${claim.pin ? shown(claim.pin) : describePinned(claim.pinned)}`,
      `    approver:  ${shown(a)}`,
      ...tail,
    ] };
  }
  return { ok: true, approver: a, pin: claim.writeApprover ? a : claim.write };
}

export function confirmQuestion(approver, handle) {
  return `  Approved by ${shown(approver)} — make this the owner of ${handle}? [y/N] `;
}

export function notConfirmedLines(handle, cliName = 'termtether') {
  return [
    `\n✗ nothing was saved: ${handle} is not enrolled on this box (the owner was not confirmed).`,
    `  Approving made a new enrolment for "${handle}", so a previous box for it (if any) was superseded.`,
    `  Run \`${cliName} login ${handle}\` again, or \`${cliName} login ${handle} --owner you@example.com\`.`,
  ];
}

// SAFETY: With --owner given, a legacy authorization naming anyone else is refused before anything is written.
export function legacyOwnerMismatch(claim, incoming) {
  if (!claim || !claim.pin) return null;
  if (foldIdentity(String(incoming || '').trim()) === claim.pin) return null;
  return [
    '\n✗ login REFUSED: the account that approved is not the owner named on this box.',
    `    expected:  ${shown(claim.pin)}`,
    `    approver:  ${shown(incoming || '(none)')}`,
    '  Nothing on this box was changed. Re-run login and sign in with the named account.',
  ];
}

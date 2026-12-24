
const CLI_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;

export function socialFailureText(result, cliName = 'termtether') {
  const r = result && typeof result === 'object' ? result : {};
  const reason = typeof r.reason === 'string' ? r.reason : '';
  const cli = typeof cliName === 'string' && CLI_RE.test(cliName) ? cliName : 'termtether';
  if (typeof r.error === 'string' && /\s/.test(r.error)) return r.error;
  const http = Number.isInteger(r.status) && r.status > 0 ? ` (HTTP ${r.status})` : '';
  const rule = typeof r.rule === 'string' && r.rule ? ` (${r.rule})` : '';
  if (reason.startsWith('invalid:')) {
    const name = reason.slice('invalid:'.length) || 'rejected';
    return name === 'github-id'
      ? 'The GitHub account linked on this box is not the owner of this handle.'
      : `The signal host rejected the chain (${name}).`;
  }
  switch (reason) {
    case 'github-id':
      return `Link this box to GitHub first: \`${cli} owner link\`.`;
    case 'no-key':
      return 'This box has no identity key yet, so Social cannot sign.';
    case 'untrusted':
      return 'This box will not read its Social files. They must be owned by you and not writable by anyone else.';
    case 'verify':
      return `This box could not check the chain${rule}.`;
    case 'empty':
      return `The account has no chain, and this box is holding its old copy. If you reset your identity from the dashboard, run \`${cli} social on --fresh\` on the box you picked there, then join it from your other boxes.`;
    case 'chain-reset':
      return 'Your identity was reset on another box. Leave the old identity and join the new one.';
    case 'chain-rollback':
      return 'The copy is shorter than the sequence you pinned.';
    case 'chain-fork':
      return 'The copy diverges from the entry you pinned.';
    case 'sign':
      return 'This box could not sign that Social action.';
    case 'append':
      return `Could not write the chain entry${http}.`;
    case 'exists':
      return 'This account already has a chain. Open Social again.';
    case 'reserved':
      return 'Your new identity is reserved for another of your boxes. Start it there, then join it from here, or recover again from the dashboard.';
    case 'backup':
      return 'This box could not back up its old Social copy, so it did not start a new identity.';
    case 'join':
      return `Could not send the join request${http}.`;
    case 'in-chain':
      return 'This box is already in the identity.';
    case 'code': {
      const left = Number.isInteger(r.left) && r.left > 0 ? r.left : 0;
      return `That code does not match. ${left === 1 ? '1 try' : `${left} tries`} left. Type the code your other box shows on this box's card.`;
    }
    case 'code-format':
      return 'Type the 6-digit code your other box shows.';
    case 'code-start-over':
      return 'The code did not match 3 times, so this box cancelled its request. If one of your boxes showed that code, turn Social on again to start over. If none of your boxes shows this box, the identity this box was given may not be yours.';
    case 'other-identity':
      return 'That request is for a different identity. Don\'t approve it, and don\'t type any code from it.';
    case 'no-join':
      return 'This box is not waiting for a join code.';
    case 'join-code':
      return 'This box could not find its join request in the identity. Turn Social off and on again.';
    case 'too-many':
      return 'Too many boxes are waiting to join. Deny one, then try again.';
    case 'not-extension':
      return 'The chain entry did not extend the account chain.';
    case 'no-request':
      return 'There is no pending request for that box.';
    case 'fp':
      return 'That fingerprint is not valid.';
    case 'signer':
      return 'This box is not a signer on the identity, so it cannot do that.';
    case 'deny':
      return `Could not cancel that request${http}.`;
    case 'no-reset':
      return 'This box is not holding a reset identity.';
    case 'network':
      return 'Could not reach the signal host.';
    case 'http':
      return `The signal host refused the call${http}.`;
    case 'no-host':
      return 'This box has no signal host configured.';
    case 'no-cred':
      return 'This box has no device credential.';
    case 'no-handle':
      return 'This box has no handle configured.';
    case 'owner-login':
      return 'This box cannot reset your identity. Use Recover my identity on the web dashboard.';
    case 'revoked':
      return 'This box was removed from the identity.';
    case 'replaced':
      return 'This box is no longer in the identity.';
    case 'not-active':
      return 'That box is not in the identity.';
    case 'not-yours':
      return 'This identity isn\'t verified as yours.';
    case 'github-wait':
      return 'Can\'t reach GitHub to confirm this identity is yours.';
    case 'no-store':
      return 'This box could not update its trust store.';
    case 'not-flagged':
      return 'That trust is not waiting for review.';
    case 'partial':
      return 'Removed on this box, but the tombstone did not land. The trust stays flagged. Remove again to finish.';
    case 'handle':
      return 'No pending request for that handle. Pass the box fingerprint to remove a box already on the chain.';
    case 'social':
      return 'Social could not complete that action.';
    case 'social-off':
      return 'Turn on Social first.';
    case 'not-a-link':
      return 'That isn\'t an identity link. Paste the whole link the person sent you.';
    case 'link-malformed':
      return 'That link is cut off or changed. Ask them to send it again.';
    case 'link-own':
      return 'That is your own link. Send it to the person you want to add.';
    case 'link-already':
      return 'Already in People.';
    case 'link-blocked':
      return 'You blocked this person. Unblock them first if you want to add them.';
    case 'link-changed':
      return 'That is not the link you checked. Paste it again.';
    case 'link-kind':
      return 'Ask for a code or a link.';
    case 'link-name':
      return 'That name can\'t go in a link. Use up to 64 letters, numbers, spaces or punctuation.';
    case 'no-site':
      return 'This box doesn\'t know its TermTether site, so it can\'t make a link.';
    case 'not-confirmed':
      return 'Confirm that GitHub login before trusting the account.';
    case 'login':
      return 'That is not a GitHub login. Trust works by GitHub login, not email.';
    case 'not-trusted':
      return 'That account is not trusted on this box.';
    case 'not-person':
      return 'That GitHub account is not a person.';
    case 'own':
      return 'That is this box\'s own GitHub account.';
    case 'not-found':
      return 'GitHub has no account with that login.';
    case 'rate-limited':
      return 'GitHub is rate-limiting this box. Try again in a few minutes.';
    case 'unreachable':
      return 'GitHub could not be reached.';
    case 'malformed':
      return 'GitHub returned an answer this box cannot use.';
    case 'trust':
      return 'Social could not update that trust.';
    default:
      if (reason) return `Social could not do that (${reason})${http}.`;
      return http ? `Social could not do that${http}.` : 'Social could not do that.';
  }
}

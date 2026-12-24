
import { createInterface } from 'node:readline';
import { openSocial } from './social-boot.mjs';
import { RESET_REASON } from './social-client.mjs';
import { socialFailureText } from './social-text.mjs';
import { showUntrusted } from './untrusted-text.mjs';

const USAGE = [
  'usage: social on',
  '       social on --fresh',
  '       social status',
  '       social code <6 digits>',
  '       social approve <fingerprint>',
  '       social deny <fingerprint>',
  '       social remove <fingerprint|handle> [--keep-all|--remove-all]',
  '       social trusts',
  '       social trusts keep <github-id|all>',
  '       social trusts remove <github-id|all>',
  '       social reset',
  '       social rejoin',
  '       social link [your name]',
  '       social add <their link>',
];

function flagSet(argv) {
  const flags = new Set();
  const rest = [];
  for (const arg of argv) {
    if (arg === '--keep-all' || arg === '--remove-all' || arg === '--fresh') flags.add(arg);
    else rest.push(arg);
  }
  return { flags, rest };
}

function askLine(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => { rl.close(); resolve(answer); });
  });
}

function fail(out, text) {
  out.error(text);
  return 1;
}

function explain(result, cli) {
  return socialFailureText(result, cli);
}

function waitLines(out, result, cli) {
  if (result.code === 'needed') {
    out.log('One of your boxes approved this box. Type the 6-digit code it shows on this box\'s card:');
  } else {
    out.log('Waiting for approval from any of your boxes that already have Social on. Approve it on any one of them, and check it shows these words.');
    out.log(`This box: ${result.words}`);
    out.log('That box then shows a 6-digit code. Type it here:');
  }
  out.log('Type only a code shown in Social on one of your own boxes, never one from a notification, an email or a website.');
  out.log(`  ${cli} social code <code>`);
}

export async function socialCommand(argv, opts = {}) {
  const out = opts.out || { log: console.log, error: console.error };
  const parsed = flagSet(argv);
  const verb = parsed.rest[0];
  const rest = parsed.rest.slice(1);
  const cli = opts.cliName || 'termtether';
  if (parsed.flags.size > 1) return fail(out, 'social remove: pass only one of --keep-all or --remove-all');
  const fresh = parsed.flags.has('--fresh');
  if (fresh ? verb !== 'on' : (parsed.flags.size && verb !== 'remove')) return fail(out, USAGE.join('\n'));
  if (!verb || verb === '-h' || verb === '--help') {
    for (const line of USAGE) out.log(line);
    return verb ? 0 : 1;
  }
  const social = opts.social || openSocial(opts);
  if (verb === 'reset') {
    const why = typeof social.resetText === 'function' ? social.resetText() : RESET_REASON;
    return fail(out, `social reset: ${why}`);
  }
  if (verb === 'on' && fresh) {
    const ask = opts.ask || (opts.tty ? askLine : null);
    if (!ask) return fail(out, 'social on --fresh: run this in a terminal so you can confirm.');
    out.log('This starts your new identity on this box. Your other boxes and your contacts must trust it again.');
    out.log('The old copy is kept as a dated backup next to the social directory.');
    const typed = String(await ask('Start the new identity here? [y/N] ')).trim();
    if (typed !== 'y' && typed !== 'Y') return fail(out, 'social on --fresh: not started.');
    const result = await social.fresh();
    if (!result.ok) return fail(out, `social on --fresh: ${explain(result, cli)}`);
    if (result.backup) out.log(`Kept the old copy in ${showUntrusted(result.backup)}.`);
    if (result.state === 'pending') {
      waitLines(out, result, cli);
      return 0;
    }
    out.log(`Social is on. On your other boxes, run \`${cli} social rejoin\`.`);
    return 0;
  }
  if (verb === 'rejoin') {
    const result = await social.rejoin();
    if (!result.ok) return fail(out, `social rejoin: ${explain(result, cli)}`);
    if (result.state === 'on') { out.log('Social is on.'); return 0; }
    waitLines(out, result, cli);
    return 0;
  }
  if (verb === 'on') {
    const result = await social.enable();
    if (!result.ok) return fail(out, `social on: ${explain(result, cli)}`);
    if (result.state === 'pending') {
      waitLines(out, result, cli);
      return 0;
    }
    out.log('Social is on.');
    return 0;
  }
  if (verb === 'code') {
    if (rest.length !== 1) return fail(out, USAGE.join('\n'));
    const result = await social.confirmCode(rest[0]);
    if (!result.ok) return fail(out, `social code: ${explain(result, cli)}`);
    out.log(result.state === 'on' ? 'Code confirmed. Social is on.' : 'Code confirmed. Waiting for the approval to arrive.');
    return 0;
  }
  if (verb === 'link') {
    if (!opts.tty) return fail(out, 'social link: run this in your own terminal.');
    const name = rest.join(' ');
    const result = await social.myLink({ kind: 'link', ...(name ? { name } : {}) });
    if (!result.ok) return fail(out, `social link: ${explain(result, cli)}`);
    out.log(result.link);
    out.log('Send it to the person you want to add, the way you usually talk to them: a text, Signal, email.');
    out.log('Not through TermTether chat: links that arrive inside TermTether never add anyone.');
    out.log(`They add you with it. To add them too, run \`${cli} social add <their link>\`.`);
    return 0;
  }
  if (verb === 'add') {
    if (rest.length !== 1) return fail(out, USAGE.join('\n'));
    const seen = await social.peekLink(rest[0]);
    if (!seen.ok) return fail(out, `social add: ${explain(seen, cli)}`);
    const shown = seen.name ? showUntrusted(seen.name) : '';
    const quoted = shown.startsWith('"') ? shown : `"${shown}"`;
    out.log(seen.name ? `Add ${quoted}? The name is the one they put in their link.` : 'Add this person? Their link has no name.');
    out.log('  identity words  ' + (seen.words || ''));
    out.log('Not connected yet: TermTether checks their identity the first time one of their boxes connects to yours.');
    out.log('Didn\'t expect a link from them? Answer no and ask them.');
    const ask = opts.ask || (opts.tty ? askLine : null);
    if (!ask) return fail(out, 'social add: run this in a terminal so you can confirm.');
    const typed = String(await ask('Add them? [y/N] ')).trim();
    if (typed !== 'y' && typed !== 'Y') return fail(out, 'social add: not added.');
    const result = await social.addLink(rest[0]);
    if (!result.ok) return fail(out, `social add: ${explain(result, cli)}`);
    out.log('Added. They show as connected once one of their boxes reaches yours.');
    return 0;
  }
  if (verb === 'status') {
    const view = await social.status({ refresh: true });
    out.log(`Social: ${view.state}${view.chain ? '  chain ' + showUntrusted(view.chain) : ''}`);
    if (view.notice) out.log(view.notice);
    if (view.hold) out.log(`Holding the local chain (${view.hold}).`);
    if (view.hold === 'empty') out.log(explain({ reason: 'empty' }, cli));
    if (view.state === 'pending') out.log(`This box: ${view.words}`);
    if (view.join && view.join.confirmed) out.log('Code confirmed. Waiting for the approval to arrive.');
    else if (view.join) out.log(`Type the code your other box shows: \`${cli} social code <code>\``);
    for (const box of view.boxes) {
      const code = box.code ? `  code ${box.code}` : '';
      out.log(`${box.self ? '* ' : '  '}${showUntrusted(box.fp)}  ${box.words}${code}`);
    }
    for (const row of view.pending) {
      const handle = row.handle ? showUntrusted(row.handle) : '';
      if (row.other) {
        out.log(`pending ${showUntrusted(row.fp)}  for a different identity: don't approve it, and don't type any code from it`);
        continue;
      }
      const code = row.code ? `code ${row.code}` : '';
      out.log(`pending ${handle}  ${showUntrusted(row.fp)}  ${row.words}  ${code}`.replace(/ +/g, ' ').trim());
    }
    if (!view.boxes.length && !view.pending.length && view.state === 'off') {
      out.log('Social links this box to your other boxes so they share one identity.');
    }
    return 0;
  }
  if (verb === 'trusts') {
    const sub = rest[0];
    if (!sub) {
      const view = await social.status();
      const reviews = view && Array.isArray(view.reviews) ? view.reviews : [];
      if (!reviews.length) {
        out.log('No trusts to review.');
        return 0;
      }
      for (const group of reviews) {
        const label = group.handle
          ? showUntrusted(group.handle)
          : (group.words ? showUntrusted(group.words) : showUntrusted(group.fp));
        const phrase = group.why === 'reset' ? '(not in your new identity)' : '(revoked)';
        out.log(`Review trusts from ${label} ${phrase}`);
        for (const person of group.people || []) {
          out.log(`  ${showUntrusted(person.login)}  ${showUntrusted(String(person.key != null ? person.key : person.githubId))}`);
        }
      }
      return 0;
    }
    if (sub !== 'keep' && sub !== 'remove') return fail(out, USAGE.join('\n'));
    const which = rest[1];
    if (!which) return fail(out, USAGE.join('\n'));
    if (!opts.ask && !opts.tty) return fail(out, 'social trusts: run this in a terminal.');
    const all = which === 'all';
    if (all) {
      if (sub === 'keep') {
        const ask = opts.ask || (opts.tty ? askLine : null);
        if (!ask) return fail(out, 'social trusts: run this in a terminal.');
        const typed = String(await ask('Keep every flagged trust? [y/N] ')).trim();
        if (typed !== 'y' && typed !== 'Y') return fail(out, 'social trusts: not kept.');
      }
      const fn = sub === 'keep' ? social.keepAll : social.removeAll;
      const result = await fn(null);
      if (!result || !result.ok) return fail(out, `social trusts: ${explain(result, cli)}`);
      out.log(sub === 'keep' ? 'Kept.' : 'Removed.');
      return 0;
    }
    const view = typeof social.status === 'function' ? await social.status() : null;
    const reviews = view && Array.isArray(view.reviews) ? view.reviews : [];
    const fps = [];
    for (const group of reviews) {
      const people = group && Array.isArray(group.people) ? group.people : [];
      if (people.some((person) => String(person.key != null ? person.key : person.githubId) === String(which))) fps.push(group.fp);
    }
    if (!fps.length) return fail(out, `social trusts: ${explain({ ok: false, reason: 'not-flagged' }, cli)}`);
    const fn = sub === 'keep' ? social.keepTrust : social.removeTrust;
    for (const fp of fps) {
      const result = await fn(fp, which);
      if (!result || !result.ok) return fail(out, `social trusts: ${explain(result, cli)}`);
    }
    out.log(sub === 'keep' ? 'Kept.' : 'Removed.');
    return 0;
  }
  const arg = rest[0];
  if (!arg) return fail(out, USAGE.join('\n'));
  if (verb === 'approve') {
    const seen = await social.preview(arg);
    if (!seen.ok) return fail(out, `social approve: ${explain(seen, cli)}`);
    const handle = seen.handle ? showUntrusted(seen.handle) : 'a new box';
    out.log(`New box ${handle} wants to join.`);
    out.log('Check these words match the ones shown on the new box.');
    out.log('  words        ' + (seen.words || ''));
    out.log('  fingerprint  ' + showUntrusted(seen.fp || arg));
    const ask = opts.ask || (opts.tty ? askLine : null);
    if (!ask) return fail(out, 'social approve: run this in a terminal so you can confirm.');
    const typed = String(await ask('Approve? [y/N] ')).trim();
    if (typed !== 'y' && typed !== 'Y') return fail(out, 'social approve: not approved.');
    const result = await social.approve(arg);
    if (!result.ok) return fail(out, `social approve: ${explain(result, cli)}`);
    out.log(`Approved ${result.handle || arg}.`);
    if (result.code) out.log(`Type this code on the new box: ${result.code}  (\`${cli} social code\` there, or Settings → Social)`);
    return 0;
  }
  if (verb === 'deny') {
    const result = await social.deny(arg);
    if (!result.ok) return fail(out, `social deny: ${explain(result, cli)}`);
    out.log('Denied.');
    return 0;
  }
  if (verb === 'remove') {
    const result = await social.remove(arg);
    if (!result.ok) return fail(out, `social remove: ${explain(result, cli)}`);
    const review = Array.isArray(result.review) ? result.review : [];
    let left = 0;
    if (review.length) {
      const label = result.words || showUntrusted(arg);
      out.log(`${label} had written these trusts`);
      for (const person of review) {
        out.log(`${showUntrusted(person.login)}  ${showUntrusted(String(person.key != null ? person.key : person.githubId))}`);
      }
      if (parsed.flags.has('--keep-all')) {
        const ask = opts.ask || (opts.tty ? askLine : null);
        if (!ask) return fail(out, 'social remove: --keep-all needs a terminal.');
        const typed = String(await ask('Keep every trust this box wrote? [y/N] ')).trim();
        if (typed !== 'y' && typed !== 'Y') {
          out.log(`Left flagged. Decide later with \`${cli} social trusts\`.`);
        } else {
          const done = await social.keepAll(review[0].by);
          if (!done || !done.ok) return fail(out, `social remove: ${explain(done, cli)}`);
        }
      } else if (parsed.flags.has('--remove-all')) {
        const done = await social.removeAll(review[0].by);
        if (!done || !done.ok) return fail(out, `social remove: ${explain(done, cli)}`);
      } else {
        const ask = opts.ask || (opts.tty ? askLine : null);
        if (!ask) {
          left = review.length;
          out.log(`Left flagged. Decide later with \`${cli} social trusts\`.`);
        } else {
          for (const person of review) {
            const login = showUntrusted(person.login);
            const id = showUntrusted(String(person.key != null ? person.key : person.githubId));
            const typed = String(await ask(`Keep ${login} (id ${id})? [y/n] `)).trim();
            if (typed === 'y' || typed === 'Y') {
              const done = await social.keepTrust(person.by, String(person.key != null ? person.key : person.githubId));
              if (!done || !done.ok) return fail(out, `social remove: ${explain(done, cli)}`);
            } else if (typed === 'n' || typed === 'N') {
              const done = await social.removeTrust(person.by, String(person.key != null ? person.key : person.githubId));
              if (!done || !done.ok) return fail(out, `social remove: ${explain(done, cli)}`);
            } else {
              left += 1;
              out.log('Left flagged.');
            }
          }
          if (left) out.log(`Left flagged. Decide later with \`${cli} social trusts\`.`);
        }
      }
    }
    if (result.infra) out.log(result.infra);
    return 0;
  }
  return fail(out, USAGE.join('\n'));
}

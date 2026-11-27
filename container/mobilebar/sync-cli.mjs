import { existsSync } from 'node:fs';
import { isTerminal } from './collab-peers.mjs';
import { effectiveSettings, readStore, settingsFile, writeStoreValue, SCOPE_PRODUCT } from './settings.mjs';
import { syncPath } from './sync-store.mjs';
import { BOX_ID_RE } from './sync-version.mjs';
import { MEMBERS_NS, memberOf, confirmPeer, removePeer, readmitPeer } from './sync-members.mjs';
import {
  SYNC_ENABLED_KEY, openOwnerSyncStore, readRequests, dropRequest, requestsPath,
} from './sync-wire.mjs';
import { showUntrusted } from './untrusted-text.mjs';

const u = (v) => showUntrusted(v);
export const SYNC_SUBCOMMANDS = Object.freeze(['status', 'requests', 'confirm', 'remove', 'admit', 'on', 'off']);
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const FP_ARG_RE = /^(?:SHA256:)?[A-Za-z0-9_-]{6,43}$/;
const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i;

export const confirmQuestion = (handle) => `Type the handle ${u(handle)} to let this box into your box sync, or press Enter to cancel: `;
export const removeQuestion = (name) => `Type ${u(name)} to remove this box from your box sync, or press Enter to cancel: `;
export const admitQuestion = (name) => `Type ${u(name)} to let this box back into your box sync, or press Enter to cancel: `;

export function signOutLines({ handle, base }) {
  const who = handle ? `the ${u(handle)} tile` : 'the tile for that key';
  return [
    'Signing that box out is not something this box can do. One of your boxes cannot sign another out.',
    `On https://${base}/dashboard, open ${who} and use both:`,
    '  Sign out all clients (every session on that box), then Revoke device (its credential stops working).',
    'Those are the dashboard actions, under your own sign-in.',
  ];
}

function dashboardBase(relayBase) {
  const b = typeof relayBase === 'string' ? relayBase.trim() : '';
  return HOST_RE.test(b) && !b.includes('..') ? b : 'termtether.io';
}

function fullFp(arg) {
  if (BOX_ID_RE.test(arg)) return arg;
  const prefixed = `SHA256:${arg}`;
  return BOX_ID_RE.test(prefixed) ? prefixed : null;
}

function sameBox(fp, arg) {
  if (!arg) return false;
  if (fp === arg || fp === `SHA256:${arg}`) return true;
  if (arg.length >= 12) {
    const prefix = arg.startsWith('SHA256:') ? arg : `SHA256:${arg}`;
    if (fp.startsWith(prefix)) return true;
  }
  return false;
}

function rosterHits(doc, arg) {
  const fps = new Set([
    ...(doc.ns && doc.ns[MEMBERS_NS] ? Object.keys(doc.ns[MEMBERS_NS]) : []),
    ...Object.keys((doc.local && doc.local.verified) || {}),
  ]);
  const hits = [];
  for (const fp of fps) {
    const m = memberOf(doc, fp);
    if (m.state === 'unknown') continue;
    if ((m.handle && m.handle === arg) || sameBox(fp, arg)) hits.push({ fp, ...m });
  }
  return hits;
}

async function askLine(question) {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return await rl.question(question); } finally { rl.close(); }
}

const ago = (ms) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
};
const short = (fp) => String(fp).slice(0, 19);

export async function syncCommand(argv, opts = {}) {
  const out = opts.out || console;
  const cliName = opts.cliName || 'termtether';
  const configDir = opts.configDir;
  const env = opts.env || process.env;
  const now = opts.now != null ? opts.now : Date.now();
  const sub = argv && argv[0];
  const usage = () => {
    out.error([
      `usage: ${cliName} sync status`,
      `       ${cliName} sync requests`,
      `       ${cliName} sync confirm <handle|fingerprint>`,
      `       ${cliName} sync remove <handle|fingerprint>`,
      `       ${cliName} sync admit <handle|fingerprint>`,
      `       ${cliName} sync on|off`,
    ].join('\n'));
    return 2;
  };
  if (!SYNC_SUBCOMMANDS.includes(sub)) return usage();
  const takesArg = sub === 'confirm' || sub === 'remove' || sub === 'admit';
  if (takesArg ? argv.length !== 2 : argv.length !== 1) return usage();
  const base = dashboardBase(opts.relayBase);
  const settings = settingsFile(SCOPE_PRODUCT, { configDir });
  const setting = () => effectiveSettings({ stores: { [SCOPE_PRODUCT]: readStore(settings) }, env }).find((r) => r.key === SYNC_ENABLED_KEY);
  const reqFile = requestsPath(configDir);

  if (sub === 'on' || sub === 'off') {
    if (sub === 'on' && !isTerminal(opts)) {
      out.error('sync on: refused, this is not a terminal. Turning on box sync is a human step: run it yourself in a terminal on this box.');
      return 1;
    }
    const w = writeStoreValue(settings, SYNC_ENABLED_KEY, sub === 'on');
    if (!w.ok) { out.error(`sync ${sub}: ${w.error}`); return 1; }
    const r = setting();
    if (r.source === 'operator') out.log(`box sync: ${r.value ? 'on' : 'off'} (set by ${r.env}, which overrides this box's setting)`);
    else out.log(`box sync: ${r.value ? 'on' : 'off'}. The running box picks it up within a minute.`);
    if (r.value) out.log(`A box joins only once you confirm it: \`${cliName} sync requests\` lists the boxes asking.`);
    return 0;
  }

  const reqs = readRequests(reqFile, { now });
  if (sub === 'requests' || sub === 'status') {
    if (sub === 'status') {
      const r = setting();
      out.log(`box sync: ${r.value ? 'on' : 'off'}${r.source === 'operator' ? ` (set by ${r.env})` : r.source === 'default' ? ' (default)' : ''}`);
      const { boxIdentity } = opts.identity || await import('./identity.mjs');
      const id = boxIdentity();
      if (id && id.fp) out.log(`this box: ${id.fp}`);
      if (existsSync(syncPath(configDir)) && id && id.fp) {
        try {
          const { store } = openOwnerSyncStore({ configDir, self: id.fp });
          const doc = store.read();
          const fps = doc.ns && doc.ns[MEMBERS_NS] ? Object.keys(doc.ns[MEMBERS_NS]) : [];
          for (const fp of [...new Set([...fps, ...Object.keys(doc.local.verified)])].sort()) {
            if (fp === id.fp) continue;
            const m = memberOf(doc, fp);
            const seen = doc.peers[fp] && doc.peers[fp].at ? `, last synced ${ago(now - doc.peers[fp].at)}` : '';
            const what = m.state === 'member' ? 'in'
              : m.state === 'hint' ? 'confirmed, not linked yet'
                : m.state === 'removed' ? 'removed from box sync'
                  : m.state === 'readd' ? 'coming back; this box still has to check it'
                    : m.state;
            out.log(`  ${u(m.handle || '?')}  ${short(fp)}…  ${what}${seen}`);
          }
          if ([...fps].some((fp) => fp !== id.fp && memberOf(doc, fp).state === 'removed')) {
            out.log(`To let a removed box back in: ${cliName} sync admit <fingerprint>`);
          }
        } catch (e) { out.error(`sync status: the sync store cannot be read (${u((e && e.code) || 'error')})`); }
      }
    }
    if (!reqs.length) { out.log('No box is waiting to be confirmed.'); return 0; }
    out.log('Waiting to be confirmed (boxes of yours that passed the GitHub check):');
    for (const q of reqs) out.log(`  ${u(q.handle)}  ${q.fp}  asked ${ago(now - q.at)}`);
    out.log(`To let one in: ${cliName} sync confirm <handle>`);
    return 0;
  }

  if (sub === 'remove' || sub === 'admit') return membershipCommand(sub, argv[1], opts, { out, cliName, configDir, base, now, setting });

  if (!isTerminal(opts)) {
    out.error('sync confirm: refused, this is not a terminal. Letting a box into your box sync is a human step:');
    out.error('run it yourself in a terminal on this box. An agent cannot confirm a box.');
    return 1;
  }
  const arg = argv[1];
  if (!HANDLE_RE.test(arg) && !FP_ARG_RE.test(arg)) { out.error(`sync confirm: ${u(arg)} is not a handle or a fingerprint`); return 1; }
  const hits = reqs.filter((q) => q.handle === arg || q.fp === arg || q.fp === `SHA256:${arg}` || (arg.length >= 12 && q.fp.startsWith(arg.startsWith('SHA256:') ? arg : `SHA256:${arg}`)));
  if (hits.length !== 1) {
    out.error(hits.length
      ? `sync confirm: ${u(arg)} matches more than one request. On that box, run \`${cliName} sync status\` and confirm the fingerprint its "this box:" line shows: \`${cliName} sync confirm <fingerprint>\` (\`${cliName} sync requests\` lists them)`
      : `sync confirm: no box named ${u(arg)} is waiting (\`${cliName} sync requests\` lists them; a box asks when both boxes have sync on and are online)`);
    return 1;
  }
  const q = hits[0];
  const { boxIdentity, signSyncRecord } = opts.identity || await import('./identity.mjs');
  const id = boxIdentity();
  if (!id || !id.fp) { out.error('sync confirm: this box has no identity key; nothing was changed'); return 1; }
  out.log(`box ${u(q.handle)}`);
  out.log(`key  ${q.fp}`);
  out.log(`Check that this key matches the "this box:" line of \`${cliName} sync status\` on ${u(q.handle)} itself.`);
  out.log('If it does not match, press Enter: another key is asking under that handle.');
  out.log('It passed the live GitHub check under your account. Confirm only a box you set up yourself:');
  out.log('it will receive and can change your trusted-people list on every one of your boxes.');
  const ask = typeof opts.ask === 'function' ? opts.ask : askLine;
  let typed = '';
  try { typed = String(await ask(confirmQuestion(q.handle)) ?? '').trim(); } catch { typed = ''; }
  if (typed !== q.handle) { out.error(`sync confirm: not confirmed (you did not type ${u(q.handle)}); nothing was changed`); return 1; }
  let how;
  try {
    const { store } = openOwnerSyncStore({ configDir, self: id.fp, signRecord: signSyncRecord });
    how = confirmPeer(store, { fp: q.fp, handle: q.handle, gist: q.gist, pub: q.pub }, { self: id.fp });
  } catch (e) {
    out.error(`sync confirm: the sync store refused it (${u((e && e.code) || (e && e.message) || 'error')}); nothing was changed`);
    return 1;
  }
  if (how === 'removed') {
    out.error(`sync confirm: ${u(q.handle)} was removed from your box sync. Let it back in with \`${cliName} sync admit ${u(q.fp)}\``);
    return 1;
  }
  dropRequest(reqFile, q.fp);
  out.log(how === 'known'
    ? `${u(q.handle)} was already confirmed here. It links at the next try (within 5 minutes).`
    : `confirmed ${u(q.handle)}. It links within 5 minutes; if it also asks on that box for this one, confirm there too.`);
  if (!setting().value) out.log(`Box sync is off on this box: \`${cliName} sync on\` turns it on.`);
  return 0;
}

async function membershipCommand(sub, arg, opts, { out, cliName, configDir, base, setting, now }) {
  const human = sub === 'remove'
    ? 'sync remove: refused, this is not a terminal. Removing a box from your box sync is a human step: run it yourself in a terminal on this box.'
    : 'sync admit: refused, this is not a terminal. Letting a box back into your box sync is a human step: run it yourself in a terminal on this box.';
  if (!isTerminal(opts)) { out.error(human); return 1; }
  if (!HANDLE_RE.test(arg) && !FP_ARG_RE.test(arg)) {
    out.error(`sync ${sub}: ${u(arg)} is not a handle or a fingerprint`);
    return 1;
  }
  const { boxIdentity, signSyncRecord } = opts.identity || await import('./identity.mjs');
  const id = boxIdentity();
  if (!id || !id.fp) { out.error(`sync ${sub}: this box has no identity key; nothing was changed`); return 1; }
  const selfFp = fullFp(arg);
  if (selfFp === id.fp) {
    out.error(sub === 'remove'
      ? 'sync remove: that is this box. Remove it from another of your boxes that is still in the sync. Nothing was changed.'
      : 'sync admit: that is this box. Another of your boxes has to let it back in. Nothing was changed.');
    return 1;
  }

  let opened = null;
  if (existsSync(syncPath(configDir))) {
    try { opened = openOwnerSyncStore({ configDir, self: id.fp, signRecord: signSyncRecord }); }
    catch (e) {
      out.error(`sync ${sub}: the sync store cannot be read (${u((e && e.code) || 'error')}); nothing was changed`);
      return 1;
    }
  }
  let hits = [];
  if (opened) {
    try { hits = rosterHits(opened.store.read(), arg); }
    catch (e) {
      out.error(`sync ${sub}: the sync store cannot be read (${u((e && e.code) || 'error')}); nothing was changed`);
      return 1;
    }
  }
  if (hits.length > 1) {
    out.error(`sync ${sub}: ${u(arg)} matches more than one box. Run \`${cliName} sync status\` and use the fingerprint: \`${cliName} sync ${sub} <fingerprint>\``);
    return 1;
  }
  let hit = hits[0] || null;
  if (!hit) {
    if (sub === 'admit' || !selfFp) {
      out.error(`sync ${sub}: no box named ${u(arg)} is in your box sync (\`${cliName} sync status\` lists them)`);
      return 1;
    }
    hit = { fp: selfFp, handle: '', state: 'unknown', tombs: [] };
  }
  if (hit.fp === id.fp) {
    out.error(sub === 'remove'
      ? 'sync remove: that is this box. Remove it from another of your boxes that is still in the sync. Nothing was changed.'
      : 'sync admit: that is this box. Another of your boxes has to let it back in. Nothing was changed.');
    return 1;
  }

  const ask = typeof opts.ask === 'function' ? opts.ask : askLine;
  const offNote = () => {
    if (!setting().value) out.log(`Box sync is off on this box, so this stays here until \`${cliName} sync on\`. Nothing was dialled.`);
  };

  if (sub === 'remove') {
    if (hit.state === 'removed') {
      out.log(`${u(hit.handle || hit.fp)} is already removed from your box sync. Nothing else was written.`);
      for (const line of signOutLines({ handle: hit.handle, base })) out.log(line);
      return 0;
    }
    const name = hit.handle || hit.fp;
    out.log(hit.handle ? `box ${u(hit.handle)}` : 'box (this box has no handle for this key)');
    out.log(`key  ${hit.fp}`);
    out.log('Removing it does two things:');
    out.log(`1. This box writes a removal. Every box of yours then refuses it and stops taking changes it does not already have. It keeps its own copy and stops syncing. To let it back in: \`${cliName} sync admit ${u(hit.fp)}\`.`);
    const effect = signOutLines({ handle: hit.handle, base });
    out.log(`2. ${effect[0]}`);
    for (const line of effect.slice(1)) out.log(line);
    let typed = '';
    try { typed = String(await ask(removeQuestion(name)) ?? '').trim(); } catch { typed = ''; }
    if (typed !== name) {
      out.error(`sync remove: not removed (you did not type ${u(name)}); nothing was changed`);
      return 1;
    }
    let wrote = false;
    try {
      if (!opened) opened = openOwnerSyncStore({ configDir, self: id.fp, signRecord: signSyncRecord });
      wrote = removePeer(opened.store, hit.fp);
    } catch (e) {
      out.error(`sync remove: the sync store refused it (${u((e && e.code) || 'error')}); nothing further was changed`);
      return 1;
    }
    if (!wrote) {
      out.log(`${u(name)} is already removed from your box sync. Nothing else was written.`);
      for (const line of signOutLines({ handle: hit.handle, base })) out.log(line);
      return 0;
    }
    if (hit.handle && hit.gist && hit.pub) {
      const at = typeof now === 'function' ? now() : (Number.isSafeInteger(now) ? now : Date.now());
      try { opened.store.setVerified(hit.fp, { pub: hit.pub, handle: hit.handle, gist: hit.gist, at, seen: [] }); }
      catch { /* empty */ }
    }
    out.log(`removed ${u(name)} from box sync.`);
    for (const line of signOutLines({ handle: hit.handle, base })) out.log(line);
    offNote();
    return 0;
  }

  if (hit.state !== 'removed' && hit.state !== 'readd') {
    out.error(`sync admit: ${u(hit.handle || arg)} is not removed (\`${cliName} sync status\` lists them). A box that has never been in comes in with \`${cliName} sync confirm\`.`);
    return 1;
  }
  if (!hit.handle || !hit.gist || !hit.pub) {
    out.error(`sync admit: this box does not hold the key for ${u(hit.fp)}. Run it on a box that removed that one. Nothing was changed.`);
    return 1;
  }
  out.log(`box ${u(hit.handle)}`);
  out.log(`key  ${hit.fp}`);
  out.log('Letting it back in means it can receive and change your trusted-people list again, after each of your boxes checks the key itself.');
  out.log('This does not sign the box back in. If you revoked its device, add the box again from the dashboard.');
  let typed = '';
  try { typed = String(await ask(admitQuestion(hit.handle)) ?? '').trim(); } catch { typed = ''; }
  if (typed !== hit.handle) {
    out.error(`sync admit: not admitted (you did not type ${u(hit.handle)}); nothing was changed`);
    return 1;
  }
  let own = null;
  try {
    if (typeof opts.githubId === 'function') own = opts.githubId();
    else if (Number.isSafeInteger(opts.githubId)) own = opts.githubId;
    else {
      const { githubIdForBox } = await import('./github-identity.mjs');
      own = githubIdForBox({ configDir });
    }
  } catch { own = null; }
  if (!Number.isSafeInteger(own) || own <= 0) {
    out.error('sync admit: this box has no GitHub identity, so it cannot check the key. Nothing was changed.');
    return 1;
  }
  let g = null;
  try {
    const gistFn = opts.gist || (async (a) => {
      const { verifyGist } = await import('./gist-verify.mjs');
      return verifyGist({ ...a, pinned: null, token: null });
    });
    g = await gistFn({ gistId: hit.gist, pub: hit.pub, handle: hit.handle, pinned: null, token: null });
  } catch { g = null; }
  const gistOk = !!g && g.ok === true && g.live === true && g.githubId === own && (!g.keyFp || g.keyFp === hit.fp);
  if (!gistOk) {
    out.error('sync admit: the GitHub check did not pass, so nothing was changed. The key has to be the live one published under your GitHub account.');
    return 1;
  }
  let how = false;
  try {
    how = readmitPeer(opened.store, { fp: hit.fp, handle: hit.handle, gist: hit.gist, pub: hit.pub }, { self: id.fp, checked: true });
  } catch (e) {
    out.error(`sync admit: the sync store refused it (${u((e && e.code) || 'error')}); nothing was changed`);
    return 1;
  }
  if (!how) {
    out.error(`sync admit: ${u(hit.handle)} is not removed any more. Nothing was changed.`);
    return 1;
  }
  out.log(`${u(hit.handle)} is back in box sync on this box. Your other boxes each check the key themselves before they count it.`);
  offNote();
  return 0;
}

import { chmodSync, existsSync, lstatSync, readFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readShares, writeShares } from './share-store.mjs';
import { normSub } from './authz.mjs';
import { showUntrusted as shown, shellWord } from './untrusted-text.mjs';

export function heldBlocks(authzFile) {
  let text;
  try { text = readFileSync(authzFile, 'utf8'); } catch { return null; }
  try {
    const d = JSON.parse(text);
    const list = (typeof d.doc === 'string' ? JSON.parse(d.doc) : d).revokeSubs;
    return Array.isArray(list) ? new Set(list.map((s) => String(s).toLowerCase())) : null;
  } catch { return null; }
}

export async function leftBlocks({ auth, handle, cred, timeoutMs = 8000 }) {
  const not = (why) => ({ handle, blocks: null, why });
  if (!handle || !auth) return not('it could not be asked');
  try {
    const r = await fetch(`${auth}/__authz?handle=${encodeURIComponent(handle)}`, { headers: { 'x-tt-cred': cred }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (r.status === 401) return not('it no longer accepts this box');
    if (!r.ok) return not(`HTTP ${r.status}`);
    const d = JSON.parse(await r.text());
    if (d && d.superseded && !d.owner) return not('it no longer accepts this box');
    const list = d.revokeSubs;
    return Array.isArray(list) ? { handle, blocks: new Set(list.map((s) => String(s).toLowerCase())), why: '' } : not('its answer had no block list');
  } catch { return not('no usable answer'); }
}

const entries = (csv) => String(csv || '').split(',').map((s) => s.trim()).filter(Boolean);

export function whoIsLetIn({ configDir, allowed = '' }) {
  const list = readShares(join(configDir, 'shares.json'));
  if (list.refused) return null;
  return [...list.shares.map((e) => e.sub), ...entries(allowed)];
}
const names = (list) => list.map((s) => shown(s)).join(', ');
const addBack = (cli, e) => `    ${cli} share add ${shellWord(e.sub)} --role ${e.role}${e.caps && e.caps.notifications ? ' --notify' : ''}`;

export function settleGuests({ changed, enrolled = false, configDir, allowed = '', siteAllowed = '', owner = '', cliName = 'termtether', left = null, now = () => new Date() }) {
  const file = join(configDir, 'shares.json');
  const me = normSub(owner);
  const lines = [];
  let undo = () => {};
  const check = `Check who has access: ${cliName} share ls`;
  const inRelay = entries(allowed), inSite = entries(siteAllowed);
  if (changed) {
    const { shares: old, refused } = readShares(file);
    let there = true;
    try { lstatSync(file); } catch (e) { if (e && e.code === 'ENOENT') there = false; else throw e; }
    if (there) {
      const copy = join(dirname(file), `shares.previous-owner-${now().toISOString().replace(/[^0-9TZ]/g, '')}.json`);
      renameSync(file, copy);
      undo = () => { if (existsSync(file)) throw new Error(`${file} exists again`); renameSync(copy, file); };
      if (!refused) { try { chmodSync(copy, 0o600); } catch { /* empty */ } }
      const back = old.filter((e) => e.sub !== me).map((e) => addBack(cliName, e));
      if (refused) lines.push(`  ! the previous owner's share list ${refused}, so it let nobody in. It was set aside as ${copy}`);
      else if (old.length) lines.push(`  ! the previous owner's shares were removed (${old.length}). The list is kept in ${copy}`);
      if (back.length) lines.push('    To let someone back in:', ...back);
    }
    if (inRelay.length) lines.push(`  ! TT_ALLOWED_SUBS was cleared. It let in: ${names(inRelay)}`);
    const still = inSite.filter((s) => normSub(s) !== me);
    if (still.length) lines.push(`  ! site.env still lets in: ${names(still)}. Edit TT_ALLOWED_SUBS there if the new owner does not want that.`);
    // SAFETY: always cleared for a new owner, whatever was read before: a key that is not there is no harm.
    return { lines, allowed: '', undo };
  }
  const held = heldBlocks(join(configDir, 'authz.json')), fresh = left && left.blocks;
  const blocked = held || fresh ? new Set([...(held || []), ...(fresh || [])]) : null;
  const list = readShares(file);
  if (list.refused) lines.push(`  ! shares.json ${list.refused}, so it lets nobody in for now. Someone you blocked may still be on it. Fix or remove ${file}, then check it: ${cliName} share ls`);
  const others = list.shares.length || [...inRelay, ...inSite].some((s) => normSub(s) !== me);
  if (left && !fresh && others) {
    lines.push(`  ! not checked: who is blocked on ${left.handle || 'the handle this box is leaving'} (${left.why}). Someone you blocked there while this box was offline may still have access.`, `    ${check}`);
  }
  if (!blocked) {
    if (!left && enrolled && others) lines.push(`  ! could not read who was blocked on this box before. ${check}`);
    return { lines, allowed: null, undo };
  }
  const kept = [];
  const isBlocked = (sub) => sub !== me && blocked.has(sub.toLowerCase());
  for (let tries = 0; ; tries++) {
    const cur = readShares(file);
    const out = cur.shares.filter((e) => isBlocked(e.sub));
    if (!out.length) break;
    let wrote;
    try { wrote = writeShares(file, cur.shares.filter((e) => !isBlocked(e.sub)), { expectKey: cur.key }); }
    catch (e) {
      const after = readShares(file);
      if (after.refused || after.key === null || after.shares.some((x) => isBlocked(x.sub))) throw e;
      wrote = true;
    }
    if (wrote) {
      kept.push(`  ! removed from the share list, because you had blocked them: ${out.map((e) => e.sub).join(', ')}`);
      lines.push(...kept);
      break;
    }
    if (tries >= 4) throw new Error('the share list kept changing');
  }
  const drop = inRelay.filter((s) => isBlocked(normSub(s)));
  if (drop.length) lines.push(`  ! removed from TT_ALLOWED_SUBS, because you had blocked them: ${names(drop)}`);
  const still = inSite.filter((s) => isBlocked(normSub(s)));
  if (still.length) lines.push(`  ! site.env still lets in people you had blocked: ${names(still)}. Remove them from TT_ALLOWED_SUBS there.`);
  return { lines, allowed: drop.length ? inRelay.filter((s) => !drop.includes(s)).join(',') : null, undo, kept };
}

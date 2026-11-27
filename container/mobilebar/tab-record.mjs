import { mkdirSync, writeFileSync, renameSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { OWNER_TAG_RE } from './client-owner.mjs';

export const TAB_CID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const TAB_SESSION_RE = /^[A-Za-z0-9._-]{1,60}$/;

export function tabRecord(owner, session) {
  const o = owner == null ? '' : String(owner);
  const s = String(session == null ? '' : session);
  if (o !== '' && !OWNER_TAG_RE.test(o)) return '';
  if (!TAB_SESSION_RE.test(s)) return '';
  return `${o}\t${s}`;
}

export function parseTabRecord(raw) {
  const r = String(raw == null ? '' : raw);
  const i = r.indexOf('\t');
  if (i < 0) return null;
  return { owner: r.slice(0, i), session: r.slice(i + 1) };
}

export function createTabRecords(termDir, { fs = { mkdirSync, writeFileSync, renameSync, readdirSync, readFileSync, unlinkSync }, pid = process.pid } = {}) {
  const dir = join(String(termDir || ''), 'tabs');
  let seq = 0;
  function put(cid, body) {
    const tmp = join(dir, `.${cid}.${pid}.${++seq}.tmp`);
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(tmp, body, { mode: 0o600 });
      fs.renameSync(tmp, join(dir, cid));
      return true;
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (x) { /* empty */ }
      return false;
    }
  }
  return {
    dir,
    note(cid, owner, session) {
      if (!termDir || !TAB_CID_RE.test(String(cid || ''))) return false;
      const body = tabRecord(owner, session);
      return body ? put(cid, body) : false;
    },
    rename(from, to) {
      if (!termDir || !TAB_SESSION_RE.test(String(from || ''))) return 0;
      let names = [];
      try { names = fs.readdirSync(dir); } catch (e) { return 0; }
      let n = 0;
      for (const cid of names) {
        if (!TAB_CID_RE.test(cid)) continue;
        let rec = null;
        try { rec = parseTabRecord(fs.readFileSync(join(dir, cid), 'utf8')); } catch (e) { continue; }
        if (!rec || rec.session !== from) continue;
        const body = tabRecord(rec.owner, to);
        if (body && put(cid, body)) n++;
      }
      return n;
    },
  };
}

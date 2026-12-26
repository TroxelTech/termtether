import * as nodeFs from 'node:fs';
import { writeFileAtomicWith } from './http-util.mjs';
import { join } from 'node:path';
import { OWNER_TAG_RE } from './client-owner.mjs';

export const TAB_CID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const TAB_SESSION_RE = /^(?! )[A-Za-z0-9 ._-]{1,60}(?<! )$/;
export const LEFT_FMT = '#{session_name}\t#{window_id}\t#{pid}.#{start_time}';
export const IDENT_FMT = '#{session_name}\t#{session_id}\t#{pid}.#{start_time}';
const SID_RE = /^\$\d{1,10}$/;
const SERVER_RE = /^\d{1,10}\.\d{1,12}$/;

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

export function createTabRecords(termDir, { fs = nodeFs } = {}) {
  const dir = join(String(termDir || ''), 'tabs');
  const idsDir = join(String(termDir || ''), 'ids');
  const dropIdent = (cid) => { try { fs.unlinkSync(join(idsDir, cid)); } catch (e) { /* empty */ } };
  function put(cid, body, into = dir) {
    try {
      fs.mkdirSync(into, { recursive: true, mode: 0o700 });
      return writeFileAtomicWith(fs, join(into, cid), body, { mode: 0o600 });
    } catch (e) {
      return false;
    }
  }
  return {
    dir,
    note(cid, owner, session) {
      if (!termDir || !TAB_CID_RE.test(String(cid || ''))) return false;
      const body = tabRecord(owner, session);
      if (!body) return false;
      dropIdent(cid);
      return put(cid, body);
    },
    ident(cid, owner, at, session) {
      const [on, sid, server, ...more] = String(at || '').split('\t');
      if (!termDir || !TAB_CID_RE.test(String(cid || '')) || more.length || on !== String(session || '')) return false;
      const body = tabRecord(owner, on);
      if (!body || !SID_RE.test(sid || '') || !SERVER_RE.test(server || '')) return false;
      const o = body.slice(0, body.indexOf('\t'));
      return put(cid, `${o}\t${sid}\t${server}\t${on}`, idsDir);
    },
    read(cid, owner) {
      if (!termDir || !TAB_CID_RE.test(String(cid || ''))) return '';
      let rec = null;
      try { rec = parseTabRecord(fs.readFileSync(join(dir, cid), 'utf8')); } catch (e) { return ''; }
      return rec && rec.owner === String(owner || '') && TAB_SESSION_RE.test(rec.session) ? rec.session : '';
    },
    leave(cid, owner, at) {
      const [session, win, server, ...more] = String(at || '').split('\t');
      if (!termDir || !TAB_CID_RE.test(String(cid || '')) || more.length) return false;
      const body = tabRecord(owner, session);
      if (!body || !/^@\d{1,10}$/.test(win || '') || !SERVER_RE.test(server || '')) return false;
      return put(cid, `${body}\t${win}\t${server}`, join(String(termDir), 'left'));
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

import { dirname } from 'node:path';
import { JSON_HEADERS, json, jsonFail } from './http-util.mjs';
import { socialOn } from './social-store.mjs';
import { RID_RE } from './collab-store.mjs';
import { readPeerFile } from './collab-peers.mjs';
import { listChannels, readTranscript, recordView, rowView } from './collab-transcript.mjs';

export const COLLAB_TRANSCRIPT = '/__termtether/collab/transcript';
export const LIMIT_DEFAULT = 200;
export const LIMIT_MAX = 1000;
export const TAIL_BYTES = 4 * 1024 * 1024;

export function createCollabTranscriptRoute({ dir, peersFile, uid, now = Date.now, socialOn: socialOnFn = null }) {
  const allowed = () => (typeof socialOnFn === 'function' ? socialOnFn() : socialOn(dirname(peersFile || '')));
  const idOpt = uid === undefined ? {} : { uid };
  const peers = () => { const r = readPeerFile(peersFile, idOpt); return r.ok ? r.doc : { v: 1, peers: {} }; };
  return function serveCollabTranscript(req, res) {
    if (!allowed()) {
      res.writeHead(403, { ...JSON_HEADERS });
      return res.end('{"ok":false,"error":"social-off"}');
    }
    if (req.method !== 'GET') {
      res.writeHead(405, { ...JSON_HEADERS, allow: 'GET' });
      return res.end('{"ok":false,"error":"method"}');
    }
    let url;
    try { url = new URL(req.url || '/', 'http://127.0.0.1'); } catch { return jsonFail(res, 400, 'url'); }
    const rid = url.searchParams.get('rid');
    const limitRaw = url.searchParams.get('limit');
    let limit = LIMIT_DEFAULT;
    if (limitRaw != null && limitRaw !== '') {
      if (!/^\d{1,6}$/.test(limitRaw) || Number(limitRaw) < 1) return jsonFail(res, 400, 'limit');
      limit = Math.min(Number(limitRaw), LIMIT_MAX);
    }
    const all = listChannels(dir, { now: now(), ...idOpt });
    const doc = peers();
    if (rid == null || rid === '') return json(res, { ok: true, channels: all.map((c) => rowView(c, doc)) });
    if (!RID_RE.test(rid)) return jsonFail(res, 400, 'rid');
    const c = all.find((x) => x.rid === rid);
    if (!c) return jsonFail(res, 404, 'no-channel');
    const t = readTranscript(dir, rid, { tail: TAIL_BYTES, ...idOpt });
    if (!t.ok && t.reason !== 'missing') return jsonFail(res, 500, 'transcript');
    const recs = t.ok ? t.records : [];
    const shown = recs.length > limit ? recs.slice(recs.length - limit) : recs;
    return json(res, {
      ok: true,
      channel: rowView(c, doc),
      records: shown.map(recordView),
      truncated: recs.length > limit || (t.ok && t.cut),
    });
  };
}

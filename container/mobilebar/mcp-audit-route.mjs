import { JSON_HEADERS, json, jsonFail } from './http-util.mjs';
import { createAudit, MAX_LIMIT } from './shared-modules.mjs';

export function createAuditRoute(deps = {}) {
  return function serveAudit(req, res) {
    if (req.method !== 'GET') {
      res.writeHead(405, { ...JSON_HEADERS, allow: 'GET' });
      return res.end('{"ok":false}');
    }
    let url;
    try { url = new URL(req.url || '/', 'http://127.0.0.1'); } catch {
      return jsonFail(res, 400, 'audit');
    }
    const since = url.searchParams.get('since') || '';
    if (since && Number.isNaN(Date.parse(since))) return jsonFail(res, 400, 'since');
    const limitRaw = url.searchParams.get('limit');
    let limit;
    if (limitRaw != null && limitRaw !== '') {
      if (!/^\d+$/.test(limitRaw)) return jsonFail(res, 400, 'limit');
      limit = Math.min(Number(limitRaw), MAX_LIMIT);
    }
    let view;
    try {
      const audit = createAudit({
        configDir: deps.configDir,
        product: deps.product,
        platform: deps.platform || process.platform,
        readJournal: deps.readJournal,
        fs: deps.fs,
        now: deps.now,
        journal: true,
      });
      view = audit.view({ since, limit });
    } catch (err) {
      return jsonFail(res, 500, 'audit', { tag: 'mcp-audit', err });
    }
    if (!view.ok) return jsonFail(res, 500, 'audit', { tag: 'mcp-audit', err: new Error(view.error || 'audit') });
    json(res, { ok: true, head: view.head, chain: view.chain, truncated: view.truncated, mirror: view.mirror, entries: view.entries });
  };
}

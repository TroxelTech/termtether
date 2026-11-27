import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { JSON_HEADERS } from './http-util.mjs';

export const TERM_NOTICE_FILE = 'term-notice.json';
const KINDS = ['term-down', 'tcp-exposed'];

export function readTermNotice(noticeDir, { read = readFileSync } = {}) {
  let o;
  try { o = JSON.parse(read(join(noticeDir, TERM_NOTICE_FILE), 'utf8')); } catch { return null; }
  if (!o || typeof o !== 'object' || !KINDS.includes(o.kind) || typeof o.summary !== 'string' || !o.summary) return null;
  return { kind: o.kind, summary: o.summary, fix: typeof o.fix === 'string' ? o.fix : '', at: typeof o.at === 'string' ? o.at : '', key: typeof o.key === 'string' ? o.key : '' };
}

export function termNoticeView({ upstream = null, notice = null, cliName = 'termtether' } = {}) {
  const tcp = upstream && !upstream.socketPath && upstream.port != null;
  if (tcp) {
    return {
      kind: 'tcp-exposed',
      summary: `Terminal on TCP 127.0.0.1:${upstream.port} — open to every web page on the box`,
      fix: (notice && notice.kind === 'tcp-exposed' && notice.fix) || `run \`${cliName} repair\` on the box`,
      key: `tcp:${upstream.port}` + (notice && notice.kind === 'tcp-exposed' && notice.key ? `:${notice.key}` : ''),
    };
  }
  if (!notice) return null;
  return { kind: notice.kind, summary: notice.summary, fix: notice.fix, key: notice.key || notice.kind };
}

const NOTICE_PUSH_BODY = {
  'tcp-exposed': 'The terminal is reachable over a local TCP port. Open termtether for the fix.',
  'term-down': 'The terminal did not come back after an update. Open termtether for the fix.',
};
export function termNoticePush(view, { handle = '' } = {}) {
  if (!view) return null;
  const body = NOTICE_PUSH_BODY[view.kind] || 'Open termtether for details.';
  return { title: 'termtether: terminal problem', body, tag: 'termtether-term-notice', urgent: true, handle };
}

export function pushTermNoticeOnce(view, { configDir, send, enabled = true, read = readFileSync, write = writeFileSync, handle = '' } = {}) {
  if (!view) return 'none';
  if (!enabled) return 'disabled';
  const stamp = join(configDir, 'term-notice.pushed');
  let last = ''; try { last = String(read(stamp, 'utf8')).trim(); } catch { /* empty */ }
  if (last === view.key) return 'same';
  try { mkdirSync(dirname(stamp), { recursive: true }); write(stamp, view.key + '\n'); } catch { /* empty */ }
  send(termNoticePush(view, { handle }));
  return 'sent';
}

export function makeTermNoticeHandler({ noticeDir, upstream, cliName = 'termtether' }) {
  return function serveTermNotice(req, res) {
    const j = (status, o) => { try { res.writeHead(status, { ...JSON_HEADERS }); res.end(JSON.stringify(o)); } catch { /* empty */ } };
    if (req.method !== 'GET') return j(405, { ok: false, error: 'GET' });
    try { return j(200, { ok: true, notice: termNoticeView({ upstream: upstream(), notice: readTermNotice(noticeDir), cliName }) }); }
    catch { return j(500, { ok: false, error: 'could not read the terminal notice' }); }
  };
}

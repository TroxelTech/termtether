
import { statSync, realpathSync, fstatSync, readSync, closeSync, createReadStream, constants as FS } from 'node:fs';
import { opendir, lstat } from 'node:fs/promises';
import nodePath from 'node:path';
import { jailPath, openJailed, within } from './fs-jail.mjs';
import { contentDisposition, JSON_HEADERS } from './http-util.mjs';
import { resolveRawPath } from './path-link.mjs';
import { escHtml, MD_INLINE_MAX } from './md-safe.mjs';
import { createMdRenderer } from './md-render.mjs';

const IMAGE = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
};
const MEDIA = {
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.oga': 'audio/ogg',
  '.wav': 'audio/wav', '.m4a': 'audio/mp4',
};
const MARKDOWN = new Set(['.md', '.markdown', '.mdown', '.mkd']);
const TEXT_EXT = new Set([
  '.txt', '.log', '.csv', '.tsv', '.json', '.jsonl', '.ndjson', '.yaml', '.yml', '.toml', '.ini', '.conf', '.cfg',
  '.env', '.properties', '.sh', '.bash', '.zsh', '.fish', '.ps1', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.kts',
  '.scala', '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.swift', '.m', '.php', '.pl', '.lua', '.r', '.sql', '.ts',
  '.tsx', '.jsx', '.vue', '.svelte', '.css', '.scss', '.less', '.diff', '.patch', '.rst', '.tex', '.gradle',
  '.tf', '.hcl', '.proto', '.graphql', '.dockerfile', '.service', '.timer', '.lock', '.gitignore', '.editorconfig',
]);
const TEXT_NAMES = new Set([
  'makefile', 'dockerfile', 'license', 'licence', 'readme', 'changelog', 'authors', 'copying', 'notice', 'gemfile',
  'procfile', 'vagrantfile', 'justfile', 'cmakelists.txt', '.bashrc', '.zshrc', '.profile', '.bash_profile',
  '.gitconfig', '.npmrc', '.nvmrc', '.tmux.conf', '.vimrc', '.gitattributes', '.dockerignore',
]);
export const SOURCE = new Set([
  '.html', '.htm', '.xhtml', '.xht', '.shtml', '.svg', '.xml', '.xsl', '.xslt', '.rdf', '.js', '.mjs', '.cjs',
]);
export const ACTIVE = new Set(['.mht', '.mhtml', '.hta', '.svgz', '.wasm', '.swf']);

export function viewKind(name) {
  const base = nodePath.basename(String(name || '')).toLowerCase();
  const ext = nodePath.extname(base);
  if (ACTIVE.has(ext)) return { kind: null, active: true };
  if (SOURCE.has(ext)) return { kind: 'text', mime: 'text/plain; charset=utf-8', source: true };
  if (IMAGE[ext]) return { kind: 'image', mime: IMAGE[ext] };
  if (ext === '.pdf') return { kind: 'pdf', mime: 'application/pdf' };
  if (MEDIA[ext]) return { kind: 'media', mime: MEDIA[ext] };
  if (MARKDOWN.has(ext)) return { kind: 'markdown', mime: 'text/plain; charset=utf-8' };
  if (TEXT_EXT.has(ext) || TEXT_NAMES.has(base)) return { kind: 'text', mime: 'text/plain; charset=utf-8' };
  return { kind: 'sniff' };
}

export function looksText(buf) {
  if (!buf || !buf.length) return true;
  if (buf.includes(0)) return false;
  let end = buf.length;
  for (let k = 1; k <= 3 && end - k >= 0; k++) { const b = buf[end - k]; if ((b & 0xc0) === 0xc0) { end -= k; break; } if ((b & 0x80) === 0) break; }
  try { new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, end)); return true; } catch (e) { return false; }
}

export function resolvedTarget(root, path) {
  let real; try { real = realpathSync(path); } catch (e) { return null; }
  if (root && !within(root, real)) return null;
  return real;
}

const DOCUMENT_TYPE = /^\s*(?:text\/html|application\/xhtml|image\/svg|[a-z]+\/(?:[a-z.+-]*\+)?xml|text\/xml|text\/javascript|application\/(?:x-)?javascript)/i;
export const isDocumentType = (ct) => DOCUMENT_TYPE.test(String(ct || ''));

export const VIEW_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'";

export function viewHeaders(secHeaders, contentType, extra) {
  return {
    ...(secHeaders || {}),
    'content-type': contentType,
    'cache-control': 'no-store',
    'content-security-policy': VIEW_CSP,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'no-referrer',
    ...(extra || {}),
  };
}

export const DOC_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

export function viewDoc(title, bodyHtml, kind) {
  const css = 'html{color-scheme:light dark;background:Canvas;color:CanvasText}body{margin:0;padding:16px 20px;font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;max-width:920px;word-wrap:break-word;background:Canvas;color:CanvasText}'
    + 'pre{white-space:pre-wrap;word-break:break-word;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;margin:0}'
    + 'code{font:.92em ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:rgba(127,127,127,.15);padding:.1em .3em;border-radius:4px}'
    + 'pre code{background:none;padding:0}.md pre{background:rgba(127,127,127,.12);padding:10px 12px;border-radius:6px;overflow:auto}'
    + 'blockquote{margin:0 0 0 2px;padding:0 12px;border-left:3px solid rgba(127,127,127,.5);opacity:.85}a{color:#4a8fe7}'
    + 'table{border-collapse:collapse}th,td{border:1px solid rgba(127,127,127,.4);padding:4px 10px;vertical-align:top}th{background:rgba(127,127,127,.12)}.tw{overflow-x:auto;margin:0 0 1em}'
    + 'hr{border:0;border-top:1px solid rgba(127,127,127,.4)}h1,h2{border-bottom:1px solid rgba(127,127,127,.25);padding-bottom:.2em}';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="${DOC_CSP}"><title>${escHtml(title)}</title><style>${css}</style></head><body class="${kind === 'markdown' ? 'md' : 'txt'}">${bodyHtml}</body></html>`;
}

export async function dirBudget(dir, caps) {
  const c = caps || {};
  const maxFiles = c.maxFiles || 20000, maxBytes = c.maxBytes || 1024 * 1024 * 1024, maxMs = c.maxMs || 3000;
  const clock = c.now || Date.now;
  const t0 = clock();
  const stack = [dir];
  let files = 0, bytes = 0;
  const late = () => clock() - t0 > maxMs;
  while (stack.length) {
    const d = stack.pop();
    let h; try { h = await opendir(d, { bufferSize: 64 }); } catch (e) { continue; }
    const sized = [];
    try {
      for await (const ent of h) {
        if (++files > maxFiles) return { ok: false, files, bytes, reason: `more than ${maxFiles} files` };
        const full = nodePath.join(d, ent.name);
        if (ent.isDirectory()) stack.push(full);
        else if (ent.isFile()) sized.push(full);
        else if (!ent.isSymbolicLink() && !ent.isFIFO() && !ent.isSocket() && !ent.isCharacterDevice() && !ent.isBlockDevice()) sized.push(full);
        if (late()) break;
      }
    } catch (e) { /* empty */ }
    for (let k = 0; k < sized.length; k += 64) {
      const sts = await Promise.all(sized.slice(k, k + 64).map((f) => lstat(f).catch(() => null)));
      sts.forEach((st, j) => { if (!st) return; if (st.isFile()) bytes += st.size; else if (st.isDirectory()) stack.push(sized[k + j]); });
      if (bytes > maxBytes) return { ok: false, files, bytes, reason: `more than ${Math.round(maxBytes / 1048576)} MB` };
      if (late()) break;
    }
    if (late()) return { ok: false, files, bytes, reason: 'too large to scan in time' };
  }
  return { ok: true, files, bytes };
}

export async function escHtmlYielding(text, slice, esc = escHtml) {
  const n = slice || 65536, s = String(text);
  if (s.length <= n) return esc(s);
  const parts = [];
  for (let i = 0; i < s.length; i += n) {
    parts.push(esc(s.slice(i, i + n)));
    await new Promise((r) => setImmediate(r));
  }
  return parts.join('');
}

const TEXT_MAX = 2 * 1024 * 1024;
const MEDIA_MAX = 25 * 1024 * 1024;
const AV_MAX = 100 * 1024 * 1024;

export function createPathRoutes(d) {
  const root = d.jailRoot || '';
  const sec = d.secHeaders || {};
  const caps = { textMax: TEXT_MAX, mediaMax: MEDIA_MAX, avMax: AV_MAX, zipFiles: 20000, zipBytes: 1024 * 1024 * 1024, zipScanMs: 3000, zipMs: 60 * 60 * 1000, ...(d.caps || {}) };
  const plain = (res, code, msg, headers) => { res.writeHead(code, { ...headers, 'content-type': 'text/plain; charset=utf-8' }); res.end(msg); };
  const jsonOut = (res, code, o) => { res.writeHead(code, { ...JSON_HEADERS }); res.end(JSON.stringify(o)); };
  const getOnly = (req, res, headers) => {
    if (req.method === 'GET' || req.method === 'HEAD') return true;
    res.writeHead(405, { ...headers, allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' }); res.end('method not allowed');
    return false;
  };
  const homeAbs = d.home ? nodePath.resolve(d.home) : '';
  let homeReal = homeAbs; try { if (homeAbs) homeReal = realpathSync(homeAbs); } catch (e) {}
  const budgets = new Map();
  const budgetTtl = caps.budgetTtlMs || 30000;
  const clock = d.now || Date.now;
  function budgetFor(path) {
    const now = clock();
    const hit = budgets.get(path);
    if (hit && now - hit.at <= budgetTtl) return hit.p;
    const p = dirBudget(path, { maxFiles: caps.zipFiles, maxBytes: caps.zipBytes, maxMs: caps.zipScanMs });
    budgets.delete(path); budgets.set(path, { at: now, p });
    while (budgets.size > 32) budgets.delete(budgets.keys().next().value);
    p.then((b) => { if (!b.ok && budgets.get(path) && budgets.get(path).p === p) budgets.delete(path); }, () => budgets.delete(path));
    return p;
  }
  const md = d.mdRenderer || createMdRenderer();
  const qp = (req, k) => { try { return new URL(req.url, 'http://x').searchParams.get(k) || ''; } catch (e) { return ''; } };

  function head(path, n) {
    let o; try { o = openJailed(root, path, FS.O_RDONLY | FS.O_NONBLOCK); } catch (e) { return null; }
    if (!o.ok) return null;
    try {
      if (!fstatSync(o.fd).isFile()) return null;
      const buf = Buffer.alloc(n);
      const got = readSync(o.fd, buf, 0, n, 0);
      return buf.subarray(0, got);
    } catch (e) { return null; } finally { try { closeSync(o.fd); } catch (e) {} }
  }
  function kindOf(path) {
    const k = viewKind(path);
    if (k.kind !== 'sniff' && !k.source) return k;
    const b = head(path, 4096);
    return b && looksText(b) ? { kind: 'text', mime: 'text/plain; charset=utf-8' } : { kind: null };
  }

  function servePathStat(req, res, readBody) {
    if (req.method !== 'POST') return jsonOut(res, 405, { ok: false, error: 'POST only' });
    readBody(req, (body) => {
      const cands = (body && Array.isArray(body.c) ? body.c : []).filter((s) => typeof s === 'string' && s && s.length <= 1024).slice(0, 4);
      if (!cands.length) return jsonOut(res, 200, { ok: false });
      const needCwd = cands.some((s) => s[0] !== '/' && s[0] !== '~');
      const go = (cwd) => {
        for (const raw of cands) {
          const abs = resolveRawPath(raw, { home: d.home, cwd });
          if (!abs) continue;
          const v = jailPath(root, abs);
          if (!v.ok) continue;
          if (homeAbs && (nodePath.resolve(v.path) === homeAbs || nodePath.resolve(v.path) === homeReal)) continue;
          let st; try { st = statSync(v.path); } catch (e) { continue; }
          const name = nodePath.basename(v.path) || v.path;
          if (st.isDirectory()) return jsonOut(res, 200, { ok: true, raw, path: v.path, name, type: 'dir' });
          if (!st.isFile()) continue;
          const real = resolvedTarget(root, v.path);
          if (!real) continue;
          const k = kindOf(real);
          if (k.kind === 'markdown') md.warm().catch(() => {});
          return jsonOut(res, 200, { ok: true, raw, path: v.path, name, type: 'file', size: st.size, kind: k.kind || null, mime: k.mime || null });
        }
        jsonOut(res, 200, { ok: false });
      };
      if (!needCwd) return go('');
      let done = false;
      try { d.paneCwd(req, body, (cwd) => { if (!done) { done = true; go(cwd || ''); } }); } catch (e) { if (!done) { done = true; go(''); } }
    });
  }

  function servePathView(req, res) {
    const H = (ct, extra) => viewHeaders(sec, ct, extra);
    if (!getOnly(req, res, H('text/plain; charset=utf-8'))) return;
    const v = jailPath(root, qp(req, 'path'));
    if (!v.ok) return plain(res, v.status, v.reason, H('text/plain; charset=utf-8'));
    let pre; try { pre = statSync(v.path); } catch (e) { return plain(res, 404, 'not found', H('text/plain; charset=utf-8')); }
    if (!pre.isFile()) return plain(res, 404, 'not a file', H('text/plain; charset=utf-8'));
    const real = resolvedTarget(root, v.path);
    if (!real) return plain(res, 404, 'not found', H('text/plain; charset=utf-8'));
    const k = kindOf(real);
    if (!k.kind) return plain(res, 415, 'download only', H('text/plain; charset=utf-8'));
    const textual = k.kind === 'text' || k.kind === 'markdown';
    if (qp(req, 'fmt') === 'html' && !textual) return plain(res, 415, 'not text: download only', H('text/plain; charset=utf-8'));
    if (!textual && (!k.mime || isDocumentType(k.mime))) return plain(res, 415, 'download only', H('text/plain; charset=utf-8'));
    let o; try { o = openJailed(root, real, FS.O_RDONLY | FS.O_NONBLOCK | FS.O_NOFOLLOW); } catch (e) { return plain(res, 404, 'not found', H('text/plain; charset=utf-8')); }
    if (!o.ok) return plain(res, o.status, o.reason, H('text/plain; charset=utf-8'));
    const st = fstatSync(o.fd);
    if (!st.isFile()) { closeSync(o.fd); return plain(res, 404, 'not a file', H('text/plain; charset=utf-8')); }
    const cap = textual ? caps.textMax : k.kind === 'media' ? caps.avMax : caps.mediaMax;
    if (st.size > cap) { closeSync(o.fd); return plain(res, 413, `too large to preview (over ${Math.round(cap / 1048576)} MB)`, H('text/plain; charset=utf-8')); }
    const name = nodePath.basename(real);
    const asMarkdown = k.kind === 'markdown' && st.size <= MD_INLINE_MAX;
    if (textual && qp(req, 'fmt') === 'html') {
      let text = '';
      try {
        const buf = Buffer.alloc(st.size);
        let off = 0, n;
        while (off < st.size && (n = readSync(o.fd, buf, off, st.size - off, off)) > 0) off += n;
        text = buf.subarray(0, off).toString('utf8');
      } catch (e) { closeSync(o.fd); return plain(res, 500, 'read error', H('text/plain; charset=utf-8')); }
      closeSync(o.fd);
      const send = (body, kind, how) => {
        const html = viewDoc(name, body, kind);
        res.writeHead(200, H('text/html; charset=utf-8', { 'content-length': Buffer.byteLength(html), 'content-disposition': contentDisposition('inline', name + '.html'), ...(how ? { 'x-tt-md-render': how } : {}) }));
        res.end(req.method === 'HEAD' ? undefined : html);
      };
      const asText = (how) => escHtmlYielding(text, 0, d.escSlice).then((e) => send('<pre>' + e + '</pre>', 'text', how));
      const fail = () => { if (!res.headersSent) plain(res, 500, 'render error', H('text/plain; charset=utf-8')); };
      if (!asMarkdown) return asText().catch(fail);
      return md.render(text).then((r) => (r.ok ? send(r.html, 'markdown', 'worker') : asText('fallback-' + r.reason))).catch(fail);
    }
    res.writeHead(200, H(k.mime, { 'content-length': st.size, 'content-disposition': contentDisposition('inline', name) }));
    if (req.method === 'HEAD' || st.size === 0) { closeSync(o.fd); return res.end(); }
    createReadStream(real, { fd: o.fd, start: 0, end: st.size - 1 }).on('error', () => { try { res.destroy(); } catch {} }).pipe(res);
  }

  function servePathZip(req, res) {
    if (!getOnly(req, res, { 'cache-control': 'no-store', ...sec })) return;
    const v = jailPath(root, qp(req, 'path'));
    if (!v.ok) return jsonOut(res, v.status, { ok: false, error: v.reason });
    let st; try { st = statSync(v.path); } catch (e) { return jsonOut(res, 404, { ok: false, error: 'not found' }); }
    if (!st.isDirectory()) return jsonOut(res, 404, { ok: false, error: 'not a directory' });
    const check = !!qp(req, 'check');
    budgetFor(v.path).then((b) => {
      if (!b.ok) return jsonOut(res, 413, { ok: false, error: 'folder too large to zip: ' + b.reason, files: b.files, bytes: b.bytes });
      if (check) return jsonOut(res, 200, { ok: true, name: nodePath.basename(v.path), path: v.path, files: b.files, bytes: b.bytes, jailed: !!root });
      return d.serveZip(req, res, { maxBytes: caps.zipBytes, maxMs: caps.zipMs });
    }, () => jsonOut(res, 500, { ok: false, error: 'scan failed' }));
  }

  return { servePathStat, servePathView, servePathZip, mdRenderer: md };
}

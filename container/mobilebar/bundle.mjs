import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { ttydUpstream, RTC_ON, RELAY_BASE } from './config.mjs';
import { boxConnectSrc } from './connect-src.mjs';
import { tierPolicy, pageEndpoints } from './tier-policy.mjs';
import { httpRequestOptions } from './ttyd-upstream.mjs';
import { attestFromParts, sha256Hex } from './bundle-cache.mjs';
import { servedToolbarBody } from './toolbar-prebuilt.mjs';
import { CARD_PARTS, readCard } from './card-parts.mjs';
import { bootFlagged } from './boot-flags.mjs';
import { parseCspReportUri, withCspReport, reportingEndpointsHeader, cspReportNotice } from './csp-report.mjs';


const dir = fileURLToPath(new URL('.', import.meta.url));
const asset = (f, type, headers) => { try { return { body: readFileSync(dir + f), type, headers }; } catch { return { body: null, type, headers }; } };
const served = servedToolbarBody(dir);
const toolbarBody = served.body;
const lazyBody = (name) => (served.lazy && served.lazy[name]) || null;
export const ASSETS = {
  '/__termtether/toolbar.js': { body: toolbarBody, type: 'application/javascript; charset=utf-8', headers: { 'cache-control': 'public, max-age=31536000, immutable' } },
  '/__termtether/ime-shim.js': asset('ime-shim.js', 'application/javascript; charset=utf-8', { 'cache-control': 'no-cache' }),
  '/__termtether/toolbar-sheets.js': { body: lazyBody('toolbar-sheets.js'), type: 'application/javascript; charset=utf-8', headers: { 'cache-control': 'no-cache' } },
  '/__termtether/settings-ui.js': { body: lazyBody('settings-ui.js'), type: 'application/javascript; charset=utf-8', headers: { 'cache-control': 'no-cache' } },
  '/__termtether/feedback-capture.js': { body: lazyBody('feedback-capture.js'), type: 'application/javascript; charset=utf-8', headers: { 'cache-control': 'no-cache' } },
  '/__termtether/agent-usage.js': { body: lazyBody('agent-usage.js'), type: 'application/javascript; charset=utf-8', headers: { 'cache-control': 'no-cache' } },
  '/__termtether/load-strip.js': { body: lazyBody('load-strip.js'), type: 'application/javascript; charset=utf-8', headers: { 'cache-control': 'no-cache' } },
  '/__termtether/link-mode.js': { body: lazyBody('link-mode.js'), type: 'application/javascript; charset=utf-8', headers: { 'cache-control': 'no-cache' } },
  '/__termtether/manifest.webmanifest': asset('manifest.webmanifest', 'application/manifest+json', { 'cache-control': 'no-store' }),
  '/__termtether/sw.js': (() => { const a = asset('sw.js', 'application/javascript; charset=utf-8', { 'cache-control': 'no-store', 'service-worker-allowed': '/' }); if (a.body) a.body = Buffer.from(bootFlagged(a.body.toString('utf8'), false, 'sw.js'), 'utf8'); return a; })(),
  '/__termtether/icon-192.png': asset('icon-192.png', 'image/png', { 'cache-control': 'no-store' }),
  '/__termtether/notif-badge.png': asset('notif-badge.png', 'image/png'),
  '/__termtether/icon-512.png': asset('icon-512.png', 'image/png', { 'cache-control': 'no-store' }),
  '/__termtether/apple-touch-icon.png': asset('apple-touch-icon.png', 'image/png', { 'cache-control': 'no-store' }),
};
const INSTALL = asset('install.html', 'text/html; charset=utf-8', { 'cache-control': 'no-store' });
ASSETS['/install'] = INSTALL;
ASSETS['/__termtether/install'] = INSTALL;
export const VERSION = sha256Hex(ASSETS['/__termtether/toolbar.js'].body || Buffer.alloc(0)).slice(0, 12);
const HANDLE_KEYS_SRC = (() => { try { return readFileSync(fileURLToPath(new URL('./handle-keys.js', import.meta.url)), 'utf8'); } catch (e) { console.error('[termtether] handle-keys.js missing:', e.message); return ''; } })();
export const CONN_CARD_SRC = (() => { const b = readCard(dir); if (!b) { console.error('[termtether] conn card missing a part of:', CARD_PARTS.join(', ')); return ''; } return b.toString('utf8'); })();

const _pageEndpoints = pageEndpoints(tierPolicy(RELAY_BASE));
const PAGE_ENDPOINTS = _pageEndpoints ? JSON.stringify(_pageEndpoints).replace(/</g, '\\u003c') : '';

export const INJECT = [
  '<meta name="color-scheme" content="dark">',
  '<style>:root{color-scheme:dark}html,body{background:#0a0c0f;margin:0}</style>',
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
  '<link rel="preload" href="/__termtether/fonts/JetBrainsMonoNerdFont-Regular.woff2" as="font" type="font/woff2" crossorigin>',
  (RTC_ON ? '<script>window.__TT_RTC=1</script>' : ''),
  (PAGE_ENDPOINTS ? `<script>window.__TT_ENDPOINTS=${PAGE_ENDPOINTS}</script>` : ''),
  `<script>${HANDLE_KEYS_SRC}</script>`,
  `<script>${CONN_CARD_SRC}</script>`,
  `<script src="/__termtether/toolbar.js?v=${VERSION}"></script>`,
  `<link rel="manifest" href="/__termtether/manifest.webmanifest?v=${VERSION}">`,
  '<meta name="theme-color" content="#14161c">',
  '<link rel="apple-touch-icon" href="/__termtether/apple-touch-icon.png">',
  '<meta name="apple-mobile-web-app-capable" content="yes">',
  '<meta name="mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
  '<meta name="apple-mobile-web-app-title" content="termtether">',
].join('');

export function fetchTtydRaw() {
  return new Promise((resolve, reject) => {
    const opts = httpRequestOptions(ttydUpstream(), { method: 'GET', path: '/', headers: { 'accept-encoding': 'identity' } });
    const up = http.request(opts, (ur) => {
      const chunks = [];
      ur.on('data', (c) => chunks.push(c));
      ur.on('end', () => resolve(Buffer.concat(chunks)));
    });
    up.on('error', reject);
    up.end();
  });
}
function fetchTtydClientHtml() {
  return fetchTtydRaw().then((raw) => Buffer.from(raw.toString('utf8').replace(/<head[^>]*>/i, (m) => m + INJECT), 'utf8'));
}
let _bundle = null, _bundleInflight = null;
export function currentBundle() {
  if (_bundle) return Promise.resolve(_bundle);
  if (_bundleInflight) return _bundleInflight;
  _bundleInflight = fetchTtydClientHtml().then((ttyd) => {
    const toolbar = ASSETS['/__termtether/toolbar.js'].body || Buffer.alloc(0);
    const card = Buffer.from(CONN_CARD_SRC);
    const att = attestFromParts({ toolbar, ttyd, card });
    _bundle = { hash: att.hash, toolbar, ttyd, card };
    return _bundle;
  }).finally(() => { _bundleInflight = null; });
  return _bundleInflight;
}


const _CSP_INLINE_HASHES = [...INJECT.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
  .map((m) => "'sha256-" + createHash('sha256').update(m[1]).digest('base64') + "'");
const _CONNECT_SRC = boxConnectSrc(RELAY_BASE);
const _CSP_POLICY = "default-src 'self'; script-src 'self' " + _CSP_INLINE_HASHES.join(' ') + "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; frame-src 'self' blob:; connect-src " + _CONNECT_SRC + "; manifest-src 'self' blob:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'";
const _cspReport = parseCspReportUri(process.env.TT_CSP_REPORT_URI);
if (_cspReport.why) console.warn('[termtether/csp] TT_CSP_REPORT_URI ignored: ' + _cspReport.why);
if (_cspReport.uri) console.warn('[termtether/csp] ' + cspReportNotice(_cspReport.uri));
const CSP_REPORT_ONLY = withCspReport(_CSP_POLICY, _cspReport.uri);
export const SEC_HEADERS = {
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "frame-ancestors 'none'",
  'content-security-policy-report-only': CSP_REPORT_ONLY,
  'referrer-policy': 'no-referrer',
  ...reportingEndpointsHeader(_cspReport.uri),
};

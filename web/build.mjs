import { readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { connectSrc } from '../container/mobilebar/connect-src.mjs';
import { TOOLBAR_PARTS } from '../container/mobilebar/toolbar-parts.mjs';
import { servedToolbarBundle, stopToolbarMinify } from '../container/mobilebar/toolbar-minify.mjs';
import { CARD_PARTS, readCard } from '../container/mobilebar/card-parts.mjs';
import { bootFlagged, bootFlagOn } from '../container/mobilebar/boot-flags.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MB = join(HERE, '..', 'container', 'mobilebar');
const DIST = process.env.TT_DIST ? resolve(process.env.TT_DIST) : join(HERE, 'dist');
const SIGNAL_HOST = process.env.TT_SIGNAL_HOST || 'signal.termtether.io';
const ID_HOST = process.env.TT_ID_HOST || '';
const CSP_REPORT_URI = process.env.TT_CSP_REPORT_URI || '';
const CSP_ENFORCE = /^(1|true|yes|on)$/i.test(process.env.TT_CSP_ENFORCE || '');

const FAVICON_COLOR = (process.env.TT_FAVICON_COLOR || 'green').toLowerCase();
if (!['green', 'blue'].includes(FAVICON_COLOR)) throw new Error(`[web/build] TT_FAVICON_COLOR must be green or blue, got ${FAVICON_COLOR}`);

const TINY = /^(1|true|yes|on)$/i.test(process.env.TT_TINY_BOOTSTRAP || '');
const BOOT_NEXT = bootFlagOn();
const h12 = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 12);
const handleKeysSrc = readFileSync(join(MB, 'handle-keys.js'));
const connCardSrc = readCard(MB);
if (!connCardSrc) throw new Error('conn card: a part is missing (' + CARD_PARTS.join(', ') + ')');
const toolbarBundle = await servedToolbarBundle(MB);
const toolbarSrc = toolbarBundle && toolbarBundle.body;
if (!toolbarSrc) throw new Error('toolbar: a part is missing (' + TOOLBAR_PARTS.join(', ') + ')');
const bootstrapSrc = Buffer.from(bootFlagged(readFileSync(join(MB, 'bootstrap.js'), 'utf8'), BOOT_NEXT, 'bootstrap.js'), 'utf8');
const VER = h12(TINY ? bootstrapSrc : toolbarSrc);
const BOOT_SRI = 'sha256-' + createHash('sha256').update(bootstrapSrc).digest('base64');
const HK_VER = h12(handleKeysSrc), CC_VER = h12(connCardSrc), TB_VER = h12(toolbarSrc);

const binAssets = ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'notif-badge.png'];
const rewrite = (s) => s.replace(/\/__termtether\/(icon-192\.png|icon-512\.png|apple-touch-icon\.png|notif-badge\.png|manifest\.webmanifest|toolbar\.js|fonts\/)/g, '/assets/$1');
const { share_target: _hostedShare, ...hostedManifest } = JSON.parse(rewrite(readFileSync(join(MB, 'manifest.webmanifest'), 'utf8')));
const manifestOut = JSON.stringify(hostedManifest, null, 2) + '\n';
const swOut = rewrite(bootFlagged(readFileSync(join(MB, 'sw.js'), 'utf8'), BOOT_NEXT, 'sw.js'));
const MANIFEST_VER = TINY ? VER : h12(manifestOut);

const FONT_SRC = 'JetBrainsMonoNerdFont-Regular.woff2';
const fontBytes = readFileSync(join(MB, 'fonts', FONT_SRC));
const FONT_OUT = FONT_SRC.replace(/\.woff2$/, `.${h12(fontBytes)}.woff2`);

const licenceFiles = (dir) => readdirSync(dir).filter((f) => /^LICENSE/i.test(f)).sort();
const FONT_LICENCES = licenceFiles(join(MB, 'fonts'));
const TTYD_LICENCES = licenceFiles(join(HERE, 'vendor'));
const LAZY_VENDOR_LICENCES = licenceFiles(join(MB, 'vendor'));
const NOTICES = 'THIRD_PARTY_NOTICES.md';

const ttydPage = readFileSync(join(HERE, 'vendor', 'ttyd-client.html'), 'utf8');
if (!/<head[^>]*>/i.test(ttydPage)) throw new Error('vendored ttyd client has no <head>');
const ttydScripts = [...ttydPage.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
if (ttydScripts.length !== 1) throw new Error(`vendored ttyd client has ${ttydScripts.length} inline scripts, expected exactly 1 — re-check the split`);
const ttydJs = ttydScripts[0][1];
const TTYD_OUT = `ttyd-client.${h12(ttydJs)}.js`;
const ttydShell = ttydPage.slice(0, ttydScripts[0].index) + `<script src="/assets/${TTYD_OUT}"></script>` + ttydPage.slice(ttydScripts[0].index + ttydScripts[0][0].length);

const BOOTSTRAP = [
  '<script>',
  '  window.__TT_RTC = 1;',
  `  window.__TT_SIGNAL_HOST = ${JSON.stringify(SIGNAL_HOST)};`,
  "  window.__TT_HANDLE = (function () {",
  "    var reserved = { sh:1, t:1, www:1, auth:1, signal:1, id:1, app:1, get:1, registry:1, install:1, assets:1, __termtether:1, token:1, 'favicon.ico':1, 'index.html':1, 'manifest.webmanifest':1, 'sw.js':1, '.well-known':1, 'share-target':1 };",
  "    var ok = function (h) { h = String(h == null ? '' : h).toLowerCase(); return (/^[a-z0-9-]+$/.test(h) && !reserved[h]) ? h : ''; };",
  "    var seg = ok(location.pathname.split('/')[1]); if (seg) return seg;",
  "    var q = ok(new URLSearchParams(location.search).get('h')); if (q) return q;",
  "    var label = (location.hostname.split('.')[0] || '').toLowerCase();",
  "    if (label === 'sh' || label === 't' || /^sec-[0-9a-f]{32}$/.test(label)) return '';",
  "    return ok(label);",
  "  })();",
  "  try { if (!window.__TT_HANDLE) { var _lh = String(localStorage.getItem('tt_handle') || '').toLowerCase();",
  "    if (/^[a-z0-9-]+$/.test(_lh) && _lh !== 'sh' && _lh !== 't') location.replace('/' + _lh + location.search + location.hash); } } catch (e) {}",
  "  try { var _oh = window.__TT_HANDLE; window.__TT_OWNER = (_oh && localStorage.getItem('tt_owner:' + _oh)) || ''; } catch (e) { window.__TT_OWNER = ''; }",
  `  window.__TT_ID_HOST = ${JSON.stringify(ID_HOST)};`,
  "  (function () { try { var h = window.__TT_HANDLE; if (!h) return;",
  "    fetch('/assets/manifest.webmanifest').then(function (r) { return r.json(); }).then(function (m) {",
  "      m.start_url = '/' + h; m.id = '/' + h; m.name = 'termtether · ' + h; m.short_name = h;",
  "      var u = URL.createObjectURL(new Blob([JSON.stringify(m)], { type: 'application/manifest+json' }));",
  "      var l = document.querySelector('link[rel=manifest]'); if (!l) { l = document.createElement('link'); l.rel = 'manifest'; document.head.appendChild(l); }",
  "      l.href = u;",
  "    }).catch(function () {}); } catch (e) {} })();",
  '</script>',
].join('\n');

const HEAD = [
  '<meta charset="utf-8">',
  '<meta name="color-scheme" content="dark">',
  '<style>:root{color-scheme:dark}html,body{background:#0a0c0f;margin:0;height:100%}</style>',
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
  ...(TINY ? ['<link rel="preload" href="/assets/fonts/JetBrainsMonoNerdFont-Regular.woff2" as="font" type="font/woff2" crossorigin>'] : []),
  BOOTSTRAP,
  ...(TINY ? [] : [`<script src="/assets/handle-keys.js?v=${HK_VER}"></script>`, `<script src="/assets/conn-card.js?v=${CC_VER}"></script>`]),
  TINY ? '' : `<script src="/assets/toolbar.js?v=${TB_VER}"></script>`,
  `<link rel="manifest" href="/assets/manifest.webmanifest?v=${MANIFEST_VER}">`,
  '<meta name="theme-color" content="#14161c">',
  ...(TINY ? [] : ['<link rel="icon" href="/favicon.svg" type="image/svg+xml">', '<link rel="icon" href="/favicon.ico" sizes="48x48">']),
  '<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">',
  '<meta name="apple-mobile-web-app-capable" content="yes">',
  '<meta name="mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
  '<meta name="apple-mobile-web-app-title" content="termtether">',
].join('\n');

rmSync(DIST, { recursive: true, force: true });
mkdirSync(join(DIST, 'assets', 'fonts'), { recursive: true });

let indexHtml;
if (TINY) {
  indexHtml = '<!DOCTYPE html><html lang="en"><head>\n' + HEAD + '\n</head><body>'
    + '<div id="ttboot" style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;'
    + 'background:#0e0e0e;color:#e3e3e3;font:15px/1.4 system-ui,sans-serif">Connecting...</div>'
    + `<script src="/assets/bootstrap.js?v=${VER}" integrity="${BOOT_SRI}"></script>`
    + '</body></html>\n';
} else {
  indexHtml = ttydShell.replace(/<head[^>]*>/i, (m) => m + '\n' + HEAD + '\n');
}
writeFileSync(join(DIST, 'index.html'), indexHtml);

writeFileSync(join(DIST, 'token'), '{"token":""}');

writeFileSync(join(DIST, '_redirects'), [
  `/__termtether/fonts/${FONT_SRC} /assets/fonts/${FONT_OUT} 200`,
  `/assets/fonts/${FONT_SRC} /assets/fonts/${FONT_OUT} 200`,
  '/*/token /token 200',
  '',
].join('\n'));

const INLINE_HASHES = [...indexHtml.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
  .map((m) => "'sha256-" + createHash('sha256').update(m[1]).digest('base64') + "'");
if (!INLINE_HASHES.length) throw new Error('no inline scripts found in the built page — the CSP hash scan is broken');
const ID_FRAME = /^[a-z0-9.-]+$/i.test(ID_HOST) ? ' https://' + ID_HOST : '';
const CONNECT_SRC = connectSrc({ signalHost: SIGNAL_HOST, idHost: ID_HOST });
const CSP_BASE = "default-src 'self'; script-src 'self'" + (TINY ? " blob:" : "") + " " + INLINE_HASHES.join(' ') + "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; frame-src 'self' blob:; connect-src " + CONNECT_SRC + "; manifest-src 'self' blob:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'"
  + (CSP_REPORT_URI ? '; report-uri ' + CSP_REPORT_URI + '; report-to csp-endpoint' : '');
const CSP_RO = CSP_BASE.replace("frame-src 'self' blob:;", "frame-src 'self' blob:" + ID_FRAME + ';');
if (TINY && CSP_ENFORCE) {
  const bootPolicy = CSP_RO.replace(/; report-uri \S+; report-to \S+$/, '').replace("; frame-ancestors 'none'", '');
  if (/["<>]/.test(bootPolicy) || /frame-ancestors|report-/.test(bootPolicy)) throw new Error('tt-boot-csp: policy cannot be embedded as-is');
  indexHtml = indexHtml.replace('\n</head>', '\n<meta name="tt-boot-csp" content="' + bootPolicy + '">\n</head>');
  if (!indexHtml.includes('name="tt-boot-csp"')) throw new Error('tt-boot-csp: no </head> to insert before');
  writeFileSync(join(DIST, 'index.html'), indexHtml);
}
const immutableAssets = [
  ...(TINY ? ['bootstrap.js'] : ['toolbar.js', 'conn-card.js', 'handle-keys.js', TTYD_OUT]),
  `fonts/${FONT_OUT}`,
];

writeFileSync(join(DIST, '_headers'), [
  '/*',
  '  Referrer-Policy: no-referrer',
  '  X-Content-Type-Options: nosniff',
  '  X-Frame-Options: DENY',
  ...(CSP_ENFORCE
    ? ['  Content-Security-Policy: ' + CSP_RO]
    : ["  Content-Security-Policy: frame-ancestors 'none'",
       '  Content-Security-Policy-Report-Only: ' + CSP_RO]),
  ...(CSP_REPORT_URI ? ['  Reporting-Endpoints: csp-endpoint="' + CSP_REPORT_URI + '"'] : []),
  '/',           '  Cache-Control: no-store',
  '/index.html', '  Cache-Control: no-store',
  '/:handle',    '  Cache-Control: no-store',
  '/token',      '  Cache-Control: no-store',
  ...immutableAssets.flatMap((f) => [`/assets/${f}`, '  Cache-Control: public, max-age=31536000, immutable']),
  '/assets/sw.js',
  '  ! Cache-Control',
  '  Cache-Control: no-store',
  '  Service-Worker-Allowed: /',
  '/assets/manifest.webmanifest',
  '  ! Cache-Control',
  '  Cache-Control: public, max-age=3600',
  ...binAssets.flatMap((f) => [`/assets/${f}`, '  ! Cache-Control', '  Cache-Control: public, max-age=86400']),
  ...['/favicon.svg', '/favicon.ico'].flatMap((f) => [f, '  ! Cache-Control', '  Cache-Control: public, max-age=86400']),
  ...[`/assets/fonts/${FONT_SRC}`, `/__termtether/fonts/${FONT_SRC}`].flatMap((p) => [p, '  ! Cache-Control', '  Cache-Control: public, max-age=86400']),
  '',
].join('\n'));

const ICON_GREEN = '#3ddc84', ICON_BLUE = '#4da3ff';
const faviconSvg = readFileSync(join(HERE, '..', 'pwa', 'icon.svg'), 'utf8').split(ICON_GREEN).join(FAVICON_COLOR === 'blue' ? ICON_BLUE : ICON_GREEN);
const faviconPng = readFileSync(join(HERE, '..', 'pwa', FAVICON_COLOR === 'blue' ? 'favicon-48-blue.png' : 'favicon-48.png'));
const faviconIco = Buffer.concat([Buffer.from([0, 0, 1, 0, 1, 0, 48, 48, 0, 0, 1, 0, 32, 0]), (() => { const b = Buffer.alloc(8); b.writeUInt32LE(faviconPng.length, 0); b.writeUInt32LE(22, 4); return b; })(), faviconPng]);
writeFileSync(join(DIST, 'favicon.svg'), faviconSvg);
writeFileSync(join(DIST, 'favicon.ico'), faviconIco);

for (const f of binAssets) copyFileSync(join(MB, f), join(DIST, 'assets', f));
writeFileSync(join(DIST, 'assets', 'fonts', FONT_OUT), fontBytes);
for (const f of FONT_LICENCES) copyFileSync(join(MB, 'fonts', f), join(DIST, 'assets', 'fonts', f));
copyFileSync(join(HERE, '..', NOTICES), join(DIST, 'assets', NOTICES));
if (TINY) writeFileSync(join(DIST, 'assets', 'bootstrap.js'), bootstrapSrc);
else {
  writeFileSync(join(DIST, 'assets', 'toolbar.js'), toolbarSrc); writeFileSync(join(DIST, 'assets', 'conn-card.js'), connCardSrc); writeFileSync(join(DIST, 'assets', 'handle-keys.js'), handleKeysSrc);
  writeFileSync(join(DIST, 'assets', TTYD_OUT), ttydJs);
  copyFileSync(join(MB, 'ime-shim.js'), join(DIST, 'assets', 'ime-shim.js'));
  const sheets = toolbarBundle.lazy['toolbar-sheets.js'].body;
  writeFileSync(join(DIST, 'assets', 'toolbar-sheets.js'), sheets);
  const settingsUi = toolbarBundle.lazy['settings-ui.js'].body;
  writeFileSync(join(DIST, 'assets', 'settings-ui.js'), settingsUi);
  const feedbackCapture = toolbarBundle.lazy['feedback-capture.js'].body;
  writeFileSync(join(DIST, 'assets', 'feedback-capture.js'), feedbackCapture);
  for (const f of LAZY_VENDOR_LICENCES) copyFileSync(join(MB, 'vendor', f), join(DIST, 'assets', f));
  writeFileSync(join(DIST, 'assets', 'agent-usage.js'), toolbarBundle.lazy['agent-usage.js'].body);
  writeFileSync(join(DIST, 'assets', 'load-strip.js'), toolbarBundle.lazy['load-strip.js'].body);
  const linkMode = toolbarBundle.lazy['link-mode.js'].body;
  writeFileSync(join(DIST, 'assets', 'link-mode.js'), linkMode);
  for (const f of TTYD_LICENCES) copyFileSync(join(HERE, 'vendor', f), join(DIST, 'assets', f));
}
writeFileSync(join(DIST, 'assets', 'manifest.webmanifest'), manifestOut);
writeFileSync(join(DIST, 'assets', 'sw.js'), swOut);


const files = ['index.html', 'token', 'favicon.svg', 'favicon.ico',
  ...(TINY ? ['assets/bootstrap.js'] : ['assets/toolbar.js', 'assets/toolbar-sheets.js', 'assets/settings-ui.js', 'assets/feedback-capture.js', 'assets/agent-usage.js', 'assets/link-mode.js', 'assets/load-strip.js', 'assets/conn-card.js', 'assets/handle-keys.js', 'assets/' + TTYD_OUT]), 'assets/manifest.webmanifest', 'assets/sw.js', ...binAssets.map((f) => 'assets/' + f), 'assets/fonts/' + FONT_OUT,
  ...FONT_LICENCES.map((f) => 'assets/fonts/' + f), 'assets/' + NOTICES, ...(TINY ? [] : [...TTYD_LICENCES, ...LAZY_VENDOR_LICENCES].map((f) => 'assets/' + f))];
const lines = files.map((rel) => createHash('sha256').update(readFileSync(join(DIST, rel))).digest('hex') + '  ' + rel);
writeFileSync(join(DIST, 'hashes.txt'), lines.join('\n') + '\n');

if (TINY) {
  const tierBase = SIGNAL_HOST.replace(/^signal\./i, '');
  const doc = JSON.parse(readFileSync(join(MB, 'bootstrap-pin.json'), 'utf8'));
  const tier = doc.tiers && doc.tiers[tierBase.toLowerCase()];
  if (!tier) throw new Error(`[web/build] no bootstrap pin for tier ${tierBase} — run web/gen-pin.mjs --base ${tierBase}`);
  writeFileSync(join(DIST, 'bootstrap-pin.json'), JSON.stringify(tier, null, 2) + '\n');
}

console.log(`[web/build] wrote dist/ (${TINY ? 'tiny-bootstrap' : 'toolbar'} v=${VER}, signal=${SIGNAL_HOST}${BOOT_NEXT ? ', TT_BOOT_NEXT' : ''})`);
console.log(lines.join('\n'));
await stopToolbarMinify();

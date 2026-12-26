# Vendored third-party assets

## `ttyd-client.html`

The stock, self-contained client page from **ttyd 1.7.7** (the terminal UI + xterm, all inlined; no external
bundles). We serve it as-is and inject our `<head>` at build time (see `../build.mjs`); `toolbar.js` hooks its
WebSocket onto the WebRTC data channel, so the terminal runs unchanged over WebRTC instead of a same-origin WS.
The build moves the page's single inline `<script>` into `/assets/ttyd-client.<sha256[:12]>.js` — the text is
not modified, only relocated, so it can be cached immutably instead of riding inside the `no-store` entry page.

- **SHA-256:** `dea8c4fd372afc6984abe3857438421cc2ef3eb37a5ac5306a9080b5403a2140`
- **Provenance:** this is ttyd's built-in index (upstream https://github.com/tsl0922/ttyd, v1.7.7). It's
  audited *by provenance* — verify it matches the ttyd release you trust — rather than by reading the
  minified bundle. Our own code (`../../container/mobilebar/toolbar.js`, `identity.mjs`) is directly readable.
- **Verified:** byte-identical to the page ttyd 1.7.7 compiles in. It was extracted (the one gzip stream
  holding an HTML document, gunzipped) from the `ttyd.x86_64` asset of the official 1.7.7 GitHub release,
  after that asset checked out against the release's own `SHA256SUMS`
  (`8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55`), and it is also byte-identical to
  `index_html[]` in `src/html.h` at the `1.7.7` tag, gunzipped. termtether's own ttyd build
  (`container/ttyd-pin.sh`; its patch does not touch `html.h`) embeds the same page, byte for byte.
- **Updating:** re-vendor from the exact ttyd version the box runs, update the hash above, and refresh the
  licence files below from that version's `html/yarn.lock`.

## Licences

The page is ttyd's client with xterm.js and its other runtime dependencies inlined. MIT and Apache-2.0 both
require their notices to travel with the code, so the notices sit beside the page here, and `../build.mjs`
copies them next to the split-out bundle in `dist/assets/`.

- [`LICENSE-ttyd.txt`](LICENSE-ttyd.txt): ttyd 1.7.7, MIT.
- [`LICENSE-xterm.txt`](LICENSE-xterm.txt): @xterm/xterm 5.4.0 and @xterm/addon-canvas 0.6.0, -fit 0.9.0,
  -image 0.7.0, -unicode11 0.7.0, -web-links 0.10.0 and -webgl 0.17.0. All MIT.
- [`LICENSE-ttyd-deps.txt`](LICENSE-ttyd-deps.txt): preact 10.19.6, decko 1.2.0, file-saver 2.0.5,
  trzsz 1.1.5, whatwg-fetch 3.6.20, sixel 0.16.0, inwasm and xterm-wasm-parts 0.1.0 (MIT); crc-32 1.2.0
  and zmodem.js 0.1.10, which ttyd patches (Apache-2.0).

Versions are the ones ttyd's `html/yarn.lock` pins at the `1.7.7` tag. Each text is copied verbatim from the
package published on npm. The repo-wide list is [`../../THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md).

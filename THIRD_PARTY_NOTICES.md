# Third-party notices

TermTether's own code is licensed under the Apache License 2.0 ([`LICENSE`](LICENSE)). This repository also
redistributes third-party material under other licences. This file lists all of it. Each licence text is
kept beside the asset it covers, so it travels with that asset.


## Redistributed in this repository

| Asset | Upstream | Version | Licence | Licence text |
|---|---|---|---|---|
| `container/mobilebar/fonts/JetBrainsMonoNerdFont-Regular.woff2` | [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono), patched by [Nerd Fonts](https://github.com/ryanoasis/nerd-fonts) | JetBrains Mono 2.304, Nerd Fonts v3.4.0 | OFL-1.1. The added glyphs carry their own licences (MIT, CC-BY-4.0, Apache-2.0, OFL-1.1, Unlicense) | `container/mobilebar/fonts/LICENSE-OFL.txt`, `container/mobilebar/fonts/LICENSE-NerdFonts.txt` |
| `container/mobilebar/vendor/html-to-image.js` (in the lazy `feedback-capture.js` asset) | [html-to-image](https://github.com/bubkoo/html-to-image) | 1.11.13 | MIT | `container/mobilebar/vendor/LICENSE-html-to-image.txt` |
| `web/vendor/ttyd-client.html` | [ttyd](https://github.com/tsl0922/ttyd) built-in web client | 1.7.7 | MIT | `web/vendor/LICENSE-ttyd.txt` |
| ↳ inlined in `web/vendor/ttyd-client.html` | [xterm.js](https://github.com/xtermjs/xterm.js): `@xterm/xterm`, `@xterm/addon-canvas`, `-fit`, `-image`, `-unicode11`, `-web-links`, `-webgl` | 5.4.0; 0.6.0, 0.9.0, 0.7.0, 0.7.0, 0.10.0, 0.17.0 | MIT | `web/vendor/LICENSE-xterm.txt` |
| ↳ inlined in `web/vendor/ttyd-client.html` | [preact](https://github.com/preactjs/preact), [decko](https://github.com/developit/decko), [file-saver](https://github.com/eligrey/FileSaver.js), [trzsz](https://github.com/trzsz/trzsz.js), [whatwg-fetch](https://github.com/github/fetch) | 10.19.6, 1.2.0, 2.0.5, 1.1.5, 3.6.20 | MIT | `web/vendor/LICENSE-ttyd-deps.txt` |
| ↳ inlined in `web/vendor/ttyd-client.html` (through `@xterm/addon-image`) | [sixel](https://github.com/jerch/node-sixel), [inwasm](https://github.com/jerch/inwasm), [xterm-wasm-parts](https://github.com/jerch/xterm-wasm-parts) | 0.16.0; inwasm's version is not recorded upstream; 0.1.0 | MIT | `web/vendor/LICENSE-ttyd-deps.txt` |
| ↳ inlined in `web/vendor/ttyd-client.html` | [zmodem.js](https://github.com/FGasper/zmodemjs) (patched by ttyd), [crc-32](https://github.com/SheetJS/js-crc32) | 0.1.10, 1.2.0 | Apache-2.0 | `web/vendor/LICENSE-ttyd-deps.txt` |

Versions inside the ttyd client are the ones pinned by ttyd's `html/yarn.lock` at the `1.7.7` tag. The
vendored page is byte-identical to the client ttyd 1.7.7 compiles in. See
[`web/vendor/README.md`](web/vendor/README.md) and
[`container/mobilebar/fonts/README.md`](container/mobilebar/fonts/README.md) for provenance and hashes.

### Copyright notices

- **JetBrains Mono:** Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono).
- **Nerd Fonts:** Copyright (c) 2014 Ryan L McIntyre. Glyph-set notices are in `LICENSE-NerdFonts.txt`.
- **ttyd:** Copyright (c) 2016-2022 Shuanglei Tao.
- **xterm.js:** Copyright (c) 2017-2019, The xterm.js authors; Copyright (c) 2014-2016, SourceLair Private
  Company; Copyright (c) 2012-2013, Christopher Jeffrey. The addons are Copyright The xterm.js authors.
- **preact:** Copyright (c) 2015-present Jason Miller. **decko:** Copyright (c) 2017 Jason Miller.
- **file-saver:** Copyright © 2016 Eli Grey. **trzsz:** Copyright (c) 2023 Lonny Wong.
- **whatwg-fetch:** Copyright (c) 2014-2023 GitHub, Inc.
- **sixel:** Copyright (c) 2019, Joerg Breitbart. **inwasm:** Copyright (c) 2022, 2026 Joerg Breitbart.
- **crc-32:** Copyright (C) 2014-present SheetJS.
- **html-to-image:** Copyright (c) 2017-2025 W.Y.
- **zmodem.js:** by Gasper Software Consulting (the package author). Its published LICENSE is the
  unfilled Apache-2.0 template, so it names no copyright line.

None of the Apache-2.0 components above ships a `NOTICE` file, so Apache-2.0 §4(d) adds nothing to
reproduce.

## Icon shapes in `container/mobilebar/shell-icons.js`

The 37 line icons in `container/mobilebar/shell-icons.js` were drawn from the approved mockup.
Nobody recorded where the mockup's icons came from. On 2026-10-02 each shape was compared with the SVG
sources of four MIT/ISC icon sets, at these upstream commits:

- [Feather](https://github.com/feathericons/feather) `3dc050d` (MIT)
- [Lucide](https://github.com/lucide-icons/lucide) `3efde52` (ISC; Lucide's Feather-derived icons are also MIT)
- [Tabler Icons](https://github.com/tabler/tabler-icons) `74929e5` (MIT)
- [Heroicons](https://github.com/tailwindlabs/heroicons) `616b7a4`, 24px outline (MIT)

Every shape was ranked against every icon in the four sets by rendered overlap, and the closest candidates
were then compared path by path. **I** (identical) means the same geometry: the same points, possibly drawn
in another order or direction. **N** (near-identical) means the same construction with different
coordinates. **—** means no counterpart in that set.

| Icon | Feather | Lucide | Tabler | Heroicons |
|---|---|---|---|---|
| `sessions` | — | N `square-terminal` | N `terminal-2` | N `command-line` |
| `files`, `folder` | N `folder` | N `folder` | N `folder` | N `folder` |
| `snippets` | N `star` | N `star` | N `star` | N `star` |
| `ports` | — | N `plug-2` | — | — |
| `settings` | N `settings` | N `settings` | N `settings` | N `cog-8-tooth` |
| `hide` | — | N `panel-left-close` | N `layout-sidebar-left-collapse` | — |
| `show` | — | N `panel-left-open` | N `layout-sidebar-left-expand` | — |
| `chev` | I `chevron-right` | I `chevron-right` | I `chevron-right` | N `chevron-right` |
| `down` | N `chevron-down` | N `chevron-down` | N `chevron-down` | N `chevron-down` |
| `bell` | N `bell` (same body, different clapper) | N `bell` | — | — |
| `check` | N `check` | N `check` | N `check` | N `check` |
| `plus` | I `plus` | I `plus` | I `plus` | N `plus` |
| `sort` | — | N `arrow-down-wide-narrow` | N `sort-descending` | N `bars-arrow-down` |
| `collapse` | — | I `equal` | N `equal` | N `bars-2` |
| `search` | N `search` | N `search` | N `search` | N `magnifying-glass` |
| `pencil` | N `edit-2` | N `pencil` | N `pencil` | N `pencil` |
| `x` | I `x` | I `x` | I `x` | I `x-mark` |
| `upload` | — | N `arrow-up-from-line` | N `arrow-bar-up` | — |
| `download` | — | N `arrow-down-to-line` | N `arrow-bar-to-down` | — |
| `info` | N `info` | N `info` | N `info-circle` | N `information-circle` |
| `refresh` | N `rotate-cw` | N `rotate-cw` | N `rotate` | — |
| `file` | N `file` | N `file` | N `file` | — |
| `up` | N `arrow-up` | N `arrow-up` | I `arrow-up` | N `arrow-up` |
| `send` | N `navigation` | N `navigation` | — | — |
| `splitv`, `pane` | N `columns` | N `columns-2` | N `layout-columns` | — |
| `splith` | — | N `rows-2` | N `layout-rows` | — |
| `max` | N `maximize` | N `maximize` | N `maximize` | — |
| `more` | I `more-horizontal` | I `ellipsis` | I `dots` | N `ellipsis-horizontal` |
| `hourglass` | — | N `hourglass` | — | — |
| `type` | — | N `keyboard` | N `keyboard` (same frame and top row of keys) | — |
| `warn` | N `alert-triangle` | N `triangle-alert` | N `alert-triangle` | N `exclamation-triangle` |
| `box` | N `server` | N `server` | N `server` | — |
| `lock` | N `lock` | N `lock` | N `lock` | N `lock-closed` |
| `unlock` | N `unlock` | N `lock-open` | N `lock-open` | N `lock-open` |
| `newwin` | N `external-link` | N `external-link` | N `external-link` | N `arrow-top-right-on-square` |
| `newtab` | — | N `app-window` | N `browser-plus` | N `window` |
| `keys` | — | N `square-chevron-up` | N `square-chevron-up` | — |
| `keyboard` | — | N `keyboard` | N `keyboard` | — |
| `mic` | N `mic` | N `mic` | N `microphone` | N `microphone` |
| `wave` | — | N `audio-lines` | N `wave-sine` | — |
| `fingerprint` | — | — | — | — |
| `tools` | — | — | — | — |

`tools` was added on 2026-11-18 for the phone's Tools tab: a toolbox, a rounded case under a squared handle,
with a lid line broken by a square clasp. It was drawn here and has not been compared path by path with the four
sets; the row above is to be filled in by that comparison before release, as the other rows were.

`fingerprint` was added on 2026-11-15 and compared path by path with Lucide
`fingerprint-pattern`, Tabler `fingerprint` and Heroicons `finger-print` at the commits above. Same subject,
different construction: three nested, symmetric arches on straight legs, the outer one broken on the right,
where those three draw offset, curving ridge fragments. Feather has no fingerprint icon. No row is near-identical.

`hourglass` was added on 2026-11-25 for the Workspaces tree's "working" mark, which had reused `more` and so
looked like the row's ⋯ More button. Two caps and two straight bulbs meeting at the centre. Lucide `hourglass` is
the same construction (caps, short sides, diagonals to the centre) with different coordinates and rounded joins, so
it is credited as near-identical. Tabler `hourglass` draws rounded bulbs, a different construction; Feather and
Heroicons have no hourglass. Re-checked path by path in review (dev#1506): Lucide `icons/hourglass.svg` at `3efde52`
draws caps `M5 2h14` / `M5 22h14`, sides at x=7/17 with rounded `a2 2` joins and diagonals to 12,12, where this draws
caps `M6 3h12` / `M6 21h12`, sides at x=8/16 and straight diagonals to 12,12: the same construction, so N stands.
Tabler `hourglass` (checked at its HEAD) draws `a6 6` arc bulbs, so its "—" stands; Feather and Heroicons have only `clock`.

`check` was added on 2026-11-24 for the Workspaces tree's "finished, not opened yet" mark: one polyline, a short
stroke down-right and a long one up-right. Compared with each set's `check` at the commits above, it is the same
construction with different coordinates, so it is near-identical to all four and credited like the rows above.

`lock` and `unlock` were added on 2026-10-13: a rounded body and a shackle, closed or open, the same
construction as the credited sets' padlocks with different coordinates.

`settings` was redrawn as a gear on 2026-10-09; it had been a sun, N `sun` / `brightness-up` in all four sets. The
gear is computed (8 tapered teeth, root r=7, tips r=9.6, around an r=3 hub). It was compared path by path with Feather
`settings`, Lucide `settings`, Tabler `settings` and Heroicons `cog-8-tooth` at the commits above: same construction, different
coordinates.

`newwin` was added on 2026-10-13 and compared path by path with Feather, Lucide and Tabler
`external-link` and Heroicons `arrow-top-right-on-square` at the commits above: same construction (an open
frame and an arrow out of its top-right corner), different coordinates.

`keys` was added on 2026-10-19 and compared path by path with Lucide `square-chevron-up` and Tabler
`square-chevron-up` at the commits above: the same construction (a rounded frame around an up-chevron), here a
landscape keycap with different coordinates. Feather has only the bare `chevron-up`, and Heroicons has no framed
chevron. The count above went from 34 to 36: `newtab` had not been counted.

`newtab` was added on 2026-10-16 and compared path by path with Lucide `app-window`, Tabler `browser-plus` and
`tabs`, and Heroicons `window` at the commits above: the same family (a window frame under a top strip) with a
different construction (one open tab on the left, a plus inside the page) and different coordinates. Feather has no
window or tab icon.

The identical matches are minimal geometric forms: a chevron, a plus, an X, two bars, three dots and an
arrow. They would come out the same however they were drawn. No icon matches one set throughout, so the
table does not show that any set was the source. Each set with an identical or near-identical match is
still credited, to be safe. Their licence texts are reproduced word for word under
[Icon library licences](#icon-library-licences) below.

## Where the notices ship

- **Agent tarball (`source.tgz`, built by `scripts/build-agent-source.sh`).** The tarball carries this file
  and `LICENSE` at its root. The font travels with its two licence files and `README.md` in
  `container/mobilebar/fonts/`. Installers copy that directory to the box whole, so the notices stay
  beside the font there too. The ttyd client is not in the tarball, because each box runs its own ttyd.
- **Web build (`web/build.mjs` → `dist/`).** This file is written to `assets/THIRD_PARTY_NOTICES.md`. The
  font licences go to `assets/fonts/`, beside the font. Whenever the build emits the ttyd bundle, the three
  `web/vendor/LICENSE-*.txt` files go to `assets/`, beside that bundle.
- **`shell-icons.js`.** It is concatenated into `toolbar.js`, which the box serves and the web build emits.
  Its header comment points to this file, which carries the icon-library licences and ships in both of
  the places above.

## Installed on the box, not redistributed here

The box fetches these from their upstream source at install time. This repository does not contain or ship
them. They are listed so the full set of third-party code a box runs is in one place.

| Component | Version | Licence | How it arrives |
|---|---|---|---|
| [web-push](https://github.com/web-push-libs/web-push) | 3.6.7 | MPL-2.0 | `npm install` from `container/mobilebar/package-lock.json` |
| [ws](https://github.com/websockets/ws) (optional) | 8.21.1 | MIT | same |
| [node-datachannel](https://github.com/murat-dogan/node-datachannel) (optional; prebuilt binary bundles libdatachannel) | 0.32.3 | MPL-2.0 | same |
| Their transitive npm dependencies | per lockfile | MIT, ISC, BSD-3-Clause, Apache-2.0, BSD-2-Clause/MIT/Apache-2.0 (`rc`), MIT/WTFPL (`expand-template`) | same |
| [ttyd](https://github.com/tsl0922/ttyd) static binary, when the distro's is too old | 1.7.7 | MIT | GitHub release, SHA-256 pinned in `container/setup.sh` |
| [tmux-resurrect](https://github.com/tmux-plugins/tmux-resurrect), [tmux-continuum](https://github.com/tmux-plugins/tmux-continuum) | commits pinned in `container/product.sh` | MIT | `git clone` |
| tmux, Node.js, and other OS packages | distro | their own | the OS package manager |

[esbuild-wasm](https://github.com/evanw/esbuild) 0.28.2 (MIT) is a build tool, not a box dependency. The release build
minifies the toolbar with it and ships only the output; it is not installed on the box,
and none of its own code is in the tarball or the web build.

## The BIP39 word list in `container/mobilebar/fp-words.js`

`fp-words.js` carries the 2048-word English list from [BIP 39](https://github.com/bitcoin/bips/blob/master/bip-0039.mediawiki)
(`bip-0039/english.txt`, SHA-256 `2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda`), front-coded
but otherwise unchanged.
It ships inside
the connection card (box-served, and `assets/conn-card.js` in the web build), so this file covers it in both of
the places listed under [Where the notices ship](#where-the-notices-ship).

BIP 39 declares `License: MIT` and names no copyright holder. Its authors are Marek Palatinus, Pavol Rusnak,
Aaron Voisine and Sean Bowe. The MIT licence terms:

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation
> the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
> to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of
> the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
> THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
> CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
> IN THE SOFTWARE.

## Original to this project

These look like they might be third-party, but they are TermTether's own work under `LICENSE`:

- The fingerprint QR encoder in `container/mobilebar/fp-qr.js` (moved out of `conn-card.js`): written here on purpose, with no dependency.
- The app icons and the notification badge: `pwa/icon.svg`, `pwa/*.png`, `container/mobilebar/*.png`.
  `icon.svg` names system monospace fonts but embeds none.

## Icon library licences

These are the licences of the icon sets credited above for `container/mobilebar/shell-icons.js`, copied word
for word from each repository's `LICENSE` at the commit named there.

### Feather (MIT)

```text
The MIT License (MIT)

Copyright (c) 2013-2023 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Lucide (ISC, with MIT for its Feather-derived icons)

```text
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The following Lucide icons are derived from the Feather project:

airplay, alert-circle, alert-octagon, alert-triangle, aperture, arrow-down-circle, arrow-down-left, arrow-down-right, arrow-down, arrow-left-circle, arrow-left, arrow-right-circle, arrow-right, arrow-up-circle, arrow-up-left, arrow-up-right, arrow-up, at-sign, calendar, cast, check, chevron-down, chevron-left, chevron-right, chevron-up, chevrons-down, chevrons-left, chevrons-right, chevrons-up, circle, clipboard, clock, code, columns, command, compass, corner-down-left, corner-down-right, corner-left-down, corner-left-up, corner-right-down, corner-right-up, corner-up-left, corner-up-right, crosshair, database, divide-circle, divide-square, dollar-sign, download, external-link, feather, frown, hash, headphones, help-circle, info, italic, key, layout, life-buoy, link-2, link, loader, lock, log-in, log-out, maximize, meh, minimize, minimize-2, minus-circle, minus-square, minus, monitor, moon, more-horizontal, more-vertical, move, music, navigation-2, navigation, octagon, pause-circle, percent, plus-circle, plus-square, plus, power, radio, rss, search, server, share, shopping-bag, sidebar, smartphone, smile, square, table-2, tablet, target, terminal, trash-2, trash, triangle, tv, type, upload, x-circle, x-octagon, x-square, x, zoom-in, zoom-out

The MIT License (MIT) (for the icons listed above)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Tabler Icons (MIT)

```text
MIT License

Copyright (c) 2020-2026 Paweł Kuna

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Heroicons (MIT)

```text
MIT License

Copyright (c) Tailwind Labs, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

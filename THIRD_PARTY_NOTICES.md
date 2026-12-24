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

`container/mobilebar/shell-icons.js` has 61 icon names for 59 line-icon shapes: `files` and `folder` share one, and
so do `splitv` and `pane`. The first 31 names were drawn from the approved mockup.
Nobody recorded where the mockup's icons came from. On 2026-10-02 each of those shapes was compared with the SVG
sources of four MIT/ISC icon sets, at these upstream commits:

- [Feather](https://github.com/feathericons/feather) `3dc050d` (MIT)
- [Lucide](https://github.com/lucide-icons/lucide) `3efde52` (ISC; Lucide's Feather-derived icons are also MIT)
- [Tabler Icons](https://github.com/tabler/tabler-icons) `74929e5` (MIT)
- [Heroicons](https://github.com/tailwindlabs/heroicons) `616b7a4`, 24px outline (MIT)

Every shape was ranked against every icon in the four sets by rendered overlap, and the closest candidates
were then compared path by path. **I** (identical) means the same geometry: the same points, possibly drawn
in another order or direction. **N** (near-identical) means the same construction with different
coordinates, or with a part added, left out or changed. **—** means no counterpart in that set.

Since then 30 names were added and `settings` was redrawn. Each has a row here and a note below the table. On
2026-12-07 the 45 there were then were ranked again by rendered overlap against every icon in the four sets at the same commits.
That found no identical match beyond those marked **I**.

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
| `ask` | N `help-circle` | N `circle-question-mark` | N `question-mark` | N `question-mark-circle` |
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
| `wave` | — | N `waves-horizontal` | N `ripple` | — |
| `fingerprint` | — | — | — | — |
| `tools` | — | N `briefcase-business` (same case and handle) | N `briefcase-2` (same case and handle) | — |
| `chat` | N `message-square` | N `message-square` | N `message` | N `chat-bubble-left` |
| `terminal` | N `terminal` | N `terminal` | N `prompt`, `terminal` | — |
| `copy` | N `copy` | N `copy` | N `copy` | N `square-2-stack` |
| `paste` | N `clipboard` | N `clipboard` | N `clipboard` | N `clipboard` |
| `cut` | N `scissors` | N `scissors` | N `cut` | — |
| `link` | N `link` | N `link` | N `link` | N `link` |
| `swap` | — | N `arrow-right-left` | N `arrows-exchange` | N `arrows-right-left` |
| `rotf` | N `rotate-cw` | N `rotate-cw` | N `rotate-clockwise` | — |
| `rotb` | N `rotate-ccw` | N `rotate-ccw` | N `rotate` | — |
| `layout` | N `layout` | N `panels-top-left` | N `layout-board` | — |
| `into` | N `log-in` | N `log-in` | N `login-2` | N `arrow-right-end-on-rectangle` |
| `pull` | N `log-in` | N `log-in` | N `login` | N `arrow-left-end-on-rectangle` |
| `trash` | N `trash-2` | N `trash-2` | N `trash` | N `trash` |
| `pin` | — | N `pin` | N `pinned` | — |
| `eye` | N `eye` | N `eye` | N `eye` | N `eye` |
| `nextpane` | — | N `square-arrow-right` | N `square-arrow-right` | — |

`tools` was added on 2026-11-18 for the phone's Tools tab: a toolbox, a rounded case under a squared handle,
with a lid line broken by a square clasp. It was compared path by path with the four sets on 2026-12-07. None is
identical. Tabler `briefcase-2` is the same case and handle with different coordinates and nothing on the case.
Lucide `briefcase-business` is the same case and handle with a curved line and a dot. Both are credited as
near-identical. No icon in the four sets also has this lid line and clasp. Lucide `toolbox` has a handle and a lid
line, but its case has sloped shoulders and its line is unbroken, crossed by two latches. Feather `briefcase` runs
the handle's sides down to the bottom of the case, and Heroicons `briefcase` is a curved case with a flap.

`show`, `keyboard`, `mic` and `wave` had rows but no note. They were compared path by path on 2026-12-07. None is
identical:

- `show` is `hide` with its arrow turned round. Lucide `panel-left-open` and Tabler `layout-sidebar-left-expand` are
  the same construction. Tabler's divider and arrow have the same coordinates as here; its frame is narrower.
- `keyboard` has the same frame and top row of keys as Lucide `keyboard`, with a different second row and a shorter
  space bar. Tabler `keyboard` is a lower frame with two rows. Feather and Heroicons have no keyboard.
- `mic` is a capsule, an arc and a stem, as in all four sets, with different coordinates. Feather, Tabler and
  Heroicons also draw a foot under the stem.
- `wave` is three stacked wavy lines, the same construction as Lucide `waves-horizontal` and Tabler `ripple`, with
  different curves. Its row used to name Lucide `audio-lines` (upright bars) and Tabler `wave-sine` (one wave), which
  are built differently. Feather and Heroicons have no such icon.

`terminal` was added on 2026-12-15 for the Chat/Terminal switch: a bare prompt, a chevron pointing right and a short
line at its foot. It was compared path by path with each set's terminal icons at the commits above (it was not in the
2026-12-07 ranking). Feather and Lucide `terminal` and Tabler `prompt` and `terminal` are the same construction with
different coordinates, so they are credited as near-identical. Heroicons has only `command-line`, which draws a frame.

`copy`, `paste`, `cut`, `link`, `swap`, `rotf`, `rotb`, `layout`, `into`, `pull`, `trash`, `pin`, `eye` and `nextpane`
were added on 2026-12-17 for the menu rows. They were compared path by path with the likeliest icons by
name in Feather 4.29.2, Lucide 1.94.0, Tabler 3.59.0 and Heroicons 2.2.0 (the npm releases), not ranked by rendered
overlap. None has the same coordinates as its counterpart. Each is a common construction for its subject, so every
counterpart built the same way is credited as near-identical:

- `cut` is upright scissors, as Tabler `cut`; Feather's and Lucide's lie on their side. Heroicons' blades are outlined.
- `swap` has half arrowheads, as Tabler `arrows-exchange`; Lucide's and Heroicons' have whole ones.
- `link` has no bar between its loops, as Feather and Heroicons; Lucide and Tabler draw one.
- `layout` is a frame split in two with one half split again; Feather, Lucide and Tabler split it in other places.
- `pull` is `into` mirrored. Tabler `login` and Heroicons `arrow-left-end-on-rectangle` point the same way; Feather's and
  Lucide's `log-in` point the other way.
- `nextpane` is an arrow in a frame, here wider than high. Feather and Heroicons frame theirs in a circle.

`chat` was added on 2026-12-05 for the Chat entry: a square speech bubble, a rectangle whose bottom edge drops
into a straight tail on the left. On 2026-12-06 it was ranked by rendered overlap against every icon in the four
sets at the commits above, and the speech bubbles were compared path by path. None is identical. Feather and Lucide
`message-square`, Tabler `message` and Heroicons `chat-bubble-left` are the same construction (one outline whose
bottom edge runs into a tail at the lower left) with different coordinates, so all four are credited as
near-identical. Theirs have rounded corners, and Heroicons' sides bow; here every corner is square. The tail here
starts one unit in from the left edge, where Feather's and Lucide's continue the edge itself and Tabler's and
Heroicons' start further in. Tabler's also has two lines of text inside.

`fingerprint` was added on 2026-11-15 and compared path by path with Lucide
`fingerprint-pattern`, Tabler `fingerprint` and Heroicons `finger-print` at the commits above. Same subject,
different construction: three nested, symmetric arches on straight legs, the outer one broken on the right,
where those three draw offset, curving ridge fragments. Feather has no fingerprint icon. No row is near-identical.

`hourglass` was added on 2026-11-25 for the Workspaces tree's "working" mark, which had reused `more` and so
looked like the row's ⋯ More button. Two caps and two straight bulbs meeting at the centre. Lucide `hourglass` is
the same construction (caps, short sides, diagonals to the centre) with different coordinates and rounded joins, so
it is credited as near-identical. Tabler `hourglass` draws rounded bulbs, a different construction; Feather and
Heroicons have no hourglass. Re-checked path by path in review: Lucide `icons/hourglass.svg` at `3efde52`
draws caps `M5 2h14` / `M5 22h14`, sides at x=7/17 with rounded `a2 2` joins and diagonals to 12,12, where this draws
caps `M6 3h12` / `M6 21h12`, sides at x=8/16 and straight diagonals to 12,12: the same construction, so N stands.
Tabler `hourglass` (checked at its HEAD) draws `a6 6` arc bulbs, so its "—" stands; Feather and Heroicons have only `clock`.

`ask` was added on 2026-12-18 for the Workspaces tree's "state unknown" mark: a bare question mark, a hook, a
curve in to the centre line, a short straight stem and a dot. It was compared path by path with each set's question
marks at the commits above (it was not in the 2026-12-07 ranking). None has the same coordinates. Tabler
`question-mark` is also bare, with its dot at the same point, but its curve runs down to the dot's line with no
straight stem. Heroicons `question-mark-circle` draws the same hook, inward curve and short stem inside a circle.
Feather `help-circle` and Lucide `circle-question-mark` draw a hook that ends at the centre line, with no stem, inside a
circle. All four are the same construction with a part added or left out, so they are credited as near-identical.
Tabler `help-small` is a smaller hook with no stem and is not counted separately.

`check` was added on 2026-11-24 for the Workspaces tree's "finished, not opened yet" mark: one polyline, a short
stroke down-right and a long one up-right. Compared with each set's `check` at the commits above, it is the same
construction with different coordinates, so it is near-identical to all four and credited like the rows above.

`lock` and `unlock` were added on 2026-10-13: a rounded body and a shackle, closed or open, the same
construction as the credited sets' padlocks. Against Feather, Lucide and Heroicons the coordinates differ. Tabler's
`lock` has the same body and shackle, coordinates included, plus a keyhole that is not drawn here. Tabler's
`lock-open` has the same body, with a keyhole and a different shackle.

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
chevron.

`newtab` was added on 2026-10-16 and compared path by path with Lucide `app-window`, Tabler `browser-plus` and
`tabs`, and Heroicons `window` at the commits above: the same family (a window frame under a top strip) with a
different construction (one open tab on the left, a plus inside the page) and different coordinates. Feather has no
window or tab icon.

The identical matches are minimal geometric forms: a chevron, a plus, an X, two bars, three dots and an
arrow. They would come out the same however they were drawn. No icon matches one set throughout, so the
table does not show that any set was the source. Each set with an identical or near-identical match is
still credited, to be safe. Their licence texts are reproduced word for word under
[Icon library licences](#icon-library-licences) below.

## The GitHub mark in `container/mobilebar/tb-settings-sheets.js`

The People with access page marks a GitHub person with `mark-github-16` from
[Octicons](https://github.com/primer/octicons) v19.15.1 `09f2a13` (MIT), the path unchanged. The mark is GitHub's
trademark; it says only that the name is a GitHub username. The envelope beside it was drawn here.
Octicons' licence text is under [Icon library licences](#icon-library-licences) below.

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
- **`tb-settings-sheets.js`** (the Octicons mark). It ships inside the lazy `settings-ui.js` asset, which the box
  serves and the web build emits. Its comment points to this file, which ships in both of the places above.

## Shipped in the agent tarball, not stored in this repository

The proxy's npm dependencies are vendored into the agent tarball at release time, so boxes no longer run
npm. A release also carries static Linux builds of ttyd, which a box installs with no download of its own:
upstream's source with termtether's patch (`scripts/ttyd/`), built by `scripts/build-ttyd.mjs`, which refuses to
build them, or put them in a tarball, unless `container/ttyd-LICENSES.txt` covers every component they link. `scripts/vendor-node-modules.sh` builds `container/mobilebar/node_modules` from
`container/mobilebar/package-lock.json`, unmodified, from the npm registry, and every package keeps its own
`package.json` and the licence files it publishes in its directory under `node_modules/`. This repository
itself does not contain them.

| Component | Version | Licence | Where its licence text travels |
|---|---|---|---|
| [web-push](https://github.com/web-push-libs/web-push) | 3.6.7 | MPL-2.0 | its `LICENSE`, in `node_modules/web-push` |
| [ws](https://github.com/websockets/ws) (optional) | 8.23.1 | MIT | its `LICENSE`, in `node_modules/ws` |
| [node-datachannel](https://github.com/murat-dogan/node-datachannel) (optional; JavaScript only, see below for the native binary) | 0.33.7 | MPL-2.0 | its `LICENSE`, in `node_modules/node-datachannel` |
| Their transitive npm dependencies | per lockfile | MIT, ISC, BSD-3-Clause, Apache-2.0 | each package's own directory |
| [http_ece](https://github.com/martinthomson/encrypted-content-encoding) (through web-push) | 1.2.0 | MIT | the package ships none; the notice is below |
| [ttyd](https://github.com/tsl0922/ttyd) static binary, Linux x64 and arm64, built from upstream's source with termtether's flow-control patch, `scripts/ttyd/ttyd-1.7.7-pause.patch` (`container/ttyd/`) | 1.7.7 | MIT; it statically links libwebsockets, libuv, json-c and musl (MIT), zlib (zlib licence) and Mbed TLS (Apache-2.0) | `container/ttyd-LICENSES.txt`, every licence verbatim; SHA-256 pinned in `container/ttyd-pin.sh` |
| [musl](https://musl.libc.org) libc, as bundled in [zig](https://ziglang.org) 0.17.1, statically linked into the Linux `box-mcp-peercred` binaries (x86_64, arm64) | zig 0.17.1 | MIT | `LICENSES.txt` beside the binaries in `container/peercred/` |
| zig's compiler_rt, the runtime support zig links into the same binaries | 0.17.1 | MIT (zig's licence) | the same `LICENSES.txt` |

http_ece, from its upstream repository's `LICENSE`:

> The MIT License (MIT)
>
> Copyright (c) 2015 Martin Thomson
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
> associated documentation files (the "Software"), to deal in the Software without restriction, including
> without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the
> following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial
> portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
> LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO
> EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
> IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
> USE OR OTHER DEALINGS IN THE SOFTWARE.

The Linux `box-mcp-peercred` helper is TermTether's own C (`container/box-mcp-peercred.c`). The signed release
builds it with a sha256-pinned zig 0.17.1 and ships static binaries, so musl and compiler_rt code travels inside
them. Their `LICENSES.txt` holds zig's `LICENSE` and musl's `COPYRIGHT`, copied byte for byte from that zig release.
Its source is `scripts/peercred-LICENSES.txt`. The release refuses to ship the binaries without this exact notice
(`scripts/build-peercred.mjs --from`, and the release workflow's tarball entry check).

## Installed on the box, not redistributed here

The box fetches these from their upstream source at install time. This repository does not contain or ship
them. They are listed so the full set of third-party code a box runs is in one place.

| Component | Version | Licence | How it arrives |
|---|---|---|---|
| node-datachannel's prebuilt native binary (bundles libdatachannel and OpenSSL 3.5) | 0.33.7 | MPL-2.0 (OpenSSL: Apache-2.0) | the `@node-datachannel/<platform>` npm package for the box's platform, SHA-256 pinned in `container/product.sh` (`tt_ndc_install`) |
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

These are the licences of the icon sets credited above, copied word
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

### Octicons (MIT)

```text
MIT License

Copyright (c) 2025 GitHub Inc.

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

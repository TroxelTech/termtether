# Dependency version floors

*The versions of programs the product depends on but does not build, below which Settings → Updates
speaks. Mechanism: `container/mobilebar/depver.mjs`; rendered by `container/mobilebar/toolbar.js`;
served by `/__termtether/dep-versions` in `container/mobilebar/proxy.mjs`.*

## Why this exists

A tmux server can abort and take every session and pane on it down at once. The cause is a double-free
in tmux itself, reported upstream as [tmux/tmux#3857][3857] and fixed by [`6c0067c1`][fix]
in **tmux 3.5**, released in 2024. Ubuntu 24.04 still ships 3.4.

Without a version check, the first sign of a dependency with a known crash is the crash itself. So the
box reads the version of each watched dependency it actually runs and compares it with a floor.

[3857]: https://github.com/tmux/tmux/issues/3857
[fix]: https://github.com/tmux/tmux/commit/6c0067c10360880334afa50815b880d04edcbf42

## The shape: a minimum floor, not a feed

Each watched component carries a **minimum floor version**. Settings → Updates speaks only when the
version the box is actually running falls **below** that floor. It says nothing when the box is above the
floor but behind the newest release.

Concretely: the tmux floor is 3.5. A box on 3.4 is flagged. A box on 3.5, 3.6 or 3.7c is silent, even
though 3.7c is newer than what it runs.

Why this and not the alternatives:

- **It is a comparison, not a curated advisory list.** Nobody maintains a feed of known-affecting
  upstream issues. A feed nobody updates is worse than none, because the menu then actively asserts that
  nothing is wrong.
- **It fires rarely.** A notification on every upstream release trains people to ignore it, and this
  surface is one where that cost is paid by users.
- **A floor moves only when there is a reason to move it** — when a finding like the tmux crash actually
  arrives. There is no ongoing curation burden and no feed that goes stale while claiming all-clear.

Three states, and the third is not decoration:

| state | meaning | rendering |
|---|---|---|
| `ok` | running version is at or above the floor | `✓ tmux 3.7c` |
| `below-floor` | running version is below the floor | `⚠ tmux 3.4 — needs 3.5 or newer`, plus guidance |
| `unknown` | the version could not be read | `? tmux — version unknown` |

**`unknown` is never rendered as "up to date."** "We could not read it" and "it is fine" are different
claims, and conflating them is the exact failure this whole mechanism exists to avoid.

## The floors

| Component | Floor | Why the floor sits here |
|---|---|---|
| `tmux` | **3.5** | 3.4 carries a reachable double-free on window teardown ([tmux#3857][3857]) that can kill the whole server, every session and every pane at once. Fixed upstream in 3.5; there is no 3.4a. |
| `ttyd` | **1.7.7** | The version the project itself pins and SHA256-verifies for its Linux fallback (`TTYD_PIN_VERSION` in `container/setup.sh`). A host package below it is older than the binary we would have installed ourselves, so it is a version we never vouched for. |

How the installer gets a `ttyd` that meets that floor is its own order, the same on Linux and macOS
(`container/ttyd-acquire.sh`): one already on the box; then the host package manager; then,
on Linux and only with the owner's yes (or `TERMTETHER_YES=1`), the pinned, verified build. The package
manager step needs the same yes: nothing at all is installed without one. Without a yes, a ttyd below
1.7.7 that still serves the terminal's Unix socket is kept with a warning, and `termtether doctor` shows
it as `!` with the remedy; one that cannot serve the socket stops a fresh install. An update installs
nothing unless the owner set `TERMTETHER_YES=1` for it; the auto-update never does.

Deliberately **not** floored: `node`. It is the one dependency that already has a version gate —
`TT_NODE_FLOOR` in `container/node-runtime.sh` refuses a major below 18, and the installer runs it before
its first `relay.env` write — so it is not part of the blind spot this addresses.
Adding a second gate for it would duplicate an existing check rather than close a gap.

### Moving a floor

Raise a floor when a finding gives you a reason to: an upstream fix for something that actually bit us,
or a version the project's own fallback has moved to. Put the reason in the table above and in the
`reason` field of the entry in `container/mobilebar/depver.mjs` in the same change — the reason is the
audit trail, and a floor with no reason is the curated feed this design rejected.

Do not raise a floor merely because a newer release exists.

## Evaluated per platform, not per fleet

Linux and macOS obtain the same component from different paths at different versions by design, so one
floor is evaluated on each platform and only the remediation differs. As of 2026-09-14:

| path | tmux |
|---|---|
| Ubuntu 24.04 archive | 3.4 — no ≥ 3.5 candidate in noble, -updates, -backports, -security or -proposed |
| Homebrew `tmux` | 3.7c |
| snap `latest/stable` | 3.7c — publisher `aoilinux`, `validation: unproven`, described by its own publisher as community-maintained, "use at your own risk" |

Both named upgrade paths clear the floor, so the guidance is actually remediable. The guidance copy says
plainly that the snap is community-maintained and unverified rather than implying a first-party channel.

## Guardrail: it reports, it never installs

The check runs `tmux -V` and `ttyd --version` and nothing else. It must never upgrade, install or modify
a package on a host — the standing constraint is that this project does not take over system package
management on machines it does not own. Guidance points the user at install paths **they** own (their
distro, Homebrew, backports, a snap).

## Which binary was measured

Each row reports the path its version was read from. The proxy (`container/mobilebar/tmux.mjs`,
`TMUX_CANDIDATES`), the attach helper (`container/termtether-attach.sh`, `TM_CANDIDATES`), the installer
(`container/setup.sh`, `tmux_resolve`) and `termtether doctor` all resolve tmux from the same list in the
same order: `/opt/homebrew/bin`, `/home/linuxbrew/.linuxbrew/bin`, `/usr/local/bin`, `/snap/bin`,
`/usr/bin`. User-installed paths come first, so a user who follows the guidance (Homebrew or the snap)
gets that tmux in the terminal and in the proxy alike, instead of the terminal staying on the distro
binary because a systemd `PATH` lists `/usr/bin` before `/snap/bin`.
`TT_TMUX` overrides the choice.

The project ships no tmux of its own and never builds one (2026-09-26). Releases
2026.09.1603 to 2026.09.2604 built 3.7c into `~/.local/bin`. By a deliberate "keep what is installed"
policy (2026-09-27), a box that already has it keeps using it, ahead of the list, while it runs and is at
or above the floor; below the floor or broken, it is ignored. It is never updated, rebuilt or deleted.
All four resolvers apply that rule; `container/mobilebar/tmux-kept.mjs` documents it.

## Related

- the watcher shape, the floor mechanism and the per-platform comparison (this document).
- the crash that made the gap visible; owns the tmux-specific guidance copy
  ([KNOWN-ISSUES.md](KNOWN-ISSUES.md)).
- the dependency inventory and the host-owns / project-owns boundary this sits inside.

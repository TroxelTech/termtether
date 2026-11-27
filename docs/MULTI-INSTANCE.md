# Two products on one host

`termtether` is **prod** (`termtether.io`). `termtether-dev` is **dev** (`termtether.dev`).
They are separate deploys — separate commands, trees, units, identity, and updates.
They share this user's tmux server and the **user-scoped helper files**
that ttyd and the shell go through — see [Shared user-scoped helpers](#shared-user-scoped-helpers).

`--base` / `--instance` are gone. The install URL bakes the product:

```
curl -fsSL https://termtether.io/install  | bash    # -> termtether
curl -fsSL https://termtether.dev/install | bash    # -> termtether-dev
```

## Layout

| | prod `termtether` | dev `termtether-dev` |
|---|---|---|
| CLI | `~/.local/bin/termtether` | `~/.local/bin/termtether-dev` |
| code | `~/.local/share/termtether/` | `~/.local/share/termtether-dev/` |
| config + identity | `~/.config/termtether/` | `~/.config/termtether-dev/` |
| proxy unit | `termtether-mobilebar.service` (`:4020`) | `termtether-dev-mobilebar.service` (`:4022`…) |
| terminal unit (Linux) | `termtether-term.service` | `termtether-dev-term.service` |
| terminal socket (Linux) | `/run/user/<uid>/termtether/ttyd.sock` | `/run/user/<uid>/termtether-dev/ttyd.sock` |
| update | `termtether update` | `termtether-dev update` |
| auto-update opt-out | `~/.config/termtether/auto-update.off` | `~/.config/termtether-dev/auto-update.off` |
| terminal notice (the page's red bar) | `~/.config/termtether/term-notice.json` | `~/.config/termtether-dev/term-notice.json` |

**Not shared (Linux): the terminal.** Each product runs its OWN ttyd unit on its OWN socket, both
attaching to the same tmux server. An install or update writes, reloads and restarts only its own
terminal unit and its own proxy unit — never the other channel's. The first product on a box runs
`setup.sh` (apt, the ttyd binary, `~/.tmux.conf`); the second creates its own terminal unit from the
ttyd binary the first one's unit already runs. A production install has no `termtether-dev` path,
unit, or flag.

Why: with one shared `termtether-term.service`, one channel's update can move the terminal onto a
unix socket while the other channel's older proxy can only dial TCP `:4021`. That proxy is then left
pointing at nothing (`Could not reach your box (ttyd-client http 502)`, with ICE and signal green)
until its own update. A box installed with the shared unit keeps prod on `termtether-term.service`;
dev moves to its own unit on its next update. macOS still shares `io.termtether.term` (`update` never
rewrites a root-owned plist, so it cannot clobber it).

**The terminal notice is per product too.** A terminal an update left down, or a sibling's
terminal still on TCP, is a red bar on the page and a push, from `~/.config/<product>/term-notice.json`.
Each product writes, reads and clears only its own file, so one product's update notice never shows on,
or clears, another product's page. One notice names another
product on purpose: when an update leaves another product's older proxy without its terminal, the
notice names that product and its `update`. It goes in the updating product's file, because a proxy
that old cannot read a per-product notice. For prod that file is the old shared path, which it does
read.

**A shared-era terminal nobody owns is stopped.** On a dev-only box whose old dev release
ran the shared `termtether-term.service`, dev's update moves dev to its own unit. The old unit then
serves nobody. If it is still on TCP, the legacy-TCP sweep stops it and parks it as `.tcp-disabled`.
If it is already on its socket, `install-mobilebar.sh` stops and disables it once dev's proxy points at
dev's own terminal. Either way, only when no installed product owns it (proxy unit, install tree or CLI)
and no unit depends on it (`Requires=`, `Wants=`, `BindsTo=`, …, by name or by an alias). The socket
unit's file stays, so a later prod install starts it again.

**A move that cannot create the product's terminal leaves its proxy alone.** When the
product has no terminal unit yet and one cannot be made (no usable ttyd, or a socket path this OS
cannot bind), the install stops non-zero and the proxy unit is not rewritten: pointing it at a unit
that does not exist would stop systemd from starting it at all.

### What still crosses channels

Each product's units are its own, but two things in the user's systemd manager still reach across:

- **`daemon-reload` reloads the whole user manager.** Every install and update runs
  `systemctl --user daemon-reload`, and that re-reads every unit file of the user, the other channel's
  too. It starts and restarts nothing. But an edit someone made by hand to the other channel's unit
  file, not yet reloaded, takes effect at that moment.
- **An old dev proxy follows prod's terminal.** A dev proxy from the shared-unit era says
  `Requires=termtether-term.service`, which is prod's terminal unit now. systemd propagates a stop or
  restart of a required unit to the units that require it. So restarting prod's terminal (a prod
  update, or `systemctl --user restart termtether-term`) also restarts that old dev
  proxy, and stopping it stops the proxy. This lasts until dev's next update rewrites its proxy to
  `Requires=termtether-dev-term.service`.

The user-scoped helpers (`termtether-attach` and the rest) and their state stay shared on purpose:
see "Also shared" below and [Shared user-scoped helpers](#shared-user-scoped-helpers).

**The terminal is a Unix socket, not a port.** ttyd authenticates nobody, and a TCP listener on
`127.0.0.1:4021` was reachable from any web page open on the box and from every local account. It now
listens only on a Unix socket in a `0700` directory owned by the user — that directory is what keeps other
accounts out (the socket is `0600` too):

| | socket | directory |
|---|---|---|
| Linux | `/run/user/<uid>/termtether/ttyd.sock` | made `0700` by systemd for the unit (`RuntimeDirectory=`) and **removed when the unit stops**, so a stale socket never outlives ttyd and nothing else is kept there |
| macOS | `~/.config/termtether/run/ttyd.sock` | made `0700` by the installer and re-asserted by the LaunchDaemon's launcher |

Every consumer builds the Linux path from the numeric uid (`id -u`, `process.getuid()`), never from
`$XDG_RUNTIME_DIR`, which is unset in ssh, sudo and cron shells. Each product's proxy is also told the path
(`TTYD_SOCKET` in its unit or plist). The path is per unix user (and, on Linux, per product), so no
other account can reach it.

**Linux needs linger.** `/run/user/<uid>` exists only while the user's systemd manager runs: always with
linger, only until logout without it. `setup.sh` enables linger and **fails** if it cannot; the update-time
move refuses to proceed without it (it tries `loginctl enable-linger` itself, without sudo); and
`termtether doctor` reports linger off **red**. When the terminal is stopped, its directory is gone too:
the proxy answers `502 terminal down: …` saying which is gone (the user's systemd manager, or the
`-term` unit) without the path, logs the missing directory to the journal, and `doctor` says the
terminal is down rather than calling it a permissions problem.

Moving a box that still has the old `:4021` listener:

| | how it moves | if the move cannot happen |
|---|---|---|
| Linux | `update` (from `install-mobilebar.sh`, which every installer version runs) rewrites `termtether-term.service`, restarts it, and checks the socket answers. It moves a box from TCP `:4021` straight to `/run/user/<uid>`, and from the interim `~/.config/termtether/run` socket of an unreleased build too | **never back onto TCP.** Linger off or a missing `/run/user/<uid>` are warnings, and the move happens anyway. The move is this product's terminal only, and its proxy is rewritten in the same reload + restart, so the two never disagree (a rollback puts both back). A ttyd that cannot serve a socket, or a socket that does not answer, leaves the terminal **down** — the socket unit stays, the port is closed — and says how to fix it |
| macOS | `termtether repair` (re-runs `setup-macos.sh`; `update` never rewrites a root-owned plist) | the same: the install stops with the terminal down; the old TCP daemon is booted out and removed, never restored |

Until a Mac has run `repair`, its old daemon still listens on TCP — `termtether doctor` reports it **red**
and `update` prints the same line — but `update` has already replaced `termtether-attach`, which refuses a
shell to any connection without the proxy's one-time grant (see SECURITY.md).
A proxy whose service definition still says `TTYD_PORT` follows the socket by itself once one exists that
this user owns, so a sibling product at the new release needs no restart when the terminal moves.

**Also shared, and not listed above because they are not per-product:** `~/.local/bin`'s helper scripts,
`~/.tmux.conf`, `~/.zprofile`, and the `~/.config/termtether/` state the helper uses (`last-ws`,
`clients/`). The last installer to run owns them. See [Shared user-scoped helpers](#shared-user-scoped-helpers).

**Shared by the same unix user only.** The terminal daemon spawns the shell and runs as one fixed
user, so sharing it across two *accounts* would hand the second person a shell as the first. The
socket makes that structural: each account's ttyd serves that account's own socket, in that account's
own `0700` directory, so a proxy can only reach the terminal of the user it runs as. The macOS
installer also reuses `io.termtether.term` **only when its `UserName` is the installing user**; a
different user gets `io.termtether.term-<user>`, on their own socket. If the shared plist's
`UserName` cannot be read, the installer **refuses** rather than overwrite whoever owns it.

## One ttyd per unix user, not per handle

A ttyd process is created per **unix account**. It is *not* created per handle.
Several handles under one account share one ttyd, and the thing that differs between them — which tmux
server the connection lands on — rides the per-connection `--url-arg` channel as `sock:<name>`.
The per-user split that `term_daemon_plan` already makes (done on macOS, still open on Linux) is the **only** level at which the daemon count is allowed to grow.

The alternative was considered: extend the `io.termtether.term-<user>` pattern one level down, so each
handle gets its own label, its own allocated port and its own launchd/systemd unit, making the binding
structural rather than per-request. It is **not** taken, for four reasons:

- **The unix user is the load-bearing boundary; the handle is not.** ttyd spawns the shell and runs as
  one fixed `UserName`, so a per-*user* daemon decides *whose* shell you get — that is why sharing one
  across accounts is a footgun worth a whole refusal path. A per-*handle* daemon under one account
  would run as the same user, spawn the same shell, and read the same files, keys and agent
  credentials. It buys nothing the `sock:` arg does not already buy. Per the product boundary in
  [`VISION.md`](../VISION.md#non-goals--boundaries), whether handles under one account can reach each
  other is the system owner's problem, not this product's — so "structural" here would be structure
  without a property behind it.
- **It does not fix the url-arg parsing hazard it is argued from.** The failure the split is meant to
  design out is a *stale helper* mis-parsing the channel. But the helper
  (`~/.local/bin/termtether-attach`, `tt-attach` on macOS) is user-scoped by nature and shared by
  everything under the account (see [Shared user-scoped helpers](#shared-user-scoped-helpers)).
  A per-handle daemon still execs that same one file, so the skew is identical and the risk moves
  nowhere. Keeping the products on one release is the remedy there, and `doctor` is where it is made
  visible.
- **The channel is already not client-controlled.** `sock:` is stamped by the proxy and any
  client-supplied `arg=sock:` is stripped first (`withSocketArg`, same rule as `sub:` from),
  and attach refuses `default`, `.`, `..`, over-32-char and off-charset names rather than half-moving.
  A browser cannot name which handle's server it lands on today. "Per-request" is not the same as
  "client-settable", and it is only the second that would have been worth a daemon per handle.
- **The cost is a daemon lifecycle on every handle add.** Adding a handle would become: allocate a
  port, write a unit, register it privileged. On macOS `termtether update` is code-only and never
  rewrites a plist, so every handle would need a `sudo` re-run of `container/setup-macos.sh` — the
  same trap as the pre-2026-08-21 shared-daemon layout, one level lower and one order more often.
  Against that, one daemon needs no port allocation, no new unit, and no new `refuse` path.

**What this constrains.** Handle identity may travel per connection; it may not become part of the
daemon's identity. Anything that must differ per handle belongs in `container/mobilebar/tmux-socket.mjs`
and the `--url-arg` channel it stamps, not in a new label or port. Concretely: `term_daemon_plan` takes
an owner and a unix user and nothing else, and adding a handle must leave its answer unchanged —
pinned in `container/macos-ttyd-per-user.claim.test.mjs`.

Composes with the per-host Linux unit (Linux still shares one ttyd unit per *host* when two unix users install — that
is the per-user half, and it stays open) and the per-handle tmux server (which tmux server a handle gets). Does not
duplicate either.

## Shared user-scoped helpers

`~/.local/bin/tt-attach` (macOS), `~/.local/bin/termtether-attach` and `~/.local/bin/termtether-title-watch`
(Linux), `~/.tmux.conf` and `~/.zprofile` are **user-scoped by nature**. Every product installed under one
unix account shares them, and **the last installer to run owns them.** This is supported and expected, not
a defect — running prod and dev under one account is a supported scenario, and in that scenario these files
cannot be un-shared however the installer is written.

So the requirement is **not** that the files stop being shared. It is that whatever is written there stays
**compatible with every product installed under that user**. The hazard is not that prod's `tt-attach` gets
rewritten by a dev install; it is that it gets rewritten with something that only works for the install
that wrote it.

Three approaches are explicitly **not** taken, and should not be reintroduced:

- **Product-scoped helper paths** (`~/.local/bin/termtether-dev/tt-attach` and a selecting launcher). The
  files are user-scoped by nature; scoping them fights the platform rather than the problem.
- **A rule against two installs per host.** Two products under one account is the supported topology.
- **An installer that skips these files when it detects another install.** That leaves the second install
  running helpers it did not write and does not match — which is that stale-helper failure with extra steps.

**Precedent.** A stale `termtether-attach` emptied `clients/<cid>`, which killed split and pane
operations on **both** products at once. One shared helper, two consumers, one version skew, both products
down. That is the failure mode this section exists to prevent.

### Last install owns them: safe between equal versions

Multiple TermTether products installed under one user share `~/.local/bin/tt-attach`,
`~/.local/bin/termtether-attach`, `~/.tmux.conf` and `~/.zprofile`. **The last install to run owns them.**
Every install of a given agent version writes identical bytes, so this is **safe between equal
versions**. Running an **older** installer over a newer one would downgrade the helpers for every
product; the installers refuse to do that (see below), and `termtether doctor` reports any helper that is
not the one the running agent shipped.

**The downgrade guard.** Every helper the installers write (`container/install-helpers.sh` on Linux,
`container/install-helpers-macos.sh` on macOS; the logic is `container/helper-version.sh`) carries a
`# tt-helper-version: <agent version>` line, stamped at install time. Before replacing a helper, the
installer reads that line back:

| installed helper | installer does |
|---|---|
| stamped by a **newer** version | leaves it, warns (names the file, both versions and the fix), and continues with the rest of the install |
| stamped by an equal or older version, or **unmarked** (written before the stamp existed) | replaces it, as before |
| any, with `TT_FORCE_HELPER_DOWNGRADE=1` | replaces it deliberately, and says so |

Versions compare numerically per dotted field (`2026.09.0902` < `2026.09.1001`), never lexically. An
installer that cannot determine its own version does not overwrite a stamped helper. The `update` refresh
runs the same scripts, so it follows the same rule. `doctor` strips the stamp before its byte compare, so
the stamp on its own never reads as drift.

### What `tt-attach` encodes

Nothing product-specific. Reading the generator (`container/install-helpers-macos.sh`), the emitted file
bakes in exactly two things: the **absolute `$TMUX_BIN`** (launchd and ttyd run with a bare `PATH`, so a
relative `tmux` would not resolve) and the **`tt-helper-src-sha` provenance marker** naming the generator
that wrote it. It carries no port, no product name, no install root, no unix user and no socket path;
`$HOME` is evaluated at run time. Its state directories are deliberately the *shared* prod ones —
`~/.config/termtether/last-ws` and `~/.config/termtether/clients` — used by both products.

So one `tt-attach` is correct for every product on the box **as long as every product ships the same
generator**. Compatibility is a question of release skew between the installed products, and of nothing
else. Keep the products on the same release.

### `doctor` makes the skew visible

Skew used to be silent: the helper matched whichever product installed last, and the other product's
`doctor` either said nothing or blamed itself. `termtether doctor` → "checking helper scripts…" now
reports the topology:

| line | meaning | `doctor` exits |
|---|---|---|
| `✓ … matches this release` + `Shared with <peer> …` | every product under this user ships the same helper | 0 |
| `⚠ <helper>: <peer> … ships a DIFFERENT <helper>` | the file fits this product **today**; the next install or update on either side flips ownership | 0 |
| `✗ … STALE` + `Written by <peer> …` | a peer at a different release wrote the file — updating only this product bounces the staleness back | 1 |
| `⚠ shared helper <helper> was written by a newer TermTether (<v>) …` | another product under this user is ahead and wrote a different helper; the installers will not downgrade it, so update **this** product | 0 |

The `⚠` line is the early warning and is deliberately **not** a failure: a dev tier running one release
ahead of prod is the normal steady state, and exiting non-zero on it would make `doctor` red on every box
that carries both. The `✗` line is the existing drift verdict, now with the writer named — the remedy there
is to update **both** products, because the last installer to run owns the file either way.

On macOS the comparison is the generator's `tt-helper-src-sha` marker, not the bytes: `tt-attach` is
generated with an absolute `$TMUX_BIN` interpolated in, so the installed file can never equal a shipped one.

### macOS boxes installed before the socket, or before 2026-08-21

`termtether update` on macOS is **code-only**: it never rewrites a LaunchDaemon plist. So a Mac keeps
its TCP `:4021` terminal — and, if installed before 2026-08-21, the old shared-daemon layout — no matter
how current its agent is. `termtether repair` re-runs `container/setup-macos.sh` (it asks for sudo once)
and moves it, once **per unix user** that should have a terminal. `termtether doctor` reports RED while
the terminal is on TCP, or when the socket behind this product's proxy belongs to somebody else.
Operator checklist for a shared Mac:

1. `termtether doctor` as each account that has an install — a red "terminal daemon" line says whether
   the terminal is still on TCP, and whose it is.
2. `termtether repair` as that account (or run `bash container/setup-macos.sh` from the verified source).
3. Confirm: every `/Library/LaunchDaemons/io.termtether*.term*.plist` has a distinct `UserName`, no
   `--port`, and `--interface /Users/<that user>/.config/termtether/run/ttyd.sock`; each
   `io.termtether*.mobilebar.plist` has `TTYD_SOCKET` pointing at its own user's socket; and
   `lsof -nP -iTCP:4021 -sTCP:LISTEN` prints nothing.

Linux used to share one ttyd per host when two unix users installed: both units bound
`:4021`, the second failed, and its proxy reached the first user's shell. Each user's unit now serves
that user's own socket, so a second Linux user gets their own terminal.

**Identity is per product.** Each tree has its own `box-identity.json` / gist. A browser on `sh.termtether.io` cannot accept a signature minted by the `.dev` proxy.

## CLI

```
termtether login <handle>
termtether update
termtether status          # this product only

termtether-dev login <handle>
termtether-dev update
termtether-dev status
```

Passing `--base` or `--instance` errors with a pointer at the two commands.

## Migration from the old keyed layout

Older boxes stored both fronts under `~/.config/termtether/<base_slug>/` and required
`termtether --base termtether.dev …`. Re-running each product's installer lifts that slot:

- prod: `~/.config/termtether/termtether-io/relay.env` → `~/.config/termtether/relay.env`
- dev: `~/.config/termtether/termtether-dev/` → `~/.config/termtether-dev/`

Old `termtether-mobilebar-termtether-*.service` units are retired.

# Known issues

The dependency rows in Settings → Updates carry the short version of each entry in-app. They will link
here once this page is published somewhere public; until then the link is hidden. This is
the list of dependency findings the product will speak about, kept in the repo. A finding is added when a floor moves, in the same change as
`container/mobilebar/depver.mjs` and [DEPENDENCY-FLOORS.md](DEPENDENCY-FLOORS.md). The check reports
only. It never installs or upgrades a package.

Settings stays quiet when the box is at or above the floor, including when a newer upstream release
exists. Those releases are not listed here.

## tmux below 3.5

**What you see.** Settings shows a quiet `ⓘ tmux` next to Updates, and the tmux row under Updates
reads `ⓘ tmux 3.4 — older than 3.5 · why?`. Nothing is broken right now. Your sessions work.

**What the issue is.** tmux 3.4 has a double-free when a window is torn down
([tmux/tmux#3857](https://github.com/tmux/tmux/issues/3857)). It is rare, but when it triggers the tmux
*server* aborts, and every session and every pane on it goes with it, while the host itself stays up.
Ubuntu 24.04's package is 3.4. The fix shipped in tmux 3.5. There is no 3.4a.

**Why termtether does not fix it for you.** Ubuntu 24.04 still ships 3.4, with no 3.5 candidate in noble,
-updates, -backports, -security or -proposed. termtether does not build or ship its own tmux: a
hand-maintained binary is a fork we would have to keep patched forever, on your machine. It checks the
version, tells you, and leaves the upgrade to an install path you own. It never installs or upgrades a
package.

**How to fix it.**

- **Homebrew (recommended, Linux and macOS):** `brew install tmux` (or `brew upgrade tmux`). Homebrew
  ships current tmux.
- **The `tmux` snap (Linux):** `sudo snap install tmux --classic`. Community maintained, publisher
  `aoilinux`, described by its publisher as "use at your own risk". Not a first-party channel.
- Distro backports, where your distro has one.

Apart from a kept `~/.local/bin/tmux` (below), termtether looks for tmux in `/opt/homebrew/bin`, `/home/linuxbrew/.linuxbrew/bin`, `/usr/local/bin`,
`/snap/bin` and then `/usr/bin`, in that order, in the terminal and in the proxy alike. You do not need
to remove the distro package or change `PATH`. Set `TT_TMUX` to a full path to override the choice.
It must reach **both** the terminal service (`termtether-term`) and the proxy, or they drive one server
with two different binaries. `site.env` is read by the proxy only. On Linux, put `TT_TMUX=/full/path`
in `~/.config/environment.d/termtether.conf`, run `systemctl --user daemon-reload`, then restart both
termtether user services.

**One step after upgrading.** A tmux server that is already running keeps its old code until it exits.
The new version only takes effect after the tmux server restarts. Save first (prefix + Ctrl-s), then
restart it when it suits you: reboot, or `tmux kill-server` and reconnect, which restores the saved
sessions.

**If you have `~/.local/bin/tmux`.** Releases 2026.09.1603 to 2026.09.2604 built tmux 3.7c there.
termtether no longer builds tmux, on new installs or on updates. By a deliberate "keep what is
installed" policy (2026-09-27), a box that already has that binary keeps using it: while it runs and
reports a version at or above 3.5, it comes first, ahead of the list above, in the terminal, the proxy,
the installer and `termtether doctor` alike. You do not need to do anything, and termtether will not
update, rebuild or delete it. If it is below 3.5, or does not run, termtether ignores it and uses the
list above as usual. `container/mobilebar/tmux-kept.mjs` holds the rule.

## ttyd below 1.7.7

1.7.7 is the version this project pins and SHA256-verifies for its own Linux fallback
(`container/setup.sh`). A host `ttyd` older than that is a build the project never vouched for.
Upgrade it through your package manager, or re-run the installer's terminal step and say yes when it
offers the pinned binary — it never fetches one without asking.
On macOS: `brew upgrade ttyd`.

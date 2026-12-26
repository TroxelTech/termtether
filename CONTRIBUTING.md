# Contributing to TermTether

Thanks for helping out! This repo uses a **fork + pull-request** workflow — contributors
have **read** access and propose changes via PRs from their own fork. Nobody pushes
directly to the default branch except the maintainer.

## One-time setup

1. **Fork** the repo on GitHub: `TroxelTech/termtether` → your account (button top-right).
2. **Clone your fork** and add the upstream remote:
   ```bash
   git clone git@github.com:<you>/termtether.git
   cd termtether
   git remote add upstream https://github.com/TroxelTech/termtether.git
   git fetch upstream && git remote set-head upstream --auto   # upstream/HEAD = the default branch
   ```

## Making a change

```bash
git fetch upstream
git switch -c my-change upstream/HEAD     # branch off the latest default branch
# ... edit, then ...
git commit -am "Short, imperative summary of what changed and why"
git push -u origin my-change              # pushes to YOUR fork
```

Then open a **Pull Request** from `your-fork:my-change` → the default branch of `TroxelTech/termtether`
(GitHub shows a "Compare & pull request" prompt after the push). The maintainer reviews
and merges.

> You can't push to `TroxelTech/termtether` directly (read-only) — that's expected. All
> changes land through a PR from your fork. If an old clone is pointed at upstream, repoint
> `origin` at your fork (`git remote set-url origin git@github.com:<you>/termtether.git`).

## Keeping your fork current

```bash
git fetch upstream
b=$(git rev-parse --abbrev-ref upstream/HEAD); b=${b#upstream/}   # the default branch
git switch "$b" && git merge --ff-only "upstream/$b"
git push origin "$b"
```

## What this project is

This repository is the **box agent** — the code that runs on your machine. **ttyd** serves a **tmux**
session; the **mobilebar proxy** wraps it with a touch toolbar / Web Push / file browser and answers
WebRTC; the box dials **out** to `signal.<base>` (no inbound ports). The hosted backend (auth, signaling,
registry) is a separate, closed service and is not in this repo. Layout:

- `container/` — the `termtether` CLI (`termtether.mjs`), Linux/macOS setup, title-watch helper.
- `container/mobilebar/` — the proxy (`proxy.mjs`), the injected toolbar (`toolbar.js`) and the box
  transport it sits on (`ctrl-tunnel.js`, served concatenated into `toolbar.js`); most changes live here.
- `notify/` — agent-event → Web Push hooks (`notify.sh`; ntfy optional).
- `web/` — the hosted bootstrap (built static; session UI is box-served).
- `pwa/` — icons / PWA assets served alongside the client.
- `install.sh` / `install/` — the installer and the pinned source-signing public key.
- `scripts/` — the agent-source packager (`build-agent-source.sh`), the proxy's dependency vendoring
  (`vendor-node-modules.sh`), the toolbar minifier (`build-toolbar-min.mjs`) and the version stamp
  (`version.sh`). Boxes never run npm: a release tarball carries `container/mobilebar/node_modules`, built
  from the lockfile. To install from a checkout, run `bash scripts/vendor-node-modules.sh container/mobilebar`
  first; the installers refuse a source without that tree.
- `README.md` — architecture; **`docs/`** — the wire protocol and the box-side security model.

Native Android / TWA packaging is not in this repository. The old relay connector
(`container/connector.mjs`) is **retired** — installers delete it; do not treat it as the live path.

## Test-as-you-touch

**Touch a module → add or update its unit test in the same change.** A new module ships with a test, or
with a note in the pull request saying what it deliberately does not cover and why. Security claims in
[`docs/SECURITY.md`](docs/SECURITY.md) and [`docs/AUTH-MODEL.md`](docs/AUTH-MODEL.md) link the
`*.claim.test.mjs` that checks each one; a change to a claimed behaviour updates that test in the same
change. `npm test` runs them.


## Conventions

- **JS** (`proxy.mjs`, `toolbar.js`, `ctrl-tunnel.js`): match the surrounding style — terse, comment the *why*.
  Sanity-check with `node --check <file>`. Shell scripts: `bash -n` + `shellcheck`.
- Keep secrets out of commits (CF tokens; keys and keystores are already `.gitignore`d).
- **Commit identity:** commit with the email you want on record; it is published with the change.
- Contributors don't deploy anything — just get the change right in a PR and describe how you tested it
  (locally you can run the proxy against a `ttyd`/`tmux` on a Unix socket — `TTYD_SOCKET=<path>` — see
  `container/ttyd-socket.sh` and `container/ttyd-socket.claim.test.mjs`).

### Connect / reconnect changes: measure first

A behavioural change to the connect or reconnect path does not land before a field measurement that
can show whether it worked. The measurement is its own change: landed, released, and collected from a
real device or box for at least one real session, before the behavioural change is written.

**Scope:** anything that alters how a link is established, kept alive, given up on, or rebuilt — the
challenger race, wake and liveness handling, retry and backoff ladders, heartbeat and keepalive, offer
routing, and the e2e gate's model of a connection. Pure refactors with no behavioural delta, and a
one-line log addition (which is usually the measurement itself), are out of scope.

**What counts as a measurement:**

1. A field-collectable number that distinguishes the two outcomes the change is about. A counter that
   both the success and the failure path increment is not a measurement. Record durations, not just
   counts, whenever the change is about latency.
2. Released and collected off a real device or box — not a local run, and not a single live
   verification (n=1 is not a baseline).
3. Carried somewhere readable — the churn beacon, the box's `[termtether/link]` line, or the diag
   ring — and backed by a unit test proving the two outcomes do not fold together. A unit test alone
   does not count: it proves the fold is correct, not that the field arrives from a phone on a real
   network.

The PR for the behavioural change names the measurement it relies on and says which field will show
whether it helped.

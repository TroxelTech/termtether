# Sharing a box, and local extra-allow (`TT_ALLOWED`)

By default, who may open a box is **the pinned owner only**. The box never takes its allow list from the
dashboard or from `GET /__authz` `subs` — infra is deny-only (suspend / sign-out-all / per-sub revoke).

## Share with (`termtether share`)

The owner can share a handle with a GitHub user or an email. The guest reaches the **same handle**, with
one of these roles:

- **Standard** (the default, and every share made before roles): **full access**, a shell in the
  installing user's Unix account, with that user's full privileges, in the owner's `main` tmux session
  unless they connect with their own `?arg=` (see "What an entry actually grants" below — a standard guest
  is exactly that).
- **Read-only**: can **watch every workspace** (tmux session) on the box, but cannot type, paste or
  resize, gets **no file browsing or downloads**, and **no forwarded HTTP**. This is the one guest
  boundary the box enforces: the terminal bridge drops input, the passthrough `/ws` is refused, tmux
  attaches `read-only`, and every route not on the read-only allowlist is refused.
- **Co-owner** is stored (`termtether share add --role co-owner`) but not offered in the client yet. Like
  standard, it is a shell as you: a guard on routes and UI, not isolation.

In the client, Settings → **Share with** has a role picker (Standard or Read-only) for a new share, and a
role control on each row. Changing a role reconnects that guest's open sessions under the new role.

```sh
termtether share add github:alice        # or a bare login: alice
termtether share add email:carol@example.io --role read-only
termtether share role github:alice read-only
termtether share add email:bob@example.io
termtether share add github:alice --notify   # also let alice subscribe to this box's pushes
termtether share add github:carol --role read-only
termtether share role github:carol standard  # change a role later
termtether share ls
termtether share rm github:alice
```

A role change applies within a few seconds and closes that guest's open connections, which reconnect
under the new role. A share entry whose role is missing reads as standard; one with a role the box does not
know reads as read-only.

A link to a forwarded app that someone made and handed out keeps working when their role changes. When you make a
person read-only, **Settings → People with access** lists the links they made on their row, with one button to stop
them. A link from an older agent is listed once it has been used again.

`--notify` is off unless you pass it. It is one per-share capability flag (`notifications` on that
`shares.json` entry; the Share sheet has the same toggle). An opted-in guest can subscribe their own
device. They do not get the pin alarm or sign-out-all notices, and the flag does not open any other
owner-only route. Turning the flag off stops their pushes; removing the share still drops the
subscription the way every removal does. A guest's copy carries no window. No push offers Approve; it is
parked ([parked-notification-approve.md](parked-notification-approve.md)).

Enrolling the box again (`login`, or a setup command from the dashboard) treats the list like this:

- **Same owner:** everyone stays, except people you had blocked. A block belongs to the handle and is lost when the
  handle is released or the box moves to another one, so the box removes those people from its own list.
- **New owner:** the list starts empty and `TT_ALLOWED_SUBS` in `relay.env` is cleared. The old list is kept beside it as
  `shares.previous-owner-<time>.json`, and the command prints how to add each person back. The old list, the previous
  owner's GitHub link and the new owner change together: if saving fails, the previous owner keeps all of it. If the command is
  killed part way, run `login` again. The share list may still be set aside: rename the copy back to `shares.json` to
  restore it.
- **`site.env`:** it is your own file and is never edited. People in `TT_ALLOWED_SUBS` there keep access, also after a
  change of owner, until you edit it. The command names them.
- **No pinned owner:** such a box can't tell that its owner changed, so it keeps its list.

The same list is in the client, owner-only: Settings → **Share with**, which also gives the link to send.

- **Box-local only.** The list is `~/.config/termtether/shares.json` (0600) on the box. The CLI and the
  client both write it there, and infra can never add to it. The box reports the `email:` entries to
  infra's deny-only share mirror, which keeps keyed tags only and uses them only
  to refuse a signed-in stranger and to list the box under "Shared with me" for the guest. `github:`
  entries are never reported.
- **Live.** The running proxy re-reads the file within a few seconds — no restart. Removing someone
  closes their open terminals within the same few seconds (`container/mobilebar/live-revoke.mjs`).
- **No notification.** Nobody is told. Send the guest the link yourself. The link from Settings carries
  your GitHub login as `#tto=<login>`, so the guest's browser can check the box key against your GitHub
  account rather than asking them to trust it blind (a fragment never reaches a server).
- **The email form matches only the address the guest signs in with** — on GitHub sign-in, their
  **primary** verified GitHub email. If an email share does not let them in, share their GitHub login.
- **Fails closed.** A `shares.json` that is malformed, a symlink, owned by another uid or
  group/world-writable grants **nobody** until it is fixed (`termtether share ls` says why).
- **Owner-only routes are a UI guard, not a security boundary.** A guest's *client* is refused (403,
  `code: owner-only`) on: sign out all devices (`/revoke-all`), the account's handle list (`/handles`), web
  push (`/subscribe`, unless that guest's share grants notifications), the owner's AI
  credentials (`/say`, `/shell-talk`, `/rewrite`, `/summary`, and the auto-summary toggle `/automode`), telemetry consents
  (`/telemetry`, `/dev-usage`), and the owner's notification list and
  mute/quiet hours (`/notifs`, `/mute`, `/quiet`), AI usage (`/usage`) and feedback sent under the box's
  credential (`/feedback`). Box settings and updates (`/settings`, `/server-update`, `/autoupdate`), export
  and import (`/backup`) and the share list itself (`/share`) are refused the same way to a standard or
  read-only guest, and open to a co-owner. A read-only guest is also refused every other route that is not
  on the box's read-only list (`403`, `code: read-only`). That stops a guest's browser — a mis-tap, a shared tab — from acting as the owner.
  The client does not draw those controls for a guest either: it asks the box
  `/__termtether/role` — `{ ok, isOwner, role, notifications, telemetryOff }`, owner-guard's decision on the identity the box verified — and
  hides Share with (and its link), sign-out-all, box settings, updates, the notification list, usage, telemetry,
  feedback and the AI controls unless the box said owner. A guest whose share grants notifications gets an enable
  row and can subscribe; mute, quiet, and the list stay owner-only. No answer, or any error, is a guest. The 403 above
  stays the enforcement; hiding is cosmetic.
  A guest's event stream and ctrl-channel `alerts` feed carry none of the owner's notifications either: no
  list, no summaries or hook text, no pending count.
  It does **not** stop a standard or co-owner guest: they have a shell as your Unix account, so they can read
  the box's local tool token, edit `shares.json` or `relay.env`, re-add themselves, or read your
  credentials. Those guests are trusted with full access **by design**. The lists are `OWNER_ONLY`,
  `MANAGER` and `READONLY_ALLOW` in `container/mobilebar/route-policy.mjs`;
  the decision is `container/mobilebar/owner-guard.mjs`, on the identity the box verified, folded the same
  way as the allow check.
- **Removing someone is not an undo.** `share rm` / **Remove & disconnect** cuts their access and closes their
  terminals, ctrl channel, forwarded ports and event stream at once, but it cannot undo anything they did or
  set up while they had a shell — an SSH key, a cron job, a process left running in tmux, another share, a
  `TT_ALLOWED_SUBS` line. Check `termtether share ls` and `relay.env` afterwards. If the person is also in
  `TT_ALLOWED_SUBS`, the removal says they are still allowed.
- **Email or login?** Prefer **email**. An email share is tied to the address the guest signs in with — their
  primary verified GitHub email. A `github:<login>` share follows the *login*: if they rename or delete their
  GitHub account, whoever registers that login next gets in.
- **Accepted forms** match infra's per-sub revoke, so every share can also be revoked
  from infra. The box is stricter: ASCII only, a dotted email domain, no `'` in the local part, no trailing or
  double hyphen in a login. `@login` is shorthand for `github:login`.
- Infra's deny signals apply to a guest: suspension, sign-out-all and a per-sub revoke all cut a guest
  off, open sessions included. The owner is exempt from the per-sub revoke only (a deliberate choice for now; see
  `AUTH-MODEL.md`).

`TT_ALLOWED` is an **optional extra local allow**, held on the box:

- The registry can still **suspend** the box (`active=false` → box denies).
- The registry can **never add** a user the owner didn't put on this box.
- To change the extra-allow list, edit `TT_ALLOWED_SUBS` on the box (or re-run the installer with a new
  `TT_ALLOWED`).

## Enabling it

Pass `TT_ALLOWED` to the installer — a comma-separated list of logins (in addition to the owner pin):

```sh
curl -fsSL https://termtether.io/install | TT_ALLOWED="alice,bob" bash
# (or, re-running an existing box to change the list)
curl -fsSL https://termtether.io/install | TT_ALLOWED="carol" bash
```

The variable goes on `bash`, the process that runs the installer. Placed before `curl`, it would
set the variable for curl only, and the installer would silently ignore it.

The installer writes to `~/.config/termtether/relay.env`:

```
TT_ALLOWED_SUBS=github:alice,github:bob
```

Logins are lowercased and `github:`-prefixed automatically (both `alice` and `github:alice` work). An
explicit `scheme:value` (e.g. `email:you@example.com`) is kept as-is. Restart the proxy for the change
to take effect.

## What an entry actually grants

⚠️ **An allowed sub is not a scoped guest.** Every allowed sub gets a shell in the installing user's
Unix account, with that user's full privileges, and lands in the owner's `main` tmux session unless
each connects with a distinct `?arg=`.

Both halves follow from how the box is built, and neither is configurable today:

- **The account.** There is one ttyd per install, run as the installing user
  (`container/setup.sh`, `container/setup-macos.sh`, wired up by `container/install-mobilebar.sh`).
  Identity is checked at the door by `container/mobilebar/authz.mjs`; nothing downstream of that
  decision varies by sub. So `github:alice` on the allowlist means alice's shell *is* the owner's
  shell — same home directory, same SSH keys, same `sudo` rights, same agent credentials.
- **The tmux session.** `container/termtether-attach.sh` picks the session from `?arg=`, else the
  one this tab was last on (`tabs/<cid>`, or the same session renamed since, `ids/<cid>`), else the
  box-wide `~/.config/termtether/last-ws`, else the live session attached most recently, and
  creates a session (the literal `main` when nothing was named) only when none of them is live. A
  `?arg=` that names a session which does not exist yet still creates it, which is how a guest gets
  their own (only the box's owner, naming one that is not open while others are, is asked in the
  terminal which to open instead). A returning tab may go back to the session it left instead (`left/<cid>`); the owner
  tag only stops one person's record or note being used by another. No session is reserved for an
  identity. Two allowed subs opening a new tab with no
  `?arg=` attach to the *same* session and see each other type — including the session the owner is
  working in.

So `TT_ALLOWED_SUBS=github:alice,github:bob` is not "sharing the box" in the sense of giving alice and
bob their own space on it. It hands each of them your account. Add a sub only if you would hand that
person your unlocked laptop.

If you want separate workspaces on one box, have each person connect with their own
`?arg=` (`?arg=alice`, `?arg=bob`). That separates tmux sessions only — it is a convenience, not a
boundary. The Unix account is still shared, and either party can `tmux attach` to the other's session.
That is where the product's boundary stops, as [`VISION.md`](../VISION.md#non-goals--boundaries) states
it: whether users on one box can reach each other's sockets, files or credentials is the system owner's
to decide and enforce.

## How it's enforced

`container/mobilebar/authz.mjs` is the box's sole allow decision (`evalSub` / `buildAllowSet`), shared by
the WebRTC signaling path and the leftover passthrough `passGate`:

```
allow = {TT_OWNER} ∪ {GitHub-verified owner emails} ∪ TT_ALLOWED_SUBS ∪ shares.json
```

The **owner** — who may reach the owner-only routes — is `{TT_OWNER} ∪ {GitHub-verified owner emails}`.
`TT_ALLOWED_SUBS` entries are **guests** like any share once an owner is pinned (they lose the owner-only
routes); on a box with no owner identity at all they stand in for the owner (the owner-bootstrap case), as
they always have.

That set decides **who may connect**, and nothing else. It does not decide *what they connect to*:
every member of it reaches the one ttyd, in the installing user's Unix account, with that user's full
privileges. See "What an entry actually grants" above.

`TT_SHARING_LOCKED` is **not** read. There is no "unlocked" mode that honors dashboard grants.

## Caveats

- Linux installer currently writes `TT_ALLOWED`; the macOS path (`container/setup-macos.sh`) does not
  yet provision it — set `TT_ALLOWED_SUBS` in that product's `relay.env` by hand.
- Every extra allow is **full shell access**, not a scoped view. See `SECURITY.md`.

## Known limitations

These are recorded so they are not rediscovered. All three are deliberate, not defects to file again.

- **No per-sub target account.** Sharing decides who connects, never as whom; a sub cannot be pointed at a
  different Unix account. Choosing a target account per handle was explored and parked,
  pending the multi-user design — it is not planned work.
- **No per-sub tmux session.** Deriving the default session name from the connecting identity was
  considered and rejected: it would break every existing box and `tt-attach` bookmark. Distinct
  `?arg=` values stay the documented answer.
  A per-**handle** tmux *server* is a different axis and does now exist: pass `TT_TMUX_SOCKET=<name>`
  to the installer and that install runs `tmux -L <name>`, with its own `clients/`, `last-ws`,
  resurrect dir, boot lock and continuum halt file:

  ```bash
  curl -fsSL https://termtether.io/install | TT_TMUX_SOCKET=work bash
  ```

  The name is recorded as `TT_TMUX_SOCKET` in that product's `relay.env` — `A-Za-z0-9._-`, at most 32
  characters — and a name another install on the same box already holds is refused rather than
  silently shared. `TT_TMUX_SOCKET=default` puts an install back on the shared server. It is opt-in
  and box-local — unset is byte-for-byte the box that existed before it — and it is a
  choice of namespace, **not** a security boundary: two handles under one OS account still share
  files, keys and agent credentials, and whether one can reach the other's socket is the box owner's
  filesystem-permissions question, not the product's ([`VISION.md`](../VISION.md#non-goals--boundaries)).
  `termtether doctor` reports which server an install is actually bound to (the choice is
  otherwise invisible after boot): the resolved mode and socket name, the derived per-server paths and
  whether they exist, whether a server answers on that socket, and — the one worth having — whether the
  `~/.local/bin/termtether-attach` on **this** box derives the same server the proxy does. A name the
  resolver refused falls back to the shared server and is reported RED, because a handle that believes
  it is separated and is not is the outcome nobody would check for.
- **A second *installing* user gets their own terminal, on both platforms.** ttyd no
  longer listens on a shared `:4021`; each unix user's ttyd serves that user's own socket,
  (`/run/user/<uid>/termtether/ttyd.sock` on Linux, `~/.config/termtether/run/ttyd.sock` on macOS), in a
  `0700` directory only that user can enter. So a proxy can
  only reach the terminal of the account it runs as. That closed the Linux half of this for free:
  `container/setup.sh` used to serve one ttyd on `:4021` per host, and a second Unix user installing
  there inherited the first user's shell (Linux parity had been declined when a second
  installing user on one host was not a supported case). On macOS, `container/setup-macos.sh` still
  reuses the `io.termtether.term` LaunchDaemon only when its `UserName` matches the installing user and
  otherwise installs `io.termtether.term-$TT_USER` — now on that user's socket rather than an allocated
  port. Note this is about who *installs*; it does not change anything above, which is about who is
  *allowed* on one install.

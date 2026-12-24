# Security model (the box agent)

TermTether's design principle: **the box is the authorization boundary.** Everything that decides *who
can reach your terminal* runs on your machine, in this repository — not on the relay. The relay carries
signaling (and, when ICE needs it, TURN ciphertext) and can *suspend* a handle, but it cannot *grant*
itself access.

We **strive not to trust hosted infrastructure** with the session or the allow list. We **do** trust it
to serve a small bootstrap page (the box has no inbound ports). First load of that stub is TOFU; after
Trust the client pins it, and the box independently fetches the live stub and fail-closes if the bytes
don't match hashes shipped in the signed agent. The window list / ttyd UI is fetched from the box after
Trust — not from Cloudflare. This is SSH-shaped *host* authentication plus a
network-fetched stub, not a local `ssh` binary and not "bank-grade." Don't claim either.

This document covers the agent's security posture; the hosted backend is reviewed separately.

**How to read the claims.** Every sentence below that states a checkable security property ends with a
link to the test that checks it. Those `*.claim.test.mjs` files import only the agent's own source, need
no network or private infrastructure, and run in a checkout of the repository with `node --test`. A sentence
without a link is explanation, a disclosed limitation, or a trust assumption — not a claim.


## Default-install trust model

> A TermTether install is an authorization boundary from the first `curl | bash`, not an unlocked
> sandbox that later “locks.” We pin what we can attest (session key, bootstrap when enabled, signed
> updates), fail closed when we can’t, and treat the box as reachable only when we can actually send.
> Opt-outs are explicit flags for operators who know what they’re doing — not the default path.
> On Linux and macOS each Unix user who installs gets their own ttyd socket. A user without their own
> socket is not isolated, and `termtether share` is full access unless the share's role is
> `read-only`.


## What protects your terminal

- **Box-local authZ** (`container/mobilebar/authz.mjs`) — a connection is admitted only for an
  IdP-verified identity that is on the box's allowlist (`TT_OWNER` ∪ optional `TT_ALLOWED_SUBS`) and was
  issued after any active "sign out all" cutoff. ([claim test](../container/mobilebar/authz.claim.test.mjs))
  The infra `/__authz` answer can only deny: it can suspend the box, set a cutoff or revoke a sub, and
  nothing in it adds to the allow set. ([claim test](../container/mobilebar/authz.claim.test.mjs)) See
  `AUTH-MODEL.md` and `PROTOCOL.md`. In the other direction, an enrolled box reports its owner's and
  guests' `email:` identities, and the owner's numeric GitHub user id (`github_id`) once `owner link`ed,
  to infra's deny-only share mirror; infra can use that only to refuse (`AUTH-MODEL.md`).
- **Optional extra allow** (`TT_ALLOWED=…` at install) — extra logins held locally in `relay.env`; the
  allow set is computed from the box's own config only, so the relay can suspend the box but never add a
  login the installer didn't provision. ([claim test](../container/mobilebar/authz.claim.test.mjs))
  *Disclosed scope:* every allowed sub gets a shell in the installing user's Unix account, with that
  user's full privileges, and shares the owner's `main` tmux session unless each connects with a
  distinct `?arg=` — it is not a scoped guest account. See `SHARING-LOCKDOWN.md`.
- **OIDC pin** (`TT_OIDC_ISSUER` + `TT_OIDC_AUD`) — the box accepts a token only if the pinned issuer's
  key signed it for the pinned audience; another issuer, another audience or another signing key is
  refused, and until the issuer's keys have been fetched nothing verifies.
  ([claim test](../container/mobilebar/oidc.claim.test.mjs)) We do not mint identity tokens. The
  legacy `tt_session` JWT and its session-key pin are documented in `SESSION-KEY-PIN.md`.
- **Signed source** — the installer and `termtether update` verify `source.tgz` against an ECDSA-P256
  public key pinned in `install.sh` and refuse a tarball whose signature is missing or does not verify,
  and a host without `openssl` is refused too. ([claim test](../container/install-signing.claim.test.mjs))
  `TT_ALLOW_UNSIGNED=1` waives only a *missing* signature, never one that fails to verify, and the
  unattended auto-update ignores it. ([claim test](../container/install-signing.claim.test.mjs)) The
  signed release manifest binds each bundle to one tier and a minimum version, so a bundle signed for
  another tier, or older than the version the box already runs, is refused.
  ([claim test](../container/install-release-manifest.claim.test.mjs)) See `SIGNING.md`.
- **The shipped payload is code only** — the `source.tgz` built by `scripts/build-agent-source.sh`
  contains no test files and no test-only helpers.
  ([claim test](../container/no-test-files-in-payload.claim.test.mjs))
- **The compiled browser UI is built in a job with no write access** — `source.tgz` carries the browser
  UI compiled by esbuild-wasm (`container/mobilebar/*.min.js` and `toolbar.min.json`), at the exact version
  and sha512 integrity `package-lock.json` pins, installed with no install scripts. The release workflow
  compiles it twice in a job that holds only a read token and requires the same bytes. The job that writes
  the release adopts the files only when their sidecar matches the parts being shipped and the sha256 of
  every file received. *Trust assumption:* the sidecar comes from the same job as the files, so this binds
  them to the shipped parts but cannot prove the compiler honest; rebuilding is how to check that.
- **The Linux helper binaries are built the same way** — `container/peercred/` holds a static
  `box-mcp-peercred` per architecture, compiled from `container/box-mcp-peercred.c` by a zig whose sha256
  `scripts/build-peercred.mjs` pins. A read-only job builds it twice and requires the same bytes. The
  release job adopts it only when its sidecar names that source, that zig version and each binary's sha256.
  The same trust assumption applies. Anyone can rebuild a release from its tag on Linux, after
  `npm ci --ignore-scripts`, with
  `TT_TOOLBAR_MIN=1 TT_PEERCRED=1 scripts/build-agent-source.sh` and compare.
- **Fail-closed defaults** — an empty allowlist denies every connection.
  ([claim test](../container/mobilebar/authz.claim.test.mjs)) A token that does not verify against the
  OIDC pin is refused rather than falling back to anything else.
  ([claim test](../container/mobilebar/oidc.claim.test.mjs)) A session issued before an active
  sign-out-all cutoff, or carrying no issue time while one is active, is rejected.
  ([claim test](../container/mobilebar/authz.claim.test.mjs)) A `relay.env` with a duplicate key, or
  any line that is not blank, a `#` comment, or `KEY=value`, does not parse, and nothing writes one.
  ([claim test](../container/mobilebar/relayenv.claim.test.mjs))
- **No inbound ports** — every listener the proxy opens is bound to `127.0.0.1`, except its control
  socket for local tools, which is a Unix socket in a 0700 directory, not a port.
  ([claim test](../container/loopback-bind.claim.test.mjs)) The generated `ttyd` service definitions
  carry no TCP address or port at all. ([claim test](../container/loopback-bind.claim.test.mjs)) The box
  dials **out** to `signal.<base>` for WebRTC signaling.
- **The terminal is a Unix socket, not a port** — ttyd runs `--writable` with no credential, so whoever
  can connect to it owns the shell. Loopback is **not** a credential: it keeps the network out, but any
  web page open in a browser on the box can open a WebSocket to `127.0.0.1` (WebSockets are not subject
  to CORS, and `--check-origin` is defeated by DNS rebinding), and so can any local process or other
  account. So ttyd listens only on a Unix socket — `/run/user/<uid>/termtether/ttyd.sock` on Linux (a
  systemd `RuntimeDirectory`; requires linger) and `~/.config/termtether/run/ttyd.sock` on macOS — in a
  `0700` directory owned by the box user, with the socket itself `0600`, and with no TCP listener.
  ([claim test](../container/ttyd-socket.claim.test.mjs)) A browser cannot dial a socket, and the
  directory mode keeps other accounts out; the socket's own mode is defence in depth, since some
  BSD-family systems have ignored socket modes. Moving an existing box to the socket never leaves, or
  puts back, a TCP listener: a terminal that cannot come up on its socket is reported down, not restored
  to the port. ([claim test](../container/ttyd-socket.claim.test.mjs))
  The one TCP listener no code can remove unattended is a Mac whose `io.termtether.term` LaunchDaemon
  predates the socket: that plist is root-owned and `update` never uses sudo, so it stays until
  `termtether repair` — and for the same reason no `--check-origin` or ttyd credential can be added to it.
  What `update` does replace is the command ttyd runs for each connection,
  `termtether-attach`: under a ttyd that is not serving a socket, or a parent it cannot identify, it
  opens a shell only for a one-time grant — a random name the proxy creates as a file in the `0700`
  `~/.config/termtether/ttyd-grants/` and passes as a url-arg, which the helper unlinks — so a web page's
  WebSocket to that port gets no shell. ([claim test](../container/ttyd-tcp-grant.claim.test.mjs)) A web
  page cannot create the file or guess the name, another account cannot write the directory, and a grant
  seen later in `ps` is already spent. Until a Mac has moved, `termtether doctor` still reports its
  terminal **red**, and `update` prints the same line.
- **termtether's own ttyd, and no distro package** — on Linux the terminal always runs termtether's
  pinned ttyd build in `~/.local/bin` (`container/ttyd-pin.sh`): upstream's 1.7.7 source with our
  flow-control patch, built reproducibly from pinned sources by `scripts/build-ttyd.mjs`. It ships inside
  the signed release tarball (`container/ttyd/linux-x64` and `linux-arm64`): the release builds it twice,
  compares the bytes, and adds it only if its SHA256 matches the one pinned in the tree, and a box checks
  it against the same pin again before it is made executable. A box downloads nothing for ttyd.
  The installer never installs the distro `ttyd` package and never changes a system service: Debian's
  package enables its own root `ttyd.service` (a `login` on `127.0.0.1:7681`), so a box that already has
  it keeps it exactly as it is, and an older termtether's mask stays in place. termtether's terminal is a
  user unit on a private Unix socket, so the two never meet; `termtether doctor` mentions a running distro
  service in one informational line. Every install and update moves the terminal onto the release's pin,
  and puts the previous unit back if the pinned build does not come up. The pin is bumped every sprint. A
  machine with no pinned build (not x86_64 or aarch64), or a source checkout with none, uses a ttyd already
  on it that passes the version floor and the socket probe, and otherwise the install stops.
  ([claim test](../container/ttyd-pin.claim.test.mjs),
  [acquisition table](../container/ttyd-acquire.claim.test.mjs))
- **Nothing installed without the owner's yes** — system packages (or Homebrew) and Node.js are
  installed only on a yes: at the installer's prompt (read from `/dev/tty`, so a piped `curl … | bash`
  from a terminal still asks), or `TERMTETHER_YES=1` for that run. Node.js goes through the same gate in
  `container/node-runtime.sh`. With nobody to ask and no flag, a fresh install names what is missing and
  stops, `update` installs nothing and warns, and the unattended auto-update never prompts.
  ([claim test](../container/ttyd-acquire.claim.test.mjs)) termtether's own pinned ttyd on Linux arrives
  inside termtether's release, like its vendored `node_modules`, so it needs no separate yes. A Mac uses
  the box's or Homebrew's ttyd. `doctor` shows a missing prerequisite red.
- **One terminal per unix user** — the ttyd daemon spawns the shell as a single fixed user, so a proxy
  pointed at another account's ttyd would authenticate the right person and then give them the wrong
  user's shell. Each user's socket lives in that user's own directory.
  ([claim test](../container/ttyd-socket.claim.test.mjs)) The macOS installer reuses an existing
  terminal daemon only when it already runs as the installing user, and refuses rather than guessing
  when it cannot tell. ([claim test](../container/macos-ttyd-per-user.claim.test.mjs)) `termtether
  doctor` `stat`s the socket and its directory and reports any other owner, a loose directory, or a
  terminal still on TCP; see `MULTI-INSTANCE.md` for the remediation.
- **Box identity, checked by the client** (`verifyBox` in `bootstrap.js` and `_verifyBox` in
  `ctrl-tunnel.js`, which checks every attached peer and every challenger) — before the browser speaks
  DTLS to a box it requires, together: every `a=fingerprint` in the answer SDP to equal the one the box
  signed; an ECDSA-P256 signature over that fingerprint bound to a nonce the client sent; a per-handle
  key pin that must match on every visit after the first; and, when the attestation names a gist, that the
  key is the one that gist publishes for the expected owner. Omitting the gist is not a refusal when no
  owner is stored: a matching pin is accepted. If this browser still remembers a gist id for that pinned
  key, that gist is fetched. If an owner is stored and no gist id is, the client lists that owner's
  public gists and applies the same rules before it accepts. A remembered id that 404s gets the same
  list, so the outcome depends on what the owner published and not on what the browser remembers: no
  attestation gist on that account drops the owner anchor and accepts the pin, this key in a new gist
  re-anchors to that id, and another key is `gist-key-mismatch`. A gist that lists another key is
  `gist-key-mismatch`. An attested gist that 404s still fails closed. A
  failed signature, fingerprint, or pin check refuses the box, and a malformed attestation or poisoned
  browser storage fails closed rather than throwing.
  ([claim test](../container/mobilebar/verify-box.claim.test.mjs)) The fingerprint the Trust prompt and
  its QR show is derived by the client from the key it verified, never taken from the box's `fp` field,
  and an attestation whose `fp` differs is refused, in both verifiers
  ([claim test](../container/mobilebar/verify-box.claim.test.mjs)). See "Box key revocation" below for
  how fresh the gist check is.
  A device revoke moves the box to a new origin with empty storage. The kernel at
  `sh.<base>` keeps a public per-handle anchor: the key and owner that the handle's own frame last saw
  GitHub confirm live. That anchor replaces the Trust click only when all of these hold: this origin
  holds no pin, the presented key is exactly the anchor's key, a live gist fetch in this same
  verification confirms it, and the gist owner is the anchor's owner. The app then shows the "You're
  connecting to <owner>'s box" notice. If the key differs from the anchor, the user gets the key-changed
  prompt. A failed, cached or stale gist check, or a different owner, gets the ordinary prompt.
  **Limitation:** the kernel is CDN-served and cannot attest itself, so whoever can change the kernel's
  bytes can forge an anchor. That is not a new power: the same party can already serve a modified
  bootstrap to a fresh origin, the stub TOFU this document accepts. **Mitigations:** the anchor only
  ever skips the Trust click for a key that a live gist fetch confirms in the same verification, it
  never overrides a pin the origin already holds, and the owner's name stays on screen.
  ([claim test](../container/mobilebar/verify-box.claim.test.mjs))
  A pairing link is `https://sh.<base>/<handle>#ttk=<43 base64url chars>` (`termtether identity --pair`).
  It carries that fingerprint and nothing else. With no pin on this origin, a match against the key
  that answered pins it and skips the Trust prompt; a mismatch refuses with no Trust button and writes
  nothing. An owner login still requires the live gist check first, and a kernel anchor that says the
  key changed is still the key-changed prompt. A pin this origin already holds wins: the link cannot
  replace it. Before connecting, a browser that already has a pin compares the link to that pin. A
  match shows the six words and continues; a mismatch stops, leaves the pin, and points at Settings →
  Forget this box. Forget clears this origin's pin and owner anchor, and the kernel record
  `tt_anchor:<handle>` for the frame that asked, and no other handle. Settings → Verify this box
  reloads into the bootstrap with `#ttv=1`. The bootstrap shows the pinned key's words; the toolbar
  does not choose them. The six words are the BIP39 list embedded in the pinned bootstrap, the same
  list the box prints. A stub served to one browser can ignore `#ttk=` — the same stub TOFU. The
  box's hash check of the stub catches a copy swapped for everyone, not a single target.
  ([claim test](../container/mobilebar/bootstrap-ttk.claim.test.mjs),
  [claim test](../container/mobilebar/verify-box.claim.test.mjs))
- **Bootstrap pin** (`container/mobilebar/bootstrap-pin.mjs`) — on by default for every listed tier
  (`termtether.io`, `qa.termtether.io`, `*.termtether.dev`, `termtether.test`). The per-tier table
  (`container/mobilebar/tier-policy.mjs`) is the one place a tier differs. A base it does not list is
  self-hosted: no release publishes a pin for it, so it is **not pinned**,
  and the proxy warns at every start and `doctor` shows a ⚠ line saying so. `TT_BOOTSTRAP_PIN=1`
  enforces a pin anywhere. qa publishes no pin yet, so a qa box refuses every new peer. The opt-out
  `TT_BOOTSTRAP_PIN=0` is refused on `termtether.io`, `*.termtether.dev` and qa, and honoured on the
  test tier and self-hosted bases; the proxy and `doctor` say so whenever it is in force. A pinned base with no pin for it refuses every new peer and
  says why at start. ([claim test](../container/mobilebar/bootstrap-pin.claim.test.mjs)) When
  enabled, the box fetches the live stub (`https://sh.<base>/` and `/assets/bootstrap.js`) on admit and
  refuses the peer if a SHA-256 is not in the expected set shipped in the signed agent, or if the fetch
  fails. ([claim test](../container/mobilebar/bootstrap-pin.claim.test.mjs)) The set holds at most two
  hashes per path (`{new, previous}`, the routine publish window), a box reads only its own tier's
  entry, and an update channel for another tier does not enforce this tier's pins.
  ([claim test](../container/mobilebar/bootstrap-pin.claim.test.mjs)) The client reporting its own hash
  is not used. A URL `TT_CHANNEL` selects the update fetch origin on **macOS only**; on Linux,
  `termtether update` always re-runs the locally pinned installer, which fetches
  `https://<RELAY_BASE_DOMAIN>/install` and ignores `TT_CHANNEL` (`doctor` notes this when one is set).
- **Stale trusted copy** (`bootStaleCard` in `bootstrap.js`) — a browser's trusted copy that fails the
  box identity check while the origin serves another `/` or `/assets/bootstrap.js` shows the manual
  "Bootstrap changed" card with every changed hash, and adopts nothing without the owner's Trust. This
  is reachable by anyone who can fail an offer and serve other bytes, so the card asks the owner to
  compare the hashes with the release's `bootstrap-pin.json` first. It is shown only for failures a
  protocol change can cause (for example `malformed`, `no-attestation`, `nonce-missing`, a gist-shape
  reason). A bad signature, fingerprint, DTLS or nonce (`bad-sig`, `fp-mismatch`, `dtls-mismatch`,
  `nonce-mismatch`), and a key GitHub refused (`gist-key-mismatch`, `owner-mismatch`), keep the failure
  card: a legitimately newer box cannot produce them, so they point to tampering.
- **Local-only mode** (`termtether local on`, `container/mobilebar/local-server.mjs`) — off unless
  the box user turns it on. Its listener binds the loopback addresses only, `127.0.0.1` and `::1`, never
  `0.0.0.0`, `::` or a LAN address, and is separate from the proxy's own listener and gate. It holds the
  port on both, because the install's name resolves to either: if another process holds the port on
  either address, local mode does not start, `local on` fails, and `local open` refuses to hand out a
  link unless every loopback address that answers proves it knows the token. It serves only requests whose `Host` is exactly
  this install's random name, `tt-<random>.localhost:<port>`, picked once at `local on` and kept. Any other
  `Host`, `127.0.0.1` and `localhost` included, gets a page that says to run `termtether local open` and
  nothing else, which also shuts out DNS rebinding. A request with an absolute-form target or a second
  `Host` header is refused before that check. The name is not a secret: it is in the browser's command
  line, which other local users can read. It keeps web pages and rebinding out and scopes the cookie;
  the token and the session are what keep other local users out. There is no sign-in and no Origin check; the one gate
  is a token in a 0600 file, so only a process running as the box user can mint a link. A link carries a
  one-time code in its fragment, never the token. Redeeming it starts a browser session: an HttpOnly,
  SameSite=Strict cookie holding a random id for 30 days. Only an HMAC of the id under the token and a
  start key is stored, so a session belongs to one token generation and `rotate` ends it even if it races
  a redeem. The start key is drawn fresh, in memory only, every time the listener starts, and the session
  file is deleted at the same moment, so every proxy restart signs the browser out of local mode: the page
  says to run `termtether local open`. A cookie collected by a process that held the port while the proxy
  was down (a restart, an update, a crash) therefore opens nothing once the proxy serves again, and the
  previous start's key exists nowhere, on disk or off it. The cookie
  is host-only on the install's name, so the browser never sends it to another listener on `127.0.0.1`.
  Browsers ignore the port when they send cookies, so a listener on another port of that same name would
  receive it; nothing on the machine links there.
  Every other route refuses a request with neither the token nor a live session, and
  `termtether local rotate` and `local off` end every session. No answer carries a CORS header.
  `termtether local open` hands out a link only after the listener proves it knows the token.
  ([claim test](../container/mobilebar/local-server.claim.test.mjs))
  When the listener cannot bind a loopback address at startup, every session is ended before anything
  else, because the browser sends the cookie to whatever answers on that name and port. A process that
  held the port only between two starts and let go in time is covered by the per-start key above.
  `local rotate` also ends every link not yet opened.
  The terminal is signaled on the same listener: `POST /__local/rtc/offer`, behind the same gate, answers
  a WebRTC offer with no STUN or TURN server (`iceServers: []`) and returns a ticket bound to that offer's
  DTLS fingerprint and to the token. The peer's ctrl channel must present that ticket as its first
  message, once; the terminal is held until it does, and anything else closes the peer. The page never
  holds the token. An offer is answered only under the token its credential was admitted with: the gate
  runs again when the request body has arrived, before the ticket is issued and when the ticket is
  presented, so a request held open across `local rotate` or `local off` gets nothing. `local rotate` and
  `local off` close every open local terminal within two seconds.
  ([claim test](../container/mobilebar/local-rtc.claim.test.mjs))
  `GET /__local/app` is the page that sends that offer, behind the same gate. It is the box's own
  terminal document. The toolbar it loads is the one the paid listener serves, from this listener, and
  it is not a new bundle part. `/__local/app.js` runs first and is not a toolbar part. It does not read
  the token or the cookie. It stores the box's public identity key, the four public JWK fields and
  never the private key, as the empty-handle pin, so the existing verifier accepts this box without
  GitHub, and the signature check still runs. It posts the offer to `/__local/rtc/offer` and builds
  the peer with no ICE server. The ctrl channel's first message is the ticket from the answer. The
  app page allows the terminal's inline scripts (`script-src 'self' 'unsafe-inline'`, with no hash,
  because a hash would turn that allowance off) and `connect-src 'self'`. It sets no id host and no
  signal host, and it registers no service worker. `/` and `boot.js` stay on the strict policy and
  still hold no credential: a redeemed session navigates to `/__local/app`.
  ([claim test](../container/mobilebar/local-page.claim.test.mjs))
  The subject is `local:owner`, with the owner role only while this listener serves. The hosted allow
  list drops every subject that starts with `local:`, whatever the owner, allow-list or share settings
  say, so no hosted sign-in is admitted as it. "Sign out all devices" also ends every local session,
  unopened link and open local terminal, before the hosted service is asked and whatever it answers.
  ([claim test](../container/mobilebar/local-paid-boundary.claim.test.mjs))
  *Not covered:* while the proxy is down, a process that takes the port receives whatever the browser
  sends there in that gap, which is the session cookie of a start that has already ended. It cannot
  use it, but it can answer the browser, so the page it shows in that gap is its own.
  *Disclosed scope:* anyone who can reach the port with a valid link, token or session cookie gets the
  box user's shell. Tunnelling the port off the machine exposes it, and that exposure is the user's own.
  Safari resolves `*.localhost` only on macOS 26 or later; on an older macOS, local mode needs Chrome,
  Firefox or Edge. It never falls back to `127.0.0.1`.
## What a session grants (scope of trust)

A valid session is **shell-equivalent**, not "view-only." Beyond the terminal, the proxy exposes
authenticated file operations that intentionally act on arbitrary resolved paths — directory listing,
download, zip, and upload (`serveLs` / `serveDownload` / `serveZip` / `serveUpload`, including
`?dir=<absolute-path>`). Anyone who can open your terminal can already run any command as the box user,
so these do not widen the trust boundary — but they mean an **extra allow is full box access**, not a
scoped view. Allow a handle only to people you would give a shell.

The one exception is a share with the `read-only` role (`termtether share add <who> --role read-only`).
That guest can watch the terminal and nothing else: the box refuses their keys, paste, resize, voice,
approvals, file routes and forwarded ports, and tmux attaches them with its `read-only` flag. See
`SHARING-LOCKDOWN.md`.

If you want to share more narrowly, run the box as a dedicated, unprivileged user with only the files
that user can reach, and/or scope what a session can do at the OS level (a restricted account,
containerization, or a chroot/`$HOME`-jailed deployment).

**`TT_FS_JAIL` (opt-in, default off).** Set `TT_FS_JAIL=1` in the box's operator env (`site.env` in the
config dir on Linux, which the systemd unit loads; the launchd plist's environment on macOS). The jail
applies to every file API — list, download, zip and upload, and any write/rename/mkdir/delete/move route
added later (that route wiring is not covered by a claim test). It is off
unless set to a recognised true value, and it is read from the process environment only — never from
the box panel's settings, which are written through the same session the jail exists to limit.
([claim test](../container/mobilebar/fs-jail.claim.test.mjs)) With it on, a client path whose
**resolved real path** is not `$HOME` or under it is refused with a `403`: `..` traversal, a symlink
inside `$HOME` pointing out of it, a dangling symlink, and a `$HOME`-prefixed sibling such as
`/home/alice2` are all refused. ([claim test](../container/mobilebar/fs-jail.claim.test.mjs)) Under the
jail `zip` stores symlinks as links rather than following them, and files are opened so that a path
component swapped for a link after the check is refused on the opened descriptor.
([claim test](../container/mobilebar/fs-jail.claim.test.mjs)) *Disclosed limits:* listing and the
archiver's directory walk are path-based and keep a residual race that needs a local writer; hard links
inside `$HOME` to files outside are OS-level and not covered; an upload folder outside `$HOME`
(`UPLOAD_DIR`, or the Upload folder setting) is refused under the jail too; `/files/<name>` serves only what the owner put in `~/shared` with `dl`, so it is
owner-curated rather than jailed. The jail narrows the file routes only: **the terminal still reaches
whatever the box user can**, so it limits the damage of a session bug in the file APIs, not what a
valid session can do.

**Optional parts add only owner-only things, and only on the dev tier.** The box can load optional parts
through one loader (`container/mobilebar/private-parts.mjs`). A box whose base is not the dev tier
(`termtether.dev` or a subdomain of it) loads none, whatever its settings or environment say, and a box
with no parts runs exactly as it would without the loader. A part's routes are refused for a co-owner,
a standard or read-only guest and the box MCP before its code runs; its settings are off by default, and
only the owner can change them (not a co-owner, a guest or an agent, by the settings route or by an
import); its events reach only the owner's streams. A part that fails to load is skipped
and adds nothing. ([claim test](../container/mobilebar/private-parts.claim.test.mjs); the refusals before a
part's code runs: [owner-guard claim test](../container/mobilebar/owner-guard.claim.test.mjs))

## Shell Talk

Shell Talk is an owner-triggered request on the terminal. When you use it, the box sends the active
pane's last 8000 characters or fewer, with your request, to a Claude model through `claude -p`
with tools off. Before sending, it replaces common secrets with `[redacted]`. This is
best-effort pattern matching, not a guarantee: it covers assignments whose name ends in words such as
password, token, secret, key, auth, credential or dsn, a PEM private key, AWS access key ids, GitHub,
Slack, Stripe-style and `sk-` keys, JWTs, Bearer and Basic authorization headers, and a password in a URL. A secret in any other
shape is sent with the rest of the pane, so do not use Shell Talk on a screen that shows one. The box
never runs the suggested command: it is returned as text, flagged when it looks dangerous, and a reply
that is not a single plain command (including any control character other than tab, or a bidi control) is refused.

## Box key revocation, and how stale the gist check can be

If a box's private identity key is stolen, the remediation is to **republish the gist with a new key**
(and re-run `termtether login` on the box). That gist is the only revocation channel the browser has:
an attacker holding the stolen key can still produce a valid attestation over *their own* DTLS
fingerprint, and a client that already pinned that key will accept the signature and the pin. Only the
published key can reject them, which it does as `gist-key-mismatch`. Leaving the gist out of the
attestation does not skip that check when this browser has seen the gist id. It also does not skip
it when an owner is stored and no gist id is. The client then lists that login's public gists on
`api.github.com` (two pages, at most six unlabeled `data.json` files, the file the box publishes).
The login and the gist id are checked and escaped before they enter the URL, redirects are not
followed, and a body over the size cap is not parsed. This key accepts and the id is stored, including
when an earlier file on that account is another box's key. Another key, and no file with this key, is
`gist-key-mismatch`. A later failure after another key was already seen is the Trust prompt, not a
stale accept. No such gist, or a 404 for a missing account, drops the owner anchor and accepts the
matching pin. The same list runs when the stored gist id itself 404s and an owner is stored: the owner
may have deleted that gist (`termtether verify delete`, or on github.com) and published a new one. This
key in a new gist is accepted under its new id (a live fetch of that id confirms it first), so an owner
who deleted and republished still verifies. Another key is `gist-key-mismatch`, and the anchor stays.
A 404 on the stored id alone never drops the anchor. Neither does a 404 while the stored owner differs
from the owner the page names: that is not a missing owner, so it fails closed (`gist-unreachable:not-found`)
and keeps the anchor and the id. Any other HTTP status does not drop it either. A list that runs out of that bound, a login that is not
a GitHub login, or a body over the cap, is the Trust prompt and keeps the anchor. An unreachable or
rate-limited list uses the 7-day and 24-hour bounds below, and is the Trust prompt when those do not
apply. A gist id stored while that list is in flight is kept. A pin or anchor that changed during the
list is not replaced by the late result. None of those cases accepts without asking GitHub or showing
the prompt. With no stored owner, a matching pin still accepts an omitted gist.
([claim test](../container/mobilebar/verify-box.claim.test.mjs))

The gist is fetched from `api.github.com` unauthenticated, and that budget is small and billed per
source IP, so on a shared NAT it is routinely spent by other people. The client therefore does not
fetch on every attempt. What it does instead, and the exact limits:

- A live confirmation for one `(handle, key, gist id)` triple is memoized in `sessionStorage` for at
  most **one hour**, and the memo is usable only on a box whose key pin already matches — never for a
  first connect or a changed key. ([claim test](../container/mobilebar/verify-box.claim.test.mjs)) It
  can never decide a Trust prompt either: those always fetch.
- The gist id from that confirmation is also stored on the device (`tt_gistid:<handle>`, the key id and
  the gist id only) so it outlives the tab. It is written when that check accepts. A key this browser
  has not pinned, a gist owned by someone else, and a fetch that never reached GitHub, do not replace it. When a later attestation names
  no gist, the client fetches that id. When no id is stored and an owner is, the client recovers one
  by listing that owner's public gists and stores it only if the published key is this key. A stored id wins over a different id still sitting in this tab's
  session. The id is removed when that gist 404s and the owner's list has no attestation gist (or no owner is stored), when the recovered list has no attestation gist, and when the user forgets the box. It is replaced when it 404s and the list publishes this key under a new id. A mismatch or a
  key-changed prompt leaves it in place, so the next omitted gist is still checked.
  ([claim test](../container/mobilebar/verify-box.claim.test.mjs))
- If the fetch is attempted and fails for a reason that says nothing about the key (rate limit,
  secondary limit, timeout, network, GitHub 5xx) **and** the pin already matches **and** a previously
  confirmed owner is remembered for that handle, the connection proceeds. A **404** or a plain **403**
  on a gist the attestation named fails closed. A **404** on a gist id the client remembered, when the
  attestation names none, is checked against the stored owner's public gists before anything is dropped.
  Only when that account publishes no attestation gist was verification withdrawn: the owner anchor is
  dropped and the matching pin is accepted. Another key there is `gist-key-mismatch`, so deleting the gist
  and publishing a new key revokes the old key as surely as republishing the same gist (a PATCH that keeps
  the id) does. An unreachable list keeps the anchor and uses the bounds below or the Trust prompt.
  ([claim test](../container/mobilebar/verify-box.claim.test.mjs))
- The memo is dropped on a changed key or an owner mismatch.
  ([claim test](../container/mobilebar/verify-box.claim.test.mjs)) It is also dropped on any Trust prompt.
  That drop does not remove the stored gist id.
- The "previously confirmed owner is remembered" fallback above is itself bounded. The client records
  the time of its last live confirmation of the pinned key, and takes the fallback only while that is
  under **7 days** old. A device with no such record (for example, right after upgrading) gets **24
  hours** from the first connect that needs the fallback. Past either limit the connection fails closed
  until one fetch to GitHub succeeds. A changed key or an owner or key mismatch ends the fallback the
  same way, and does not start a new 24 hours; forgetting the box erases the records. Both limits are
  read from the device's own clock, and a record stamped more than 5 minutes in the future grants nothing. ([claim test](../container/mobilebar/verify-box.claim.test.mjs))

**Revocation is honoured within an hour of republishing only while `api.github.com` is reachable.**
Someone who can block GitHub for a device (a network on their path, or a block they control) can keep a
revoked key accepted on a device that pinned it for at most **7 days** after that device's last live
confirmation (24 hours for a device with no earlier record, counted from its first connect that
needs the fallback). After that the device fails closed until one fetch succeeds. When GitHub is reachable the
bound is the hour: a bounded staleness is the deliberate cost, and it is the whole of it.
A remembered owner is a fallback on a failed fetch, never a replacement for one. The verifier reports whether a live fetch confirmed the key during this
verification. ([claim test](../container/mobilebar/verify-box.claim.test.mjs)) Correspondingly, the Trust
dialog claims "matches the key published on GitHub as *name*" only when a live fetch confirmed that key
during that verification; a memoized or remembered name is shown as exactly that, with the fingerprint
left for the user to compare against the box.

## GitHub verification

"Verify this box with GitHub" and Collaboration share one public gist of this box's identity key. On a box that has never published a gist, both are off until you turn one on. The first one runs a single GitHub device flow for the `gist` scope, publishes `{k, fp}` as `data.json`, and drops the token. The token is not saved. Turning the second one on reuses that gist and does not ask GitHub again, as long as the box knows the GitHub account's numeric id. The one case where it does not is below. Neither feature requires `termtether owner link`. An owner link, when you have one, has to be the same GitHub account.

The box keeps which features are on in a record, `github-identity.json`, mode 0600. It holds the login, the numeric GitHub id, the gist id and the list of features that are on. It holds no token. A box that published its gist before these toggles existed has no record yet, and what it reads as depends on the owner link:

- With an owner link, both features are on, using the owner link's numeric id.
- Without an owner link, verification is on and collaboration is off. The attestation carries the gist, as it always did on that box. Collaboration stays off because its same-owner rule needs the numeric GitHub id, and this box does not have one. Turning collaboration on there runs one `gist` device flow to learn the id from the approving account, then writes a full record with both features on. If the gist is still there it is updated in place, so the approving account has to own it. If GitHub refuses the update, nothing is written. `termtether verify on` on this box reports verification as already on and does not ask GitHub.

Writing the record ends that inference, and turning either feature off writes it. A record written by turning a feature off in that gist-only state has no numeric id (`github_id: null`). Such a record can list verification but never collaboration. Turning on a feature that such a record does not list runs the device flow, which learns the id. An empty feature list is a real record: both features are off and the gist may still be up. A record that is present but not trusted (a symlink, another owner, group- or world-writable, malformed, or containing a token) reads as both features off. The 2026.11.1406 agent does not accept a record with no numeric id, so after a downgrade to it both features read off and the attestation omits the gist. That agent also read a gist-only box with no record as both features off, and `termtether verify off` there wrote no record. Updating such a box puts the gist back on the attestation. Run `termtether verify off` again to keep it off.

While verification is on, the box includes the gist id in the attestation a browser reads, so a browser can recognize this box from that public gist instead of asking you to trust the key. That is also how you revoke a stolen key: publish a new one. While verification is off, the attestation omits the gist. Collaboration's hello still carries it while collaboration is on. Turning one feature off leaves the gist up while the other is on. When both are off, a terminal offers to delete the gist, which takes one more `gist` grant. Off a terminal, nothing is asked and the gist stays.

Three limits come with turning verification on:

- A browser that already pinned this box, and whose pin is the key in the gist, confirms quietly. A pin of a different key is still reported as a key change. Verification never silently replaces that pin with the gist key.
- A browser that has not pinned this box trusts the key the GitHub account publishes. Someone who takes over that GitHub account can publish a different key and impersonate this box to those browsers.
- The gist is public. It links this box's handle to the GitHub login.

## Design statements and trust assumptions

These describe the architecture and what we rely on. They are not unit-testable in this repository and
carry no claim link.

- The product data path is a **WebRTC data channel** (DTLS end-to-end, ICE then TURN). A cert-less box
  is fully functional over that path; there is no ACME cert requirement. The signaling Worker never sees
  terminal bytes; TURN relays ciphertext only.
- **The relay never sees your plaintext, and never decides who gets in.** Authorization is box-local
  (claims above); confidentiality is the WebRTC DTLS channel. Infra *does* still hand the browser the
  bootstrap stub (TOFU, then pin). A poisoned stub on first Trust, or a targeted MITM while the box sees
  a clean origin, is the residual — same shape as rubber-stamping an SSH host key, plus a
  network-fetched client. A pairing link's `#ttk=` check lives in that stub, so a stub aimed at one
  browser can ignore it. The box hash check catches a stub swapped for everyone, not that one target.
- **Automatic sign-in sends the tab to the id host and back, at most once per tab.** On a tier whose
  `/__origin-hash` answer turns it on, a box page with no token and no Access session asks the locator
  `sh.<base>` to navigate the whole tab to `id.<base>/signin-return`, where Access and GitHub can approve an
  already-authorized browser with no click. The id host's way back is computed from its own base and the
  checked handle, so it is never an open redirect, and no token is in either URL. It is skipped for a week
  after a box refused a token on that device, in the Android app, and after "Sign in with a different
  account". Details: [`web/README.md`](../web/README.md).
- Where we **do** trust infra: Cloudflare/CA/DNS for `sh.` and `id.`, GitHub + Access as the IdP,
  TURN/signal seeing metadata and ciphertext, the release signing key. Where we **don't**: Cloudflare
  swapping the session UI, granting a login, or reading the PTY.
- **With Chat on, signal holds your contact list and sees when you are online.** Chat is off by default.
  When it is on, a box registers up to 128 trusted contacts by GitHub id with signal, and signal keeps that
  list in its storage while the box's chat socket is open. If the socket ends without a close and the owner's
  box never opens the hub again, the list stays there. Signal also sees when an owner has a browser open,
  and the timing of each message and presence join. With "Share away status" on (the default), contacts
  are told idle and hidden-tab state; signal sees only when those changes are relayed. Message text and
  presence states stay inside the end-to-end channel. Details:
  [CHAT.md §2.3](CHAT.md#23-what-signal-sees).

## Box-side review findings

Scoped to code in this repo:

| # | Severity | Finding | Status |
|---|----------|---------|--------|
| B1 | Medium | Installer / `termtether update` ran unsigned remote code (integrity beyond TLS only). | **Fixed** — signed source + pinned key. ([claim test](../container/install-signing.claim.test.mjs)) |
| B2 | Medium | A compromised relay could mint a session for an already-authorized login (the box trusted whatever key the relay's JWKS served). | **Fixed** on the SaaS path by OIDC: the box verifies the IdP's signature, not ours. ([claim test](../container/mobilebar/oidc.claim.test.mjs)) Legacy `tt_session` keeps an install-time pin (`SESSION-KEY-PIN.md`). |
| B3 | Medium | In *terminate* mode (relay terminates TLS) the box had no independent check — it trusted the relay's gate, and the relay saw plaintext. | **Fixed** — the live path is WebRTC/DTLS and the box authorizes the peer itself; terminate/passthrough is retired. |

## Reporting a vulnerability

Please report security issues privately (a GitHub security advisory on this repo, or the contact in the
project profile) rather than a public issue. We aim to acknowledge promptly and coordinate a fix and
disclosure. Because the agent is open, we welcome scrutiny of exactly these mechanisms.

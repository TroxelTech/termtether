# TermTether authorization model

**Principle: the infra can DENY access but can NEVER grant it.** A box's authorized set is decided on the
box; upstream (our workers, the registry, even the identity provider) can only *remove* access, never *add* it.

As in `SECURITY.md`, every sentence that states a checkable security property ends with a link to the
`*.claim.test.mjs` that checks it. Unlinked text is explanation, a disclosed limitation, or a trust
assumption.

## Two independent layers: authN (who you are) vs authZ (may you use this box)

### Authentication — delegated to a third-party signer, verified by the box

The box does **not** trust a token *we* signed.

- The box verifies a **signed identity assertion from an OIDC issuer** against *that issuer's* public keys
  (JWKS), pinned to `TT_OIDC_ISSUER` + `TT_OIDC_AUD`; a token from another issuer, for another audience,
  or signed by another key is refused. ([claim test](../container/mobilebar/oidc.claim.test.mjs)) A token
  with no expiry, a non-numeric expiry, `email_verified:false`, or control characters in its identity
  claim is refused too. ([claim test](../container/mobilebar/oidc.claim.test.mjs))
  `exp`, `iat` and `nbf` must be JSON numbers (a quoted number is refused), and a token dated more than 5
  minutes ahead of the box's clock (60 seconds for `nbf`) is refused. Keep the box's clock synced: the box's
  log says when this is why a sign-in failed. ([claim test](../container/mobilebar/oidc.claim.test.mjs))
- A JWKS the box cannot refresh is trusted for at most 24h from the fetch that produced it; past that no
  identity verifies until a refresh succeeds, so a key the issuer rotated out stops working.
  ([claim test](../container/mobilebar/oidc-jwks.claim.test.mjs))
- **SaaS default IdP = Cloudflare Access** (Access federates to GitHub and issues a verifiable JWT). This
  does **not** use a Cloudflare Tunnel / `cloudflared` — Access here is *only* an IdP in front of a sign-in
  Worker. A tiny Access-gated Worker wraps the Access JWT with a handle claim (`hdn`, `typ=tt-hdn`). On a
  box with the handle-bind key pinned, a wrapper minted for handle A is rejected by box B even if the email
  is allowlisted, a raw unwrapped Access JWT is rejected, and rewriting `hdn` without the bind key breaks
  the signature. ([claim test](../container/mobilebar/oidc.claim.test.mjs)) *Disclosed:* with no key
  pinned, a wrapper minted for another box is accepted on its inner token alone.
  ([claim test](../container/mobilebar/oidc.claim.test.mjs)) So a pinned key is not infra's to remove:
  a background `update` or `doctor` whose `/__authz` OIDC answer carries no key keeps it (an answer with
  no OIDC block changes nothing). Only a `login` started by hand on the box (it completes a GitHub device
  flow first), or a hand-started run with `TT_PIN_FROM_AUTHZ=1` in its environment, clears or replaces it.
  Neither of those runs can happen inside the unattended auto-update (`TT_AUTO_UPDATE`): it ignores the
  opt-in, and it never starts the sign-in that `update`/`doctor` otherwise offers on a terminal when the
  owner needs re-pinning; it prints the `termtether login` hint instead. A different key is adopted the
  same way: a background run refuses it and says so, and a deliberate rotation needs one owner `login`
  per box. That `login` still does not take `/__authz`'s word for a clear or a replacement: it needs
  `termtether login <handle> --accept-bind-change`, or `y` on its terminal. Without that the pin is kept,
  a warning is printed, and the login continues. Filling a key that was not pinned needs no extra
  confirmation (it only narrows what the box accepts). `TT_PIN_FROM_AUTHZ=1` on a hand-started run is the
  other confirmation and is not asked again. A clear says that handle-bind is off and that, unless the
  owner meant it, it is a possible control-plane compromise.
  ([claim test](../container/login-oidc-tofu.claim.test.mjs)) The box's own origin (`TT_HDN_AUD`, served as
  `/__authz` `oidc.hdnAud`) is held the same way: with the key pinned, a wrapper minted for any other origin is
  refused ([claim test](../container/mobilebar/oidc.claim.test.mjs)), and without `TT_HDN_AUD` only `hdn` is
  checked, which does not stop a replay from another box's page. A served origin is adopted on any run (a
  rotated origin label must move it), but a run served none keeps the pinned one and says so; only the same
  hand-started `login` or `TT_PIN_FROM_AUTHZ=1` run clears it, never the unattended auto-update, and `doctor`
  prints the origin the proxy enforces, or that none is pinned; on the run that pins, moves or clears it, it says
  the change applies after a proxy restart instead. The running proxy follows a served origin as
  well: a counted `/__authz` refresh (on a pinned tier, only one whose signed document verifies and is newer than
  the one held) may move it, only to `https://sec-<32 hex>.<this box's base>`, never clears it, and a
  `TT_HDN_AUD` set in site.env or the unit environment wins over it
  ([claim test](../container/oidc-pin.claim.test.mjs)).
  ([claim test](../container/login-oidc-tofu.claim.test.mjs)) Identity stays IdP-signed in
  the inner token, so the wrapper is deny-class: infra cannot forge an email.
  ([claim test](../container/mobilebar/oidc.claim.test.mjs)) The browser hands the wrapper to the box over
  the WebRTC ctrl channel. The terminal data path is P2P WebRTC and never transits Cloudflare.
- Identity on the SaaS path is `email:<verified addr>` (the claim Access actually signs). `github:<login>`
  remains a valid allowlist form for `TT_ALLOWED_SUBS`.
- **Open-core:** the box verifies *any* OIDC issuer; Access is just the instance the SaaS configures.
  Self-hosters point `TT_OIDC_ISSUER`/`TT_OIDC_AUD` at their own provider.

Who can forge / grant:

| Party | Forge an identity? | Grant box access? |
|---|---|---|
| Us (TermTether infra) | No — we do not sign identity tokens | No — authZ is box-local |
| The IdP (e.g. Cloudflare) | Yes (holds the signing key) | No — box still checks its local allowlist |
| CF-account / infra admin | Can loosen the IdP policy… | …still No — box only admits its local allowlist; `aud` change fails closed |
| Box owner | — | Yes — owner pin at `login` (plus their GitHub-verified emails once `owner link`ed), plus optional `TT_ALLOWED` |
| Attacker in the owner's GitHub account (linked box) | Only via the IdP, as any verified address they add | **Yes** — an address they add *and verify* joins the owner set at the next refresh (≤15 min). Revoking the app on GitHub then **freezes it in** (a 401 keeps the cache). Remedy: `termtether owner unlink` (or re-link) **on the box** |
| A non-GitHub IdP behind Access (CF admin adds one-time-PIN; a self-hoster's own OIDC IdP) | Yes, for any mailbox it can verify | **Widened** on a linked box: every *stale* verified address on the GitHub account (lapsed domain, old employer) is an owner login to whoever now holds that mailbox. **Safe with a GitHub-only IdP**: GitHub never asserts one account's verified email to another account |

- **Getting the token into the browser changes nothing above.** The page asks the id host for the
  wrapper in a popup, or first in a hidden frame when an Access session is still live. On a tier that turns
  on automatic sign-in, a page that gets nothing from the frame may also send the whole tab, once, to the id
  host, which signs it in through Access and sends it back to the handle's locator URL; the hidden frame
  then fetches the wrapper as before. That trip carries no token and grants nothing: the box still verifies
  every wrapper and decides who is allowed. See [`web/README.md`](../web/README.md).

### Authorization — box-local ALLOW, layered infra DENY

- **Owner** is pinned on the box (`TT_OWNER`) at `termtether login`: the IdP-verified identity that enrolled
  the box. The operator enrolling the box is physically the owner.
- **The owner pin is trust-on-first-use.** The owner `login` pins comes from the control worker's
  enrolment answer, i.e. from infra, so infra may choose it only on a box that has no owner yet. On a box
  that has one — the pinned `TT_OWNER`, plus every verified email and the `github:<id>` of a linked
  account — a re-login naming the **same** owner changes nothing, while one naming a **different** owner
  is refused before anything is written, leaving `relay.env` byte-identical.
  ([claim test](../container/login-owner-tofu.claim.test.mjs)) Only a person on the box can move the pin:
  `termtether login <handle> --accept-new-owner`, or `y` to the `[y/N]` on a terminal; accepting on a
  linked box removes a GitHub link that does not cover the new owner, and fails closed if it cannot.
  ([claim test](../container/login-owner-tofu.claim.test.mjs)) A box that already holds a device
  credential but has lost its pin must also be confirmed on the box.
  ([claim test](../container/login-owner-tofu.claim.test.mjs)) *Known side effect:* infra supersedes the
  handle's previous device when it authorizes, before the box can see the owner it names, so after a
  refusal the box's old enrolment is superseded — make it live again from the dashboard, or re-run
  `login`.
- **Enrolment by one browser approval, owner claimed first**. Against infra
  that serves `/__enroll/*`, `login` decides the owner it claims **before** it asks infra for anything:
  `--owner <email>` (or `TT_OWNER` in the environment, on a fresh box only), else the pinned owner, else nobody. A claim that
  differs from the pin needs `--accept-new-owner` or `y` on the terminal, and is otherwise refused with
  nothing written and infra never contacted; an accepted change is sent as `change_from`. The approve page
  blocks any approver other than the claimed owner, and the box checks infra's `approver` against its own
  claim again, refusing and writing nothing on a mismatch. With no owner and no pin, a terminal confirms the
  approver after approval (`n` saves nothing); with no terminal the login is refused with the command to
  run. Infra without the endpoints (`/__enroll/start` 404) gets the device-code flow, unchanged.
  ([claim test](../container/login-enroll.claim.test.mjs))
  `termtether enroll` (a dashboard setup ticket) gets an `owner_hint` from infra's redeem answer. That
  hint is not a person naming the owner: on a box with no owner pinned it is claimed only after the
  installer's question on the terminal, naming it ("Only <email> will be able to open it through TermTether (local and SSH logins are not
  changed). Continue? [y/N]", where Enter is no), and with no terminal the enroll is refused with `enroll --session --owner <email>` before
  anything is started. `--owner` (or `TT_OWNER` on a fresh box) wins over the hint, and on a pinned box
  the hint meets the same `[y/N]` replace question as `--owner`.
  ([claim test](../container/enroll-owner-hint.claim.test.mjs))
- **Re-enrolment retires only this box's previous session, and only after the new credential is saved.**
  The poll carries a proof over `tt-enroll-v1` and the request id under the box's own key; the private
  key stays on the box. Login creates a missing identity file before the poll, and that poll carries the
  proof. A present file that cannot be read is left in place, and that poll is the request id alone.
  A same-box re-enrolment, once the new credential is saved, calls auth `/__device/retire-previous`
  with that new credential and says the previous session of this box was revoked. If that call fails, the
  line says the previous session is switched off and will be revoked on its own later, and does not say it
  was revoked. Another box is not retired; the line says it may still be running and how to bring it back.
  A refused approval (an approver outside the pin) writes nothing and does not retire, so the old
  credential stays. An unknown row is not retired and is reported as an unknown box. A legacy row is
  not retired and keeps the older superseded-box line.
  ([claim test](../container/login-reenroll.claim.test.mjs))
- **The OIDC trust root is pinned, and a change needs a yes on the box.** `TT_OIDC_ISSUER` /
  `TT_OIDC_AUD` decide whose tokens count as the owner, and they also arrive from infra (`/__authz`).
  On `termtether.io` and `termtether.dev` that first pin must equal the pair baked in the signed agent;
  a different pair is refused and nothing is written. An absent handle-bind key on those bases is filled
  only from that same bake, including on a background update. Self-host bases stay trust-on-first-use.
  ([claim test](../container/saas-oidc-pin.claim.test.mjs)) The bake (`container/mobilebar/saas-oidc-pin.mjs`)
  is the public SaaS sign-in issuer and one Access audience per tier.
  A re-login offering **different** values — issuer or aud alone — is refused, keeps both pins, and
  adopts neither value, unless confirmed on the box with `termtether login <handle> --accept-new-oidc` or
  `y` to the `[y/N]`; `--accept-new-owner` alone does not confirm it.
  ([claim test](../container/login-oidc-tofu.claim.test.mjs)) A background `update` or `doctor` may never
  establish or change the trust root; only an owner-authenticated `login` may.
  ([claim test](../container/oidc-pin.claim.test.mjs)) `TT_PIN_FROM_AUTHZ=1` (headless first enrolment)
  is read from the process environment only, never from `relay.env`, and for the owner and the
  issuer/aud only ever establishes a first pin. ([claim test](../container/oidc-pin.claim.test.mjs)) If
  another command pins an owner after that run saw none but before it takes the config lock, that owner
  stays and the `/__authz` answer is not written.
  ([claim test](../container/ensure-config-owner.claim.test.mjs)) For
  the handle-bind key it also lets that run replace or clear a pinned key, so it is ignored under the
  unattended auto-update (`TT_AUTO_UPDATE`) for every pin, which also drops it from its environment.
  ([claim test](../container/login-oidc-tofu.claim.test.mjs)) After a refused change the box is **not
  serving** until its proxy restarts (infra superseded the old enrolment when the code was approved); the
  refusal says so and prints the restart command, and a restart brings it back on the kept trust root.
  ([claim test](../container/login-oidc-tofu.claim.test.mjs))
- **Prompts and refusals show infra's values escaped.** The `[y/N]` questions and refusals print an owner,
  issuer or aud that came from infra; anything but visible ASCII (a terminal escape, a C1 control, a bidi
  override, a look-alike letter, a space) is shown JSON-style, in quotes with `\uXXXX` escapes, so it
  cannot redraw the line to look like the pinned value.
  ([claim test](../container/mobilebar/untrusted-text.claim.test.mjs)) The `termtether` CLI shows these
  values of infra's the same way: `login`'s device-code or approve URL, code, approver and failure reason; the owner it pins,
  changes or adopts; the issuer, aud and origin `update`/`doctor` pin or refuse; the pinned owner and
  origin as `doctor` and `update` print them back, and the pinned owner as `status` prints it back
  (`status` does not print the origin); and a `cert` order's error body. A `/__authz` or cert-order body
  that is not JSON is not printed: the line is a fixed message, not the body. If the
  escaping module cannot load, `login` refuses to start and other runs print a placeholder, never the
  raw value.
  ([claim test](../container/login-oidc-tofu.claim.test.mjs))
- **`login` checks the box before it asks for a code.** Approving the code supersedes the handle's live
  box, so `login` refuses up front — nothing started, the current enrolment still live — when it could
  not save the result: a `relay.env` that does not parse (including one with a duplicated key), a handle
  `relay.env` cannot hold, or a config directory this user cannot write.
  ([claim test](../container/mobilebar/login-preflight.claim.test.mjs)) Which duplicated line was meant
  is not `login`'s call: remove the line you do not mean and run it again.
- **Allow** = `{TT_OWNER} ∪ {GitHub-verified owner emails} ∪ TT_ALLOWED_SUBS ∪ shares.json`. Default (no
  `TT_ALLOWED`, nothing shared) is **owner only**. ([claim test](../container/mobilebar/authz.claim.test.mjs))
  Dashboard "grants" are **not** the live allow list.
- **Same-handle sharing is box-local.** `termtether share add|rm|ls <email:x|github:x>`, or the owner-only
  Settings → Share with in the client, writes `${CONFIG_DIR}/shares.json` (0600) on the box; infra never
  grants. The box reports the list's `email:` entries and its owner's `email:` identities to infra's
  deny-only share mirror (`share-report.mjs`; `github:` entries stay on the box).
  Once the owner has run `owner link`, the same report also carries `github_id`: the owner's **numeric
  GitHub user id**, copied from the owner file (never the token, never anything else from that file). Infra keeps the owner tags only when that id matches the account the
  box enrolled with. The report also carries `guest_roles`, each reported guest's share role
  (`co-owner`, `standard` or `read-only`), for display only: infra labels "Shared with me" with it
  and never authorizes on it; the box resolves every role itself. Infra stores keyed tags of the addresses, and can use them only to refuse a
  stranger and to list "Shared with me"; nothing infra holds can add anyone. A malformed, symlinked, unopenable, foreign or
  group/world-writable `shares.json` grants nobody and is never silently overwritten.
  ([claim test](../container/mobilebar/share-store.claim.test.mjs)) The proxy re-reads the file when it
  changes (no restart), and removing a guest closes that guest's open terminals, ctrl channel and event
  stream before the change is acknowledged. ([claim test](../container/mobilebar/share-routes.claim.test.mjs))
  ([claim test](../container/mobilebar/live-revoke.claim.test.mjs)) A **standard** guest (the default, and
  every share made before roles) has **full access** and runs as the owner's Unix account and tmux session. A
  **read-only** guest can watch every workspace but has no input path, no file browse or
  download, and no forwarded HTTP; it is the one enforced guest boundary. `co-owner` is stored but not offered
  in the client; like standard, it is a shell as the owner and not isolation. A `TT_ALLOWED_SUBS` guest with
  no share entry is standard; a share caller whose entry is gone, or whose stored role is unknown, is
  read-only. Removing a guest cannot undo
  anything they did or set up while they had a shell. The email form matches only the address the guest's
  sign-in asserts (their **primary** verified GitHub email); a `github:<login>` share follows a login that
  can be renamed or re-registered, so prefer email. See `SHARING-LOCKDOWN.md`.
- **Owner vs guest.** The **owner** is `{TT_OWNER} ∪ {GitHub-verified owner emails}` — never a share.
  `TT_ALLOWED_SUBS` entries are **guests** once an owner is pinned, and stand in for the owner only on a
  box with no owner identity at all (owner bootstrap).
- **Every verified GitHub email is the owner (a documented limitation).** Once `owner link`ed, any
  verified email bound to the owner's GitHub user id signs in as the owner, not only the primary one.
  This holds only while GitHub is the sole identity provider the Access application accepts: a second
  IdP could assert one of those addresses for someone who does not control the GitHub account, and the
  box does not check which IdP asserted an email. Mitigation: each TermTether Access application allows
  only the GitHub IdP (an application with an empty IdP list accepts every IdP configured on the Access
  account), and adding another IdP requires re-evaluating this rule. An operator whose Access application
  accepts more than one IdP should not `owner link`, so the pinned `TT_OWNER` alone is the owner.
  *Trust assumption.*
- **Owner-only routes are a UI guard, not a security boundary.** The routes in `route-policy.mjs`
  `OWNER_ONLY` (`/revoke-all`, `/handles`, `/subscribe` — a guest only when their share grants `notifications`,
  `/say`, `/shell-talk`, `/rewrite`, `/summary`, `/automode`, `/dev-usage`, `/telemetry`, `/notifs`, `/mute`,
  `/quiet`, `/usage`, `/feedback`, the collaboration setup, transcript and roster, the MCP audit log and
  `/box-mcp`) answer 403 to anyone else's client, before the handler. The `MANAGER` routes (`/share`,
  `/settings`, `/quickstart`, `/backup`, `/server-update`, `/autoupdate`, `/status`, `/setup-window`,
  `/tmux-options`, `/tmux.conf`) answer the same to anyone but the owner and a co-owner. The caller is the subject
  this box verified — passGate's on passthrough, or the sub the ctrl tunnel authenticated (`rtc.mjs` always
  marks a relayed request, so a relay with no caller is refused) — folded the same way as the allow check,
  so a mixed-case `github:<Login>` owner is the owner. Fail closed.
  ([claim test](../container/mobilebar/owner-guard.claim.test.mjs)) The `/events` snapshot and stream follow
  the same decision per subscriber: a guest gets no notification list or auto-summaries, and an agent event
  reaches a guest without its summary or hook text. ([claim test](../container/mobilebar/events-guest.claim.test.mjs))
  `/role` tells the client whether its caller is the owner, and its enforced role, so it can hide UI; the
  answer is the guard's decision on the same request, and a browser-facing caller (passthrough or
  ctrl-relayed) with no verified subject is a read-only guest; a token-authed local tool is the owner, as
  for the guard. ([claim test](../container/mobilebar/role-route.claim.test.mjs)) This stops a guest's
  *client* from acting as the owner. It does not stop a standard or co-owner guest: they have the owner's
  shell and can read the local tool token, edit `shares.json` or `relay.env`, or read the owner's
  credentials. Those guests are trusted with full access by design.
- **Read-only is the one guest boundary, and it is enforced on every input path.** A read-only caller is
  refused (403 `read-only`) on every `/__termtether/*` route outside `route-policy.mjs` `READONLY_ALLOW`,
  before the owner-only guard and the handler, so a route added later is closed to it by default.
  ([claim test](../container/mobilebar/owner-guard.claim.test.mjs)) The ctrl bridge stamps the role its
  channel authenticated as, and the dispatcher takes the lesser of that and the role it resolves itself;
  a browser-sent role header is ignored. Its terminal is the WebRTC bridge with every input, paste,
  resize and second-handshake frame dropped, attached with tmux's `read-only,ignore-size` flags; the
  passthrough `/ws` is refused, as are the forward channel, voice, `/approve` and the file routes. A
  change of role closes that caller's open connections, which reconnect under the new role.
- **The box MCP token is its own class, never the owner.** A plaintext loopback request carrying
  `x-termtether-mcp-token` is the MCP class. Only the routes on `mcp-token.mjs`'s allowlist reach a
  handler as that class; a wrong method, another `/win` op or any other route is 403 `mcp-route`.
  ([claim test](../container/mobilebar/mcp-token.claim.test.mjs)) A wrong, empty or unconfigured MCP
  token is 403 `mcp-token`, and a valid `PUSH_TOKEN` alongside does not rescue it.
  ([claim test](../container/mobilebar/mcp-token.claim.test.mjs)) The relay subject headers
  (`x-termtether-sub`, `-subject`, `-iat`) are ignored on an MCP request, so it is never the owner and never
  a local tool. ([claim test](../container/mobilebar/mcp-token.claim.test.mjs)) The MCP token never reaches
  an owner-only route, whatever headers or method it sends, except the ones the box MCP tools call:
  `GET /notifs`, `POST /summary`, `GET /status`, `GET`/`POST /share`, `POST /revoke-all`,
  `POST /server-update`, `POST /autoupdate`, `GET`/`POST /settings` and `GET`/`POST /tmux-options`. None of
  them waits for the phone: a local agent is the same user as `termtether share`, `update` or a shell edit
  of `~/.tmux.conf`. The daemon calls them only for a caller it attested to its own pane, under a scope with
  `ownerOnly: allow` (the built-in agent scope), and pushes the owner a note after each change. The handlers
  narrow them further for this class: `/share` takes only removing an entry, `/settings` writes only
  `continuum.boot` and `files.deleteWarn`, and `/tmux-options` refuses a set that runs a command. The
  owner-only guard refuses the class on its own as well for every route that is not one of those
  exceptions.
  ([claim test](../container/mobilebar/mcp-token.claim.test.mjs)) A push from the MCP class has its title
  forced to `Agent: <agent> in <window>` and its `key` stripped. No push carries an Approve action at all
  now: it is parked ([parked-notification-approve.md](parked-notification-approve.md)).
  ([claim test](../container/mobilebar/mcp-token.claim.test.mjs))
- **The owner is every VERIFIED email on the owner's GitHub account** once the box is linked
  (`termtether owner link`). The box runs GitHub's device flow itself, directly with github.com (infra
  never sees or relays the token), stores `github-owner.json` at 0600 in its config dir, and binds the
  account by its numeric `/user` id.
  - The set comes only from that on-box file and GitHub; nothing from infra can add to it.
    ([claim test](../container/mobilebar/gh-owner-sync.claim.test.mjs)) The infra deny overlay still
    applies to each address. ([claim test](../container/mobilebar/gh-owner.claim.test.mjs))
  - It re-reads `/user` + `/user/emails` every 15 minutes with ETags (a 304 is free on GitHub's limit),
    and early — at most once a minute — when an email identity fails the owner match.
    ([claim test](../container/mobilebar/gh-owner.claim.test.mjs))
  - Unverified addresses never count. A `/user` id change **freezes** the cached set. Network errors, 5xx
    and rate limits keep the cache; a revoked token (401) keeps the last-known set (no lockout).
    ([claim test](../container/mobilebar/gh-owner.claim.test.mjs)) `doctor` is red for a frozen set, a
    revoked token, or a file that is not 0600. ([claim test](../container/mobilebar/gh-owner.claim.test.mjs))
  - `termtether owner unlink` removes the token from the box, and the GitHub set is dropped when the file
    goes; the pinned `TT_OWNER` keeps working throughout.
    ([claim test](../container/mobilebar/gh-owner-sync.claim.test.mjs)) The proxy stats the file every few
    seconds, so the set is dropped — and live sessions re-checked — promptly.
  - **`owner link` refuses an account that does not match the pin** (a `github:<id>` pin must equal the
    account id; an `email:` pin must be one of its verified emails) unless `--force`; the `login`-time
    offer never forces. ([claim test](../container/mobilebar/gh-owner-cli.claim.test.mjs))
  - **The file is refused**, not half-trusted, if it is a symlink, not a regular file, owned by another
    uid, or group/world-writable — whoever can write it chooses the owner.
    ([claim test](../container/mobilebar/gh-owner-store.claim.test.mjs))
  - *Disclosed risk — compromised GitHub account.* An attacker who can add and verify an address on the
    owner's GitHub account gets it into the set at the next refresh. If the owner responds by revoking
    the app on GitHub, the 401 *keeps* the cached set — the attacker's address included. The remedy is
    `termtether owner unlink` (or `owner link` again, which replaces the record) on the box; `doctor`
    says so whenever it shows a revoked token.
  - *Disclosed risk — only as safe as "the IdP is GitHub".* On a linked box *every* verified address on
    the GitHub account is the owner, including stale ones. With GitHub as the only IdP that is harmless.
    If a non-GitHub IdP is ever added in front of the box (one-time-PIN, a self-hoster's own OIDC IdP),
    whoever controls such a mailbox can log in as the owner. Prune stale addresses on GitHub, or unlink,
    before running that configuration. `…@users.noreply.github.com` addresses are verified and do enter
    the set; no IdP asserts them as a login identity.
  - **Email case:** addresses match whole-address case-insensitively, the same rule the JWT `email` and
    `TT_OWNER` use. ([claim test](../container/mobilebar/gh-owner.claim.test.mjs)) The fold is
    **ASCII A–Z only**: a full Unicode `toLowerCase()` maps U+212A KELVIN SIGN to `k`, so
    U+212A KELVIN SIGN + `evin@…` would equal the owner's `kevin@…`. Every non-ASCII character
    compares exactly as asserted. ([claim test](../container/mobilebar/ident-fold.claim.test.mjs))
    An address with non-ASCII capitals must be pinned in the case the IdP asserts it.
- **What an allow grants (disclosed scope).** Every allowed sub gets a shell in the installing user's Unix
  account, with that user's full privileges, and shares the owner's `main` tmux session unless each
  connects with a distinct `?arg=`. The allowlist decides *who* connects, never *as whom*. See
  `SHARING-LOCKDOWN.md`.
- **The owner is never refused by infra's per-sub revoke.** A deliberate choice for this iteration: in
  `evalSub` a sub that is the owner — the pinned `TT_OWNER` or one of the linked GitHub account's verified
  emails, matched with the same ASCII-only fold as the allow check, so a look-alike cannot claim it — skips
  the `revokeSubs` check. Nothing else is relaxed: `active=false`, `superseded` and `revokeBefore`
  (sign-out-all) still deny the owner, and guests, install-flag subs and the owner-bootstrap stand-in get no
  exemption. ([claim test](../container/mobilebar/authz.claim.test.mjs))
  ([claim test](../container/mobilebar/live-revoke.claim.test.mjs))
- **Infra is DENY-only.** `GET https://auth.<base>/__authz` is consumed for deny signals only:
  `active=false` (suspend the box), `superseded` (a newer device for the handle), `revokeBefore`
  (sign-out-all), and per-sub revoke. **Effective access = (box-local allow) AND (infra-not-denied).**
  ([claim test](../container/mobilebar/authz.claim.test.mjs))
- **Denies reach connections that are already open.** Every authorized terminal (the passthrough
  WebSocket and each WebRTC peer) is tracked with the `{sub, iat}` the box verified for it, and after each
  authz refresh the box re-runs the same decision on all of them and closes whatever it now denies: a
  WebRTC peer gets `{type:'revoked'}` on its ctrl channel first, a WebSocket gets close code 4403.
  ([claim test](../container/mobilebar/live-revoke.claim.test.mjs)) The refresh runs every 60s, so a
  sign-out-all, per-sub revoke, suspension or supersede cuts off open terminals within one refresh; on the
  box where "Sign out all devices" was pressed, the pressing tab is answered first and then cut off with
  the rest. ([claim test](../container/mobilebar/live-revoke.claim.test.mjs))
- **The entitlement signal has a 72h staleness bound** (`MAX_AUTHZ_AGE_MS`). On a box enrolled to poll
  `/__authz`, the box serves the last-known snapshot when a fetch fails, but only for 72h; past that it
  denies everyone until it reaches `auth.<base>` again, and any single successful refresh resets the clock
  to a full 72h. ([claim test](../container/mobilebar/authz-staleness.claim.test.mjs)) A self-host /
  unenrolled box never polls, so the bound does not apply.
  ([claim test](../container/mobilebar/authz-staleness.claim.test.mjs)) The bound covers the
  **entitlement signal only**: WHO may connect stays purely local, so a box that merely lost internet
  keeps serving its owner for three days. ([claim test](../container/mobilebar/authz-staleness.claim.test.mjs))

A box with no owner pinned and an empty `TT_ALLOWED_SUBS` has an **empty allowlist and denies all
connections**. ([claim test](../container/mobilebar/authz.claim.test.mjs)) `termtether update` / `doctor`
backfill a missing owner pin and OIDC issuer/aud only when started with `TT_PIN_FROM_AUTHZ=1` in their
environment, and never *change* a pin already set — that takes a fresh `login`, confirmed on the box.
([claim test](../container/oidc-pin.claim.test.mjs))

### Before the first `/__authz` fetch

Every successful `/__authz` refresh writes the deny overlay (`active`, `superseded`, `revokeBefore`,
`revokeSubs`) and the staleness clock `lastOkAt` to `${CONFIG_DIR}/authz.json` (`CONFIG_DIR` defaults to
`~/.config/termtether`, overridable by `TT_CONFIG_DIR`; atomic and fsync'd, mode 0600, bound to the
handle), and the
proxy seeds from it at start, so a restart starts with the deny set it last heard and the 72h clock counts
from the last real success. ([claim test](../container/mobilebar/authz-state.claim.test.mjs)) If that file
exists but cannot be read or does not validate (corrupt, wrong handle), the box treats the signal as
**stale** and denies everyone until one refresh succeeds — it fails closed, never to "no denies".
([claim test](../container/mobilebar/authz-state.claim.test.mjs)) A `lastOkAt` in the future (the clock
stepped back) is not corruption: the denies are restored and the clock is clamped to now, so the owner is
not locked out of an offline box for a clock fault.
([claim test](../container/mobilebar/authz-state.claim.test.mjs))

**Signed deny documents.** The control worker also answers `/__authz` with `authz` — the same deny set as
an exact JSON string binding `tier`, `handle`, `dev` (sha256 of the polling device's credential) and
`issuedAt` — and `authzSig`, an ECDSA P-256 signature over those bytes. The box pins the tier's public key
**in the agent** (`container/mobilebar/authz-keys.json`, inside the release-signed tarball; never fetched
from infra). On a tier it pins:

- Only a **verified** document counts as a refresh: any edit to the signed bytes, or another key, fails.
  ([claim test](../container/mobilebar/authz-sig.claim.test.mjs))
- A document for another tier, handle or **device** is refused, and so is one **older** than the
  `issuedAt` already held (replay), or one dated beyond the allowed clock skew.
  ([claim test](../container/mobilebar/authz-sig.claim.test.mjs))
- A live answer must be **strictly newer** than the `issuedAt` held, and the clock a live refresh sets is
  capped at its `issuedAt` + 1h, so documents fetched before a deny cannot keep the box fresh past 73h
  after it. ([claim test](../container/mobilebar/authz-live.claim.test.mjs)) On such a tier a non-https
  `TT_AUTHZ_URL` is refused and the box polls the default `https://auth.<base>/__authz`.
  ([claim test](../container/mobilebar/authz-live.claim.test.mjs))
- On restore, a **missing** file, an unsigned file, a bad signature or a wrong binding is **stale**: deny
  everyone until one signed refresh succeeds. ([claim test](../container/mobilebar/authz-sig.claim.test.mjs))
  The restored staleness clock is the **signed** `issuedAt`, so it cannot be refreshed by editing the file.
  ([claim test](../container/mobilebar/authz-sig.claim.test.mjs))
- An unsigned or unverifiable answer is not a refresh (the 72h clock keeps running), but any **deny** in
  its plaintext fields is still applied — infra is deny-only, so an unsigned deny can only narrow.
  ([claim test](../container/mobilebar/authz-sig.claim.test.mjs))
- A pin file the box cannot read fails closed (signature required, no keys), never relaxing to unsigned.
  ([claim test](../container/mobilebar/authz-sig.claim.test.mjs))

The signature proves a deny came from infra; it gives infra no new power. The document carries only deny
signals, so the worst the key's holder can sign is "not denied" — which the control plane could already
answer in plaintext. It is not the agent **release** key, which is used offline in CI; putting that in an
online Worker would let a control-plane compromise sign agent code.

**Residual (stated, not solved).** Everything under `CONFIG_DIR` is writable by the box's uid, so there is
no tamper-proof place for an anti-rollback floor — the persisted document *is* the floor. A same-uid
writer that kept an older signed document can put it back, block `auth.<base>` and restart: the box then
serves until **72h after that document's `issuedAt`**, then goes stale. That is bounded, where an unsigned
file's forged `lastOkAt` could be renewed indefinitely. The same writer can still edit the agent itself
(`proxy.mjs`, `authz-keys.json`, `relay.env`), which no file format can prevent; signing raises the bar
from "write a JSON file" to "modify the agent's code or trust anchors".

**A box clock ahead of infra's** looks, from the box, like that same playback: each live refresh counts
only up to `issuedAt + 1h`, so a clock more than 1h ahead loses the excess from the 72h grace, and one
more than 73h ahead is STALE while it reaches auth every minute; the STALE line then names the clock
rather than the network.
([claim test](../container/mobilebar/authz-live.claim.test.mjs))

**Tiers the agent does not pin** (self-host, and tiers not yet listed in `authz-keys.json`) keep the
unsigned behaviour above: a missing file is a fresh install, and a same-uid writer can forge it.
([claim test](../container/mobilebar/authz-sig.claim.test.mjs))

What follows is the case with **no** `authz.json` on a tier the agent does **not** pin — a fresh install,
before its first successful refresh. There, an enrolled box holds **no infra deny signal at all**:

- **It admits its full local allow set**, and nothing beyond it: the allow side never waits on infra, and
  an empty allow set still denies everyone. ([claim test](../container/mobilebar/authz-staleness.claim.test.mjs))
- **It treats the entitlement as active.** A suspended handle, a superseded box, a sign-out-all cutoff and
  per-sub revokes are **not** enforced until the first fetch lands.
  ([claim test](../container/mobilebar/authz-state.claim.test.mjs))
- **It still verifies identity.** An OIDC token is checked against the issuer's JWKS, and until that
  arrives no token verifies. ([claim test](../container/mobilebar/oidc.claim.test.mjs))

**Why it is permissive.** Authorization is box-local and infra is deny-only, so a box that cannot yet
reach `auth.<base>` keeps serving the owner rather than locking them out of their own machine. A deny
that has not arrived yet cannot be applied; the design accepts that, and bounds it:

- The first fetch fires as soon as the proxy loads (5s timeout), in parallel with the signaling client, so
  on a healthy network the window is the round trip to `auth.<base>`: well under a second, at most ~5s.
- If that fetch fails, the box retries every 60s, and the window stays open until one succeeds.
- The hard ceiling is the 72h staleness bound. With nothing persisted, its clock is **seeded at process
  start**, so "never reached auth since boot" ages out exactly like "stopped reaching auth".
  ([claim test](../container/mobilebar/authz-staleness.claim.test.mjs))
- A self-host / unenrolled box (no handle, device cred or authz URL) never polls, so for it this "window"
  is permanent by design: there is no infra deny signal to wait for, and the allow set alone decides.
  ([claim test](../container/mobilebar/authz-staleness.claim.test.mjs))

## Peer channels

A collaboration channel connects this box's agents to one other TermTether box, by handle, for text
messages and files (user guide: `COLLAB.md`). The relay pairs the two boxes; the boxes then run their
own end-to-end check over a separate WebRTC connection. The same principle holds: **the relay can
refuse, drop or mis-pair a channel, but it cannot make a box accept a peer, and a peer gains no
access to the box.**

Few of these properties have a claim test yet. A sentence below without a link is a trust
assumption: it describes what the code does, checked by ordinary tests, not by an exported claim
test.

- **The relay holds no identity and cannot grant one.** It sees two handles and the signaling frames.
  The `hello` each box sends, with its GitHub gist id and key, travels inside DTLS, so the relay never
  learns either side's GitHub account. *Trust assumption.*
- **Matching by handle is a filter, not a grant.** A box accepts a peer only after its own checks, in
  order, failing closed on the first miss: the channel id, roles, nonces and both handles match what
  this side sent and named; the DTLS fingerprints in the `hello` match the ones this side's
  connection negotiated (a relay that terminates DTLS presents a different one); the `hello` signature
  verifies under the presented key; GitHub serves that key in the peer's gist; and this box's pin for
  the handle, or a human confirmation, accepts it. A wrongly paired socket ends in a failed handshake,
  or in a confirmation prompt that names the wrong GitHub account. *Trust assumption.*
- **First contact needs a live GitHub answer and a human.** A handle seen for the first time is pinned
  without asking only when the gist's GitHub account is the account this box recorded for verification or collaboration, or the owner-link account when there is no such record. Any other
  account that is not a trusted person waits in `confirming` (up to 7 days from its first contact),
  and nothing is sent or stored, until the owner trusts the person or pins that box with
  `termtether collab trust <handle> SHA256:<fp>`, in a terminal on the box. A remembered or unreachable GitHub answer never pins a new
  handle. *Trust assumption.*
- **A trusted person is a GitHub id the owner named at a terminal.**
  `termtether collab trust-person <login>` resolves the login to its numeric id with GitHub's public
  API, shows the id and profile link, refuses without a terminal before it reads anything, and writes
  only after the person types the login. No phone is involved, and no agent tool trusts a person or
  lifts a block. A box of that id is accepted with no prompt only on a live gist answer; a memo
  or stale answer never pins a new key via a person. The trust and the blocks live in
  `collab-people.json`, which the channel engine reads and never writes, so a handshake cannot undo
  an untrust; the engine ends live channels with an untrusted or blocked account within a few
  seconds. A blocked id gets no first-contact request at all. The same terminal limit applies as for
  `collab trust`: an agent that owns a pseudo-terminal passes the check and can type the login, and a
  same-uid process can edit `collab-people.json` directly. *Trust assumption.*
- **The owner's own boxes and per-box pins at upgrade.**
  A box of this box's own GitHub account with a new key, or a handle that moved to that account, is
  accepted with no hold, only on a live gist answer. Once per box, at upgrade, every handle another
  person's box was confirmed on makes that GitHub id a trusted person (their keys become
  `via: "person"`), unless the id is blocked; this widens each such pin from one box to all of that
  account's boxes, by the owner's decision. *Trust assumption.*
- **A changed key or GitHub account is held, not accepted.** A pinned handle of someone the owner has
  not trusted as a person presenting a different
  key, or a different GitHub id, holds the channel: nothing is sent or stored.
  `termtether collab trust <handle> SHA256:<presented>`, run in a terminal on the box, accepts the
  new key, and without the presented fingerprint the command refuses.
  `termtether collab forget <handle>`, run in a terminal with the handle typed,
  drops the pin instead, so the next contact is a first contact and needs a human again. Forget does
  not pin the new key.
  *Trust assumption.*
- **An agent can narrow person trust, never widen it.** Four box MCP tools
  (`container/box-mcp-people.mjs`) list the trusted people, blocks and requests, look a GitHub login
  up, untrust a person and refuse a request (which blocks its account). They take the owner-only gate:
  a caller the box attested to its own pane, under a scope with `ownerOnly: allow`; the two writes
  also need `write: true`, are in the audit log and push the owner afterwards. No tool trusts a person
  or lifts a block, and no tool text names `collab trust-person` or `collab unblock`: `lookup_person`
  returns the profile link and sends the user to their own terminal. Peer text that talks an agent
  into an untrust or a refusal costs that collaboration, which the owner restores at the terminal; it
  cannot add trust. `open_channel` and `join_channel` may name a trusted `person` instead of a handle;
  the box resolves it to the one box of theirs it has met, or refuses. *Trust assumption.*
- **No agent tool trusts a peer.** The eight box MCP channel tools open, join, send, read, save, list
  and close; none confirms a first contact or accepts a key. A caller the box MCP could not verify (`declared`) gets only `list_channels` and
  `channel_read`. *Trust assumption.*
- **A peer is confirmed in a terminal on the box, by a person, and no agent is told the command.**
  A first contact or a hold is confirmed only there. Nothing a peer's handshake does puts a
  request on the owner's devices. `termtether collab trust` and `termtether collab forget` refuse when
  stdin or stdout is not a terminal, before they read the pin store, and change it only after the
  person types the handle. Nothing the channel tools return
  (`confirming`, `held-key-changed`, `held-owner-changed`, `list_channels`' `warning`, in any field)
  contains a `collab trust` command line or a key fingerprint: a hold's `old`/`new` values are the
  GitHub id and login only. `termtether collab peers` without a terminal prints no
  `collab trust` line and no fingerprint either, so the hint an agent gets (ask your user to run
  `collab peers`) leads nowhere usable for the agent.
  *Trust assumption, and a known limit:* an agent that runs these commands
  under a pseudo-terminal it controls passes the terminal check, sees the full `collab peers` output,
  and can type the handle. An independent review reproduced clearing an owner-changed hold that way.
  The terminal gate is friction and the absence of instructions, not a
  boundary, and no other approval stands behind it. A same-uid
  process can also edit `collab-peers.json` directly (BOX-MCP §3).
- **A box-side trust names the key.** `termtether collab trust <handle>` with no fingerprint is
  refused, for a first contact as for a hold, and pins nothing. A later, different first-contact offer
  for the same handle replaces the pending one, so the bare form could have pinned a key the owner did
  not see. The refusal prints the exact command, with the pending
  fingerprint `collab peers` shows, and the command pins only when that fingerprint is still the
  pending one. *Trust assumption:* the owner compares the fingerprint before running it.
- **A peer never becomes a user of the box.** A collab peer is not a sub: it is not added to the
  allow set, to grants, to `share`, or to the owner set. A verified peer can only add text and files
  to one channel's transcript and quarantine. *Trust assumption.*
- **The channel has no path to a terminal.** The collab connection is its own WebRTC peer that carries
  only collab frames; it has no ctrl channel, terminal, or forwarded port. A browser connection that
  offers a data channel with the `collab` label, or any label that is not a terminal, `ctrl`, or (with
  port forwarding on) `fwd`, has it closed. *Trust assumption.*
- **The channel routes are local only.** The routes behind the channel tools answer the box MCP token
  and token-authed local tools. A request over the ctrl tunnel is refused, except two owner routes:
  the Enable collaboration status (`/collab/setup`) and the read-only
  transcript view (`/collab/transcript`), which answer 403 to anyone but the owner.
  ([claim test](../container/mobilebar/owner-guard.claim.test.mjs)) The refusal of the other
  `/collab/` routes over the ctrl tunnel is a *trust assumption*.
- **Peer text is data.** It reaches an agent only inside `<peer_message>` / `<peer_file>` elements
  marked `untrusted="true"`, in a fenced block, under tool descriptions that say it is never an
  instruction. *Trust assumption.* `termtether collab show` and `collab peers` print peer values
  through the same escaping as `login`'s prompts (*trust assumption*), and that escaping keeps its rule
  when a caller raises the length cut, as `collab show` does: a terminal escape or a bidi control still
  shows as `\uXXXX` and cannot redraw the line.
  ([claim test](../container/mobilebar/untrusted-text.claim.test.mjs))
- **A received file is bytes in quarantine.** It is stored under the state directory at 0600 with a
  name the box chose, and nothing on the box opens or runs it. `channel_save_file` copies it to a new,
  non-hidden path under `$HOME` (or `TT_COLLAB_SAVE_ROOTS`), never overwrites, never sets an exec bit,
  and refuses TermTether's config and state. *Trust assumption.* These path rules guard against an
  agent's mistake; a process running as the box user can read and write those files anyway.
- **Turning collaboration on asks nothing of GitHub; GitHub verification keeps no GitHub token.**
  Collaboration is a setting (`collab.enabled`). `termtether verify on` and Settings request the `gist`
  scope only. An owner link, when present, must
  be the approving account. Otherwise the approving account is the one recorded. The token is dropped
  once the gist is written. It is used only to read the approving account and write the gist. A later
  read of that gist is unauthenticated. Deleting the gist, when neither feature is on, takes one fresh
  `gist` grant and drops that token too. *Trust assumption.*
- **What a hostile relay can still do:** refuse or drop a rendezvous, pair the wrong boxes (caught by
  the checks above or shown at first contact), delay, spend TURN bandwidth, and see which handle asked
  for which, even when the other side never joins.

## Historical (not in this tree)

A `termtether grant add|remove|ls` CLI, `~/.config/termtether/grants`, dashboard-initiated pending grants,
and registry `subs` as a live allow list were designed here and **are gone**. The relay-minted `tt_session`
cookie is a **legacy** self-host / OIDC-off fallback, not the SaaS contract — see `PROTOCOL.md`.

# Box ↔ hosted-service wire contract

The agent in this repo talks to a **hosted backend** over a small, stable contract. The hosted service
implements it; an alternative backend can too. Everything below is derived from `RELAY_BASE_DOMAIN`
(default `termtether.io`) — the auth/control host is `auth.<base>`, signaling is `signal.<base>`.
Browsers open the terminal at `https://sh.<base>/<handle>` (prod `sh.termtether.io/<handle>`,
dev `sh.termtether.dev/<handle>`).

## Live contract

### Identities

| Token | Carried as | Signed by | Verified by the box | Claims |
|-------|-----------|-----------|---------------------|--------|
| **OIDC identity** (SaaS default) | WebRTC ctrl channel (never the signaling Worker) | the IdP (CF Access) | box, against the IdP JWKS; `iss`/`aud` pinned | identity claim (SaaS: `email`) + `iat`/`exp` |
| **Device credential** | `X-TT-Cred` / `x-tt-cred` header | issued at enrollment | presented *by* the box to `auth.<base>` and `signal.<base>` | opaque per-device secret |

On `termtether.io` and `termtether.dev` the first pin of `TT_OIDC_ISSUER` + `TT_OIDC_AUD` is the
pair baked in the signed agent (`container/mobilebar/saas-oidc-pin.mjs`).
A different pair writes nothing, even on `login` or with `TT_PIN_FROM_AUTHZ=1`, and the proxy is
not restarted onto it. Any other base still pins the offered pair on first use. A background
`update`/`doctor` still does not establish an absent pair. An already-pinned pair changes only
with a yes on the box (`--accept-new-oidc`, or `y` on a terminal).

On those two bases an absent `TT_OIDC_BIND_JWK` is filled only when the served public JWK equals
the key baked in that release (no private `d`), including on a background update once the issuer
and audience are already pinned. A foreign or empty key leaves the pin
unset. Any other base still fills whatever `/__authz` serves. Replacing or clearing a key that is
already pinned still takes `--accept-bind-change` or `y` on the box.

### Endpoints the box calls (`https://auth.<base>`)

All box→auth calls are device-cred authenticated (`X-TT-Cred` / `x-tt-cred`) unless noted.

| Endpoint | Method | Purpose | Response |
|----------|--------|---------|----------|
| `/__authz?handle=<h>` | GET | deny snapshot for the handle (`subs` is **ignored** for allow) | `{ active: bool, revokeBefore: <unix s>, revokeSubs?: ["…"], owner?, oidc?: {issuer, aud} }` |
| `/__device/start?handle=<h>` | POST | begin device-code enrollment | `{ poll_id, user_code, verification_uri, interval, expires_in }` |
| `/__device/poll?poll_id=<id>` | POST | poll enrollment | `{ status: pending\|authorized\|… , credential?, owner?, owner_email?, transient? }` |

**Polling is not fail-fast.** GitHub answers its device-flow token endpoint with a body carrying
neither an `error` nor an `access_token` roughly one poll in six. The device code is still live when
that happens, so the relay reports `status: pending` with a diagnostic `transient` field rather than an
error, and a client must keep polling. A client that quits on the first non-`pending` answer aborts
enrollment within ~30s — well before a human can approve. Bound the wait on `expires_in` (and a
consecutive-noise cap), not on the first unexplained answer. Named errors — `denied`, `expired`,
`unknown`, or `error` with a `reason` — are real verdicts and should stop the loop at once.
| `/__revoke-all?handle=<h>` | POST | "sign out all devices" — sets the handle's `revokeBefore` | `{ ok, revokeBefore }` |

### Signaling (`wss://signal.<base>`)

The box dials **out** to `wss://signal.<base>/box?handle=<h>` with the device cred. The browser
exchanges SDP/ICE with the same Worker. Signaling never sees identity tokens or terminal bytes. The
data path is a **WebRTC data channel** (DTLS); ICE uses host → STUN → TURN. There is no WebSocket
relay fallback — if WebRTC cannot establish, the client fails closed and retries WebRTC.

Override: `TT_SIGNAL_HOST=<host>`; `TT_SIGNAL_HOST=off` disables.

## `evalSub` — the box's authorization rule

A peer is admitted iff **all** hold:

1. `active` is true (the handle isn't suspended);
2. the identity verifies (OIDC on the SaaS path);
3. `sub` ∈ `{TT_OWNER} ∪ TT_ALLOWED_SUBS` (empty set **denies all**);
4. `iat > revokeBefore` (whole seconds; the revoke second is refused, not greater-or-equal)
   and `sub` is not in `revokeSubs` (fails **closed**).

Infra can suspend a handle (`active:false`) but cannot add a sub the box didn't provision.

A refused ctrl auth answers `{type:'auth', ok:false}` and closes the peer. When the identity
verified and is not on the allow set (rule 3, judged on the caller alone, so the answer is the same
whether the box is active, suspended or superseded), and the owner is an `email:` sub,
the frame also carries `owner` (the owner email masked to its first character and top-level domain,
`a***@...com`), `cli` (the box's CLI name) and `linked` (a GitHub account is linked), so the page
can say whose box it is and how to re-pin it. Nothing else about the allow set is ever sent.

The refusal also carries `why` (a client that does not read it sees the frame it always
saw). `token`: nothing verified, so signing in again may help. `not-allowed`: a valid identity that
is not on the allow set. An allowed identity hears the exact reason instead: `revoked-before` (signed
out of all devices after this token was issued; a fresh sign-in passes), `revoked-sub`, `suspended`
or `superseded`. A stranger always hears `not-allowed`, so the box's own state is never told to
someone who is not on its list. A full peer pool is not a refusal: that peer is closed with no auth
frame at all, so the page retries instead of sending the owner to sign in.

Admission is the whole of it: every admitted sub gets a shell in the installing user's Unix account,
with that user's full privileges, and shares the owner's `main` tmux session unless each connects with
a distinct `?arg=`. The contract carries no per-sub account or session. See `SHARING-LOCKDOWN.md`.

## Config the box reads

`RELAY_BASE_DOMAIN`, `TT_HANDLE`, `TT_CONNECTOR_CRED`, `TT_OWNER`, `TT_ALLOWED_SUBS`,
`TT_OIDC_ISSUER` / `TT_OIDC_AUD`, optional `TT_OIDC_BIND_JWK`, optional `TT_SIGNAL_HOST` /
WebRTC/TURN settings. On `termtether.io` and `termtether.dev` the first issuer, audience and
absent handle-bind key must match the bake in `container/mobilebar/saas-oidc-pin.mjs`. See
`container/relay.env.example`.

## Retired (not the contract)

These exist in comments / leftover CLI paths and must not be treated as live:

| Thing | Status |
|-------|--------|
| `broker.<base>` / `data.<base>`, SNI mux on :443, `TT_BROKER_HOST`, ports 7443/7444 | connector retired; installers delete `connector.mjs` |
| `POST /__acme/order` | **503** — a cert-less box is fully functional over WebRTC |
| Per-handle `<handle>.termtether.io` / `*.dev.termtether.io` as the browser URL | live URL is `sh.<base>/<handle>` |
| `tt_session` cookie (GitHub OAuth, relay-signed ES256) | **legacy** self-host / OIDC-off fallback, not the SaaS path |
| WebSocket reverse-tunnel as a terminal transport | gone; WebRTC only |

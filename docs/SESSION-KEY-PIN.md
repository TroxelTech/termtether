# Pin the legacy session/cap signing key at install

**SaaS identity is OIDC** (Cloudflare Access). The box verifies a third-party JWT against the IdP's
JWKS and pins `TT_OIDC_ISSUER` / `TT_OIDC_AUD` — we do not mint that token. This document is the
**legacy `tt_session` path** (OIDC off / self-host): an ES256 JWT historically minted after GitHub OAuth
and verified against `https://auth.<base>/.well-known/jwks.json`.

WHO may connect is **always** box-local, on every path: `{TT_OWNER} ∪ TT_ALLOWED_SUBS`. The registry can
suspend or revoke; it can never add a login. There is no "unlocked box that trusts dashboard grants."
Every allowed sub gets a shell in the installing user's Unix account, with that user's full
privileges, and shares the owner's `main` tmux session unless each connects with a distinct `?arg=`.
See `AUTH-MODEL.md` and `SHARING-LOCKDOWN.md`.

The leftover hole on the `tt_session` path: if the box fetches the operator's JWKS **live**, a compromised
control plane can publish a key it holds and mint a `tt_session` for a login that *is* already on the
allowlist (the owner always is). The allowlist pins the identity; it does not pin **which key is trusted
to vouch for that identity**.

## The fix: pin the JWKS at install (and rotate via signed pin set)

When `TT_SESSION_JWKS` is present in `relay.env`, the box trusts **only** those keys and **never fetches
the live URL**:

- The installer captures the live JWKS at install time and writes the snapshot to `relay.env`
  (install-time TOFU — a human is present).
- `proxy.mjs` loads it once at startup into `capKeys` and disables the hourly live-refresh loop.
- **Rotation / first pin for existing boxes** rides the **signed pin set** channel (`pinset.mjs`): the release signing key attests a `sessionJwks` field; the box verifies that
  signature and then writes `TT_SESSION_JWKS`. The control plane alone cannot introduce a key this box
  will trust. Update-time live JWKS capture remains **forbidden**.

This makes forging a legacy session require either the pinned private key (which the box was told to trust
from a JWKS attested by the release key or at install) or local access to the box to change the pin.

### Fail closed, never open
If `TT_SESSION_JWKS` is set but unparseable / empty, the box leaves `capKeys` empty, so every legacy
session and capability fails to verify. It does **not** silently fall back to live keys.

## When it applies (attested by default)

**Policy:** pin the session signing key by **default** on both
platforms. A TermTether install is an authorization boundary from the first `curl | bash`, not an
unlocked sandbox. Opt-out is `TT_PIN_KEYS=0` for operators who know what they’re doing — not the
default path. An operator-trusted, unlocked-by-default install is not offered.

The pin is **decoupled from `TT_ALLOWED`**: the old "unlocked boxes intentionally NOT pinned / dynamic
grants" rationale was deleted with the grants (`56480f0`). Both `install.sh` and `setup-macos.sh` pin
unless `TT_PIN_KEYS=0`.

| Install                                   | Extra allow (`TT_ALLOWED`) | Key-pin                         | Operator can mint a `tt_session` this box will accept? |
|-------------------------------------------|:--------------------------:|:-------------------------------:|:------------------------------------------------------|
| default (OIDC on)                         | owner only                 | –                               | no — SaaS path does not use `tt_session`              |
| OIDC off, default install                 | owner ∪ optional allow     | ✓ unless `TT_PIN_KEYS=0`        | **no**                                                |
| OIDC off + `TT_PIN_KEYS=0`                | owner ∪ optional allow     | – (explicit opt-out)            | yes, for a sub already on the box                     |
| existing unpinned box, after update       | (unchanged)                | ✓ via signed pin set `sessionJwks` | **no** (once a set with `sessionJwks` is accepted) |

## Rotation runbook

When the legacy session signing key rotates:

1. **Preferred (fleet):** publish a new signed pin set whose `sessionJwks` includes the new key
   (and, during overlap, the old one). Boxes pick it up on `/__authz` (≤60s) or on `termtether update`
   and rewrite `TT_SESSION_JWKS` after verifying the release signature.
2. **Local:** drop the box's pin and re-run the installer by hand (install-time TOFU again, with a
   human present). The installer captures a pin only when `relay.env` holds none, and never under
   `termtether update` or the auto-update, so a plain re-run keeps the old pin. A box that is
   already on the published version also stops before the pin step ("already on …"), so the re-run needs
   `TT_ALLOW_DOWNGRADE=1` to install the same version again:

```sh
# Linux (termtether.dev / termtether-dev for dev). On macOS use `sed -i ''`.
sed -i '/^TT_SESSION_JWKS=/d' ~/.config/termtether/relay.env
curl -fsSL https://termtether.io/install | TT_ALLOW_DOWNGRADE=1 bash   # re-captures the current JWKS
grep -c '^TT_SESSION_JWKS=' ~/.config/termtether/relay.env             # must print 1
```

Pinning upcoming keys ahead of time without a signed set is not supported, and neither is expiry with a
fresh trust-on-first-use. Never pin by fetching live JWKS during an update, attended or not.

## What this does NOT cover

The operator still controls the *code* the box runs (`termtether update` pulls operator-published,
operator-signed source). Signing stops a third party who compromises the CDN; it does not stop the
key-holder shipping a malicious update. The mitigation for that is open-core auditability: the box owner
can read the code running on their box. See "Default-install trust model" and "Design statements and trust assumptions" in
`SECURITY.md`.

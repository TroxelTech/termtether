# TermTether — What this is, and the promise it keeps

TermTether puts a durable, mobile-first terminal in front of a machine you already
own. You run a small open-source agent on your box; you reach it — and the coding
agents running in its tmux — from any browser or the mobile app. There is no VPN, no
port-forwarding, no inbound port on your machine. The connector dials **out** to a
relay over :443.

This document is the north star. Every design decision below is a promise to the
person running the box, and the code is arranged so that those promises are
**auditable** — you don't have to take our word for them.

## The core promise: we try not to trust our infrastructure

TermTether is open-core. The agent that runs on your machine is **open source and
auditable**. The hosted relay is a convenience, not a trust anchor for the session.
The model is built so that **the project's infrastructure cannot eavesdrop on your
terminal, grant itself access, or swap the session UI without the signed agent
agreeing** — not "we promise not to."

We **do** still serve a small bootstrap from Cloudflare (the box has no inbound
ports). First load of that stub is TOFU; after Trust it is pinned, and the box
fail-closes if live bytes drift from the signed expected set. That is not a local
`ssh` binary. Don't claim SSH or bank parity; the honest sentence is in
[`docs/SECURITY.md`](docs/SECURITY.md).

Concretely, infra is held to three hard rules:

1. **It cannot eavesdrop.** Terminal bytes ride a DTLS data channel between the browser
   and the box. Signaling exchanges SDP and ICE only and never sees those bytes. When
   NAT needs TURN, that relay carries ciphertext and holds no key that can decrypt
   the session.

2. **It cannot impersonate you.** Identity is issued by a **third party you already
   trust** (Cloudflare Access federating GitHub), not minted by us. The box verifies a
   Cloudflare-signed identity token against Cloudflare's public keys. We do not hold a
   key that can forge that token. The identity token travels **end-to-end** over the
   WebRTC control channel — the signaling relay never sees it.

3. **It cannot grant itself access ("box-local authz").** Your box is the source of
   truth for who may connect. The registry is a **mirror + deny overlay**: infra can
   *suspend* or *revoke* (fail-closed signals the box honors), but it can **never add**
   an allowed identity. The owner is pinned on the box at enrollment from the verified
   identity; grants are decided on the box, not in our database.

If any one of these were violated, it should show up as a diff in the open-source
agent — that's the point of keeping the agent auditable and the trust surface small.

## Architecture in one screen

- **The box** runs the open-source agent (`container/…`): verifies the connecting
  identity itself, enforces its own allow list, and after Trust serves the terminal UI
  over the control channel. The infra page is only the bootstrap.
- **Identity** comes from Cloudflare Access (external IdP). The browser obtains a
  Cloudflare-signed token from the Access-gated identity host and presents it to the
  box **end-to-end**. The box verifies it against Cloudflare's JWKS.
- **Transport** is WebRTC, brokered by a stateless signaling worker that exchanges
  SDP/ICE only — it never sees identity or terminal bytes. Direct P2P where possible;
  TURN when NAT requires it, gated by an **identity-free** capability (an HMAC that
  proves "allowed to relay," not "who you are").
- **The registry** (Cloudflare Worker + D1) holds accounts, handles, plan/quota, and a
  deny overlay. It is DENY-only for access. It cannot read or inject into a session.
- **The dashboard** (Cloudflare-Access-gated) is a management surface only. It can show
  you your handles and let you suspend/revoke. It cannot grant terminal access.

## What is explicitly NOT in the trust base

- The relay is **not** trusted with your keys, your identity tokens, or your traffic.
- Our registry is **not** an authority that can hand someone access to your box.
- Session tokens **we** sign are **not** how a hosted box decides who you are. Hosted
  identity is an externally issued token, which the box verifies. A legacy `tt_session`
  remains only when OIDC is off (a self-host), and that path trusts a key pinned at
  install ([`docs/SESSION-KEY-PIN.md`](docs/SESSION-KEY-PIN.md)), not a key the relay
  can swap.

## Non-goals / boundaries

- We are not a general VPN or a public tunnel service; we expose *your terminal*, gated
  on *your identity*, to *you* (and, if you choose, people you explicitly trust).
- We don't want features that require widening the trust base. If a feature can only
  work by letting infra grant access or see plaintext, it doesn't belong here, or it
  belongs behind a clearly-labeled self-host-only seam.
- A box may serve several handles — one handle is one user — and an owner may share a
  handle, which gives the guest full access as the owner's OS user. At setup, handles
  either share a tmux server or each get their own. That is where the product's boundary
  stops: whether users on one box can reach each other's sockets, files or credentials is
  the system owner's to decide and enforce. Infra may learn who a box is shared with so it
  can deny strangers; it can never grant access.

## How to read the code with this in mind

- The agent is the audit target. Start at the box's connection-auth path and confirm:
  (a) it verifies an externally-issued token, (b) against an external JWKS, (c) it
  enforces a **local** allow list, (d) nothing infra sends can *add* to that list.
- The relay/registry code should contain no path that decrypts traffic, reads the
  identity token, or writes an allow (only deny) — if you find one, that's a bug
  against this document.

---
*This is a living statement of intent. A checkable claim in
[`docs/SECURITY.md`](docs/SECURITY.md) links the test that holds it. A known gap is
written in [`docs/KNOWN-ISSUES.md`](docs/KNOWN-ISSUES.md).*

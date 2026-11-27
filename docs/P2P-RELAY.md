# Transport: WebRTC (ICE / TURN)

TermTether's browser path is a **direct, end-to-end-encrypted** WebRTC data channel between your
browser and your box. There is no WebSocket reverse-tunnel. This is live in the mobilebar
(`container/mobilebar/rtc.mjs` on the box + `ctrl-tunnel.js` in the browser; on by default,
`TT_RTC=off` disables).

## Why WebRTC

The client is a browser, which can't join a VPN or punch raw UDP holes — but it **can** do WebRTC. Inside
one WebRTC connection, ICE tries, in order:

1. **host candidates** — any private path that already exists (LAN, or a VPN *you* already run)
2. **STUN / server-reflexive** — NAT hole-punch over the open internet (direct peer-to-peer)
3. **TURN** — a relay, used only when 1–2 fail

…all carried over a **DTLS-encrypted data channel**, end-to-end browser↔box. "Prefer direct, fall back to
TURN" happens *inside* WebRTC, per connection, self-tuning — with **no client install**. It needs no VPN;
if you happen to have a private path (corp VPN, LAN, your own overlay), ICE discovers and uses it
automatically.

## Transport model

```
WebRTC  →  ICE( host/LAN → STUN hole-punch → TURN )  →  end-to-end DTLS
```

TURN can run over TCP/TLS on :443, so it punches through nearly all restrictive firewalls. If ICE cannot
establish, the client **fails closed** and retries WebRTC — it does not fall back to a broker WebSocket.

- **STUN:** public STUN or your own; used only to discover reflexive candidates.
- **TURN:** optional. Configure **ephemeral** credentials via `TT_TURN_SECRET` + `TT_TURN_URL` (coturn
  `use-auth-secret` / the "TURN REST API": the browser is handed a short-lived HMAC credential, so nothing
  long-lived is exposed in client JS), or use Cloudflare's managed TURN. Without TURN it's STUN-only.

Signaling is `signal.<base>` (see `PROTOCOL.md`). The Worker exchanges SDP/ICE only.

## Security

- Signaling does not carry the OIDC identity token. The browser presents it on the WebRTC ctrl channel
  after verifying the box; the box re-verifies it against the IdP JWKS and its local allowlist.
- The data channel is **DTLS end-to-end** (browser↔box). Signaling never sees terminal data; a TURN relay
  only relays ciphertext.

## Connection lifecycle

1. The browser opens signaling, creates the data channel + offer; the box answers; ICE negotiates
   (host → srflx → TURN).
2. The terminal rides that data channel. If the channel cannot open, the client fails closed and the
   reconnect path retries WebRTC.
3. On network change (mobile), ICE restarts. *Within WebRTC*, ICE can migrate the data path from a
   TURN pair to a direct pair once the direct pair succeeds — no transport swap onto a WebSocket.

Per-box transport telemetry (counts only, never terminal content — see `TELEMETRY.md`) is at
`/__termtether/rtc/stats` (device-tagged) and `/__termtether/rtc/diag` (recent ICE diagnostics).

## Historical (removed)

A parallel **WebSocket reverse-tunnel** used to race WebRTC and act as last-resort. That path is gone
(`ctrl-tunnel.js` fail-closed + retry WebRTC). Do not document a "keep the WS relay warm" race.

## Self-hosting gotcha: an overlay `accept-routes` can shadow your LAN

If your box runs an overlay VPN (e.g. Tailscale) with `accept-routes` **and** is physically attached to a
subnet that some overlay node advertises as a subnet route, the overlay installs that subnet into a policy
routing table consulted *before* the main table. The box then routes its own directly-connected LAN —
including same-LAN viewing devices — out the overlay interface. Symptom: the browser's `host↔host` ICE pair
sits **`in-progress` forever** (the box's STUN replies egress the wrong interface and are black-holed), so
no direct pair completes and the session stays on TURN even on the same LAN.

- **Diagnose:** `ip route get <client-ip>` shows `dev tailscale0` (overlay) instead of `dev eth0` (LAN).
- **Fix:** send the local subnet back to the main table with a higher-priority rule, e.g.
  `ip rule add to <lan-cidr> lookup main priority 5200` (below the overlay's rule); persist it with a
  systemd oneshot ordered `After=` the overlay service. Or don't accept the route for a directly-attached
  subnet at the subnet-router / node config. This is host routing, not a WebRTC issue.

**Don't** "clean up" candidates by binding the box to one address or dropping overlay/docker host
candidates — that kills the overlay-direct path (an overlay peer needs the box's overlay host candidate to
form a direct pair). Gather on all interfaces, let ICE race everything, and let it upgrade TURN→direct
when a better pair succeeds. `TT_RTC_BIND` exists only as an opt-in escape hatch.

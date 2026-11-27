# TermTether

**Reach your own terminal and coding agents from any device — sign in with GitHub (via Cloudflare Access).**
Persistent `tmux` sessions, a mobile-first touch UI, zero inbound ports, WebRTC (ICE / TURN), and
end-to-end encryption. Linux + macOS, and Windows 10/11 via WSL2 (beta: [`docs/WINDOWS.md`](docs/WINDOWS.md)).

This repository is the **open-source agent** — the code that runs **on your box**. It's the piece that
holds your trust, so it's the piece you can read: it verifies every connection and is the sole authority
over who may open your terminal. The hosted entry page is a small bootstrap we still have to serve
(the box has no inbound ports); the session UI is fetched from your box after Trust. See
[`docs/SECURITY.md`](docs/SECURITY.md).

```sh
curl -fsSL https://termtether.io/install | bash
```

On https://termtether.io press **+ Add a box**, then run the command on the new tile. Open
`https://sh.termtether.io/<your-handle>` from any device.

That tile command enrolls the box. `login <handle>` re-pins a box that is already enrolled: it prints a
link and a short code, you open the link, sign in, and pick that code out of the three the page shows.
`--owner` pins the owner before anything is asked, and the approval must come from that account. The
dashboard's copy command may set `TT_OWNER_HINT=<email>`: the installer shows it and pins it only on your yes.
Infra that predates this flow still gets the GitHub device code, unchanged.

### Use it from your agent

Coding agents in your box's tmux panes can list and read panes, open windows and notify your phone
through the box MCP, a local MCP server that is on by default. Add it to your agent CLIs (Claude Code,
Codex, Grok, Gemini) once:

```sh
termtether box-mcp register     # opt-in; `termtether box-mcp unregister` undoes it
```

`termtether box-mcp disable` (or `TT_BOX_MCP=0` in site.env) turns the server off. On the dev product
the command is `termtether-dev`. More: [`docs/BOX-MCP.md`](docs/BOX-MCP.md).

The installer asks before it installs anything (system packages, Node.js, ttyd) — on your terminal,
even when piped from `curl`. With nobody at a terminal (CI, cloud-init, `ssh host cmd` without `-t`) it
installs nothing and stops, naming what is missing; give it your yes up front with
`curl -fsSL https://termtether.io/install | TERMTETHER_YES=1 bash`.

The installer keeps the console to the few lines you have to read or act on and writes everything else
— package manager, build and service output — to `~/.local/state/termtether/install-*.log`. It prints
that path at the start and at the end, and dumps the tail of it if anything fails. `TT_VERBOSE=1` puts
the whole stream back on screen (it already is when stdout is not a terminal, so CI logs are unchanged),
and `TT_INSTALL_LOG=/path` moves the file.

## How it works

```
   your phone / laptop browser
            │  https://sh.termtether.io/<handle>
            ▼
      ┌───────────┐        outbound-only
      │  signal   │◀───────────────────────────────────┐
      │  (SDP/ICE)│                                     │
      └───────────┘                                     │
            │  WebRTC (DTLS; ICE → TURN if needed)      │
            ▼                                            │
   ┌────────────────────────  your box  ────────────────┴───────┐
   │  mobilebar proxy (:4020) ──► ttyd ──► tmux                  │
   │  box-local authz · signaling client dials OUT               │
   └────────────────────────────────────────────────────────────┘
```

- The box dials *out* to `signal.<base>` — it opens **no inbound ports**, needs no static IP. The old
  relay connector is retired.
- The **mobilebar proxy** runs box-local authorization and, after Trust, serves the terminal UI to the
  browser over the control channel. The data path is a **WebRTC data channel** (DTLS end-to-end). If ICE
  cannot establish, the client fails closed and retries WebRTC — there is no WebSocket relay fallback.
- Access is **OIDC** (Cloudflare Access federating GitHub). Default allow is the **pinned owner only**;
  optional `TT_ALLOWED` adds extra local logins. Dashboard grants are not the live allow list.

## What's in this repo

| Path | What |
|------|------|
| `container/` | the agent: CLI, setup, title-watch; `container/mobilebar/` is the proxy + toolbar |
| `notify/` | on-box notification hooks (Web Push; ntfy optional) |
| `install.sh`, `install/` | the one-line installer + the pinned source-signing public key |
| `scripts/` | the agent-source packager, the toolbar minifier, and the version stamp |
| `pwa/` | web-app icons served with the client |
| `web/` | tiny browser bootstrap (infra-served); session UI is box-served |
| `docs/` | how auth, enrollment, transport, telemetry, and the box's security model work |

The **hosted backend** (auth, signaling, accounts) and the **native Android / TWA** live in
separate repositories. TermTether is open-**core**: this agent is open so you can audit exactly what runs
on your machine; the hosted service is what we operate.

## Security model — why the box is the boundary

We **try not to trust the hosted infrastructure** with your terminal or with who is allowed in.
We **do** trust it to hand you a small bootstrap (first load is TOFU; after Trust we pin it). The
box is the source of truth. This is SSH-shaped **host** authentication, not a local `ssh` binary;
don't read it as "as secure as SSH" or "as secure as a bank."

Everything that decides *who can reach your terminal* happens **on your box**, in this code:

- **Box-local authZ** admits a connection only if it carries a valid IdP identity for a login on your
  box's allowlist (`TT_OWNER` ∪ optional `TT_ALLOWED_SUBS`). Infra `/__authz` is deny-only — see
  [`docs/AUTH-MODEL.md`](docs/AUTH-MODEL.md).
- **Optional extra allow** (`TT_ALLOWED=…` at install) is held locally; the relay can never add to it —
  see [`docs/SHARING-LOCKDOWN.md`](docs/SHARING-LOCKDOWN.md).
- **OIDC pin** (`TT_OIDC_ISSUER` / `TT_OIDC_AUD`) is whose tokens count as that owner. The leftover
  `tt_session` key-pin is [`docs/SESSION-KEY-PIN.md`](docs/SESSION-KEY-PIN.md).
- **Signed source** — the installer and `termtether update` verify an ECDSA signature over the agent
  source against a pinned public key before running it — see [`docs/SIGNING.md`](docs/SIGNING.md).

Because the agent is open, you don't have to take our word for any of it — read it.

## Self-hosting the backend

This repo is the agent; it points at a backend via `RELAY_BASE_DOMAIN` (`auth.<base>` + `signal.<base>`).
Run against the hosted service (the default) or stand up your own — the box↔service wire contract is
documented in [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). Issues and PRs welcome. "TermTether" is a trademark; the license
grants no rights to the name (see [`LICENSE`](LICENSE)).

## License

[Apache-2.0](LICENSE). © 2026 Alex Troxel.

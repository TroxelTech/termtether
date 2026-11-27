# Security Policy

## Reporting a vulnerability

Please report security issues **privately**, not as a public issue or pull request.

- Preferred: open a [private security advisory](https://github.com/TroxelTech/termtether/security/advisories/new)
  on this repository (**Security → Advisories → Report a vulnerability**).
- Alternatively, use the contact listed on the project's GitHub profile.

Please include enough detail to reproduce: affected version/commit, configuration, and impact. We aim to
acknowledge promptly and to coordinate a fix and disclosure timeline with you.

## Scope

This repository is the **box agent** — the code that runs on your machine (the connector, the mobilebar
proxy and its authorization boundary, the installer, and the notify hooks). The hosted relay backend is
a separate, closed component; vulnerabilities there are handled through the same private channel.

Because the agent is open source, we welcome scrutiny of exactly these mechanisms — the authorization
boundary (`passGate`), the sharing lockdown, session-key pinning, and signed source. See
[`docs/SECURITY.md`](../docs/SECURITY.md) for the security model.

## Supported versions

Fixes land on the latest release. Boxes update in place via `termtether update`, which refuses a source
tarball whose signature does not verify against the key pinned in `install.sh`.
([claim test](../container/install-signing.claim.test.mjs)) Run the current release to stay supported.

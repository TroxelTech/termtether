# Signed agent source (`source.tgz`)

`curl … /install | bash` and `termtether update` download the agent source tarball and run it. To give
that integrity beyond TLS, the tarball is **signed at release time** and the signature
is **verified by `install.sh` before extraction**.

- Scheme: **ECDSA P-256** + `openssl dgst -sha256` (verifies on both OpenSSL and macOS's LibreSSL).
- The **public key** is pinned in `install.sh` (`SOURCE_SIGNING_PUB`) and mirrored at
  `install/source-signing.pub` for reference/rotation.
- This public repo builds `source.tgz` **unsigned** on release; the operator's private release
  infrastructure signs it with `SOURCE_SIGNING_KEY` and publishes `source.tgz.sig` next to `source.tgz`
  on `get.termtether.io`. The signing key never lives in this repo.
- The signature is only as good as **what gets signed**. The release job builds on a
  GitHub-hosted runner and attests build provenance for `source.tgz`, `server-version` and `install.sh`.
  **Limitation:** the signing step does not itself run `gh attestation verify` on what it signs; the
  signature rests on where the release job builds (a GitHub-hosted runner, from the default branch).
  **Mitigations:** the public repository's release workflow rebuilds `source.tgz` reproducibly and
  attests its provenance, which anyone can check with `gh attestation verify` and compare byte for byte
  with the signed tarball. `scripts/build-agent-source.sh` is reproducible, so a release can also be
  rebuilt locally from its tag. Two parts of a
  release are compiled, in separate jobs that hold only a read token: the browser UI
  (`container/mobilebar/*.min.js` and `toolbar.min.json`) and the Linux helper
  (`container/peercred/`). To reproduce such a tarball, run `npm ci --ignore-scripts`, then
  `TT_TOOLBAR_MIN=1 TT_PEERCRED=1 scripts/build-agent-source.sh <out>` on Linux. The second flag downloads
  a zig compiler and checks its sha256 before it runs.

## Verification behavior (in `install.sh`)

Verification is **required by default** — the installer fails closed.

| situation | result |
|-----------|--------|
| `.sig` present + `openssl` present + signature valid | ✓ proceed |
| `.sig` present + signature **invalid** | ✗ **abort** |
| `.sig` absent (unsigned/older release) | ✗ **abort** |
| `openssl` missing | ✗ **abort** |
| `TT_ALLOW_UNSIGNED=1` set + (no `.sig` or no `openssl`) | ⚠ warn + proceed |
| `TT_ALLOW_UNSIGNED=1` set + signature **invalid** | ✗ **abort** (a bad signature is never waived) |

`TT_ALLOW_UNSIGNED=1` is the only escape hatch and exists for dev/self-host builds. Note that it waives a
*missing* signature, never a *failed* one: a tarball that fails verification is refused regardless.

There is no opt-in variable to harden this: verification is always on. (`TT_REQUIRE_SIG` does not exist;
setting it changes nothing.)

## The version floor

The signature says the tarball came from the release key. It does **not** say *which* release — one key
signs dev, qa and prod — so `source.manifest.json` (same key, detached `.sig`) carries `version`, `tier`,
`purpose` and the tarball's `sha256`, and `install.sh` refuses anything whose manifest is for another tier,
does not describe the bytes it downloaded, or is **not strictly newer** than the floor.

The floor comes from one of two places:

| how the update was started | floor |
|-----------|-------|
| the unattended 6-hourly timer | `$TT_MIN_VERSION`, passed down by `proxy.mjs` |
| **`termtether update` typed by hand** | derived by `install.sh` from the box's own state |

The derived floor is the higher of `$CONFIG_DIR/release-floor.json` (the high-water mark `proxy.mjs`
persists) and `$INSTALL_ROOT/connector/VERSION` — two files infra cannot write. Without it the manual path
would carry no floor at all, so a CDN that caught an operator at the moment they ran an update could serve
a past release of the right tier and it would install. Neither file being readable means **no** floor: a first
install has none to hold, and a corrupt local file must not brick every future update.

**Deliberately installing an older build** — the one legitimate case the floor blocks — is
`TT_ALLOW_DOWNGRADE=1`:

| situation | result |
|-----------|--------|
| candidate newer than the floor | ✓ proceed |
| candidate older than, or equal to, the floor | ✗ **abort** |
| `TT_ALLOW_DOWNGRADE=1` set + floor was **derived** | ⚠ warn + proceed (that comparison only) |
| `TT_ALLOW_DOWNGRADE=1` set + floor came from `$TT_MIN_VERSION` | ✗ **abort** — the unattended path's floor is not overridable by an inherited variable |
| `TT_ALLOW_DOWNGRADE=1` set + wrong tier / bad hash / bad signature | ✗ **abort** (none of those are version checks) |

It is a **separate switch from `TT_ALLOW_UNSIGNED`** on purpose: "install an older build deliberately" and
"accept a bundle with no signature at all" are different claims, and the second should not be the way to
make the first.

## Second use of the same key: the signed pin set

The bootstrap pin a box enforces is also signed with `SOURCE_SIGNING_KEY`, as a **detached signature over
a small JSON document** — the same scheme (`openssl dgst -sha256 -sign`, ECDSA P-256), the same key, a
different payload. The document names its tier, carries a monotonic `seq`, and lists the same
`{new, previous}` hash window `web/gen-pin.mjs` produces.

- **Minted** at web-deploy time by the release infrastructure, from the dist being published — *not* at agent
  release time, which is the whole point: a pin rotation must not cost an agent release. The second slot is what the tier is **serving** (`--live`), not only the committed previous, so a deploy
  that failed before Pages cannot leave boxes on a set that refuses the live page. A live hash is admitted
  only when a signed artifact already admits it (the committed pin, or the **newest** slot of the tier's
  current set, verified first, so a served old bootstrap still ages out after two deploys). Its older slot
  counts only when a deploy of the **same build** is run again: every path's newest hash must be this build's,
  within 24 hours of that build's first mint (the signed `bridgedAt`, which re-runs copy and boxes ignore). So
  re-running a failed deploy keeps the page still being served, and minting often cannot extend it. Unknown
  bytes are never pinned, and a failed fetch falls back to `{new, committed previous}`.
- **Revoking a page that is still being served.** The page is revoked only once the published set no longer lists
  its hash. Every deploy mints a set, and the order matters:
  1. Ship a build that replaces the bad file, with the committed pin as the tools write it. Its set still lists
     the old page, so that boxes keep working until the deploy lands. Don't remove the old hash from the pin yet:
     CI's web pin check refuses a pin without the page a tier is serving.
  2. Once that build is committed (and released, on a tier that deploys release tags), remove the old hash from
     every path of the committed pin by hand. The tools keep it for a file that doesn't change again.
  3. Deploy with that pin. If the first deploy landed, the same build is enough. If it failed and the old page is
     still being served, make it **another** different build: the same one can keep the page for the rest of the
     24 hours.
  4. Check that the published set no longer lists the old hash. If it does, deploy the same build again, even if the
     last deploy landed: a set minted while the old page was still being served can list it, and so can a failed
     deploy's recovery step. Repeat until a deploy has landed **and** the published set no longer lists the old hash.

  A box that has never accepted a set uses the pin in its agent, so it needs an agent release with the new pin.
- **Signed** by the release infrastructure, which holds the private key.
- **Couriered** to boxes on the existing 60-second `/__authz` poll. Infra cannot mint one, cannot edit one
  (any edit breaks the signature) and cannot roll one back (the `seq` is monotonic and persisted on the box).
- **Verified** by `container/mobilebar/pinset.mjs` against the key the install already carries — the
  installer drops `install/source-signing.pub` beside the proxy as `source-signing.pub` so the box verifies
  pin sets with the same key its own source was verified with.

This grants no new capability: whoever holds `SOURCE_SIGNING_KEY` could already sign an agent containing
any pin file. A document that fails signature, version, tier, monotonicity or the two-hash cap is
discarded **whole**. Freshness (30 days, and not issued too far in the future) gates the **first**
accept only: a set this box already accepted stays in force after that window, so expiry cannot fall
back to the in-agent `container/mobilebar/bootstrap-pin.json` and revive a hash the set had aged out.
The highest accepted `seq` is stored beside the document (`pinset-maxseq.json`, and
`fwd-pinset-maxseq.json` for the forwarding set) and a rejection does not delete it. A box that has
no ratchet file yet keeps an expired set only when that set is already the file on disk. A couriered
replay of an old or future-dated set is still refused, so it cannot become the first accept. With no
accepted set, the in-agent pin remains the floor. `seq` is mint-time unix seconds; a value more than
a day ahead of `issued` is refused so one document cannot wedge the ratchet.

`kid` in the document names the signing key, so moving pin-set signing to a dedicated subkey later is a
data change rather than a protocol change.

## Rotation (public side)

The only key material in this repo is the **public** pin. To rotate, generate a new keypair, replace
`SOURCE_SIGNING_PUB` in `install.sh` + `install/source-signing.pub` here, and hand the new **private**
key to the release infrastructure (it holds `SOURCE_SIGNING_KEY`; that secret is never committed).

```sh
openssl ecparam -name prime256v1 -genkey -noout -out priv.pem   # private → release infra secret
openssl ec -in priv.pem -pubout -out install/source-signing.pub # public  → committed pin
```

`install/source-signing.pub` also roots the Android WebView bootstrap attestation. The app bakes
this public key as the current attestation key and can accept a successor from
`bootstrap_attest_next.txt` (`WebTerminalActivity`). A compromised key therefore also forges
Android-accepted bootstraps. Ship an app release that carries the next key in
`bootstrap_attest_next.txt` before this pin moves; until devices run that release, bootstraps
still have to verify under the key those apps already trust.

Old boxes keep the old pinned key until they next fetch `install.sh` (which happens on every
`termtether update`), so cut a release signed with the new key **before** retiring the old one.

Rotating the key also rotates what verifies pin sets: a box that has not yet taken a release carrying the
new `source-signing.pub` will refuse pin sets signed with the new key and fall back to the pin its agent
carries (loudly, and visible in `termtether doctor`). That is the safe direction, but it means the pin-set
publisher must keep signing with the **old** key until the fleet has the new one.

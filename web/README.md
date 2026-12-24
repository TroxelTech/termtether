# `web/` — the infra-served bootstrap

This builds the **tiny entry page** a browser loads to reach a TermTether box. Cloudflare serves it
because the box has no inbound ports. It is **not** the session UI.

After Trust, `bootstrap.js` fetches `toolbar.js` (ctrl-tunnel.js + toolbar.js, one URL) and the ttyd
client **from the box** over the
verified control channel. A returning tab may reuse a same-origin cache of those bytes, but only
when the box attests the same content hash over that channel — infra never serves the
bundle, and the cache is never the authority. Prod builds (`node build.mjs` with no flags) still
emit the legacy fat page (ttyd + toolbar from Pages) until this is promoted. Dev
(`TT_TINY_BOOTSTRAP=1`, wrangler `--env dev`) emits the tiny stub.

One exception, offline: when the device says it is offline, or the connect itself failed on the network
(`no-route`, `ice-failed`, `connect-timeout`; never a failed box identity, an HTTP answer, or anything after the
connect), a page whose last UI was a part's, with a sign-in held, may run the bundle the box attested on this
device in the last 30 days, from the trusted boot copy only. There, device storage decides what runs, as it does
for the boot copy: safe against the network and Pages, not against a same-origin script writer. Its first link
carries no request, app call or terminal byte until the box attests that bundle, and the parts the page ran,
again; any other answer reloads the page from the box (`bootstrap.js` `openOffline`, `ctrl-tunnel.js` `_offAttest`).

## Trust model

We try not to trust infra with the terminal or with who is allowed in. We **do** trust it to hand
you this stub.

| What | Who serves it | Trust |
|---|---|---|
| Bootstrap (`index.html` + `bootstrap.js` + `sw.js`) | Cloudflare | First load TOFU; after that the browser runs its **trusted cached copy** and adopts new bytes only when the box says they are in its signed set; the box fail-closes (and alarms) if live bytes ≠ signed expected set |
| Toolbar / ttyd UI | Your box, after Trust | Signed agent (`termtether update`) |
| Host key | Your box | DTLS fingerprint + Trust + gist; then pin |
| Identity | GitHub via Cloudflare Access | Third-party IdP; we cannot mint it |

This is **not** "as secure as SSH" (SSH does not download the client from the network) and **not**
"as secure as a bank" (banks trust their origin completely and add ops/MFA/reversal). Accurate:
SSH-shaped host authentication; web-shaped client delivery, with the stub shrunk and pinned.

### Rotations are trusted through the box

The service worker (`/assets/sw.js`, pinned like `/` and `/assets/bootstrap.js`) keeps the entry page the
browser trusted, in Cache Storage on the per-box origin, and answers that origin's navigations with it. So
on a return visit the code that runs is the copy you already trusted, not whatever Cloudflare serves today.

When Cloudflare serves different bytes (a release), that trusted copy:

1. connects to the box as usual: the box's key is the one you pinned with "Trust this box";
2. fetches `/`, `/assets/bootstrap.js` and `/assets/sw.js` as **data** (never executed) and hashes them;
3. asks the box, over that authenticated ctrl channel (`/__termtether/pin-check`), whether exactly those
   hashes are in the pin set it enforces: a set signed with the release key, or the floor shipped inside
   the signed agent;
4. **yes**: replaces the cached copy, lets the new service worker take over, and reloads into the new bytes.
   No card. **no**: shows a warning and offers no way to trust the bytes. The trusted copy keeps working
   where the box itself still accepts the connection (a split that only this browser sees); when Pages
   serves the unsigned bytes to everyone, the box refuses the connection too and says so (`pin-refused`).
   **An answer the box sent that it cannot vouch for** (an older box with no `pin-check`, pins off, a path it
   does not pin): the manual "Bootstrap changed" card, as before. **No answer at all** (a timeout, a dropped
   channel): the trusted copy keeps running with no card and asks again next load.

The cached pair is kept only when the entry page's SRI names the cached bootstrap (each path is signed on its
own, so two signed bytes can still be a pair the browser refuses). The older of the box's two signed slots is
not adopted over a copy that already holds the newest, so the origin cannot roll the trusted copy back. None of
the entry page's served headers is kept: headers are not pinned. The cached copy's CSP is the policy the
pinned page itself carries (`<meta name="tt-boot-csp">`, emitted by the build), checked to allow `'self'`
and every inline script the page has, to carry exactly one `object-src 'none'`, plus `frame-ancestors https://sh.<base>`. It equals what the build
serves on the box origin minus the report directives, and because it is inside the
pinned page it changes with the rotation that ships it.
The dev CSP report collector does not see loads of a
cached copy. Once a trusted copy exists, every GET navigation on the per-box origin
is answered with it, whatever the path, so a frame or a top-level visit does not run the origin's own document beside it
(see the leftovers for what a worker cannot cover). No failure
card offers a way to drop the trusted copy: a card anything can trigger must not be a way past the box. One
case gets the manual card instead of the failure card: the trusted copy fails the box identity check (for
example an older copy that cannot verify a newer box's attestation) while the origin serves a different
`/` or `/assets/bootstrap.js`. Such a copy never connects, so it can never ask the box to replace it. The
"Bootstrap changed" card names the failure and every changed hash, and only the owner's Trust replaces the
cached copy; nothing is adopted on its own. A copy whose page and bootstrap match what is served, a key
GitHub refused (`gist-key-mismatch`, `owner-mismatch`), and a failure a legitimately newer box cannot
produce (`bad-sig`, `dtls-mismatch`, `fp-mismatch`, `nonce-mismatch`: those point to tampering, not to an
old copy) still get the failure card. Because anything that can fail an offer can also reach this card, the
card asks you to compare the hashes with the release's `bootstrap-pin.json` before you trust them. The card is in the bootstrap itself, so a browser already holding an older copy runs
that copy's rules: it gets this card only once it holds a copy that has it. If
the box refuses an offer because its own fetch saw unsigned bytes, it says so with a fixed code and the page
shows that instead of a generic failure (display only).

The served bytes never ask and never decide. Apart from what a worker cannot cover (the leftovers), they run
only when there is no trusted copy (first contact, a
browser without service workers, or after the cache is cleared), on a hard reload (Shift-reload bypasses the
worker), and in browsers that give the worker no `resultingClientId` (Safari before 16), where the cached
copy could never ask the box and so is not used. Then the manual cards (Trust this box, Bootstrap changed)
are the gate, exactly as before. Those are the only bootstrap prompts left. A non-GET navigation on the
per-box origin (other than the share target) is answered by the worker itself (405) while a trusted copy exists,
never by the origin.

A new service worker waits instead of taking over. The trusted page lets one in only after re-checking the
script (`registration.update()`) and then hashing `/assets/sw.js` again: it must still be exactly the hash
the box vouched for (or the one already trusted). An origin that serves the worker's own update fetch
different bytes from the page's (split serving) is not caught by this. Otherwise a waiting
worker takes over once every page using the old one has closed. That is as far as the platform lets a worker
gate its own replacement.

The box re-checks the served bytes itself every 10 minutes as well as on every offer. Bytes outside its
signed set are refused (fail closed, as before) and, if that lasts 5 minutes, the owner gets one urgent push
(at most one per set of bytes per 6 hours, one of any kind per hour) and `termtether doctor` prints a red
`pin alarm` line.

Sign-in: before the popup, the box page tries a hidden frame to `id.<base>/bridge2` (no `fresh=1`). When
the Access session on `id.` is live this returns the handle-bound token with no prompt. `/bridge2` may be
framed only by the handle's own `sec-` origin and the `sh.` locator above it (CSP `frame-ancestors`), and
the token is posted only to the `sec-` origin. After a refusal, or when the frame gets nothing within a few
seconds, the popup with `fresh=1` is the path. After the box refuses a token on a device, silent sign-in
stays off on that device for a week or until a sign-in is accepted again, so "Sign out all devices" is not
undone by it on a device that held a session. A device that never held a token for the handle, and that
still has a live Access session, can now sign in with no click where it needed one before (the known one-click
residual, one click shorter). A token from the frame is never treated as "just minted by the popup", so its
refusal leads to the popup, not to "Not authorized".

Automatic sign-in (no click), on a tier that switches it on: a browser signed in to GitHub, with the OAuth
app authorized but no Access session on `id.`, still fails the hidden frame, because Access and GitHub
auto-approve only in a **top-level** navigation and Access refuses to render in a frame. So when the frame
gets nothing, the box frame asks the kernel (`{type:'tt-autosignin'}`, no payload) and the kernel at
`sh.<base>` sends the whole tab to `https://id.<base>/signin-return?h=<handle>`. The handle is the one the
kernel mounted the front frame for, never one from the message. Access signs the browser in on the way, and
the id host answers with a 302 to `https://sh.<base>/<handle>`. Back on the kernel, the frame's first hidden
`/bridge2` attempt runs even inside its one-a-minute gap (once), finds the Access session, and mints the
token as before.

- **No open redirect, no token in a URL.** The id host computes the return target itself: its own tier base
  plus a handle that passed the handle syntax check, so it is always `https://sh.<base>/<handle>`. It reads
  no `return`, `origin`, Referer or fragment. Neither leg of the trip carries a credential: the token is
  still minted only inside the hidden frame and posted only to the `sec-` origin.
- **At most once per tab.** The kernel and the frame each mark the tab in their own `sessionStorage` before
  they navigate or ask, so a browser with no GitHub session goes to GitHub's login once and, back here, gets
  the ordinary card. Every reload in that tab after that is the card and its popup, as before. A new tab
  has its own `sessionStorage`, so it gets its own trip.
- **The same holds as silent sign-in.** No trip for a week after the box refused a token on this device,
  or until a sign-in is accepted again; none in the Android app (its launch parameter, its WebView, or its
  version in the frame's storage); none from a box page that is not a kernel frame; none from a frame in the
  back. "Sign in with a different account" spends the tab's mark, and the refusal that led to it blocks the
  other tabs, so the "Signed out" card is never undone by an automatic sign-in.
- **The switch is the server's.** The trip runs only when the tier's `/__origin-hash` answer carries
  `autoSignin: true` (exactly `true`), which both the kernel and the frame already fetch. A tier that does
  not send it runs none of this: no ask, no mark, no change to the silent sign-in gap. The id host's
  `/signin-return` is a 404 on such a tier too. Infra already serves this page, so trusting that field gives
  it nothing new: all it can do is send the tab to the tier's own id host.
- **The trade-off.** A visitor not signed in to GitHub lands on GitHub's sign-in page instead of this card
  with its explanation and Reload. That is where the button leads too.

**The compatibility contract this creates.** A cached copy replaces itself only after it has connected to
the box and asked. Every later release therefore has to keep an older cached bootstrap able to connect: the
tier's signal and id hosts (baked into the cached `index.html` and its CSP), the offer, ICE and ctrl-auth
wire formats, and `/__termtether/pin-check`. The cached CSP's `connect-src` names only the
hosts the page reaches (`container/mobilebar/connect-src.mjs`), and a copy that does not adopt newer bytes (the box declined
or did not answer) runs the box's newer toolbar under its own older list. So a host the toolbar starts to
reach must be added there first, in a web deploy that lands before the agent release that uses it, and the
copy keeps failing that host until it adopts a page that names it. A release that cannot keep that must first ship a signed
`sw.js` that retires the `tt-boot-v1` cache (it takes over once every tab on the origin has closed). A copy
that has the stale-copy card above offers the owner the manual card when it can no longer verify the box. An
owner who is stuck on an older copy can clear the site's data for `sec-<label>.<base>` (on iOS, remove and re-add the
home-screen app), which returns them to first contact.

The trusted copy that seeds the next release runs its OWN rules, so these are part of the contract too.
The frozen copy is: the `<meta name="tt-boot-csp"
content="...">` tag exactly as this release parses it (name before content, double quotes, no entities), a
policy with exactly one `script-src` naming `'self'` and every inline script's hash and no `frame-ancestors`,
`report-*` or `sandbox` directive; the bootstrap tag `<script src="/assets/bootstrap.js?v=<hex>"
integrity="sha256-...">`; and the cache layout (`tt-boot-v1`, `index.<sha>.html`, `bootstrap.<sha>.js`,
`meta.json` with `v: 1`). The frozen v2 copy is those same rules plus exactly one `object-src` whose only
source is `'none'`. A cached copy also updates only while `/`, `/assets/bootstrap.js` and
`/assets/sw.js` answer 200 at exactly those URLs with no redirect; otherwise it notes `boot-unread` and stays
on its bytes. Changing any of them needs a new frozen copy beside the old one, and builds that
pass both until no copy running the old rules can still be cached.

**One step after this rotation.** Its pin window lists the previous `sw.js` as the second slot, and that
worker calls `skipWaiting()` and has no trusted cache. While it is in the window an origin can serve it
(signed bytes, so the box sees nothing) and a browser will take it, which puts that browser back where it was
before this release. Once every tier serves the new `sw.js`, rotate once more so that `/assets/sw.js` lists
only the new hash. With auto-trust in place that rotation shows nobody a card.

**Rollout of the first cached copy.** The first load after this lands runs the served bytes (the old worker
does not cache) and records them once the owner has trusted them. The new worker no longer takes over by
itself, so the cached copy is used from the first load after every tab on that origin has been closed.

When the box says yes but the bytes cannot become the cached copy (their SRI pair does not match, the page
carries no usable `tt-boot-csp` policy, or the cache will not take the write), and when the origin serves
the older signed slot over a copy that already holds the newest, the trusted copy keeps running with no card.

Honest leftovers:

- **First contact records what a probe was served.** With no trusted copy, the page that just ran (the served
  bytes) records `/`, `/assets/bootstrap.js` and `/assets/sw.js` as the copy once the owner has trusted the
  bootstrap's hash, from separate `fetch()` probes. An origin that answers the probes differently from the
  navigation chooses what is recorded. That is first-contact trust (TOFU), as before: the served bytes that
  ran first could write the cache themselves.
- **After the box says no about `sw.js`, the browser still activates that worker** once every page using the
  old one has closed. The platform gives a worker no way to refuse its own replacement.
- **`<object>` and `<embed>` documents bypass the worker.** The platform never routes them through a service
  worker, so a page that embeds a `sec-` URL that way (the locator `sh.<base>` always runs the served bytes)
  gets the origin's own document at the box origin, beside the trusted copy. That document can read the
  origin's storage, rewrite the cache, script the live trusted frame through `parent.frames`, and frame
  `/bridge2` for a silent sign-in. It needs a hostile origin, the same capability as replacing
  `sw.js`, and the box's own fetch does not see it. Speculation-rules prerender of a `sec-` URL is not
  evaluated.
- **The locator can navigate the frame.** It decides what the box page shows, but any `sec-` navigation it
  causes is answered with the trusted copy.

- **The origin can replace the service worker.** The browser re-fetches `sw.js` at least every 24 hours,
  and the origin can serve any `sw.js` it likes; a hostile one can call `skipWaiting()` itself and then
  serve anything, including a page that never asks the box. The origin can also send `Clear-Site-Data`,
  which drops the trusted copy and puts you back at first contact. The box's own fetch of `sw.js`, the
  fail-closed refusal and the alarm are the detection; they do not prevent a targeted swap that the box's
  fetch does not see. Web Push is decrypted by this worker, so a replaced worker can also read or drop
  pushes, the alarm included.
- **The box fetches `sh.<base>`, not the per-box origin.** Both are the same Pages project, but an origin that
  split-serves by Host can show the box clean bytes and serve the `sec-` origin something else. A browser with
  a trusted copy still asks the box about exactly what the `sec-` origin serves, so it does not adopt such
  bytes; first contact, the fail-closed refusal and the alarm do not see them, and nor does the worker's own
  update fetch (above).
- **`tt-sw-activate` is a convention, not a gate.** The worker takes the message from any page of its origin:
  the trusted copy, first contact, or an origin document that a worker cannot cover (the leftovers above).
- **The locator `sh.<base>` always runs the served bytes.** It holds no credential and runs no box code, but
  it decides which frame to show and can overlay it (as before).
- **The box's push suppression is a best effort.** While the box's own fetch shows unsigned bytes it sends
  pushes with no title or body text, judged from the `sh.` fetch only.
- **The waiting worker's script is not readable.** The trusted page hashes `/assets/sw.js` as served now
  and lets the waiting worker in on that; the browser fetched the worker's script itself, so a split-serving
  origin could hand the two different bytes.

- **First load** of the stub is TOFU. The server that sends the page also sends the checker.
- **Targeted MITM** between one phone and Cloudflare while the box's own fetch sees a clean origin.
- **Same-document wrap:** a poisoned stub that already ran can hook the later box-served app. Shrinking
  the stub + box fail-closed + TOFU-pin is the accepted residual, not a proof.
- Asking the **browser** "what JS are you running?" is useless (the poison lies). The box fetches
  Cloudflare itself.

## Build

```sh
node web/build.mjs                 # default = prod tiny (TT_TINY_BOOTSTRAP via wrangler.jsonc)
TT_TINY_BOOTSTRAP=1 node web/build.mjs   # tiny stub (dev)
```

Expected hashes live in `container/mobilebar/bootstrap-pin.json` (rotated by `web/gen-pin.mjs`).
Dual-hash `{new,previous}` is the routine publish window: ship the new hashes in the agent **before**
cutting Pages over. Do not keep `previous` in the set if it is poison. For a fat→tiny cutover where
Pages must stay on fat while the fleet updates, use the bridge form:

```sh
TT_TINY_BOOTSTRAP=1 TT_ID_HOST=id.termtether.io TT_SIGNAL_HOST=signal.termtether.io node web/build.mjs
node web/gen-pin.mjs --base termtether.io --dist web/dist --also-live https://sh.termtether.io
```

That pins `{built-tiny, live-fat}` (still ≤2 per path). After tiny is live, drop the fat hash and
release again. Prefer the dual list over disabling `pinEnabled`.

`gen-pin --check` (the CI `pin` job) checks the second slot too. For prod, the hashes pinned at the newest
`release-*` tag are what the tier serves, so they must stay in the window. On every tier, a hash after the
head must be one the previous commit already pinned. A second rotation inside one release cycle therefore
needs the `--also-live` form, not a plain rotate.

## How to verify a deployment

1. `TT_TINY_BOOTSTRAP=1 node web/build.mjs`, then compare `web/dist/hashes.txt` against
   `curl <url>/<file> | sha256sum`.
2. Diff `web/dist/index.html` — it must not contain toolbar.js or the vendored ttyd bundle.
3. The box-served ttyd client is stock **ttyd 1.7.7** (see `vendor/README.md`); toolbar.js lives in
   `container/mobilebar/` on the box.
4. On a fat-page build, `index.html` is a small shell that loads
   `/assets/ttyd-client.<hash>.js`. That file is the vendored page's inline `<script>` body byte for byte —
   extract it from `vendor/ttyd-client.html` and compare, or check it against `hashes.txt`. Everything under
   `/assets/` is served `immutable` because every name or `?v=` there is a content hash; the unhashed font
   URLs the client asks for are `_redirects` aliases onto the hashed file.

# Transport telemetry (what your box measures, and what leaves it)

Every connection to your box is a WebRTC data channel: **direct** (a host or server-reflexive
pair) or **TURN** (relayed ICE). There is no WebSocket relay. The box measures how often each
path is used. This documents exactly what is collected and how to turn reporting off.

Not telemetry, and not covered here: an enrolled box also reports who it is shared with to infra's
deny-only share mirror (the `email:` identities of its owner and guests, kept as keyed tags on infra's
side, and the owner's numeric GitHub user id, `github_id`, once `owner link`ed). `AUTH-MODEL.md`
documents that report.

## A. Local tally (never leaves the box unless you opt in)

The browser client picks a transport and beacons the outcome back to its own box, which tallies it in
`~/.local/share/termtether/rtc-stats.json`:

- `direct` / `turn` / `ws` counts, split `byDevice` (`desktop` / `mobile` / `unknown`). The client reports
  its own platform in the beacon; `unknown` is the bucket for a client too old to report one and whose
  `User-Agent` did not reach the box, so a classification failure shows up as a gap instead of being
  counted as a desktop. A connection counts as `turn` when **either** end of its selected candidate pair is
  a relay. The box adds its own TURN, so this browser's direct candidate paired with the box's
  relay candidate is relayed too. Builds before that change counted it as `direct`, so the hourly `turn`
  count can step up once a box updates.
- `ws`, its **reasons** (`wsReasons`) and `wsNoTurn` / `wsWithTurn` are still reported with the rest of
  `rtc-stats.json`, but no longer grow. The terminal has had no WebSocket transport since the WS fallback was removed,
  and every `ws` beacon since then was a mislabelled sample (a socket handed off or mid-swap when it
  sampled), always with reason `unknown`. A box from that change on counts only `direct` and `turn`, so
  its hourly `ws` count is 0; the counts it already holds stay as they were. A client from that change on
  counts a connection only from a sample taken on its WebRTC data channel, and a link that closed before
  its final sample counts as its last real sample, not as `direct`.
- For every Web Push subscription the box refused because the browser's push service is not on its list
  (FCM, Mozilla, Apple, WNS): that push service's **host name**, counted (`pushRefused`, at most 12
  names). An IP address counts as `ip-literal` and a private or special-use name (`nas.local`,
  `router.lan`, `localhost`) as `private-name`, so no LAN address or name is recorded. This is how a
  browser vendor missing from the list gets noticed.

Read it locally any time: `GET /__termtether/rtc/stats` (and `/rtc/diag` for the recent-ICE ring
buffer). `/rtc/stats` is **counts only**.

`/rtc/diag` is a 20-entry debug ring describing the last connections *and* the last failed attempts, so
alongside counts it holds coarse connection metadata: a timestamp, the device class, the chosen transport,
the phase (`open` / `late` / `settle` / `failed`), a short failure-reason token (e.g. `attempt-failed`,
`ice-dead`, `needs-trust`, `offer-failed`: a fixed word, never an error message), the browser's ICE and
gathering state names, and ICE candidate **types** (`host` / `srflx` / `prflx` / `relay`) with their
pair states.

It also holds **link-churn counters** for the tab that sent the beacon: how many times the link stalled,
how many of those healed themselves versus rebuilt the session, how many replacement-connection races
were run and how many of them were won, plus how long the **last** stall lasted, in milliseconds. These
answer whether a reconnect actually got faster; they are counts and one duration, tied to no identifier.

Alongside those it holds **tunneled-request outcomes**: of the `/__termtether/*` control requests this tab
sent over the WebRTC control channel, how many got a prompt reply, how many got one only after a
five-second wait, how many never got one at all (the 120-second backstop fired), how many were cut off
when the channel went away, and the longest any single one took. A data channel reports itself open for
the whole of an ICE stall, so these are how the box tells whether "the channel is open" was actually true.
They are counts and milliseconds — no path, no method, no body, nothing saying which request was which.

It also says what the **last wake reload** cost: whether this page load came from a
reconnect that had to reload the page (`reload` 1/0), whether the reloaded app came from the browser's
own bundle cache (`bundle` hit/miss, with a one-word reason on a miss: `first`, `changed`, `evicted`,
`no-attest`), and how many milliseconds passed from the control-channel sign-in to the terminal opening.
A flag, a fixed-vocabulary outcome and a duration — no hash, URL or identifier.

And it says what **switching back to a kept box** cost. The kernel page keeps up
to six box frames and raises one instead of reloading; a box in the back closes its terminal and keeps
its connection. Each raise sends one extra report (`phase: switch`) with: how many switches this page has
made (`switches`), how many found their kept connection still alive (`switchWarm`) versus had to rebuild it
(`switchCold`), the milliseconds from the switch to the first terminal byte (`lastSwitchMs`), how long the
box sat in the back (`lastBgMs`), and whether the box granted its background lease (`bgLease` ok/denied).
Counts, two durations and a two-word enum — no handle, no box name, nothing about which box it was.

It also says whether the link **keeps opening and dying**: how many connections in a row
reached sign-in on the control channel and then never delivered anything (`deadStreak`), the fixed word
for why the last one ended (`lastDead`: `no-first-byte`, `ice-disconnected`, `ice-failed`, `dc-closed`,
`attempt-failed` or `contended`), the candidate **types** and protocol of the pair it used (`pair`, e.g.
`relay/srflx/udp`), and one yes/no: whether this browser and the box reach the internet through the
**same public IP** (`sameNat`). The browser compares the addresses itself and sends only the yes/no;
neither address leaves it.

Memory per kept frame is not reported (browsers expose no per-frame number to the page). To measure it by
hand in Chrome: open Task Manager (Shift+Esc, or ⋮ → More tools → Task manager); each kept box appears as
its own `Subframe: https://sec-….<base>` row once site isolation puts it in its own process — read the
Memory footprint column with 1, 2 and 6 boxes open. In DevTools → Memory, "Heap snapshot" with the
JavaScript context picker set to one `sec-…` frame gives that frame's JS heap alone.

Neither endpoint ever holds terminal content, keystrokes, or command output. Neither holds **network
addresses**: ICE candidates are reduced to their type token before they leave the browser, and the box
re-applies that filter on arrival, so a client's LAN or public IP cannot enter the ring even from an old
or modified client. This matters because the ring is readable by every user the box allows, not only the
one whose connection produced the entry.

For a relay test, each connection report also says how much data each candidate pair carried:
bytes sent and received and the number of connectivity checks sent and answered, with the pair the
browser selected marked. It says whether the opt-in relay-only test switch was on (`icePol`: `relay` or
`all`). The box adds its own side of the same connection: its selected pair's two candidate **types** and
protocol (for example `relay/srflx/udp`), the bytes it sent and received, and the round-trip time. To find
its side, the browser sends the first 8 bytes of its own DTLS certificate fingerprint, a value already in
the connection offer. The box uses it only to look up the connection and does not store or log it. These
are numbers and fixed words, never addresses. A quality switch may add `qswitch`
(`relay` or `direct`) and `reason` from a fixed word list: stalls, a high heartbeat round trip, the
measured comparison, a network remembered for a day, a network change, or which TURN transport won.
The network is a hash kept in the browser. The hash and the address are not in the report.

Both endpoints require an authorized session, are box-local, and are never part of the aggregate report
below.

## B. Optional aggregate report (opt-out)

If enabled, the box periodically POSTs the aggregate counts above (plus its build version) to the control
plane so the operator can see, per handle, what fraction of traffic is relayed. The payload is clamped to
the known counter shape server-side; it carries **aggregate counts and a version string only**, never any
session payload.

- **Opt out:** Settings → 📡 Telemetry on the box, or set `TT_TELEMETRY=off` on the box (which locks the
  setting off) — no report is ever sent.
- **Cadence:** once ~30s after start, then every ~15 minutes.
- **See exactly what is sent:** Settings → 📡 Telemetry → *🔍 See exactly what's
  shared* shows the JSON body the box posts, built by the same function as the real report. The body is
  `{ handle, ver, stats }`: `handle` is the box's handle, `ver` its build, and `stats` the whole local
  tally in `rtc-stats.json`, not only the counts: `direct` / `turn` / `ws`, `byDevice`, `since` (when
  counting started, to the millisecond), `last` (`{ t, dev, at }`: the last connect's transport, device
  class and exact time), and, once they exist, `wsReasons` and `pushRefused`. A file written by an older
  build can still carry retired keys such as `wsNoTurn` / `wsWithTurn`; they are sent as they are. The
  device credential goes in a request header and is not part of the body. While telemetry is off there
  is no body and the button is hidden.
- **Link quality:** `stats.linkQ` is cumulative histograms, counts of samples in RTT,
  echo-latency, loss and stall buckets, split by `direct` and `turn`. Numbers only, no per-event rows.
  They ride the same `{ handle, ver, stats }` body, so *See exactly what's shared* shows them. When
  telemetry is off that POST is not sent.
- **Auth:** the report is authenticated with the box's own device credential (the same one used for the
  authorization check); an unauthenticated party cannot submit stats for your handle.
- **History:** besides the latest report, the control plane keeps up to 30 days of history
  per handle for the connection chart on your dashboard. Each row is the handle, a time and a kind, and
  holds only values the latest report or the box's liveness already shows:
  - **per UTC hour**, how many connections took each transport (`direct` / `turn` / `ws`): the increase in
    the counts above during that hour, one row per hour, written only when the counts moved (an idle box
    adds none). The other parts of the report (`byDevice`, fallback reasons, `pushRefused`) are not kept
    over time;
  - **version changes**: the new reported version and the one before it;
  - **offline and back online**: when a box that had been silent for more than 5 minutes checked in
    again, the time it was last heard from and the time it came back, taken from its regular
    authorization check and from the report. A box that stays online adds none.

  No IP address, device name or other request data is stored in it. The chart also marks when a device
  was enrolled for the handle; that comes from the existing device records, not from this history.
- **History follows the telemetry setting.** It is kept **only while telemetry is on**, whichever opt-out
  above turned it off: a box with it off sends no report, so it gets no transport or version rows, and
  no offline/online rows either, even though its authorization check keeps running.
  The control plane counts a box as telemetry-on while its last report is within 45 minutes of when it
  was last seen. So after you turn telemetry off, a box that goes offline within 45 minutes of its last
  report can still get that gap recorded: the time it went offline, and the time it came back, even if
  it comes back days later. A gap that starts later than that is not recorded. Turning it off does not
  delete what was already kept: those rows age out under the 30-day limit below.
- **Who can see it:** only the handle's owner, signed in, on their dashboard. Any other account gets the
  same "no such handle" answer as for a handle that does not exist.
- **How long it is kept:** a daily job deletes rows older than 30 days, in repeated passes so a whole
  day's expired rows go in one run (anything one run cannot reach goes in the next), and keeps at most
  the newest 3,000 rows per handle. Releasing the handle or deleting the account deletes its history at
  once.

That's the whole surface. The box never reports terminal I/O, file contents, or which commands you run —
by design, most of that never reaches the network in plaintext at all (see `SECURITY.md`).

## C. Help test dev builds (opt-in, dev boxes only)

A separate consent from A and B, offered only on a **dev-tier** box (`termtether.dev` or a subdomain). A
prod, qa or self-hosted box never shows the option and never sends anything for it. It is **off by
default**; turning telemetry (B) on or off does not change it.

- **What is counted:** how many minutes a terminal on this box is in *active* use, per termtether
  version. A minute counts when at least one terminal is attached **and you typed in it in the last 10
  minutes** (a ttyd input frame). Output never counts: an idle tab with tmux's clock ticking is not use.
  Typing in the first 5 seconds after a terminal attaches is ignored (that is the terminal answering
  tmux, not you). It is counted per box, not per tab.
- **What leaves the box:** for each version (at most 20), the total active seconds and the day (UTC) the
  box first counted that version — the day only, never the time of day. Never terminal content, keystrokes, commands, window names, or a timeline.
  The running totals are re-sent every 15 minutes whether or not they changed, so the timing of a report
  says nothing about when you were active.
- **Where it goes:** `https://auth.<relay>/__dev-usage` on the control Worker, authenticated with the
  box's device credential. The dev control-plane database keeps one row per (handle, version): the
  largest total it has seen and the earliest first-seen day (the Worker rounds to the day as well). No history, and no IP address or other
  request data is stored.
- **Who can read it:** the operator, as per-version totals and box counts only, never a handle.
- **See exactly what is sent:** while it is on, *🔍 See exactly what's shared* under
  *Help test dev builds* shows the report body `{ handle, ver, usage }`, built by the same function as the
  real report. `usage` maps each version to `{ activeSec, since }`, where `since` is the UTC day only. The
  device credential goes in a request header and is not part of the body.
- **On / off:** Settings → 📡 Telemetry → *Help test dev builds*. The operator can force it with
  `TT_DEV_USAGE=on` or `TT_DEV_USAGE=off` on the box, which locks the toggle. Locally, the choice is the
  file `$CONFIG_DIR/dev-usage-on` and the running totals are `$CONFIG_DIR/dev-usage.json`.
- **Off deletes:** turning it off stops counting, deletes the local totals, and asks the Worker to delete
  this handle's rows. Until the Worker confirms, a marker (`$CONFIG_DIR/dev-usage-forget`) stays on the
  box, the delete is retried every 15 minutes, and no report is sent, so a report that was already on its
  way cannot bring the data back; the Worker also refuses this handle's reports for 30 minutes after a
  delete. The settings sheet shows *Deleting shared data…* until the Worker confirms. An operator who
  switches `TT_DEV_USAGE` to `off` gets the same delete: on the next start, a box that had counted
  anything writes the marker, drops its local totals and sends the delete.

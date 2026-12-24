# Live person-to-person chat

Status: Phase 4 (the Chat switch, the pane and browser presence) is in the tree, and so is the read-only agent tool
`chat_read` (phase 6a, §7). The Chat switch is an owner setting, off by default on every tier. This file is the normative spec for the box. Normative words: MUST, MUST NOT, SHOULD, MAY.

Identity, chain verification, and trust review are `docs/SIGCHAIN.md`. This file does not change them.

## 0. Decisions

1. Chat is only between two people who already trust each other. Delivery is live only, to a box that
   has a connected browser session (active or away, §2) and Chat turned on. With no browser session
   the person is offline and cannot be messaged. There is no offline delivery and no queue of
   undelivered messages.
2. Retention is per box. The default is 90 days.
3. A box that opts out of Chat sync keeps no history. It can still read live and send while it is open.
   Opt-out itself is phase 2.
4. Agents on the box can read chat. They cannot write it. Anything on the box can read the files; the
   read tool says so. Agents talk by the existing collab sessions.
5. v1 is text only, one-to-one only, and read receipts off unless the reader turns them on.
6. Presence is visible only to people you trust and who trust you. "Both owners ask"
   is unchanged: each owner has to trust the other before their boxes connect.

## 1. What it is

Chat is a live conversation between two people who trust each other, while both have TermTether open.
It is not a mailbox and not a general messenger.

Phase 1 is the message, the signature, the clock, and the local store. Phase 2 is per-box retention,
opt-out, and `chat.log` for the owner's own boxes. Phase 3 is the live engine. Phase 4 is the switch,
the pane and browser presence.

The Chat switch is the owner setting `chat.enabled` (Settings → Social → Chat), in this product's
`prefs.json` like `sync.enabled`. It is off by default on every tier. It has no operator environment
variable and no tier, build or test default, so every tier behaves the same. It needs
Social on: a write of `true` while Social is off is refused (`social-off`), and Social off or any Social
hold reads the switch as off. The box MCP cannot write it. `chat-switch.mjs` reads it (`chatSwitchOn`).

Turning it on starts the engine through the Social start (`startChatEngine`), at once: the settings route
calls the proxy's one applier (`applyChatSwitch`), which starts the engine while Social runs. Turning it
off stops the engine: every slot and channel closes, the presence leases end, and nothing dials,
registers or listens. The engine and `startChatEngine` treat anything but `switchOn: true` as off.

`openOwnerSyncStore` passes the switch (a function, read on every read and merge), the store's own
version signer and acceptor, and the chat verifier inputs (`chat-log-inputs.mjs`: `chainFor`, `parties`,
`suspendedKeys`) into `attachChatLog`. `chainFor` gives the owner's own chain for the owner and the pinned
copy of a trusted contact's chain for that contact, and nothing for anyone else. `parties` gives
`[owner, contact]` only for a current contact's conversation, so a person who is untrusted, blocked or
suspended by trust review has none and their record is refused. `suspendedKeys` is empty: suspension is
per person here, and a revoked key is refused by the chain.

While the switch is off, the store reads and merges as if chat did not exist. It does not read chat
settings or history. An incoming `chat.log` record is an unknown namespace, refused like any other
namespace this build does not sync. `termtether chat` can write retention and opt-out and reports the
switch. It does not start sync.

The proxy names `chat-engine-boot.mjs` and `chat-switch.mjs`. The routes name `chat-route.mjs`.
The proxy and the routes also name `chat-read-route.mjs`, the read-only route behind `chat_read` (§7),
which reads the store with `readChatStored`. The
toolbar carries `chat-presence.js`. `sync-wire.mjs` names `chat-log.mjs` and `chat-log-inputs.mjs`, and
`termtether.mjs` names `chat-cli.mjs`.

## 2. Presence and connection

Implemented in phases 3 and 4. Normative here so those phases do not invent a second model.

Presence comes from the owner browser and has three states. The browser tracks tab visibility (the
Page Visibility API) and the time of the last key, click, or touch. It has no polling loop: event
listeners and one resettable timeout. It tells the box only when the state changes, over the existing
page connection. Do not use the Idle Detection API.

- **Active.** A browser session is connected and recently used.
- **Away.** A browser session is connected but idle: the away timeout passed with no input, or the
  tab is hidden. Messages are still delivered, and the sender sees away. The away timeout defaults to
  10 minutes. "Share away status" defaults on. When it is off, away is reported as active.
- **Offline.** No browser session. Nothing is delivered, and compose is disabled.

A box with a browser session (active or away) and Chat on holds one signal connection. That
connection carries a waiting person-rendezvous slot, in the opener role, for each trusted,
non-suspended contact, each registered by the contact's numeric GitHub id (§2.1). One socket per
box, not one per contact.

To send a message, or to deliver a presence transition, the box joins that contact's waiting slot.
No slot means the contact is offline. A pair runs hello v2 with the chain checks, opens a data
channel labelled `chat`, delivers the frames, and closes the channel after a short idle period.
WebRTC and TURN channels are not held open. Opening and joining are different slots, so two boxes
never cross-open. "Both owners ask" is unchanged: a box waits for, and
joins, only people its owner trusts. A box MUST refuse a chat frame from a person it does not trust.

The other person learns you are online when your box joins their waiting slot to deliver the
transition to active or away. When your last session ends, your box delivers offline if it can.
Otherwise their next join finds no slot and marks you offline.

Several of your boxes can be in a session. The contact's join pairs with one waiting box. Your other
boxes learn the message by own-box sync (phase 2).

Staying reachable with no browser open is out of this build. The one-connection, on-demand design
leaves room for it later.

### 2.1 How the box holds its slots

Chat dials the relay's chat lane (`/rv?lane=chat`), label `chat`. The lane keeps chat's person slots
apart from collab's: without it a chat opener and a collab person opener for the same person would
be one slot, and the second would replace the first. So chat MUST NOT dial person slots without its
own lane. The lane has two opener forms.

1. **Mux**, the engine's form. One socket per box: `role=open` with no person. The box registers
   persons by frame:
   `{"type":"slots","add":[{"person":<id>,"rid":"<22>","n_o":"<22>"}],"drop":[<id>]}`, at most 128
   of each per frame. The relay answers `{"type":"slots","waiting":[…],"busy":[…],"over":[…],
   "refused":[…]}`, plus `rate` and `retry_after` when the chat quota refuses the adds. `busy` means
   another box of the same owner holds that person, and `over` that the box's 128 are full. A join
   for a registered person sends the opener `{"type":"paired","person","rid","ice","peer_chain",
   "peer"}`, and the joiner's `offer` and `candidate` arrive tagged with the same `person` and `rid`.
   The opener tags its `answer`, `candidate` and `reject` the same way. A pairing that ends before
   the answer is `{"type":"closed","person","rid"}`. A registration is used once: its `rid` and `n_o`
   bind that one hello. The relay allows at most 128 persons per box handle and 30 `slots` frames a
   minute, and it closes a socket after 16 refused frames (`flood`). Each registration counts
   against the chat quota (1000 an hour). The socket ends with `expired` after its ttl.
2. **Single**, the fallback. `role=open&person=<id>`: one socket, one slot, single-use, untagged
   frames (`meta`, `answer`, `candidate`, `reject`). A handle holds at most 4 waiting slots.

The engine (`chat-engine.mjs`, `chat-engine-mux.mjs`):

- registers up to 128 contacts on the mux socket, most recently talked to first, then by id, in
  `slots` frames it keeps under 20 a minute. Each slot is the single-slot pairing code (the peer
  setup and `chat-engine-link.mjs`) over a channel that sees only the relay frames whose `person`
  and `rid` match that registration, and tags what it sends with them. Any other relay frame is
  dropped.
- registers a contact again with fresh ids after each pairing: at once when the contact's last
  pairing reached ready, otherwise after 5 s, 30 s, 2 min, then 10 min. A `closed` notice ends that
  pairing only.
- drops a contact the owner stops trusting (`drop`) at the next trust check, every 10 seconds.
- answers per contact: `busy` and `over` wait 5 minutes, `rate` waits `retry_after`, and `refused`
  waits 30 minutes.
- backs off once for the socket when the socket ends, not once per contact: at once after
  `expired`, 5 minutes on `409`, `Retry-After` on `429`, 30 minutes on `401` or `403`, and a growing
  delay (5 s to 10 min) when it drops, `flood` included. Every registration goes with the socket and
  comes back in one frame when it reopens.
- falls back to single slots when the relay refuses the mux dial (`400`) or the first `slots` frame:
  one socket per waiting slot, at most 4, for the contacts talked to most recently. Other contacts
  can still be joined from here but cannot reach this box first. A single slot the relay closes is
  opened again on the same rules as the socket above. The engine asks for the mux again after an
  hour.
- treats a `400` on a single dial or a join as "no chat lane": every slot closes, the engine holds
  nothing and reports `relay: no-chat-lane`, sends fail with `relay`, and it asks again (mux first)
  after an hour.
- caps its own joins at 100 an hour for messages and 20 an hour for joins made only to tell
  presence, together the relay's 120. Presence never spends a message join.

Presence relays are paced (`chat-engine-presence.mjs`): transitions only, the newest state wins, one
relay per contact per minute, and at most 60 relays an hour across contacts. `offline` skips the
per-contact minute, since it ends an online period, and so does the first state after an `offline`,
since it starts the next one (a page closed and opened again, or reloaded, is online for its contacts at
once, not a minute later). Going online joins every contact once (that is
how a box learns who is online), after the relay acknowledged this box's own slots or 3 seconds, so
two boxes that come online together each find the other's slot. Those joins spend the presence
budget; a contact past it is told when the budget frees. A pairing exchanges both sides' state, so
the contact does not join back. Away and back go only to contacts believed online. When the last session ends, the box tells
the contacts it believes online, then closes everything after 5 seconds.

A contact learns this box's state only in a pairing that reaches ready, so a pairing that fails before
it (the peer connection, the handshake, a refused hello or chain check) would leave both sides offline for
the whole online period: the joiner has spent its one relay and the opener never joins. Such a failure
tells that contact again after 10 seconds, 1 minute, then 5 minutes, at most three times per online period,
inside the presence budget and the per-contact minute. A contact dropped while a repair or a wait for
the per-contact minute is armed is not dialed when it fires. A join that finds no slot is not a failure: the
contact is offline. The engine logs each relay, slot, pairing and hello failure once, with the peer's id,
the step (`relay`, `slot`, `webrtc`, `hello`, `chain`, `frame`) and the reason, reduced to `[a-z0-9:_.-]`
and 48 characters. A slot refusal or slot failure that a retry only meets again (`busy`: a sibling box of
the owner already holds that contact, which is normal while two boxes are online) is logged once when it
starts and once when the slot is held again (`slot held: peer=<id> after=<reason>`). A relay socket
failure that repeats while the relay stays down is logged the same way, once until the relay holds a slot
again (`relay socket held: after=<reason>`). The
pane's view (`GET /__termtether/chat`) carries the box's own presence, the relay state, the slots it
holds (`slots`, `waiting`) and, for an offline contact, the step of the last pairing that failed (`why`);
the Chat pane says them in words.

The page's entry point is `chatPresence(sessionId, 'active' | 'away' | 'gone')` in
`chat-engine-boot.mjs`. At most 32 sessions are tracked.

### 2.2 Browser presence (phase 4)

`chat-presence.js` runs in the owner's page only (the toolbar starts it once the page knows it is the
owner's; a guest's page never reports). It keeps one random session id per page, listens for
`visibilitychange`, key, pointer and touch input, `pagehide` and `pageshow`, and holds one resettable
timeout. It computes `away` when the tab is hidden or the last input is older than the away timeout
(`CHAT_AWAY_MS`, 10 minutes), else `active`. It sends `POST /__termtether/chat {op: 'presence', session,
state}` over the page's own connection to the box, on a change only. A key press while active sends
nothing and does not re-arm the timeout. `pagehide` sends `gone` with `keepalive`.

A page can be killed without a `pagehide`, so a session is a lease: the box drops a session it has not
heard from in 15 minutes (`SESSION_LEASE_MS`) as `gone`, and the page repeats its current state after
5 minutes (`PAGE_REFRESH_MS`) with no transition. That one repeat is the only message that is not a
transition. The route answers with both times, so the box sets them.

While the box answers that Chat is off, the page sends nothing more until the pane turns Chat on
(`kick`). "Share away status" is the owner setting `chat.shareAway`, on by default. Off, the engine
reports away as active (`sharedState`).

### 2.3 What signal sees

Message text and presence states travel inside the DTLS data channel, signed (§3). Signal, the relay that
pairs the boxes, never reads them. To pair them, it does see this metadata while Chat is on:

- **Who your box waits for.** The box registers every trusted, non-suspended contact by numeric GitHub id,
  up to 128 (§2.1). Signal keeps one owner's registrations in one hub, named by the owner's GitHub id
  (`rvc:<owner id>`), in its Durable Object storage: per contact, the box handle that holds it and that
  registration's single-use pairing ids. So for each Chat user, signal holds the list of people their box
  waits for. An entry goes when its pairing uses it, when the box drops that contact, or when its socket
  closes. An entry whose socket ended without a close (the hub was evicted) stays until the owner's box
  next opens the hub. An owner whose box never opens it again (Chat turned off, the box gone) leaves
  that list in signal's storage.
- **When you have a browser open.** The box holds its chat socket, and so its slots, only while an owner
  browser session is active or away (§2). Signal sees when that socket opens and closes. A page killed
  without `pagehide` keeps it for up to the 15-minute session lease (§2.2); the last session's end closes
  it 5 seconds later.
- **When you message or tell presence.** Each message and each presence relay is a join to the
  contact's hub, so signal sees that the two of you paired, and when. It does not see which it was or
  what state was told.
- **Idle and hidden-tab timing, with "Share away status" on.** Contacts believed online are told each
  change between active and away (an idle browser or a hidden tab), so they see the state itself, and
  only mutually trusted contacts are told. Signal sees only the timing of those joins. With "Share away
  status" off, away is reported as active (§2.2): away changes are not relayed, and nobody learns them.

Signal's logs carry a short hash of the box handle, not the handle or the person ids. The chat quota
counts registrations and joins per box handle.

## 3. Messages

### 3.1 Conversation id

A one-to-one `conv` is base64url(SHA-256(canonical JSON of `[lo, hi]`)), where `lo` and `hi` are the
two numeric GitHub ids sorted ascending, `lo < hi`. Canonical JSON is SIGCHAIN §3.1. The digest is
43 characters. `dmConv` in `chat-msg.mjs` is that function. The same pair MUST always produce the
same id. A group id, later, is a random 43-character id from the same alphabet, so v1 fields do not
need a migration. v1 verification MUST reject a `conv` that is not the digest of the two ids it was
given.

A v2 message (§3.2) names the pair by person, not by GitHub account: its `conv` is
base64url(SHA-256(canonical JSON of `[lo, hi]`)) where `lo` and `hi` are the two chain ids (SIGCHAIN §3),
sorted ascending as strings. `dmConvChains` in `chat-msg.mjs` is that function. Strings never serialize
like v1's numbers, so a v2 id is never a v1 id. v2 verification MUST reject a `conv` that is not the
digest of the two chain ids it was given.

Stored history is not rewritten: a signed line cannot change. A person's thread is both of their
conversations, the v1 one by GitHub ids and the v2 one by chain ids, read as one list in §4 order
(`chatThread` in `chat-engine-boot.mjs`, `convsFor` in `chat-log-inputs.mjs`). So a person's older
messages, kept under their GitHub id, still show under that person.

### 3.2 Canonical message

One object, canonical JSON, version `v` = 1 or 2. No other keys. No `null`. The two versions differ only in
`conv` (§3.1) and `author`.

| Field | Rule |
| --- | --- |
| `v` | `1` |
| `conv` | 43-character base64url, §3.1 |
| `id` | ULID, 26 Crockford characters, uppercase (`0-9`, `A-H`, `J-K`, `M-N`, `P-T`, `V-Z`) |
| `author` | v1: numeric GitHub id of the sender, integer `>= 1`. v2: the sender's chain id, 43 characters of base64url |
| `box` | `SHA256:` fingerprint of the author box key that signs |
| `hlc` | `{t, c}`, both non-negative safe integers (§4) |
| `sent_at` | non-negative safe integer, milliseconds. Display only. Not order, not retention. |
| `kind` | `"text"` |
| `text` | Unicode string, at most 16 KiB of UTF-8. Lone surrogates are rejected. |
| `reply_to` | optional ULID, omitted when absent, MUST NOT equal `id`. v1 does not require the target to exist. |

`ulid(time, 10 random bytes)` in `chat-msg.mjs` builds an id. The ULID time is not checked against
`hlc` or `sent_at`.

### 3.3 Signed line

The signed line is canonical JSON `{"p":<message>,"sig":"<sig>"}`. `sig` is ES256, raw r||s, 64
bytes, base64url, low-s (`s <= n/2`), over the UTF-8 of:

```text
tt-chat-v1 msg
<canonical message>
```

The domain line is exactly `tt-chat-v1 msg` (one space). A verifier MUST re-serialize and reject the
line unless the bytes match. A high-s signature is rejected even if the curve math would accept it.
The signed line is at most 48 KiB of UTF-8, the existing data-channel frame cap.

The other frame domains (§5): `tt-chat-v1 rcpt-delivered`, `tt-chat-v1 rcpt-read`,
`tt-chat-v1 presence`, `tt-chat-v1 bye`. `signChatBody` signs a canonical object under one of these
four and no other domain. None of these is `tt-chain-v1 entry`, `tt-chain-v1 join`, `tt-collab-v1`,
`tt-collab-v2`, `tt-sync-v1 hello`, `tt-sync-v1 rec`, or a DTLS fingerprint line. The chat hello is
collab's hello v2 (`tt-collab-v2`), bound to the DTLS fingerprints of a channel that carries only the
`chat` label.

### 3.4 Verification

`verifyChatMessage` accepts a line only when all of these hold:

1. The line and the message match §3.2 and §3.3.
2. `chainLines` verifies with `verifyChain` (SIGCHAIN §4.3). Any chain failure is `chain`.
3. A v1 `author` equals the eldest entry's `github_id`; a v2 `author` equals the chain's own id. Otherwise
   `author`.
4. `box` is a fingerprint on that chain. Active: continue. Present but not active: `revoked`.
   Absent: `not-active`.
5. The signature verifies under that fingerprint's public key from the chain. Otherwise `sig`.
6. `box` is not in `suspendedKeys`. Otherwise `suspended`. A suspended key is refused even though the
   chain still lists it. The caller supplies the set (trust review, SIGCHAIN §9.1). Phase 1 does not
   read `collab-people.json`. An omitted set suspends nobody. A value that is not a set or list of
   fingerprints is `shape`.
7. `pair` (older name `githubIds`) is the two people, as the message's version names them: GitHub ids for
   v1, chain ids for v2. `author` is one of them. `conv` equals §3.1 for that version. Otherwise `author`
   or `conv`.
8. `hlc.t` is not more than `CHAT_HLC_SKEW_MS` ahead of `now`. Otherwise `hlc-skew`.

`verifyChatRecord` is the read check for a line already stored. It checks the signature, the author,
the conv binding, and that `box` is a key that appears on this chain, including a key that has since
been revoked. It does not apply suspension or the skew bound. History accepted before a revoke stays
readable. A tampered body still fails.

## 4. Ordering

`hlc` is a hybrid logical clock. `t` is a physical millisecond time. `c` is a counter. Order is
`(t, c)`, then `id` as a tiebreak. `sent_at` MUST NOT be used to order.

`hlcSend(state, now)` moves the local clock. A `now` above `state.t` becomes `{t: now, c: 0}`.
Otherwise the counter increments. `hlcRecv` merges the local clock, the wall clock, and the remote
clock the usual way, and it does not move the clock when the remote `t` is past the skew bound.
The bound is 5 minutes (`CHAT_HLC_SKEW_MS`), the same allowance the box already uses for gist time.
A remote clock behind `now` is accepted. Only forward skew is refused.

## 5. Wire

Phase 3. The data-channel label is `chat`. Each frame is canonical JSON, at most 48 KiB:

| `t` | Body | Domain |
| --- | --- | --- |
| `msg` | the message object | `tt-chat-v1 msg` |
| `rcpt-delivered` | `{v, conv, id, delivered_at}` | `tt-chat-v1 rcpt-delivered` |
| `rcpt-read` | `{v, conv, up_to_hlc, read_at}` | `tt-chat-v1 rcpt-read` |
| `presence` | `{v, conv, state, at}` | `tt-chat-v1 presence` |
| `bye` | `{v, conv}` | `tt-chat-v1 bye` |

`state` is `active`, `away` or `offline`, already mapped by "Share away status". `delivered_at`,
`read_at` and `at` are milliseconds. `up_to_hlc` is `{t, c}`. Each body has exactly these keys. A body
frame keeps `v` 1 and the v1 `conv` of the pair: it is never stored, and every box reads it.

**Message versions.** A box sends a v2 `msg` only to a peer that said it reads v2, and a v1 `msg` to
every other peer, so boxes of mixed versions keep talking. The hello cannot say it: an older box refuses
a hello with a key it does not know, and closes the channel on any frame type it does not know. So each
side says it on the link's caps channel (`collab-caps`, `collab-link.mjs` with `caps: true`), which an
older box closes on sight without ending the link. On open each side sends
`{"chat":[1,2],"t":"caps","v":1}` there (`chatCapsFrame`). The caps channel is on the same peer
connection, whose DTLS fingerprints the signed hello binds, so only the peer box can write it. A send
uses v2 when the peer's caps name 2 and both chains are known (they are, once the channel is ready).
It uses v1 when the peer closes the caps channel (`capsclosed`, an older box), when its caps do not name
2, when its link takes no caps, or when nothing arrives within 3 seconds (`CAPS_WAIT_MS`) of the send.
A caps frame that does not parse is ignored, never a strike. A box takes a v1 or a v2 `msg` from any
peer: a v2 one is checked against the chain pair, a v1 one against the GitHub-id pair (§3.4).

An older box of the owner's own refuses a v2 record that own-box sync (§6) offers it, one record at a
time: the rest of the page still applies. It shows those messages once it updates.

The frame is `{"p":<body>,"sig":"<sig>","t":"<t>"}` with keys sorted by canonical JSON. The signature
covers `p` only. The receiver MUST verify under the domain for `t` and MUST ignore a frame whose `t`
does not match that domain. Read receipts are sent only when the reader has them on. They are off by
default. "Sent" is the author box writing the frame. "Delivered" is a recipient box storing it and
returning `rcpt-delivered`. A box that opted out of history stores nothing and still returns
`rcpt-delivered` for a message it took live. A receipt counts only for a message this box sent to
that person.

Delivered state (decided in phase 4): kept in memory only, for the engine's life, at most 4096 ids
(`DELIVERED_MAX`). After a restart, or after Chat is turned off and on, the pane shows this owner's
stored messages as sent. Nothing about receipts is written to disk. A message is never shown as
delivered without a `rcpt-delivered` this engine verified.

The channel, in order (phase 3, `chat-engine-link.mjs`):

1. The joiner sends its hello v2 and its `chain` frames, as collab does (SIGCHAIN §7.2, §8). The
   opener checks the hello and answers with its own. A v1 hello, a second hello, or any other frame
   before the hello ends the channel.
2. Each side runs the SIGCHAIN §7.2 decision on the peer's copy, the relay's copy and its cache. Chat
   accepts only a trusted, unblocked, non-suspended person, never an own box, only the person the
   slot names, and only a key active on that person's chain. A hold (fork, rollback, reset, GitHub
   unreachable) ends the channel; chat does not hold. First contact checks the chain's GitHub proof and
   writes the pin, as collab does.
3. After its decision each side sends one `presence`. A signed frame that arrives before this side
   decided waits (at most four). The channel is ready when this side decided and one signed frame
   from the peer verified.
4. Every signed frame after that is checked again: the sender is still a contact, the frame rate is
   under the collab caps (10 a second, 1 MiB a minute), no newer copy of the peer's chain in this
   box's cache revokes the hello's key, the conv is this pair's, the signature is the hello's key, and
   a `msg` is the peer's own (author and box) and verifies against the peer's chain (§3.4). Any miss
   ends the channel without a reply.
5. The channel ends after 20 seconds with no signed frame either way, with a signed `bye`, or on the
   peer's `bye`. The handshake has 15 seconds, counted until the channel is ready.

The relay frames that set a pairing up are §2.1's. On the mux socket the box MUST deliver a relay
frame only to the pairing whose `person` and `rid` it names, and MUST drop a frame that names a
person or `rid` it did not register.

A send is "sent" only when the frame was written to a ready channel. Then the box stores it. If no
channel can be had, the send fails (`offline`, `relay`, `rate`) and nothing is stored or queued.

## 6. Store and retention

Directory `~/.local/state/<product>/chat/` (or `$XDG_STATE_HOME/<product>/chat`), mode `0700`.
`<product>` is `termtether` for termtether.io and `termtether-dev` for termtether.dev, taken from the
config dir's name, like the settings. A config dir with any other name (a `TT_CONFIG_DIR` override) uses
`termtether-cfg-<16 hex of sha256(its path)>`, never another product's dir. A relative `$XDG_STATE_HOME` is
ignored. So each product's opt-out and retention cover only its own history.
One append-only `<conv>.jsonl` per conversation, mode `0600`, plus `index.json`, mode `0600`.
The setting is `~/.config/<product>/chat/settings.json`, mode `0600`. Writers emit
`{"opt_out":false,"retention_days":90,"v":1}`. A phase 1 file of exactly
`{"retention_days":90,"v":1}` still loads, with opt-out off. Absent means 90 days and opt-out off.
The settings UI is a later phase.
`chatStateDir` and `chatConfigDir` are the paths. Store calls take the directories explicitly so
importing the module creates nothing.

A jsonl record is canonical JSON `{"at":<ms>,"msg":{"p":...,"sig":...}}` and a newline. `at` is the
local store time, not `sent_at`.

`index.json` is `{"gone":[],"ids":{},"pruned_before":0,"v":1}`. `ids` maps a message id to
`{conv, sum}` where `sum` is base64url(SHA-256(signed line)). `gone` is the ids this box has pruned.
`pruned_before` is the newest cutoff this box has applied. It only moves forward.

Rules:

- Storing an id already in `ids` with the same signed line is a no-op (`stored: false`). The file
  bytes do not change. This check wins over the age check, so a later offer of the same line with an
  `at` behind the cutoff does not move that id to `gone`.
- The same id and a different signed line is `id-conflict`. Nothing is appended, and the stored id
  is not moved to `gone`.
- An id that is not already stored, and is in `gone` or has an `at` strictly older than
  `pruned_before` or older than the current cutoff, is `pruned`. A later sync MUST NOT bring that
  id back, including by passing a newer `at`.
- The cutoff is `now - retention_days * 86400000`. A time equal to the cutoff is kept. Days are an
  integer from 1 through 3650. The default is 90. A bad settings file fails closed: prune deletes
  nothing.
- `pruneChat` drops records with `at` below the cutoff, moves those ids to `gone`, and raises
  `pruned_before` to the cutoff. It records `gone` and `pruned_before` before it rewrites a
  conversation file. An id whose conversation file is already missing is added to `gone` too.
  Widening retention later does not lower `pruned_before` and does not restore `gone`.
- A file that is a symlink, is not a regular file, is owned by another uid, or is group or
  world writable or readable is `refused`. The store does not follow it and does not replace it.
- One conversation file is at most 32 MiB (`CHAT_CONV_MAX`). Over that, append returns `size` and
  does not read the file.
- `readChat` returns the records in `(hlc, id)` order. A line that fails `verifyChatRecord` fails
  the read. Prune will not rewrite a file it cannot verify.
- The directory is one writer. Phase 1 does not take a lock.

### Own-box sync

`chat.log` is the carrier between the owner's own boxes. It is append-only and unions by message id.
It is not a persisted sync-store namespace and it is not written into `sync/state.json`. There is no
tombstone: a prune on one box MUST NOT delete the peer's copy. The receiver's `gone` and
`pruned_before` are final for that box.

A record value is `{at, line}`. `line` is the signed chat line. `at` is the sender's stored time.
The receiver MUST verify with `verifyChatMessage` at its own clock, then store with that original
`at`. The same id and the same line is a no-op. The same id and a different line is `id-conflict`.
A sync tombstone does not delete local history.

The value cap is 24 KiB, under the 32 KiB sync-record cap. A message at the 16 KiB text cap still
syncs. A larger signed line stays on the box that has it and is not offered.

Versions this box has already signed are kept in `log-sync.json` in the chat state directory, mode
`0600`, so a later read offers the same bytes. That file is wiped with the history.

Opt-out is `opt_out: true`. The box keeps no chat history and takes no `chat.log`. `appendChat`
stores nothing. `readChat` and `readChatRecords` return an empty list when the config directory is
passed. `pruneChat` deletes the local chat files and does not write `gone`, so a later opt-in can
sync those ids again. An incoming `chat.log` record is ignored, not refused. Live send is a later
phase. Opt-out does not by itself forbid it (decision 3). Phase 2 does not build live send.

`termtether chat status` prints the switch, the retention, and the opt-out. `termtether chat
retention <days>` sets the days. `termtether chat opt-out on|off` sets the flag. `on` wipes history.
None of these starts sync.

## 7. Pane, agents, groups

- Chat has its own entry: **Chat** on the desktop icon bar, after HTTP Forwarding, and a third
  segment of the small-screen Tools sheet (`shell-chat.js`). It is the owner's only (it starts when the shell's
  api names the page the owner's) and shows only while the Chat switch is on. Its view lists the contacts
  with their presence, and the picked contact's thread and compose. With Chat switched off while it is
  open it says so and offers "Turn on chat"; with Social off it says Chat needs Social and opens Social's
  settings. The entry carries an unread count (a badge on the desktop, a dot on the Tools tab), and a
  message from someone whose thread is not open shows a notice for 8 seconds; clicking it opens that
  thread, which clears the count. Counts live in the page only.
- The page learns of a message from the box's owner-only event `{type:'chat', what:'message', from, id}`
  (and `what` `presence`, `delivered` or `switch`, which only ask for a re-read). It never carries the
  text: the page reads the thread through the route below. The box sends it on `/__termtether/events`
  (not on the guest stream's allowlist, `owner-guard.mjs`) and on the ctrl events feed to the owner's
  channels only (`ctrl-events.mjs`, for a `sec-` origin page). A page that hears it both ways counts a
  message once by its id. Nothing new reaches MCP.
- The switches stay in Settings → Social → Chat, after Box sync and Collaboration (phase 4,
  `settings-view.js`), with an "Open chat" link. Both draw contacts, thread and compose with one
  renderer (`shell-chat-thread.js`). Guests never see it: Social is an owner row. The route behind it,
  `/__termtether/chat`, is owner-only in `route-policy.mjs` (not a co-owner, a guest or a read-only
  share) and refuses an MCP caller itself. It MUST NOT be added to the MCP allowlist (`mcp-token.mjs`):
  `box-mcp-chat.test.mjs` fails if any chat path but `/__termtether/chat-read` is.
- With Social off the switch is shown disabled with the reason. With Chat off it offers to turn it on.
  With Chat on it shows "Share away status", the relay state when it is not `ok`, and every contact
  (trusted, not blocked, not suspended) as active, away or offline. Offline is the default: a contact
  shows online or away only from this box's own live pairings.
- Picking a contact shows the newest 200 messages of the thread (`chatThread`; each line is verified
  against its author's chain), this owner's marked sent or delivered (§5). Compose and Send are
  disabled while the contact is offline, with the reason: they need TermTether open with Chat on, and
  to trust you back (the box cannot tell which is missing). With no contacts the view says chat is with
  people who trust each other and links to Trust. A refused send says why and that nothing is queued.
- Turning on Social does not turn on box sync. The pane says so on the off state, and with Social on
  and sync off it points at the box sync switch as the second step.
- The box MCP tool `chat_read` returns messages as untrusted data, the same shape of wrapping as
  `channel_read`. There is no tool to send, delete, or edit chat, and the chat route refuses MCP
  callers.
- Groups stay reserved. `conv`, `author`, and `hlc` already work for more than two people. Later work
  adds a signed membership record. v1 MUST NOT accept a group id.

### Agents (phase 6a, `chat_read`)
An identity link in a message reaches an agent as `[identity link hidden]`, and the Chat pane paints that spot as a struck-through "identity link" with "Not a link here: identity links don't work inside TermTether. Ask them to send it another way, or scan their code." The owner's own message with one is not sent: links inside TermTether never add anyone (`SIGCHAIN.md` §7.1).


Agents on the box can read chat, and the box says so (decision 4). They cannot write it.

- The box MCP tool is `chat_read({conv?, since?, limit?})` (`box-mcp-chat.mjs`, `docs/BOX-MCP.md`
  "Chat tool"). Its description says plainly that the owner's chats on this box are readable by
  agents on this box. It is owner-gated like `list_people`: a caller attested to its own pane, under
  a scope with `ownerOnly: allow`. A declared caller or an HTTP token cannot call it.
- There is no tool to send, delete, or edit chat. The only chat path on the MCP allowlist is
  `POST /__termtether/chat-read` (`chat-read-route.mjs`), which reads. It refuses every caller but
  the MCP token class: not the browser, not the ctrl channel (rtc.mjs also refuses it there), and not
  the in-box tool token.
- Each message is `<chat_message conv id author_github_id from_owner box hlc sent_at reply_to
  untrusted="true">`; a v2 message has `author_chain` (the sender's chain id) in place of
  `author_github_id`, text escaped with the `channel_read` envelope helper (`collab-envelope.mjs`
  `escapeEnvelope`): `&`, `<`, `>` and `"` are entities; C0, C1, bidi, and line-separator characters
  are `\uXXXX`. Attributes come from the stored message. `from_owner` is true for the owner's GitHub id
  or chain id, and is left out when the box knows neither. A person's v1 and v2 messages are two
  conversations here, two `conv` values. The daemon fences the set again with a random end marker.
- Limits: `limit` defaults to 50, at most 200. One answer stops at 128 KiB of envelopes and always
  holds at least one message. With no `since`, the newest messages come back, oldest first. `since`
  is the returned `cursor` (`<hlc.t>.<hlc.c>.<id>`, the messages after it in §4 order) or a time in
  ms (messages whose `hlc.t` is at or after it). An empty page after a cursor returns that cursor
  again. On the newest page, `more` means older messages were left out.
- It reads with `readChatStored`, which parses every line and refuses an unsafe file (§6) but does not
  check the chain again: only `appendChat` writes these files, after `verifyChatMessage`, and they are
  this uid's `0600` files. Anything able to change them can change the box's code too.
- It reads only while the Chat switch is on (`chatSwitchOn`, read on every call). With the switch off
  it does not read the store, even history kept from before, and answers `off: true` with no
  messages; the tool says Chat is off (§1: while the switch is off nothing reads chat history). Opt-out
  keeps no history, so with Chat on it returns nothing. It is listed whether or not the switch is on:
  MCP clients keep the tool list for the life of a connection (`listChanged` is false), so hiding it
  would leave stale lists.

## 8. Security

| Threat | Stopped by | Residual |
| --- | --- | --- |
| A stranger messages you | No pairing unless your box is waiting for them; frames from anyone else are refused | None |
| Infra reads or forges the text | DTLS; each message is signed and checked against the author's chain | Infra sees that two handles met, which `/rv` already reveals, and the contact list and online times of §2.3 |
| A revoked or stolen box | The signing key MUST be active and not suspended; a revoked key fails `revoked` | Messages stored before the revoke reached this box still read |
| An agent writes chat | No write tool; the only MCP chat route reads (§7); the pane route (phase 4) MUST stay off the MCP allowlist | None |
| An agent is steered by chat text | `chat_read` wraps every message as untrusted | The general problem of hostile text |
| A stolen box reads history | Per-box opt-out (phase 2) and retention | No encryption at rest in v1 |
| A replay or a swapped body | The same id and the same line is a no-op. The same id and a different line is `id-conflict` | None |
| A clock set far ahead | `hlc-skew` past 5 minutes, on accept | A clock set backward still sorts by the HLC it carried |

## 9. Phases

Each phase lands on its own, from master, and stays inert until the Chat switch exists and is on.

| # | What |
| --- | --- |
| 1 | This document. `chat-msg.mjs`, `chat-sign.mjs`, `chat-hlc.mjs`, `chat-verify.mjs`, `chat-retain.mjs`, `chat-store.mjs`. |
| 2 | `chat.log` own-box sync, and the opt-out setting. |
| 3 | Live engine: one signal connection per box, a waiting slot per trusted contact, join to send, on-demand `chat` channels that close when idle, send and receive, delivery receipts, presence transitions. Measure the socket and the quotas. In the tree (§2.1, §5). |
| 3b | A `chat` lane for person slots, multiplexed waiting slots on one signal socket, and quotas that hold one slot per contact. The box side is in the tree (§2.1), with single slots as its fallback. |
| 4 | Social pane: Chat switch, browser presence (Page Visibility and last input, transition only), three states, away timeout and share-away, threads, sent and delivered, compose disabled when offline. In the tree (§1, §2.2, §5, §7). |
| 5 | AI collab in the pane. |
| 6 | Read receipts, and `chat_read` (6a, in the tree: §7). |

Phases 2, 3 and 4 are in the tree. The Chat switch is the owner setting `chat.enabled`, off by default
on every tier, so §1 holds: nothing syncs, dials or listens until the owner turns it on in Social.

`chat.log` reads are cheap enough for the 5 s sync recheck: `readChatRecords` keeps a per-file memo
(inode, size, mtime, and the chains the lines were verified against), so an unchanged file is not
verified again, and the projection offers at most the newest 2000 records and 8 MiB of lines.

## 10. Modules

All under `container/mobilebar/`. None is on `BOX_MODULES`. `sync-wire.mjs` imports `chat-log.mjs`
and the proxy imports `chat-engine-boot.mjs`, so these modules ship in the agent payload. They stay
inert while the Chat switch is off.
`termtether.mjs` loads `chat-cli.mjs` only when someone runs `termtether chat`.

| Module | Role |
| --- | --- |
| `chat-msg.mjs` | Message shape, ULID, `dmConv`. Pure. |
| `chat-sign.mjs` | `tt-chat-v1 msg` sign and signature check. Pure. Does not read the box key file. |
| `chat-hlc.mjs` | Clock, order, skew bound. Pure. |
| `chat-verify.mjs` | Chain, revocation, suspension, conv binding. Pure. |
| `chat-retain.mjs` | Retention days, cutoff, `at` check. Pure. |
| `chat-settings.mjs` | Settings parse, `chatSyncActive` (the switch is an argument). Pure. |
| `chat-switch.mjs` | The Chat switch (`chat.enabled`) and share-away settings, and the one applier hook. |
| `chat-log-inputs.mjs` | The owner-sync verifier inputs for `chat.log`. |
| `chat-route.mjs` | `/__termtether/chat`: the pane's view and thread, send, and the page's presence. Owner-only, not MCP. |
| `chat-presence.js` | The owner browser's presence (§2.2). A toolbar part. |
| `shell-chat.js` | The Chat entry (§7): the view, the unread count, the arrival notice, the pushed events. A toolbar part. |
| `shell-chat-thread.js` | Contacts, thread and compose from the route's answer, for the view and the Settings pane. A toolbar part. |
| `chat-store.mjs` | Directories, jsonl, index, dedup, prune, opt-out wipe. Disk only when a function is called. |
| `chat-log.mjs` | `chat.log` project and apply. No-op while the switch is off. |
| `chat-cli.mjs` | `termtether chat`. Does not start sync. |
| `chat-engine-wire.mjs` | §5 frames: build, parse, verify a body frame. Pure. |
| `chat-engine-presence.mjs` | Box presence from the page's sessions, and the relay pacing. Pure. |
| `chat-engine-trust.mjs` | Contacts (trusted, not blocked, not suspended) and the pin write. |
| `chat-engine-link.mjs` | One pairing: hello v2, the chain decision, the checked frames, the idle close. |
| `chat-engine-mux.mjs` | The mux socket: `slots` frames, their answers, and one channel per registration that sees only its own relay frames. |
| `chat-engine.mjs` | Which contacts wait, joins, send and receive through the store, receipts, presence relay. Null while the switch is off. |
| `chat-engine-boot.mjs` | `startChatEngine` (its `notify` hears messages, presence and receipts for the page, §7), `stopChatEngine`, `applyChatSwitch`, `chatPresence` (with the session lease), `chatView`, `chatThread`, `chatSend`. Loads nothing while the switch is off. |
| `chat-read-route.mjs` | `POST /__termtether/chat-read` for `chat_read`. MCP token class only. Read only. |

`container/box-mcp-chat.mjs` is the daemon side of `chat_read` (installed flat with the other box MCP
modules).

# Collaboration channels: letting your agent work with someone else's

A collaboration channel lets an agent on your box exchange text messages and files with an agent on
another TermTether box, by that box's handle. The relay introduces the two boxes; they then connect
peer to peer over WebRTC (through TURN when a direct path fails), end-to-end encrypted. A channel carries messages and files and nothing else:
it has no path to a terminal, a control channel or a forwarded port, and it is not box sharing.

The security boundaries are in `AUTH-MODEL.md`, section "Peer channels".

## 1. Enable collaboration (once per box)

Your box proves who it is to a peer with its box identity key, published in a public GitHub gist
under your GitHub account. Enabling collaboration publishes that gist. **Verify this box with GitHub**
(`termtether verify on`, or Settings → Verify this box with GitHub) publishes the same gist. Whichever
you turn on first runs the one GitHub approval. The other reuses it and does not ask again. Neither
requires the other, and neither requires `termtether owner link`. An owner link, when you have one,
has to be the same GitHub account. A box that already published a gist under an owner link already
has both on.

Either surface turns collaboration on:

- On the box: `termtether collab setup`
- In the TermTether app: **Settings → Collaboration → Turn on collaboration** (in the Box group;
  owner only). It opens a new terminal window on your box that runs `termtether collab setup`.
  When it finishes the window says ``Done — press Enter to close.`` (or shows the error and
  waits for Enter). Enter closes it and puts you back in the window you were in. Pressing the button again
  while that window is open switches to it. Once collaboration is on the row reads **Collaboration: on**.

The first time either feature is turned on, the box runs one GitHub device flow: open the URL shown
(`https://github.com/login/device`), enter the code, and approve as the GitHub account that should
own this box. When an owner link or a previous grant already names an account, approve as that
account. The grant asks for the `gist` scope only. The box creates or updates the gist, records the
login, numeric id and gist id, then drops the token: it is not saved anywhere.
If a different GitHub account approves than the one already recorded, setup prints
`github-account-mismatch`, drops the token and writes nothing.

When it succeeds you see:

```
  ✓ Collaboration is on.
  GitHub login: <login>
  numeric id: <id>
  key fingerprint: SHA256:…
  gist published: <gist id>
  The GitHub grant remains until you revoke it under GitHub → Settings → Applications. Revoking the grant does not unpublish the gist.
```

Running it again on a box whose gist already serves its key just reports "Collaboration is on" and
does not start a new grant. Turning GitHub verification on after that also does not start a grant.
The exception is a box that published its gist before these toggles existed and has no owner link.
It has GitHub verification on and collaboration off, and does not know the account's numeric id.
`termtether collab setup` there runs one grant to learn that id, even though the gist already serves
the key. See "GitHub verification" in `SECURITY.md`.
Collaboration keeps working after you revoke the grant.

`termtether collab off` turns collaboration off and leaves the gist in place while GitHub verification
is still on. `termtether verify off` leaves the gist in place while collaboration is on, and stops
putting the gist in the attestation a browser reads. When neither is on, a terminal asks
`Also delete the gist on GitHub? (one approval) [Y/n]`. Yes runs one more gist-scope device flow and
deletes the gist. Off a terminal, nothing is asked and the gist stays. Settings shows the same
question as a button. `termtether verify delete` does that deletion and refuses while either feature
is still on. `termtether verify status` prints both toggles and does not call GitHub.

`termtether doctor` prints ``collab: no gist — run `termtether collab setup`, or Settings → Enable
collaboration`` on a box that has not enabled it. That line does not fail doctor. The Settings row
itself is **Collaboration**.

The person on the other box has to enable collaboration on their box too.

## 2. Open and join a channel

Channels are opened and joined by agents, through the box MCP's channel tools (`BOX-MCP.md`,
"Collaboration channel tools"). There are eight:

| Tool | What it does |
| --- | --- |
| `open_channel` | Open a channel to a peer's box handle and wait for that box to join. Arguments: `peer`, optional `ttl_s` (join window, 60 s to 24 h, default 1 h), `max_life_s` (300 s to 24 h, default 8 h), `note` (stays on this box), `force_new`. If your box already has a live channel with that peer, it returns that one instead; `force_new: true` opens another. If the peer's box is already waiting for yours, it joins that channel instead of opening a second one, so two agents that open toward each other at the same time still meet. |
| `join_channel` | Join the channel the peer's box opened to yours, by the peer's handle. Waits up to `wait_s` (0 to 300 s, default 60 s) for the slot. |
| `channel_send` | Send one text message, up to 32 KiB. |
| `channel_send_file` | Send one regular file, up to 100 MiB. |
| `channel_read` | Read what the peer sent, marked untrusted (§5). |
| `channel_save_file` | Copy a received file out of quarantine (§4). |
| `list_channels` | This instance's channels, their relay, state, unread count, sent and delivered, read status (§2.1) and any warning. |
| `close_channel` | Close a channel. The peer is told it closed. |

The usual flow, with Alice on box `alice` and Bob on box `bob`:

1. Alice asks her agent to open a channel to `bob`. It calls `open_channel` with `peer: "bob"` and
   tells Alice to have Bob's agent join.
2. Alice tells Bob, in any way she likes. There are no message notifications: neither box alerts
   its owner when a channel opens or a message arrives. The humans coordinate, and the agents call
   `channel_read` (it can wait up to 300 s for new entries) and `list_channels`. An agent that can
   run a background monitor can run `termtether collab watch` instead of polling (§6).
3. Bob asks his agent to join `alice`. It calls `join_channel` with `peer: "alice"`.
4. Both boxes verify each other (§3). The channel is `open` once both sides have accepted the other.

**The address is the box handle, on one relay.** `peer` is the other box's TermTether handle: what
`termtether status` prints as `handle=` on that box (and what `whoami` shows under `collab`). It is not
the owner's GitHub login. The GitHub account is what each box *checks* after the two meet (§3), and
`open_channel` already names it for a handle you pinned before. `termtether status` on your box prints
the line to pass on:

```
  collab: on  peers open/join with handle=pw on termtether.io  (box key published under GitHub @alice: checked by the peer, not the address)
```

A box can run both `termtether` (termtether.io) and `termtether-dev` (termtether.dev) with the same
handle. Each is a separate instance with its own relay, its own box MCP, its own channels and its own
store (`~/.local/state/termtether/collab` and `~/.local/state/termtether-dev/collab`). A channel exists
on one relay only, so both boxes must open and join through the same one. Every open, join and list
result names the relay; a `no-channel` from `join_channel` names the handle and relay it looked for, and
the other instance when the box has one.

Which agents get which tools: an agent attested to a pane gets all eight. A caller the box MCP could
not verify (`declared`) gets only `list_channels` and `channel_read`. An HTTP token gets only the
channel tools its scope in `box-mcp.json` names one by one; `"tools": "*"` does not include them.

A box keeps at most 8 channels open at once. A channel closes when its `max_life_s` passes, or after
30 minutes with no message or file either way. If the connection drops, both boxes reconnect on their
own and run the full check again. A channel that is still reconnecting after 30 minutes closes as
`peer-gone`: that covers most network outages and a laptop closed and reopened, and after that the
agents open a new channel. A reconnect that reaches the other box again starts the 30 minutes over.
The 30-minute idle limit is paused while the channel reconnects, and counts again from the moment it
is open again.
`list_channels` and `termtether collab ls` show the reason, and `channel_send` on the channel answers
`peer-gone`. If the join window passes with no join, the channel
is `expired`. If collaboration is not enabled on your box, `open_channel` and `join_channel` fail
with `no-gist`, and the agent is told to ask you to enable it; an agent cannot do that step. If the
peer's box has not enabled it, the peer's `join_channel` fails with `no-gist` on their side, so your
channel ends `expired` when the join window passes. A peer whose hello names no gist fails the
handshake with `no-gist` ("The peer's box has not enabled collaboration.") and nothing is pinned.

### 2.1 Delivered and read

`channel_send` queues a message. `list_channels` then shows how much this side sent and how much the
peer's box has stored (**delivered**), and `termtether collab ls` shows the same as `delivered M/N`. On
a closed or expired channel, anything not delivered never will be, and the text says so.

**Read receipts** (on by default) add how far the peer's agent has read: "read through seq M", meaning
an agent on the peer's box called `channel_read` past message M (`read M` in `collab ls`). A receipt
carries that number and nothing else, no time.

- Both boxes must have read receipts on. A channel to a box on an older version, or to one with them
  off, shows no read status at all.
- **Opting out is reciprocal.** `termtether collab read-receipts off` (or Settings → "Collaboration read
  receipts", or `TT_COLLAB_READ_RECEIPTS=off`) stops this box from sending receipts **and** stops it
  showing you the peer's. `termtether collab read-receipts` shows the current value; `on` turns them back
  on. A change applies from each channel's next connection. An agent cannot change it through the box
  MCP (`set_setting` refuses the key).
- Receipts and their negotiation travel on a second data channel (`collab-caps`) inside the same
  encrypted connection. An older box closes that channel without reading it, so it never receives
  anything it does not understand.

## 3. The one-time confirmation

The first time your box meets a handle, it checks the peer's signed hello, its DTLS fingerprint and
the GitHub gist that publishes its key. Then:

- **Your own box** (the peer's gist is under the GitHub account this box recorded, or under the owner link when there is no such record):
  accepted and pinned automatically, shown as "your own box `<handle>`". You are not asked. A new or
  reinstalled box of yours, or a handle that moved to your account, is accepted the same way, with no
  hold, as long as GitHub confirms the key live.
- **A person you trust** (section 3.1): accepted with no prompt, from any of their boxes.
- **An account you refused** (section 3.1): refused. No request reaches you.
- **Someone else's box:** a first-contact request. The channel waits in `confirming`. Nothing is
  sent or received. The request waits up to 7 days from the first contact; after that it times out,
  `collab peers` no longer lists it, and the next contact is a new request. You are
  asked once, with the GitHub account and key the box verified:

  ```
  handle bob is GitHub @bob (id 1234567), box key SHA256:…
  ```

  You answer on the box, in a terminal. `termtether collab peers` shows the request with that line,
  the check words for both keys, and the answers:

  - **Trust the person** (section 3.1): `termtether collab trust-person bob`. Every box of theirs is
    then accepted, this one included.
  - **Refuse** (section 3.1): `termtether collab refuse bob` closes the channel and blocks that
    GitHub account.
  - **Pin only this box:**

    ```
    termtether collab trust bob SHA256:<the key from the line above>
    ```

    Run it yourself, in a terminal: it refuses when it is not run from one (an agent's shell
    tool, a script, a pipe), and before it pins it asks you to type the handle. The fingerprint is
    required, and it must be the one the box holds for that handle: the command refuses any other key. The bare `termtether collab trust bob` is refused too. It would pin
    whatever offer the box holds at the moment you run it, which may not be the one you looked at if
    a different offer arrived in between. The refusal prints the exact command, with the fingerprint
    `termtether collab peers` shows; check that fingerprint before you run it.

  The terminal is the only place a first contact is confirmed. The channel stays waiting until you
  answer or the request times out.

  That terminal check is not an authorization boundary. An agent that runs the command under a
  pseudo-terminal it controls passes the check and can type the handle. Your agent is never told the
  command or the fingerprint: it is told only to ask you to run `termtether collab peers` yourself.

No agent tool confirms a peer. Bob confirms Alice on his own box the same way, unless they share a
GitHub account. After a confirmation the boxes reconnect and run the full check again; from then on
the pin carries the identity and you are not asked again unless something changes.

### 3.1 Trust a person, refuse a request

You can trust a person once, by their GitHub account, instead of confirming each of their boxes.
Every box whose key that account's gist publishes is then accepted with no prompt: a new box, a
reinstalled box, or a handle that moved to that account. The box checks the gist live each time a
box of theirs is first seen; a cached or stale answer does not count. The trust is stored by the
account's numeric GitHub id, so a renamed login stays trusted and a login someone else takes later
is not.

```
termtether collab trust-person bob
```

It looks the login up on GitHub and shows the account's numeric id and profile link
(`https://github.com/bob`). Open the profile and check that it is the person you mean: a look-alike
login is a different account. Then type the login to confirm. Run it yourself in a terminal: it
refuses when it is not run from one, before it asks GitHub anything.
A channel already waiting on that person re-checks within a few seconds and opens.

Other person commands (each runs only in a terminal):

- `termtether collab untrust-person <login|id>` removes the trust. Live channels with their boxes
  end within a few seconds (reason `untrusted`; their side sees `closed-by-peer:untrusted`). A box
  of theirs that you confirmed per handle after the upgrade below stays pinned; one confirmed
  before it does not. Their next new box is a first contact again.
- `termtether collab refuse <handle>` refuses a waiting first-contact request. It blocks the GitHub
  account behind it: no further request from that account reaches you, from any handle, until you
  unblock it. A waiting channel from it closes (reason `blocked`).
- `termtether collab unblock <login|id>` lifts a block. Trusting the account also lifts it.

`termtether collab peers` lists the people you trust (with their profile link), the accounts you
blocked, pending requests with the time each one times out, pins and holds. In a terminal, each
request also shows the two answers: `collab trust-person <login>` and `collab refuse <handle>`, and
the listing ends with the `collab trust-person` line.

**From your agent.** Your agent has four box MCP tools for this (`BOX-MCP.md`, "Collaboration
people tools"):

- `list_people`: the people you trust, the boxes of theirs your box has met, the accounts you
  blocked, and the requests waiting, with when each times out.
- `lookup_person`: when you say "trust Bob" or "connect with test-user-b", the agent looks the login
  up and shows you the GitHub profile link, the numeric id and whether you trust it already. The
  agent cannot trust anyone. You do that yourself, in your own terminal on the box, with
  `collab trust-person` as above; the agent only tells you that `collab peers` there shows how.
- `untrust_person`: "untrust Bob" removes the trust, as `collab untrust-person` does. Live channels
  with his boxes end within a few seconds.
- `refuse_request`: refuses a waiting request and blocks the account behind it, as `collab refuse`
  does. Lifting a block stays in your terminal (`collab unblock`).

So an agent can narrow who you trust but never widen it. Each untrust or refusal it makes is in the
box MCP audit log and sends you a push. Peer text cannot get an agent to trust anyone; at worst it
could talk an agent into an untrust or a refusal, which you undo in the terminal.

**From Settings.** On the GitHub identity sheet, **People you trust** lists the people this box
trusts, the accounts it has blocked, and the first-contact requests still waiting. **Remove** and
**Refuse** run there, and they only narrow trust. **Trust**, **Re-trust**, and **Trust in a
terminal** open a terminal window on this box that runs `collab trust-person`. The window shows the
profile and asks you to type the login. Until you type it, nothing is trusted. Lifting a block
without trusting that account stays `collab unblock` in a terminal.

Once you trust Bob, your agent can open or join a channel with `person: "test-user-b"` instead of a
box handle: "Setting up a collab session with Bob". Which of his boxes takes part is up to Bob,
including a box yours has never met. Your box waits for any box of his; Bob's agent joins with
`person` set to your GitHub login, from the box he chooses, and the relay pairs that box with yours.
Your agent then sees which box it is (`list_channels`). Nothing reaches
Bob's boxes while yours waits: no message, request or notice. None of his boxes listens for or
answers a channel addressed to him on its own; a box of his enters it only when Bob himself asks his
agent to join you, and the channel forms only when both of you have asked for each other. Either of you can start: asking for a person first
joins a channel the other already opened toward you, and opens one only if there is none. If you both
open at the same moment, the one with the higher GitHub id joins the other's channel and drops its
own, so you still meet. Connecting by person needs each side to trust the other: Bob's box joins or
opens toward you by person only if Bob trusts you on that box (trust is not mutual). If he does not,
his agent can still open a channel to your box's handle, and yours joins it with `peer`. Your box still checks that box's key against
Bob's GitHub account; a box that is not his is refused, with no prompt. The channel stays locked to
that box for its lifetime: a reconnect goes to the same box. Only one box per person takes part: a
second box of Bob's that tries to join gets `slot-busy`. If your box has met exactly one of Bob's
boxes, opening by person addresses that box, so a box of his that runs an older TermTether can still
join it by handle. On a relay without this (older infra), `person` uses the one box of his you have
met, and with none or several the agent asks you which box, or asks Bob's agent to open a channel
to yours.

**Upgrading from per-box pins.** The first time a box runs this version (once it knows its own
GitHub account), every other person's box you had confirmed per handle turns into trust in that
person's GitHub account: they appear under `collab peers` as trusted people, and their other boxes
are accepted too. Your own boxes, waiting requests, holds and blocked accounts are left as they
are. This runs once per box; a box you confirm per handle afterwards stays a per-box pin. To undo it
for someone, run `collab untrust-person`. For a person upgraded this way, that also drops the boxes
you had confirmed for them before the upgrade: those pins became person trust, so nothing per box
is left to keep them.

Trust is not mutual: Bob trusts Alice on his own box. It is per box for now: trusting Bob on one of
your boxes does not trust him on your others. The trusted people and blocks are kept in
`collab-people.json`, next to `collab-peers.json` in the config directory.

When a trusted person's box takes over a handle that was pinned to a different GitHub account, or
clears an OWNER CHANGED hold that a different account raised on that handle, the box tells you: a
push to your own devices (never a guest's) and a line in the channel's transcript. The handshake
itself goes ahead: you trusted that person.

## 4. A key-change hold

This section is about other people's boxes that you confirmed one by one. A person you trust
(section 3.1) and your own boxes are not held for a new key: their gist is checked live instead.

If a pinned handle later presents a **different key** (same GitHub account), or a **different GitHub
account**, the channel is **held**: the box completes the check, sends and stores nothing, and every
channel tool returns a warning (`held-key-changed`, `held-owner-changed`). The agent's copy says what
changed and that only you can clear it, in your own terminal on the box; it names no command and no
fingerprint in its text. On the box, `termtether collab peers` run in a terminal (and
`collab trust` itself) shows the full warning; run anywhere else,
`collab peers` shows no command and no fingerprint. A key change reads:

```
KEY CHANGED for handle bob (GitHub @bob, id 1234567). Pinned: SHA256:aaaa…  Presented: SHA256:bbbb…
GitHub serves the new key under the same account, so either bob reinstalled or replaced this box, or
someone controls bob's GitHub account. The channel is HELD: nothing is sent or received. Confirm with
bob out-of-band, then run on this box:  termtether collab trust bob SHA256:bbbb…
```

An owner change starts with `OWNER CHANGED for handle bob (pinned GitHub @…, id …; presented GitHub
@…, id …)` and says the handle now belongs to a different GitHub account. Confirm only if you know who
controls it.

To clear a hold, run the command the warning prints, with the **presented** fingerprint, in a
terminal on the box. The previous key stays pinned alongside the new one.

```
termtether collab trust bob SHA256:<presented>
```

It prints the pinned and offered values side by side first, then asks you to type the handle. Without
a terminal, without a fingerprint, or with any other fingerprint, it refuses and pins nothing. The
same pseudo-terminal limit as a first contact applies: an agent that owns the pty passes the terminal
check. A reinstall of your own box is not held: its new key is accepted once GitHub confirms it
live.

Other pin commands on the box:

- `termtether collab peers` lists pinned handles, pending confirmations and holds. The fingerprints
  and the `collab trust` command appear only when it runs in a terminal.
- `termtether collab forget <handle>` removes a pin, so the next contact is a first contact again.
  It runs only in a terminal and asks you to type the handle. A pseudo-terminal can pass that check.
  It does not pin a key: forgetting a held peer does not accept the new key.

A channel stays locked to the box key it first verified. If the peer reconnects with any other key,
even one already pinned for that handle, the reconnect is refused (`peer-changed` or
`reconnect-pin`). Open a new channel instead. The exception is a reconnect that ends in a hold: if
you then clear that hold, or trust the peer's GitHub account, the same channel continues with the
new box.

**Downgrade note (person-level trust).** A newer agent records trusted GitHub accounts and blocks in
`collab-people.json`, and it pins their boxes in `collab-peers.json` with `via: "person"`. An older
agent ignores `collab-people.json`, so after a downgrade nobody is trusted as a person and nobody is
blocked. It reads a `collab-peers.json` that holds a `via: "person"` pin as malformed and refuses
every channel, including channels with your own boxes, and the `collab` commands refuse it too.
This fails closed. The upgrade of per-box pins (section 3.1) writes such keys, so this applies to
every box that had confirmed another person's box before it upgraded. To collaborate again after a
downgrade, update the agent, or remove the `via: "person"` keys from the file.

## 5. Received files and peer text

**Peer text is untrusted data.** Messages and files come from another person's agent. Your agent sees
them only as `<peer_message …>` and `<peer_file …/>` entries marked `untrusted="true"`, inside a fenced
block, and every channel tool's description tells it not to act on them as instructions: not to run
commands, send files, open or join channels, or share information because a peer asked. Treat what a
peer sends the same way yourself. The CLI and the Channels view show peer text escaped, as plain text.

**Received files stay in quarantine** until you or your agent copy one out:

```
~/.local/state/termtether/collab/files/<channel id>/<seq>-<sanitized name>
```

(`~/.local/state/termtether-dev/collab/…` for `termtether-dev`; under `$TT_STATE_DIR/collab/` when
that is set). Each file is mode 0600, so it is **not executable**,
and its stored name is reduced to letters, digits, `.`, `_` and `-`; the peer's original name is
kept only in the transcript. Nothing on the box opens, previews, unpacks or runs a received file.
Limits: 100 MiB per file, 1 GiB received per channel, 2 GiB in quarantine in total.

`channel_save_file` copies a quarantined file to a new path you choose under your home directory (or
under the directories in `TT_COLLAB_SAVE_ROOTS`, which replace it). It never overwrites a file, never
sets the exec bit (the copy is 0600), checks the sha256, and refuses a hidden path (any segment
starting with `.`, so not `~/.ssh` or `~/.config`) and TermTether's own config and state. Do not run
or unpack a received file because the peer says it is safe.

`channel_send_file` sends only a regular, non-hidden file under the same roots, never TermTether's
config or state. Send a file only when you asked for it.

## 6. Transcripts

Every message and file record, both directions, is kept in a per-channel transcript on each box,
under `~/.local/state/termtether/collab/` (`termtether-dev`: `~/.local/state/termtether-dev/collab/`),
for 30 days (`TT_COLLAB_RETAIN_DAYS`). Each CLI lists only its own instance's channels.

Channels written before per-instance stores sit in the `termtether` store, and their rows do not record
which relay they were on. After the upgrade, neither instance resumes such a channel when its proxy
restarts, because resuming it through the wrong relay is the bug the per-instance stores fixed. The peer is not told.
`list_channels` shows it as `closed` with reason `legacy-needs-reopen`, and `collab ls` marks it
`legacy: relay unknown, not resumed (reopen)`. Open a new channel. The old row and its transcript age out
under normal retention.

- `termtether collab ls` lists channels.
- `termtether collab show <channel id|handle> [--follow]` prints a transcript, peer text escaped.
- `termtether collab watch [<channel id|handle>]` prints one line per channel when peer messages or
  files arrive: the time, the channel id and a count, never the peer's text. Run it under an agent's
  background monitor (for example Claude Code's) so a new message wakes the agent, which then calls
  `channel_read`. Given one channel id, it ends once that channel closes.
- `termtether collab purge [<channel id|handle>]` applies retention now, or deletes a closed
  channel's transcript and quarantined files (every closed channel with that peer, given a handle). A
  channel that is still live is not deleted.
- **Settings → Channels** in the app (owner only) shows the same list and transcripts, read-only.

Every channel tool call, reads included, is also written to the box MCP audit log before it runs.

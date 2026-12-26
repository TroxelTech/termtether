# Collaboration channels: letting your agent work with someone else's

A collaboration channel lets an agent on your box exchange text messages and files with an agent on
another TermTether box, by that box's handle. The relay introduces the two boxes; they then connect
peer to peer over WebRTC (through TURN when a direct path fails), end-to-end encrypted. A channel carries messages and files and nothing else:
it has no path to a terminal, a control channel or a forwarded port, and it is not box sharing.

The security boundaries are in `AUTH-MODEL.md`, section "Peer channels".

## 1. Turn collaboration on (once per box)

Collaboration is one switch per box, off by default. It needs Social on, and nothing from GitHub:
a peer proves your box through your person chain (section 3), so a box you added to Social with a
join code collaborates with no GitHub step of its own.

Either surface turns it on:

- On the box: `termtether collab on` (`termtether collab setup` is the older name for the same thing)
- In the TermTether app: **Settings → Social → Turn on collaboration**, or the Collaboration switch in
  Getting started (owner only). Social has to be on first; until then the button is shown and disabled.
  Once collaboration is on, Social shows **Turn off collaboration**. Until that box switch is on, each
  person's **Collaborate** control is shown and disabled.

It takes effect at once. `termtether collab off` turns it off; a channel cannot be opened or joined
while it is off, and the agent is told to ask you (section 2).

A box that had collaboration on through GitHub before this switch existed keeps it on after the
update. Turning it off there also drops the collaboration feature from the GitHub record; the gist
stays published while GitHub verification is on.

**GitHub verification** (`termtether verify on`, or Settings → Verify this box with GitHub) is separate.
It publishes this box's key in a public gist under your GitHub account. A person a peer has not met yet
is proven by one gist from any box on their chain (section 3), so at least one of your boxes needs it
for a first contact with someone new. `termtether verify off` stops putting the gist in the attestation a
browser reads. When it is off, a terminal asks `Also delete the gist on GitHub? (one approval) [Y/n]`.
Off a terminal, nothing is asked and the gist stays. `termtether verify delete` deletes it, and
`termtether verify status` prints the state without calling GitHub. See "GitHub verification" in
`SECURITY.md`.

The person on the other box has to turn collaboration on for their box too.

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
| `channel_save_file` | Copy a received file out of quarantine (§5). |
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
4. Both boxes exchange a v2 hello and their chains, then accept or refuse (§3). The channel is
   `open` once both sides have accepted the other.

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
is `expired`. If collaboration is off on your box, `open_channel` and `join_channel` fail with
`collab-off`, and the agent is told to ask you to turn it on; an agent cannot do that step. If it is off
on the peer's box, the peer's `join_channel` fails with `collab-off` on their side, so your channel ends
`expired` when the join window passes. A peer box that closes the handshake that way shows as
`collab-off` ("The peer's box has not turned collaboration on.") and nothing is pinned.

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

## 3. How the two boxes accept each other

Each side signs a `tt-collab-v2` hello. The chain id, the sequence and the head entry hash are part
of that signature. A v1 hello is refused. Right after the hellos, each side sends its chain, in one
or more `chain` frames (each frame stays under the 48 KiB cap; together they stay under 1 MiB). The
box then checks, in order:

- The chain verifies, has the id named in the hello, and contains that sequence and head.
- The hello's key is active on that chain. A key that is not on the chain is refused
  (`not-in-chain`).
- **Your own box** is one whose chain id is this box's chain. Accepted, with no prompt and no person
  pin. A new key of yours is accepted once it is on that chain.
- **A person you trust** (section 3.1), already pinned: the chain must be the same id and must extend
  the pinned sequence and hash. The pin then advances. A shorter copy is held `chain-rollback`. A
  copy that diverges is held `chain-fork`. A different chain id is held `chain-reset` until you
  trust that person again, which drops the pin. A person you have already pinned never needs GitHub.
- **A person you trust, with nothing pinned yet:** first contact. The box checks that one key on
  that person's chain, active now, is published in a live GitHub gist. It can be any of their boxes,
  so a box that never published a gist is proven by one that did. The gist's GitHub id must be the
  chain's eldest `github_id` and the person you trust. Then this box pins the chain id, the sequence and the entry hash. If
  GitHub cannot be reached, the channel is held `github-unreachable` and tries again. A gist that is
  reachable and does not match is refused.
- **An account you blocked** (section 3.1): refused (`blocked`). Nothing is written.
- **Someone you have not trusted:** refused (`not-trusted`). Nothing is sent or received. Trusting
  them later does not reopen that channel. Open it again after you trust them.

Trusting a person is your own step (`termtether collab trust-person`). The channel does not wait in
`confirming`, and it does not pin a box key. `termtether collab trust <handle> <fingerprint>` still
records a per-box key in `collab-peers.json`, and that record is not what accepts a new channel.

No agent tool trusts a person. Bob trusts Alice on his own box. After the first contact the pin is
the chain, and a later channel with a box of that person does not call GitHub.

### 3.1 Trust a person, refuse a request

You can trust a person once, by their GitHub account, instead of confirming each of their boxes.
The first channel with that account checks the gist once (section 3) and pins the chain. A later
box, a reinstalled box, or a handle that moved is accepted when its key is active on that chain,
with no further GitHub call and no prompt. A cached gist does not count for the first check. The trust is stored by the
account's numeric GitHub id, so a renamed login stays trusted and a login someone else takes later
is not.

```
termtether collab trust-person bob
```

It looks the login up on GitHub and shows the account's numeric id and profile link
(`https://github.com/bob`). Open the profile and check that it is the person you mean: a look-alike
login is a different account. Then type the login to confirm. Run it yourself in a terminal: it
refuses when it is not run from one, before it asks GitHub anything.
A channel held because GitHub could not be reached tries again on its own. A channel that was
refused because the person was not trusted stays refused; open it again after you trust them.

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

- `list_people`: the people you trust (never their boxes: trust is the person), the accounts you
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

**From Settings.** **Settings → Social → Trusted people** lists who this box trusts. **Trust someone**
looks up the GitHub login and shows the profile link and the numeric id, never a box's key (trust is the
person), then writes only after you confirm that login. That is the same record as
`collab trust-person`. **Untrust** asks first. The GitHub identity sheet no longer turns collaboration
on or lists people. Feature highlights still opens the people sheet, which also lists blocked accounts and
waiting requests. **Remove** and **Refuse** there only narrow trust. Lifting a block without trusting
that account stays `collab unblock` in a terminal.

**Box sync** sits in that same Social section, beside the chain's member boxes. It is not a people
setting. A trusted person's row is their identity. **Collaborate: on** is the permission this pane
can set today, and it is the same people record as `collab trust-person`. The file cannot store a
person who is trusted with collaboration off, so turning Collaborate off removes the trust. Share
and chat are not in this pane.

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
his agent can still open a channel to your box's handle, and yours joins it with `peer`. Your box accepts that box only when its key is active on Bob's chain. Before a pin exists, first contact checks the gist (section 3). A key that is not on the chain is refused (`not-in-chain`), with no prompt. The channel stays locked to
that box for its lifetime: a reconnect goes to the same box. Only one box per person takes part: a
second box of Bob's that tries to join gets `slot-busy`. Your box never stores or tries a box of
Bob's to reach him: once one of his boxes has connected, his identity is pinned, and the relay finds
his boxes by it. Your box's join looks for him there first (the relay lets it in only while your
box's own key is live in your identity), then by his GitHub id; your box's open waits by his GitHub
id, where a join from a box of his that runs an older TermTether also looks. On a relay without
person channels (older infra), `person` is refused and the agent asks Bob's agent for the handle of
the box he wants to use.

**While boxes update, one case does not connect.** If Bob's box runs an older TermTether and has met
exactly one of your boxes, it opens its channel to that box by handle. Your box no longer looks
there, so your join does not find it until his box updates. This is not fixed for older boxes: both
of you should update. Until then, open from your side and have Bob's agent join.

**Per-box pins are not trust.** This version does not migrate a confirmed handle into person
trust. A record in `collab-peers.json` does not accept a channel, and it does not keep one open
after you remove the person. Trust is that person's chain, pinned in `collab-people.json`. To trust
someone, run `collab trust-person`.

Trust is not mutual: Bob trusts Alice on his own box. It is per box for now: trusting Bob on one of
your boxes does not trust him on your others. The trusted people and blocks are kept in
`collab-people.json`, next to `collab-peers.json` in the config directory.

A new box of a person you trust is accepted when their chain includes that key and still extends the
pin. The box does not raise a separate notice when a handle moves between accounts. A different
chain id is held `chain-reset` only after the new chain passes the same gist check as a first
contact: an active key in a live gist owned by that person's GitHub id, and the eldest `github_id`
matches. A gist that answers and does not match is refused `not-verified`, with no hold. GitHub
unreachable on that check holds `github-unreachable`.

Your own boxes are accepted against the chain stored on this box. That local chain is the pin. A
revoked key that presents an older prefix is refused.

## 4. Chain holds

A channel is held when the chain is not one this box can adopt yet. Nothing is sent or received
until the hold clears. The agent is told whether this box or the peer is holding, and the owner
notice for that reason. The reasons are:

- `chain-rollback`: the copy is shorter than the sequence you pinned. On a channel that is already
  open this holds. It does not close the channel.
- `chain-fork`: the copy diverges from the entry you pinned. On a channel that is already open this
  holds. It does not close the channel.
- `chain-reset`: the chain id is not the one you pinned, and the new chain passed the gist check.
  Trusting that person again drops the pin. The next channel is a first contact.
- `github-unreachable`: GitHub could not be reached. The channel tries again. A gist that answers
  and does not match is refused, not held.

A new active key on the same chain is accepted, and the pin advances. A reconnect must present that
same chain id and an active key of the same person. It does not write a first-contact pin. A key
that is not on the chain is refused (`not-in-chain`). A key that verifies and is no longer active
closes the channel `peer-revoked`.

When your own chain changes, this box sends the new lines on its open channels. Every own channel
whose peer key is no longer active closes `peer-revoked`, whether it is open, held, confirming or
reconnecting. If this box's own key is no longer active, every channel closes `revoked`. A hello is
not sent while this box's key is inactive.

A peer chain is cached only after it is accepted. A held result is not cached. A cached copy is
replaced only by one that extends it.

`termtether collab peers` still lists people, blocks and any older per-box records. Those per-box
records are not what accepts a new channel. A sync of trusted people keeps the chain pin already
stored here, so it does not lift a `chain-reset` hold.

**Downgrade note.** Trusted people and their chain pins (`chain`, `seq`, `hash`) live in
`collab-people.json`. An older agent ignores that file, so after a downgrade nobody is trusted as a
person and nobody is blocked. A `collab-peers.json` that holds a `via: "person"` key, which an
earlier version may have written, is refused by that older agent. To collaborate again after a
downgrade, update the agent.

## 5. Received files and peer text
An identity link in peer text reaches the agent, `collab show` and the transcript view as `[identity link hidden]`: links inside TermTether never add anyone (`SIGCHAIN.md` §7.1).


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

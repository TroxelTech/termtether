# Social identity: person sigchain (draft 2)

Status: approved.

Normative words: MUST, MUST NOT, SHOULD, MAY.

## 0. Decisions

1. A per-person chain of box keys is the trust root for boxes, collab and sync. Login to infra
   (GitHub/Cloudflare OAuth, handles, device credentials) does not change.
2. GitHub is used **only at first contact**, to show which GitHub person a chain belongs to. Its
   uptime is not needed for anything else.
3. **Infra stores each account's chain** (append-only, valid extensions only) and hands each side the
   other's chain inside the rendezvous it already performs. Infra is never a source of first trust.
4. Revoking a box writes `box.revoke` to the chain. The owner also revokes that handle's device
   credential in infra (manual in v1).
5. v1 has no paper key and no manager keys. **Opt-in passkey signing** for chain changes is a later
   entry type (§10).
6. A **Social** settings pane is the single switch. Sync, Collaboration and Trusted people are greyed
   out until the box is in the person's chain. Chat joins later. **Sharing (guest access) stays outside
   Social** for now.
7. **On upgrade, everything under Social is turned off.** No mixed mode, no migration of old pins.

## 1. Model

A **chain** is one person's append-only, signed, hash-linked list of box keys. A box is trusted for
that person if and only if its key is **active** in the chain: added by an entry and not revoked by a
later one.

Any active box can approve a new box or revoke a box. A stolen box can therefore add boxes until it
is revoked. That is the accepted v1 gap. Opt-in passkey signing (§10) closes it.

## 2. Terms

- **Box key:** the existing ECDSA P-256 box identity key (`identity.mjs`). Fingerprint `fp` =
  `SHA256:` + base64url(SHA-256(SPKI DER)), as today.
- **Words:** the existing fingerprint word rendering (`termtether identity`), used for human
  comparison.
- **Chain id:** base64url(SHA-256(payload bytes of the eldest entry)), 43 characters.
- **Entry hash:** base64url(SHA-256(payload bytes of the entry)).
- **Head:** the last entry of a chain. A chain A **extends** chain B when B is a prefix of A.

## 3. Encoding and signatures

### 3.1 Canonical JSON

Payloads are canonical JSON: one line, object keys sorted by UTF-16 code unit (RFC 8785 order), no
whitespace. Allowed values: objects, arrays, strings, booleans, and non-negative safe integers. No
floats, no negative numbers, no `null`, no duplicate keys. A string MUST be valid Unicode: no lone
surrogate, escaped or raw. A verifier MUST re-serialize what it parsed and reject the entry unless
the bytes are identical.

### 3.2 Signature domains

ES256, raw r||s, 64 bytes, base64url: the format `identity.mjs` already uses. Each signed string
starts with a domain line:

| Domain line | Signs | By |
| --- | --- | --- |
| `tt-chain-v1 entry` | `domain + "\n" + payload` | the entry's `signer` |
| `tt-chain-v1 join` | `domain + "\n" + canonical join request` | the joining box |
| `tt-collab-v2` | the collab hello v2 fields (§7.2) | the box |

None of these collides with `tt-collab-v1`, `tt-sync-v1 hello`, `tt-sync-v1 rec` or `signAnswer`.

## 4. Entries

### 4.1 Line shape

One chain line is `{"p": <payload>, "sig": <signature>}`. Payload:

| Field | Type | Rule |
| --- | --- | --- |
| `v` | int | `1` |
| `chain` | string | the chain id, or `""` on the eldest entry |
| `seq` | int | 1 for eldest, then +1 per entry, no gaps |
| `prev` | string | entry hash of `seq - 1`, or `""` on eldest |
| `type` | string | §4.2 |
| `signer` | string | `fp` of the signing box |
| `ctime` | int | ms since epoch. Informational only, never used for ordering or trust. |
| `body` | object | per type |

### 4.2 Types (v1)

| `type` | `body` | Signer | Rules |
| --- | --- | --- | --- |
| `eldest` | `{github_id, key: {pub, fp}}` | the box in `key` | `seq` 1. `github_id` is the person's numeric GitHub id. |
| `box.add` | `{key: {pub, fp}, join: {req, sig}}` | an active box | `join.req` is the new box's join request (§6.2). It MUST name this chain id and this `key`, and `join.sig` MUST verify under `key`. |
| `box.revoke` | `{fp}` | any active box, including the box being revoked | `fp` MUST be active. |

`pub` is the bare public JWK (`kty`, `crv`, `x`, `y` only). `fp` MUST match `pub`.

### 4.3 Verification

Walking from `seq` 1 and keeping the set of active keys:

1. Shape, canonical form and types. Each line is at most 4 KiB, measured as the UTF-8 byte length of
   the line with the newline not counted.
2. `seq` and `prev` link exactly. `chain` equals the id computed from line 1.
3. `signer` is active at that point (for eldest: equals `body.key.fp`), and the signature verifies.
4. A fingerprint appears in at most one add, ever. **A revoked key never comes back.**
5. Active keys at most `MAX_ACTIVE`, which equals infra's per-account handle cap (10 today). At most
   4096 entries and 1 MiB in total. The total is the sum of those line byte lengths, newlines not
   counted. A valid v1 chain cannot reach 4096 entries inside 1 MiB; both caps are still enforced.
   These are per chain type and versioned (§10).
6. After the walk, at least one key is active. A chain with none is **dead**, and nothing is accepted
   for it.
7. Unknown `type` or `v`: reject. Later features arrive as new types with a `v` bump.

Any failure rejects the whole chain.

### 4.4 Choosing among copies

A verifier may hold several copies of a chain: its own cache, the one infra handed over, and the one
the peer sent. It takes the **longest valid copy that extends its pin** (§7.1). If two valid copies
diverge (neither extends the other), it holds with `chain-fork`. The caller passes the chain id it
expects. Copies of any other id are ignored. A pin whose chain id is not that id is `chain-reset`
(§7.2), not a fork or a rollback.

## 5. Infra (signal Worker)

Infra stores one chain per account and never interprets who talks to whom.

### 5.1 Storage

- One chain per account, in a per-account Durable Object (`AccountChainV1`), as the raw lines.
- **Append:** a box authenticated by device credential for a handle in the account sends new lines.
  The Worker accepts them only if the result verifies (§4.3, using WebCrypto ES256) and extends the
  stored chain. Anything else is rejected. The first append MUST be an eldest entry, and only when the
  account has no chain.
- **Reset** (replacing the chain with a new eldest) needs the owner's interactive login (the device
  flow), not a device credential. A stolen box cannot reset.
- **Dashboard reset.** In v1 the box-side reset is disabled.
  The owner recovers from the web dashboard, **Recover my identity** at
  `https://<apex>/dashboard/identity`. The dashboard holds no box key, so it cannot sign an eldest.
  It clears the chain instead (`POST /chain/reset` with `{"clear":true}` and the owner's session) and
  reserves the next eldest for one handle the owner picks on that page. Until that handle appends an
  eldest, an eldest from any other handle of the account is `409 {"reason":"reserved"}`. A box the
  owner does not control therefore cannot take the new chain, even with a live device credential.
  The 409 body does not name the reserved handle. A later clear can pick another box.
- **Read own:** a box can read its own account's chain with its device credential. There is no
  endpoint for reading another account's chain.
- Infra rejects an eldest whose `github_id` is not the account owner's numeric GitHub id
  (`invalid:github-id`). The box verifier does not know the account owner, so this is the Worker's check.

### 5.2 Join requests

- A box whose key is not in its account's chain may post one join request (§6.2). At most 3 pending
  per account. Each expires after 7 days.
- Infra notifies the account's other connected boxes over their existing signal WebSocket.
- Boxes of the account can list, deny or cancel pending requests. Infra drops a request once a
  `box.add` for that `fp` is appended.
- Infra cannot approve anything. A request it invents fails the owner's comparison of the words on the two screens (§6.2).

### 5.3 Chains in rendezvous

When `/rv` matches two handles, the Worker includes each account's current chain in the response it
sends to the other side. Infra already sees which two handles meet, so this
adds no metadata. Chain reads are not logged. Other logging does not change.

### 5.4 Change control

The chain store is a new Durable Object class with new routes on the signal host. A maintainer approves it before it
merges.

## 6. Box side

### 6.1 The Social pane

| State | Shown | Available |
| --- | --- | --- |
| **Off** (default, and after upgrade) | The Social switch, off. "Social links this box to your other boxes so they share one identity." | Turning the switch on enables Social. Box sync, Collaboration and Trusted people are greyed out. |
| **Pending** | The Social switch, on, marked "Waiting for approval". "Waiting for approval from any of your boxes that already have Social on. Approve it on any one of them, and check that box shows these words." This box's card, with its name and its words open. The join code box (§6.2), or "Code confirmed. Waiting for the approval to arrive." | Typing the join code. Turning the switch off cancels the request, after a confirm. After expiry: request again. **Start a new identity** is shown disabled in v1, with a link to **Recover my identity** on the dashboard (§5.1, §6.5). |
| **On** | The Social switch, on. Your boxes, one card each with its name: this box marked and first, **Remove** inside each other box's card, the box's join code when it joined by approval (§6.2), and a closed Verify with the fingerprint words. Identity details, closed, with the identity ID (the chain id). One card per box waiting to join | Turning the switch off removes this box (its own `box.revoke`), after the Remove confirm. It is disabled when this is the only active box. **Remove** per other box. **Approve** / **Deny** on each card. Switches for Box sync and Collaboration (`collab.enabled`, no GitHub step: §7.3 proves the box through the chain). Trusted people list. Chat. Later: passkey signing. |
| **Hold** (§4.4, §6.5) | The Social switch, disabled and marked "On hold", the hold's sentence, this box's card and Identity details | Only the hold's own actions. |

Remove's confirm says what Remove does: this box writes `box.revoke`, so your boxes and your contacts
stop trusting that key. It cannot be undone. Signing out that handle's devices, revoking its device
credential, and deleting its GitHub key gist if it published one, are the owner's steps afterwards, and the box
prints them.

CLI: `termtether social on [--fresh] | status | code <digits> | approve <fp> | deny <fp> | remove <fp|handle> | reset | rejoin`.
`social reset` is disabled in v1: it prints the dashboard page and exits 1. The Settings route
answers `op: reset` with 403, and status reports `reset.enabled: false` with the page's `url`.

Store: `~/.config/termtether/social/` (0700): `chain.jsonl` (own chain, 0600) and `state.json`
(state, chain id). Peer chains are cached under `~/.local/state/termtether/social/peers/`.

`names.json` (0600) beside them maps a fingerprint to the handle its join request carried, for boxes
that are active or pending, at most 32. This box writes it when it sees a request (a `chain-join`
push or the pending list), because infra drops the request once the box is added. It is a label for
this box's own pane. It is never synced or sent, and it never decides a remove, an approval or a
trust.

### 6.2 Enable: onboarding

1. **Account has no chain:** the box writes `eldest` (with the owner's numeric GitHub id from
   `github-identity.json` or the owner link), appends it to infra, and goes to **On**. This is the
   only step of Social that needs GitHub: infra rejects an eldest whose `github_id` is not the account
   owner's (§5.1).
2. **Account has a chain:** the box fetches and verifies it, then posts a join request
   `{"chain", "fp", "pub", "ctime"}` with its `tt-chain-v1 join` signature, and goes to **Pending**.
   The chain id in that request is the one the box **pinned**. It keeps the id and its own join
   signature in `state.json` (`join`).
3. Every other box of the owner gets a push and a minibar notice. Any box whose key is active on the
   chain can approve (§1): there is no primary box. The approval screen shows the new
   box's handle, its fingerprint words, and the SHA256 fingerprint in smaller text, with the line
   "Check these words match the ones shown on the new box", and Approve / Deny. The CLI prints the
   same words and fingerprint and asks y/N. Approval binds to the exact fingerprint, public key and
   join request shown. It does not ask the owner to type the words.
4. On approve, that box writes `box.add` with the join request inside and appends it to infra. It
   shows the **join code** (below) for the new box: on the request card, after Approve, and on that
   box's card in every box that is On. A request that names a different chain shows as a warning
   card instead: "A box asked to join a different identity. Don't approve it, and don't type any code
   from it." It has Deny, and no words, no code and no Approve. `social approve` refuses it
   (`other-identity`).
5. The owner types the code on the new box (Settings, or `termtether social code <digits>`). The
   prompt says to type only a code shown in Social on one of the owner's own boxes, never one from a
   notification, an email or a website. The new
   box goes **On** when its key is active on a valid copy of the pinned chain **and** the code it
   computes matches. The order does not matter: a code typed before the `box.add` arrives is kept,
   and the box waits.

**Join code.** Six digits: the first 8 bytes of
SHA-256(`"tt-chain-v1 join-code\n" + chain id + "\n" + new box fp + "\n" + join signature`), as a
big-endian integer, mod 10^6, zero-padded (`join-code.mjs`). The nonce is the new box's own join
signature, made after the box pinned the chain that the request names. Nobody without the box's
private key can predict it, and §4.3 accepts only low-s canonical signatures, so nobody can change
it. A box shows a code only for a request that names its own chain and whose signature verifies,
and only from its own chain id. For a `box.add` already on the chain, it uses the signature in
`join.sig`.

Why this stops infra: the joining box cannot tell the owner's chain from one infra made, and infra
cannot be a source of trust (§0). If infra serves a fake chain, the new box's request names that
fake chain id. No real box shows a code for it, because a request for another chain gets no code,
and a code from the real chain is computed from another chain id. Infra had to commit to its chain
before the nonce existed, so it cannot grind a chain whose code collides. A fake chain matches by
chance only, at 10^-6 per typed code. The new box allows **3** wrong codes per request. The third
cancels the request, and turning Social on again starts over with a new request, signature and code.
If this box's key is already active through an earlier `box.add` (a real one, or one infra served),
there is no new request. The code stays the one from that entry's signature, and the tries start
again. The inputs stay fixed, so each typed code is still one 10^-6 chance, and each round of three
needs the owner to turn Social on again. Switching to another `box.add` while Pending keeps the try
count.
So one join attempt succeeds by chance with probability at most 3 × 10^-6, and every attempt needs
the owner to type codes. The pane then says: "If none of your boxes shows this box, the identity this
box was given may not be yours."

The code is not a secret. It only matches on the box that asked, for this one identity. It proves the
chain to the new box. The words (step 3) prove the new box to the chain. Both are needed: the code
does not protect the chain from a box the owner did not mean to approve.

Until the owner types the code, the box writes nothing from that chain to `chain.jsonl`. An
unconfirmed chain never becomes this box's own copy. A box that was **Pending** before this version
takes the code's nonce from its own `box.add` entry once it is approved. A copy that extends the
chain while this box is **On** is applied with no code, including a revocation of this box. A
`chain-updated` push refreshes while this box is **Pending** or **On**. **Off** only refreshes its
status, so a push cannot reopen the code prompt after a cancel.

The phone app MAY show the request and run the approval on one of the owner's boxes. The phone holds
no chain key.

### 6.3 Remove

`social remove` writes `box.revoke` and appends it. It then prints the owner's steps: sign out that
handle's devices and revoke the device credential, and, if that box published a GitHub key gist,
delete it. When this box knows the gist id, it prints the link. A box that sees itself revoked goes to **Off**,
turns off Sync and Collaboration, and keeps its local data.

### 6.4 Upgrade

On first start of this version: Social is **Off**, Sync and Collaboration are off, and old collab
pins are moved to a .pre-social backup. The trusted-people list (GitHub ids) is kept on disk and becomes active again
when Social is turned on. Collab and sync with boxes still on an older version stop working: both
ends need this version.

### 6.5 Rejoin after a reset

When infra serves a different chain id for this account, the box holds `chain-reset` and keeps its
local chain. It does not switch by itself. The pane says "Your identity was reset on another box"
and offers "Leave the old identity and join the new one". `termtether social rejoin` does the same.
That action posts a join request for the new chain and pins it (§6.2). Until a box already on the
new chain approves it and the owner types the join code here, this box stays in the hold with Sync
and Collaboration off. When this box's key is active on the new chain and the code matches, it adopts
that chain and goes to **On**.

Cancelling that join returns the box to the `chain-reset` hold. The pane shows "Your identity was
reset on another box" and the rejoin option again. It does not drop the box to Off with no
explanation. If the join was approved anyway, `social rejoin` asks for the join code again, and
adopts the chain once it matches.

#### Recovery from the dashboard

1. After a dashboard clear, infra pushes `chain-updated` and serves `{"lines":[]}`. A box that holds
   a copy keeps it and holds `empty`. It never starts a new identity by itself. The pane says the
   account has no chain, that the new identity starts on the box picked on the dashboard, and that
   the other boxes join it once it has started. Sync and Collaboration stop while the box holds.
2. **The picked box:** the owner chooses **Start the new identity on this box** (Settings, after a
   confirm) or `termtether social on --fresh` (y/N in a terminal). The box signs the eldest, copies
   `chain.jsonl` and `state.json` into a dated sibling, `~/.config/termtether/social.reset-<UTC
   stamp>` (never overwritten, never deleted), then appends. On success it writes the new chain and
   goes **On**. The old chain's active boxes join `priorActive`, so the trusts they wrote are flagged
   for review (§9.1). A box with no copy (a fresh install) needs only `social on`.
3. **Any other box** that tries gets `409 reserved` and shows "Your new identity is reserved for
   another of your boxes. Start it there, then join it from here, or recover again from the
   dashboard." Its live copy and the `empty` hold stay. The backup it made stays too.
4. Once the new eldest lands, the other boxes hold `chain-reset` and rejoin as above.
5. If the account already has a chain again, the action is `exists` and writes nothing.

## 7. Peers (collab)

### 7.1 Pin

A trusted-person record (`collab-people.mjs`, keyed by numeric GitHub id) holds `chain`, `seq` and
`hash` (entry hash at `seq`) once pinned.

A person added by their identity link or code, with no GitHub proof, is a record in `chains`, keyed
by chain id. It holds `name` (a label the person chose), `via` and `added`, and `seq` and `hash` once
pinned. Infra has no lookup by chain id, so nothing is fetched when the person is added. The pin is set
at first contact: the hello MUST name the stored id, and only a copy whose eldest hashes to that id
verifies under it (§4.3, §4.4). From then on §7.2 applies as for any pin. Its eldest `github_id` is only
the chain's claim, so a channel accepted this way carries no GitHub id (the claim is kept as `eldestId`
for block checks), and a channel opened to a GitHub person refuses it (`person-mismatch`). The one
exception: when that GitHub person is trusted and the chain names them, the channel is decided as that
person, with the GitHub proof (§7.3), and their pin takes the chain out of `chains`. Until the GitHub record has a pin, the `chains` pin is the floor, so an older copy is still held. `blocked_chains`
refuses a chain id. The rules:

- A block in either map wins over trust in either: a chain in `blocked_chains`, or a chain whose
  eldest `github_id` is blocked, is refused before any trust is read.
- A chain id is never both in `chains` and pinned under a GitHub id. Adding a chain that is already
  pinned keeps the existing record.
- Removing a person clears them from both maps.

Both maps are optional in the same v1 file. A box on an older version reads it but drops both maps
on its next write. That loses only link-added people, and only on a downgrade. Trust is the person,
not a box: box sync carries both maps and every person's pin to the owner's other boxes, in the
`collab.chains` namespace under the Trusted people item (`sync-collab-chains.mjs`). A block wins over a
removal, and a removal over an add. A synced pin only raises a pin on the same chain, so first contact
happens once per person; a box that holds another chain for that person keeps it, and its own
chain-reset hold decides. An identity or a pin written by a revoked box is flagged for review like a
synced trust (§9.1). A block of a chain, made here or synced, also removes a GitHub person pinned to it.
When a synced removal or add takes a block off this box's file, the box keeps that block in
`lifted_chains` (`name`, `at`, and `by`, the writer's box key) for as long as that writer's version is
the latest. The memory is per box and is not synced; it refuses and trusts nothing by itself.

**The link.** `https://<site>/p#<chain id>.<name>`: the chain id (43 base64url characters) and the
name, percent-encoded. It sits in the fragment, so a browser never sends it to a server. A code is the
same text as a QR, with the name shortened or dropped to fit. The link holds no secret: it is the same
each time, it never expires, it may be used any number of times, and the box that shows it keeps no
record of it. Holding it lets someone add you on their own box and nothing more: adding is one-way, and
each person adds the other on their own confirm card. The box that adds from it keeps only the chain id
and the name. A link from an older build, `<chain id>.<invite>.<name>` with a 20-character invite in
the middle, still parses, and the invite is ignored.

**Only the owner makes the link.** Settings → Social shows it, through the Social route, which is owner-only,
same-origin and closed to the box MCP; `termtether social link` prints it in a terminal with no question.
The box MCP, a co-owner or guest, a cross-site page, and a `social link` with no terminal (an agent's or a
script's call) get no link.

**Links inside TermTether never add anyone.** The box hides an identity link (its chain id and what follows
it, in any of the forms a link is pasted in) wherever text someone wrote leaves its store: the Chat pane, an
agent's `chat_read` and `channel_read`, `collab show`, the transcript view and an agent's push. Each one
reads `[identity link hidden]`, and the Chat pane paints it as a struck-through note that it is not a link. TAB, CR and LF inside a link do not get it past: `new URL` drops them, so the matcher allows them anywhere in the chain id and the dot after it. A chain id with no dot after it is not a link and is left as it is. The signed message is kept as it came. A chat message the owner types with
a link in it is not sent, and the pane says to send it by text, Signal or email. Box handles and names
cannot hold one: a handle has a fixed form, and a name is at most 64 characters.

### 7.2 Hello v2

The hello gains `chain` (chain id), `seq` and `head` (head entry hash), signed under `tt-collab-v2`.
v1 hellos are refused (§6.4). Right after the hellos, each side sends a `chain` frame with its full
chain (§8). Checks, in order:

1. **Chain:** choose the copy (§4.4) from the peer's frame, the copy infra sent in rendezvous, and the
   local cache. It MUST verify (§4.3), have the id in `chain`, and contain the hello's `seq` and `head`.
2. **Key:** the hello's `fp` MUST be active at the chosen head. Otherwise refuse with
   `not-in-chain`.
3. **Pin:** the chosen copy MUST extend the pinned `seq` and `hash`. Otherwise hold with
   `chain-rollback` or `chain-fork`.
4. **Decide:**
   - Same chain id as this box's own: own box. Accept.
   - Trusted person, chain pinned, same id: accept, and advance the pin.
   - Trusted person, nothing pinned yet: **first contact** (§7.3).
   - Trusted person, different chain id: hold with `chain-reset`. Only a deliberate re-trust clears
     it.
   - Not trusted: refuse. Trusting a person stays the owner's own step (`collab trust-person`).

### 7.3 First contact (the only GitHub use)

Check the chain's **GitHub proof** (`chain-proof.mjs`): a key active at the chosen head is published
in a live gist whose owner id is X. X MUST equal the chain's eldest `github_id` and be the trusted
person's id. The key need not be the hello's own: one box of a person that published a gist proves
every box on that chain, so a box with no gist of its own can say hello, and the hello's `gist` may be
null. A revoked key's gist does not count. Then pin `chain`, `seq` and `hash`. A `chain-reset` hold
needs the same proof on the new chain. The gist the hello names is checked first, then X's public gist
list. The whole proof ends within 10 s, inside the 15 s handshake. If GitHub is unreachable or too slow,
first contact waits (`github-unreachable`) and the channel tries again. Contacts already pinned never
need GitHub.

### 7.4 Updates on an open channel

When a box's own chain changes, it sends a `chain` frame with the new lines on its open channels.
The receiver applies §7.2 checks 1 to 3. If the peer's key is no longer active, it closes the channel
with reason `peer-revoked`. A box that is itself revoked closes its channels.

## 8. Wire frame

The collab channel gains one frame: `chain`, with field `lines` (array of chain lines). Total at most
1 MiB, sent as several frames under the 48 KiB frame cap (`part`, `parts` fields). One assembly
is at most 64 parts and 1 MiB. A new part 1 starts a new assembly. More than four assemblies in
a minute is refused. Chain frames are not on the chat message meter.

## 9. Sync

A box is a sync member if and only if it is active in the box's own chain. This replaces the live
gist check, the `core.members` tombstones and `sync confirm`. The approval in §6.2 is the
confirmation.

Sync does not run while the box holds anything, including a chain reset: a superseded chain is not
synced. The sync hello does not require a gist id. `sync status` lists the chain's active keys,
with a local name when this box has seen one and when it last synced. `sync status` takes that name
from the sync hello. The Social pane uses this box's own handle for itself, then the sync hello, then
`social/names.json` (§6.1).

### 9.1 Trusts written by a revoked box

A synced record that grants trust (collab.people; in collab.chains, an added identity or a pin) is
flagged, and so is a collab.chains removal or add that lifted a block this box remembers (§7.1),
when the writer of its current version was revoked on this box's current verified chain, or was
active on a chain this box has left and is not active on the new one. A writer that has not joined,
and a record from before Social, is not flagged. Each box computes this from its
own verified chain and the previous active sets it kept. That set is a union: a chain change adds
the active keys of the chain just left, keeps at most 32 fingerprints, and drops the oldest past
that. A box whose own key is known and not active flags nothing and decides nothing. Collab and
sync derive this box's fingerprint from the public key in the identity file, using
`TT_IDENTITY_FILE` when it is set, and never from a stored `fp` field. If that fingerprint cannot
be determined, flagged trusts stay suspended. If the chain did not verify, or state.json names a
different chain id, nothing is suspended. Nothing new is synced for the flag itself. Until the
owner decides, a flagged entry is suspended. It does not grant trust. An open
channel with that person is held with reason `trust-review`. The entry is not forwarded to a box
that does not already have it. A version signed by a key that is no longer active is still refused.

The owner is asked on the box where they revoke, immediately, in the Social pane and in
`termtether social remove`. A revoke is shown as "<box> (revoked)". A writer who was on the
previous chain and is absent from the new one is shown as "<box> (not in your new identity)".
Keep re-writes the same value, signed by the deciding box's active key, and only while that
writer is still the winner. Remove drops the person from this box's people file, writes a
tombstone from the deciding box, and ends that person's open channels. If the tombstone does not
land after the people file was updated, the entry stays flagged and Remove can be tried again.
Either version syncs, and the flag clears on every box that takes it. There is no owner push.
A lifted block is held while flagged: a new hello from that chain is refused as blocked. Its Remove
puts the block back, with its first name and time, in this box's file and as a synced block, which
wins on every box (an add over the block also leaves People). Keep of an unblock writes the tombstone
again from the deciding box and forgets the block here; the other boxes forget it when that arrives.
A box that never had the block has nothing to restore and does not flag the removal.
An entry the owner skips stays flagged and suspended. It stays listed in the Social pane and in
`termtether social trusts`. Other boxes show it as flagged until the decision syncs. An entry
whose current version was written by a key that is still active is not flagged.

`fwd.rules` (HTTP forwarding rule definitions) grants no trust, so this section does not apply to it. A rule
written by a box that was later revoked reaches only the receiving box's own allowed callers, and the owner
there gets a push and a "From <box>" mark on the rule.

`termtether social remove --keep-all` and `termtether social trusts keep all` ask y/N in a
terminal, and do not run without one. `--remove-all` and `termtether social trusts remove all`
do not ask, and they work without a terminal. A single keep or remove in a terminal does not
ask again.

## 10. Later (reserved, not in v1)

- **Opt-in passkey signing:** a `policy.passkey` entry that registers WebAuthn credentials. From then
  on, every chain change MUST carry a WebAuthn assertion whose challenge is the entry hash, with user
  verification. Open questions for then: the relying-party domain shared by the box UIs and the phone
  app, and an approval surface the box does not serve.
- Paper key (recovery), person encryption key (chat), group membership, automated infra device
  revoke, browser verification of the chain.
- **Company (org) chains:** a separate chain type whose members are people (by their chains) and
  company-owned boxes, with roles and much larger limits. Person chains stay small.
- Throwaway and test boxes SHOULD NOT enable Social (every add and revoke is a permanent entry).

## 11. Phases (first build)

| Phase | Where | Scope |
| --- | --- | --- |
| P1 | box | `chain-core.mjs`: canonical JSON, build, verify, choose-copy. Test vectors (§12). |
| P2 | infra | `AccountChainV1`, append, read own, reset via owner login, join requests, chains in `/rv`. Needs approval (§5.4). |
| P3 | box | Social store, pane and CLI, onboarding (§6.2), remove, upgrade (§6.4). |
| P4 | box | Collab hello v2, `chain` frame, pins, first contact, open-channel updates. |
| P5 | box | Sync membership from the chain (§9). |

## 12. Tests

- Vectors in `test/vectors/chain-v1/`: valid chains (eldest only; add; revoke; revoke self; `MAX_ACTIVE` active)
  and at least one invalid chain per rule in §4.3 and per threat in §13.
- Fuzz or property tests: any bit change to a valid line rejects it, and re-serialization is stable.
- Choose-copy: extends, diverges, shorter-than-pin.
- The infra Worker and the box verifier MUST agree on every vector.
- Two-box test through the real `/rv`: onboarding with approval, collab first contact, revoke, then
  `peer-revoked` on the open channel.

## 13. Threats

| Threat | Stopped by | Residual |
| --- | --- | --- |
| Infra invents a join request | The owner compares the words shown on the two screens | An owner who approves without comparing. |
| Infra shows the owner a code for its own chain outside a real box (a push, the dashboard, a message, a handle such as `type-code-123456`) | Infra knows every input to the code, so it can compute the code for a chain it made. Only the owner's habit stops it: the code prompt says to type only a code shown in Social on one of your own boxes. A request handle with six or more digits or the word "code" is never shown or kept. A real box shows a request for another identity as a warning card with no code (§6.2) | An owner who types a code read from anywhere but a real box's Social card. The GitHub check this replaced needed nothing from the owner. |
| Infra serves its own chain to a joining box | The join code (§6.2). The new box pins the chain before it signs its join request, so the nonce (that signature) does not exist when infra picks the chain. Only low-s canonical signatures verify, so infra cannot swap in a variant of the nonce. A real box shows a code only for a request that names its own chain and whose signature verifies, so a code from the real chain is computed from another chain id. Three wrong codes cancel the request, and a new request has a new signature and code | A chance match, at most 3 × 10^-6 per join attempt, and each attempt needs the owner to type codes. |
| Infra forges or edits entries | Signatures and hash links | None. |
| Infra withholds the latest chain | The peer also sends its chain. Own boxes push updates. | Delays a revocation. Same as infra refusing to relay, which it can always do. |
| Infra serves an old chain to a person added by link, at first contact | The chain id in the link fixes the eldest, so infra cannot serve another person's chain. The peer's own copy is also checked. | First contact by link trusts the chain's later entries as served (trust on first use): a stolen box plus a withholding infra can show a chain without its revocation, the same residual as the row below. Infra device revoke of the stolen handle closes it. |
| Infra serves an old chain to a new contact | First contact trusts GitHub for the person, not infra for the chain. The peer's own copy is also checked. | A stolen box plus a withholding infra can show a new contact a chain without its revocation. Any active key's live gist proves that stale head (§7.3), so deleting only the stolen box's gist does not close it; infra device revoke of the stolen handle still does. |
| Stolen box adds attacker boxes | Owner revokes them. Infra device revoke of the stolen handle (needs the owner's interactive login) stops it reaching anyone. An added key needs its own handle in the account to rendezvous, and enrolling a handle needs the owner's interactive login. | Until revoked, a stolen box can approve a box and show its join code. Accepted v1 gap. Closed by opt-in passkey signing (§10). |
| Stolen box adds a trusted person before it is revoked | Suspension plus review when this chain has a box.revoke for that writer, or when that writer was active on the previous chain and is absent after a reset (§9.1). A box that has not joined is not suspended. The entry grants no trust and is not forwarded, and the owner keeps or removes it. | Until the owner decides, a box that already had the entry keeps it suspended. A version from the revoked key is still refused. |
| Stolen box revokes the owner's other boxes first | Infra device revoke of the stolen handle (owner's interactive login) leaves no box of that chain able to reach anyone. Owner then resets (§5.1, owner session only); contacts see `chain-reset` and re-trust. | The owner loses contacts' pins (one re-trust each), not the identity. Pinned contacts can still verify the thief's chain, but no handle can reach them with it. Accepted for v1. Closed by opt-in passkey signing (§10). |
| Stolen box resets the chain | Reset needs the owner's interactive login. In v1 only the dashboard resets (§5.1). | None. |
| Stolen box takes the new chain after a dashboard clear | Reserved eldest handle: only the box the owner picked on the dashboard may write the new eldest (§5.1, §6.5) | None while the owner picks a box they hold. |
| Rollback or fork shown to a pinned contact | Pin (`seq`, `hash`); choose-copy | None. |
| Revoked key re-added | §4.3 rule 4 | None. |
| GitHub account takeover | Pinned contacts ignore GitHub. A new chain shows as `chain-reset`. | New contacts can be shown the attacker's chain (same as today). |
| GitHub down | Only first contact needs it | First contact waits. |
| Parsing or canonicalization tricks | Byte-exact re-serialization, strict types, caps | None found. |
| Join request replayed into another chain | The request names the chain id | None. |
| Metadata | Chains travel only inside rendezvous. No read logs. | The relay sees which handles meet (accepted already). |

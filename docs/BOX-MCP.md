# Box MCP: turning it on, off, and into your agent CLIs

The box MCP is a local MCP server that lets the coding agents running in this box's tmux panes list
panes, read them, open windows and notify your phone, with every write in an audit log. The design,
trust model and tool list stay with the control plane, not in this tree. This page is the operator's
side: what the installer does, where the files are, and how to switch it off.

Commands below use `termtether`; on the dev product it is `termtether-dev` everywhere.

## Use it from your agent

The box MCP is on by default, but no agent CLI gets it until you register it. Once, as your user:

```
termtether box-mcp register            # Claude Code, Codex, Grok and Gemini, whichever are installed
termtether box-mcp status              # on or off, and which agent CLIs have it
```

Or, in the app: **Settings → Agent access → Add agent access to my agents** (owner only). It opens a
new terminal window on your box that runs `termtether box-mcp install`, then `termtether box-mcp register`. The
window says ``Done — press Enter to close.``, or shows the error and waits for Enter. The button shows only when
the box MCP is on and some agent CLI on the box does not have it yet.

Restart the agent session afterwards. Agents in this box's tmux panes then get the box tools:
`list_workspaces`, `list_panes`, `read_pane`, `new_window`, `send_to_pane`, `notify_user`,
`list_notifications`, `get_recap`, `box_status`, `list_forwards`, `whoami`, `agent_events` and
`wait_for_pane` ([agent state](#agent-state-from-the-agents-own-hooks)), `dispatch`, `enqueue`,
`queue_status`, `cancel`, `wait`, `fleet_status`, `spawn_agent`, `attach_agent` and `get_result`
([fleet](#fleet-delegating-to-other-agent-panes)), plus the
[channel tools](#collaboration-channel-tools), the [owner-only tools](#owner-only-tools) and the
[snippet and forward tools](#snippets-and-forwards) and the [tmux tools](#tmux-options). A tool the
caller's scope allows runs at once, and one it does not allow is refused. Nothing waits for an approval. A change an owner-only, snippet, forward or tmux tool makes sends you a push afterwards. Every write goes to the audit log
(`termtether box-mcp audit`). Registering writes only to each agent CLI's own MCP config
([details](#adding-it-to-your-agent-clis-opt-in)), never to your `AGENTS.md` or `CLAUDE.md`.

A collaboration first contact or key change is confirmed in a terminal on the box
([below](#collaboration-channel-tools)).

`termtether box-mcp unregister` takes it out of the agent CLIs again. To turn the server off:
`termtether box-mcp disable`, or `TT_BOX_MCP=0` in `~/.config/<product>/site.env`
([Turning it off](#turning-it-off)). `update` and `doctor` remind you to register while no installed
agent CLI has it, and `termtether --help` lists the command.

## What install and update do

Every install and every update (including the unattended one) runs `termtether box-mcp install`
after the proxy has been (re)started. It is idempotent and never fails the rest of the install:
a problem is logged, the install goes on, and the next install or update tries again.

It enables the daemon only when all of these hold (the ordering rule):

- the proxy this product just deployed denies the daemon's port in its forward deny list,
- that proxy is answering, so the deny list is in force,
- the audit log (`~/.config/<product>/box-mcp-audit.jsonl`) can be written,
- it is not running as root.

Then it writes the unit only if its text changed, enables it, and restarts it so an update runs the
new code:

| | Linux | macOS |
| --- | --- | --- |
| Unit | `~/.config/systemd/user/<product>-box-mcp.service` (systemd **user** unit) | `~/Library/LaunchAgents/io.<product>.box-mcp.plist` (user LaunchAgent) |
| Runs as | you, never root | you, never root (no sudo) |
| Logs | `journalctl --user -u <product>-box-mcp` | `launchctl print gui/$(id -u)/io.<product>.box-mcp` |
| After a reboot | systemd starts it | launchd starts it at a screen login. With nobody logged in, the proxy loads it about 30 seconds after it starts, into `user/<uid>`, unless it is switched off |

The loopback HTTP listener runs only when `box-mcp.json` holds at least one bearer token; agents on
the socket never need it. Its port is loopback only: 4031 (prod) and 4033 (dev). If
another process already holds that port, the daemon says so in its log and keeps serving the
socket. An HTTP client still sends its bearer to whoever holds the port, so on a box shared with
other accounts, connect agents over the socket (stdio) rather than HTTP. Each bearer keeps at most
32 HTTP sessions; a new one over that drops the bearer's least recently used session. A session
with no open event stream ends after 24 hours without a request. Either way the client's next
request gets a 404 and a standard MCP client initializes again. On Linux the daemon has its own run dir,
`/run/user/<uid>/<product>-mcp/`, which it creates 0700. It is deliberately not
`/run/user/<uid>/<product>/`: that is the terminal unit's `RuntimeDirectory=`, which systemd removes
whenever ttyd stops or restarts. On the first start after an update from the old layout, the daemon
removes any `box-mcp.sock` / `box-mcp.port` it left in `<product>/` (ttyd's files are not touched).
If its socket disappears anyway, the daemon notices within about 5 seconds, exits, and its unit
restarts it on a fresh socket. macOS is unchanged: launchd has no `RuntimeDirectory=`, and ttyd's
socket lives in `~/.config/termtether/run/`, not beside the box MCP's. Files the daemon uses:

| File | Mode | Holds |
| --- | --- | --- |
| `/run/user/<uid>/<product>-mcp/box-mcp.sock` (no `/run/user/<uid>`: `~/.local/state/<product>/`; macOS: `<getconf DARWIN_USER_TEMP_DIR><product>/`) | dir 0700, socket 0600 | the stdio shim's connection |
| `box-mcp.port`, beside the socket | 0600 | the bound HTTP port, only while HTTP is on; the proxy's forward deny list reads it |
| `~/.config/<product>/box-mcp.token` | 0600, written by the proxy | the daemon's proxy token. The daemon sends it only over the proxy's control socket (next row), never to the proxy's TCP port, which another account can bind while the proxy is down |
| `~/.config/<product>/proxy-run/proxy.sock` | dir 0700, socket 0600, created by the proxy | the proxy's control socket. The daemon, its install gate and the notify hooks send their token here, after checking the directory is yours, mode 0700, in a config dir nobody else can write |
| `~/.config/<product>/box-mcp-audit.jsonl` | 0600 | the audit log (`termtether box-mcp audit`). On Linux it is checked against the daemon's journal lines; that catches damage or a clumsy edit, not a process running as you that sets out to rewrite it |
| `~/.config/<product>/box-mcp.json` | 0600, optional | HTTP scopes and bearer tokens |

## Turning it off

Either of these switches it off. The next install or update (or `box-mcp install`) then stops the
unit and removes it instead of enabling it:

- `termtether box-mcp disable` — writes `~/.config/<product>/box-mcp.disabled` (0600), stops the unit
  and removes its file now. `termtether box-mcp enable` removes the flag and turns it back on.
- `TT_BOX_MCP=0` (or `off`, `false`, `no`) in `~/.config/<product>/site.env`. This one wins over
  `enable`; delete the line to turn it back on.

To remove it completely: `termtether box-mcp unregister`, then `termtether box-mcp disable`.

## Adding it to your agent CLIs (opt-in)

Install does not touch any agent's config. Run this when you want it:

```
termtether box-mcp register            # every installed CLI
termtether box-mcp register --codex    # or just some: --claude --codex --grok --gemini
termtether box-mcp unregister          # undo
```

Each CLI gets a stdio server named after the product (`termtether` or `termtether-dev`) that runs
`~/.local/bin/<product> box-mcp`:

| CLI | How |
| --- | --- |
| Claude Code | `claude mcp add --scope user <product> -- ~/.local/bin/<product> box-mcp` |
| Grok | `grok mcp add --scope user <product> ~/.local/bin/<product> -- box-mcp` |
| Gemini | `gemini mcp add --scope user <product> ~/.local/bin/<product> box-mcp` |
| Codex | a marked `[mcp_servers.<product>]` table appended to `~/.codex/config.toml`, with `env_vars = ["TMUX_PANE","XDG_RUNTIME_DIR"]` and `tool_timeout_sec = 180`, which `codex mcp add` cannot set |

The rules it keeps:

- The config file is backed up first, to `<file>.termtether-bak-<UTC time>` (0600).
- An existing entry with that name that runs anything else is left alone and reported, never replaced.
- Codex's file is written through a temp file and a rename, keeping every other line and the file's
  mode. A symlinked `config.toml`, or one that writes `mcp_servers` as an inline table or dotted keys,
  is left alone with a message to add it by hand.
- No token is written anywhere: stdio callers are identified by process tree over the 0700 socket
  directory, not by a bearer.
- `box-mcp` speaks the standard MCP stdio transport: one JSON-RPC message per line on stdin and
  stdout, no `Content-Length` headers. It sends each message to the daemon's socket as a
  `Content-Length` frame, after the one `hello` frame the daemon uses to identify the caller. A line
  longer than 1 MiB ends the session; a line that is not a JSON object gets a JSON-RPC error back.
  Nothing but JSON-RPC goes to stdout; diagnostics go to stderr.
- `unregister` removes only an entry that runs this product's `box-mcp`.

## Checking it

`termtether box-mcp status`, and the "box MCP" section of `termtether doctor`, say whether the
daemon is running, the socket's modes, whether the audit log is writable, and which agent CLIs have
it registered. Neither changes doctor's exit code: the box MCP is optional.

`whoami`, called from your agent, says whether the daemon `attested` it to its pane or only
`declared` it. A socket caller is attested only through `<install>/connector/box-mcp-peercred`,
which asks the kernel who is on the other end of the socket (`SO_PEERCRED` on Linux, `LOCAL_PEERPID`
on macOS). On Linux the signed release carries a static build of it for x86_64 and arm64, and install
and update put it in place. On macOS install and update compile it with `cc` (the Xcode command line
tools). Without the helper the install goes on, the daemon logs that the helper is missing, `doctor`
warns about it, and socket callers stay `declared`, which means no own-pane exemption and read-only
channel tools. A `declared` caller also has no pane, agent or window in `whoami`, on a push it sends,
on a channel message or in the audit log: the pane it names in `$TMUX_PANE` is not proof of anything,
so the box does not repeat it. To get the helper, run `termtether update`; on macOS, install the tools
first (`xcode-select --install`).

The public repository's release workflow builds the same helper from `container/box-mcp-peercred.c` with
`scripts/build-peercred.mjs`, so a Linux box installed from a release it builds from this version or a
later one has the helper too. A tarball you build yourself has it only when you ask for it: on Linux, run
`TT_PEERCRED=1 scripts/build-agent-source.sh out.tgz`. Without `TT_PEERCRED=1` the tarball leaves
`container/peercred/` out, and a Linux box installed from it gets the safe fallback above, not an error.

## Sending into another agent's pane

`send_to_pane` types into a pane. Into your own pane (attested callers only), a shell, an editor or
a new window it just sends. A pane counts as a shell only when every process under it is a shell, by
both its argv and the executable the kernel loaded (the `/proc/<pid>/exe` link on Linux, `ps -o
ucomm` on macOS). An agent started by a wrapper script, which tmux shows as `bash`, is not a shell,
and neither is a shell pane whose process tree cannot be read.

Into a pane where another agent runs, including an `opaque` pane (ssh, a container, a nested tmux)
whose contents the box cannot see, the scope's `crossAgent` decides, at once:

- `attested` (the built-in `agent` scope): a caller the box attested to its own pane sends at once.
  That is the local stdio agent, running as the tmux user, the same trust as `tmux send-keys`. A
  `declared` caller (a box without the `box-mcp-peercred` helper, or any peer the box could not tie to
  a pane) and an HTTP token are refused. Their sends into shells still work.
  Codex's managed daemon is not a child of the TUI, so the process walk alone leaves that server
  with no pane. When every client socket of that daemon belongs to one tmux pane, the server is
  attested to that pane. A client counts only when it is a Codex TUI (`codex` is its argv[0]) that
  connected, unbound, to a socket the daemon itself listens on, because the daemon's command line is its
  own to choose and a path on a socket end alone does not say who connected.
  Two panes, or a client that is not in a pane, stay unattached: `whoami`
  and `send_to_pane` say so, and a `$TMUX_PANE` hint still names nothing. One Codex pane in tmux
  is the usual case. Otherwise set `daemon_auto_start = false` in `~/.codex/config.toml` so the
  server starts inside the pane.
- `allow` sends for any caller of that scope, an HTTP token included.
- `deny` refuses.

Every send is authenticated, limited to workspaces in the scope, and written to the audit log before
it is typed (the attempt line) and after it (the result line). A refused send is logged too.

### Scope settings, and what the old `approve` means now

Scopes live in `~/.config/<product>/box-mcp.json` and apply to HTTP tokens; the built-in `agent`
scope cannot be redefined. The legacy value `approve` is no longer written; an older file keeps
parsing with this mapping:

| Field | Values now | An old `approve` is read as | What that does |
| --- | --- | --- | --- |
| `crossAgent` | `deny`, `attested`, `allow` | `attested` | sends for a caller the box attested to its own pane; refuses a `declared` caller and an HTTP token, exactly as `approve` did, since they could never ask |
| `ownerOnly` | `off`, `allow` | `allow` | lists and runs the owner-only, snippet and forward tools, for a caller attested to its own pane only |

Scopes in the file are only ever used by HTTP tokens, so a custom scope's `crossAgent: approve` still
refuses cross-agent sends. Write `allow` to let a token type into other agents' panes. The built-in
`agent` scope is `crossAgent: attested`, `ownerOnly: allow`. `whoami` shows the stored value under
`scope` and what this caller gets (`allow`, `deny` or `off`) under `policy`.

## Agent state from the agents' own hooks

Claude Code, Codex and Grok each report what they are doing through their own lifecycle hooks
([design and plan](AGENT-HARNESSES.md)).
Every install and update registers one small hook,
`~/.local/bin/termtether-agent-hook <claude|codex|grok>`, in each installed CLI's hook config:

| CLI | File | How |
| --- | --- | --- |
| Claude Code | `~/.claude/settings.json` | merged beside your own hooks |
| Codex | `~/.codex/hooks.json` (`$CODEX_HOME`) | merged; run `/hooks` in Codex once to trust them |
| Grok | `~/.grok/hooks/termtether-agent.json` | a file of its own |

Only entries that run `termtether-agent-hook` are ever replaced or removed. A file is rewritten only
when it changes, after a copy to `<file>.termtether-bak-<time>`. `termtether-agent-hooks status` shows
what is installed and `termtether-agent-hooks remove` takes it all out (a later `update` puts it back).

The hook prints nothing, never blocks or answers a prompt, and always exits 0. It records, for the
pane it runs in (`$TMUX_PANE`):

- tmux pane options `@tt_agent_state`, `@tt_agent_kind`, `@tt_agent_ts` (epoch ms), `@tt_agent` (the
  CLI), `@tt_agent_session`, `@tt_agent_task`, `@tt_agent_turn`. The app's window colours and
  `list_panes` read them. On Linux also `@tt_agent_proc`, the session id again with the
  process that has it open (boot id, pid and start time), for the restore.
- one JSON line per event in `~/.local/state/termtether-agent-hooks/events.jsonl` (0600, in a 0700
  directory, rotated at 1 MiB): `ts`, `pane`, `workspace` and `window` (the tmux session and
  `session:index`), `tmux_session` and `window_id` (tmux's `$N` and `@N`), `harness`, `kind`, `state`,
  `event`, `session` (the CLI's session id), `turn`, `task`, `last_message_bytes`, `server_pid` (the
  tmux server's pid: pane ids restart with a new server). Lines are in the order they were written,
  which is not always `ts` order. Rotation and append share a lock (`flock`, or a `mkdir` lock on
  macOS); a hook waits at most a second for it and then appends without rotating.
- when a turn ends, the agent's last message in `last/<pane number>.txt` there (0600, at most 64 KiB),
  for the daemon and the proxy only. It is not in the event line and is never logged. The fleet uses it
  as a task's result. Read-aloud, the window recap and `get_recap` use it for the window's active pane
  while that pane's newest event is the turn end, so they work for Codex and Grok too. Otherwise they
  fall back to Claude's transcript.

No prompt, tool input or reply text is written to the log or to tmux. From a submitted prompt only the
id in a `[tt-task T-xxxxxx from %N]` marker is kept (for agent delegation, built later).

**States** (stable names): `idle` (at its prompt), `working`, `needs-approval` (a permission prompt),
`waiting-input` (the agent asked a question), `limited` (the turn failed on the plan's usage limit, which
resets at `resets_at`, epoch s; it stays until the agent runs again), `ended`. **Event kinds**: `session-start`,
`prompt-submitted`, `working` (a tool ran; at most one every 10 s), `needs-approval`, `waiting-input`,
`finished`, `failed`, `session-end`.

| Tool | What it does |
| --- | --- |
| `list_panes` | each row has `agent_state`: `{state, kind, ts, harness, session, task, age_s, stale}` or null |
| `agent_events` | events in the order written; `pane`, `workspace` and `since` (epoch ms) filter, `limit` up to 500. To follow the log pass the reply's `next_cursor` back as `cursor`: it never skips or repeats an event, across rotation too, and `gap` is true when events were rotated away unread |
| `wait_for_pane` | waits until a pane reaches one of `states` (default `idle`, `needs-approval`, `waiting-input`, `limited`, `ended`), up to `timeout_s` (1 to 120, default 60), and returns the latest event either way, with `age_s` and `stale`. Pass `since` taken before you typed into the pane, or the previous turn's `idle` counts. A cancelled call returns at once. One connection may have 64 waiting at once; another one past that is refused at once, and none of them holds up the connection's other calls |

The window list shows the hook state when there is one: `needs-approval` and `waiting-input` are
needs-you, `working` is working, `idle` is idle unless a permission or waiting push is still pending.
A Claude Code, Codex or Grok pane with no hook state, an ended one, or a `working` report 10 minutes
old with nothing since, is `unknown`: its hooks are not reporting, and tmux's activity cannot tell an
idle agent repainting its screen from a working one (`termtether update` re-installs the hooks). Only
an agent without TermTether hooks (aider, hermes) falls back to the activity guess. `stale` in the box MCP marks a working or waiting
pane with no event for 10 minutes; nothing acts on it.

These values are written by processes running as you, like the rest of tmux. They are a signal, not
an identity: panes of one user are not isolated from each other, by design.

## Notifications: agents notify on purpose

TermTether does not push the person's devices just because an agent's turn ended.
The agent calls `notify_user` when it has something worth a push: long work finished or failed, a
decision is needed, or the person asked to hear about something. The server instructions and the
tool's description say this, so no CLAUDE.md or AGENTS.md is edited. The text is the agent's own words,
plain, at most 200 characters; the box writes the title (`Agent: <agent> in <window>`), and a tap opens
the agent's window.

| Push | Claude Code | Codex | Grok | Hermes | Now |
| --- | --- | --- | --- | --- | --- |
| Permission request | hook (`claude-notify.sh`) | hook (`agent-hook.sh`) | hook | none | stays |
| Asked a question or form | hook (`AskUserQuestion`, elicitation) | none documented | none documented | none | stays, but held while you are at that agent's window or chat; a form is not sent if `notify_user` said it in the last 120 s |
| Usage limit, and its reset | hook + proxy (`agent-limit.mjs`) | hook + proxy | none | none | stays |
| Turn ended (`Stop`; Claude's idle "still waiting") | hook | hook | hook | none | a setting, off: "Also notify when a turn ends" |
| `notify_user` | MCP | MCP | MCP | MCP, if configured | the way to notify |

- **Kept for an agent with no working TermTether MCP.** "Working" is observed, not read from config:
  the daemon marks the pane when the agent lists or calls its tools (`mcp/<pane>.<product>.seen` in
  `~/.local/state/termtether-agent-hooks/`), and removes the mark when that pane's last connection
  closes. A starting daemon removes all of its own marks, so an agent that a box update cut off gets its
  turn-end pushes back until it connects again. A pane with no mark keeps its turn-end push, so it never
  goes silent. A Codex that reaches the box through its background server (app-server) is never marked, since that
  server can keep its connection after Codex quits: it keeps its turn-end pushes.
- **Choices kept.** `TT_AGENT_PUSHES=off` and the mute still silence what they did. An explicit
  `TT_AGENT_PUSHES=on` in the agent's environment or a site.env keeps Codex and Grok turn ends, unless Settings or `TT_TURN_END_PUSHES` says off.
  `TT_TURN_END_PUSHES` (env or site.env) and Settings → "Also notify when a turn ends"
  (`notify.turnEndPushes`) turn every turn end back on.
- **In the app nothing changes.** The window event still goes for every turn end, so dots, unread and
  the in-app list update as before. Only the push is different.
- **Not while you look, but not lost.** A low or normal `notify_user` push is held while a tmux client (a
  TermTether tab or a terminal) shows that window with input in the last 3 minutes, or the agent chat is
  open on that agent's conversation and used in the last 3 minutes, or while you use TermTether at all.
  The chat counts only on the owner's own visible page: it says so on the reads it makes anyway, and says
  when it is hidden or closed. A page that went without a word stops counting after 75 seconds. The box
  keeps the newest one per pane and sends it once nobody has used that window for 3 minutes, counted from
  the push at the earliest, also if you are busy in another window by then. The window is the one the agent's
  pane is in now, so closing, moving or renaming windows changes nothing, and a closed pane's push goes at
  once. The push names and opens the window as it is called when it goes out. No push is held for more than 30 minutes, except by quiet hours. It drops it only if
  you reply to that agent first. A prompt sent from the chat drops it at once. A prompt you submit in the pane
  drops it once you also use that pane in the minute after it: the box cannot tell your prompt from a scheduled
  one that comes right after a scroll. So if you answer and leave at once, you get that one push late. Known limit: if you
  scroll or switch windows right before an automatic prompt and again within a minute after it, that counts as a reply. Keys,
  scrolling, switching windows or a phone that reconnects only put it off. The tool answers
  that it is held and will be sent, so the agent does not repeat it. Held pushes are in the proxy's
  memory: a proxy restart loses them. Known limit: the box does not tell your own use of a window from a
  guest's. A guest with full access who types in that window holds your push the same way, for 30 minutes
  at most.
- **Questions wait for you too.** Claude's question picker and an MCP server's form are pushed as "Claude has a
  question", never with what was asked. While that agent's own window or chat is in view and used in the last
  3 minutes, the push is held, and it is sent 3 minutes after the last use. It is dropped only when that
  question is answered or its turn ends, which the hooks report; typing in the pane is not an answer. If you are
  anywhere else it goes at once, a picker's as urgent. A held question survives a proxy restart
  (`held-questions.json` in the config dir) and then waits 3 minutes more at most. It stays in that file
  until it has been sent, so a restart in the middle of sending sends it again rather than not at all. The
  hooks' small notes of each question (`question/` in their state dir, never the question) of a pane that
  has closed are cleared once they are 33 minutes old, when the proxy starts or while it holds a push. A picker the hook cannot identify for certain is a permission request,
  and those are never held. A configured ntfy topic gets the question at once.
- **Urgent goes at once.** Only the mute stops a high urgency push from `notify_user`. In quiet hours a routine push is not
  sent, and one already held waits until they end; the tool says which.
- **One moment, one push.** After `notify_user`, the hook's own turn-end or question push for that pane
  in the next 120 s is not sent (`mcp/<pane>.notified`). A permission request still is.
- **Rate.** 1 per 30 seconds and 6 per 10 minutes per pane, and 12 per 10 minutes for all agents on the
  box together, each refused in a plain sentence. A subagent runs in its parent's process, and an
  in-process teammate in its lead's, so they share that pane's bucket; a teammate in its own pane has its
  own, and the box-wide bucket bounds a team. The proxy's 60 per 10 minutes stays the backstop.

## Fleet: delegating to other agent panes

An orchestrator is any agent pane that calls these tools;
a worker is any agent pane whose CLI runs the [hooks](#agent-state-from-the-agents-own-hooks).
Orchestrators can nest (one for the box, one per workspace, then the agents), so nothing is refused
because another orchestrator exists: a likely conflict is a warning that names who. The tools are
listed for a caller the box attested to its own pane, because the task marker names that pane.

| Tool | What it does |
| --- | --- |
| `dispatch` | `target` (pane or window), `text` (up to 4096), `task_id?` (`T-` plus 6 to 12 hex digits), `notify_me?`, `notify_via?` (`background` default for a Claude Code orchestrator, else `pane`; [notices](#notify_me-and-cancel)). Only when the pane's last hook signal is `idle` or `waiting-input` and it has no open task; otherwise state `refused` (`pane-busy`, `pane-<state>`, `no-agent-signal`, or `pane-shell` when the process walk shows the pane is a shell now, whatever stale hook state it carries) and nothing is typed. A `limited` pane is refused also after its reset, until its agent runs again; its queue waits too, and `fleet_status` lists that under `needs_person` once the limit has reset. A refusal is not final: dispatch the same `task_id` again later. A pane and a `task_id` are reserved from the check until the send returns, so two calls at once cannot both type. Types `[tt-task <id> from <your pane>] <text>` and Enter (the proxy's send: `send-keys -l` in bracketed paste). Every fleet send names the pane's pid and tmux server, which the proxy checks right before the first key and again before Enter: on a mismatch no key goes out (`refused`, `pane-mismatch`), or, before Enter, the task is `unconfirmed`. A check tmux does not answer in time is not a mismatch: no key goes out and nothing is decided (`refused`, `pane-unverified`; the same `task_id` can be used again, and a queue head stays queued in its place); before Enter it is checked once more, then the task is `unconfirmed`. A proxy older than the box MCP cannot check, so nothing is sent through it: dispatch is `refused` (`proxy-old`), a queue head is held back with that reason and what to do (`<cli> update`), notices wait and cancel sends no key. Returns at once with state `sent`, plus `warnings` and `conflicts` when another orchestrator dispatched to the same pane or workspace in the last 30 minutes. The same `task_id` again types nothing and returns state `existing`, with the recorded task's own state in `task_state` |
| `enqueue` | `target`, `text`, `task_id?`, `notify_me?`, `notify_via?`, `resume?`. Puts the task on that pane's [queue](#queues); `sent` when it went out at once, else `queued` with its position. The same `task_id` again types nothing and returns state `existing`, with the recorded task's own state in `task_state` |
| `queue_status` | `target?` or `workspace?`. Each queue in scope: depth, the oldest item's age, the head, the items, the worker's hook state, `paused` (by which task, and why), and `held_back` (a head not typed because its pane cannot be told from another with the same id). `not_delivered`: queued tasks of the last day that were never typed because their pane went away or another pane has its id now (a tmux restart), failed `pane-gone` |
| `cancel` | `task_id`. A queued task is taken out of its queue. A running one gets its harness's interrupt key once; see [cancel](#notify_me-and-cancel) |
| `wait` | `task_ids` (1 to 32), `mode` `any` or `all`, `timeout_s` 1 to 120. Returns when the condition holds or the timeout passes, at once when the call is cancelled, and always with every id's state |
| `fleet_status` | `workspace?`. The agent panes in scope: harness, state, `age_s`, `stale`, the current task and who dispatched it, its queue, and `stale_work` (background work the agent started, at least a minute after it launched, over 6 hours ago and still alive, which may be kept on purpose: `count`, `oldest_s`, and up to 5 `{ pid, prog, age_s }`, the program name only; reported, never stopped); the open tasks; `needs_person`; `pending_notices` (also the caller's own held notices when `workspace` leaves that pane out); and `conflicts` (warnings only) |
| `spawn_agent` | `workspace`, `harness` (`claude`, `codex` or `grok`), `cwd?`, `name?`, `timeout_s?` (5 to 120, default 30). Starts a new agent; see [spawn and attach](#spawn_agent-and-attach_agent) |
| `attach_agent` | `pane`, `label?`. Adopts an agent pane that is already running and checks its hooks; see [spawn and attach](#spawn_agent-and-attach_agent) |
| `get_result` | `task_id`, `max_chars?`. The worker's last reply from its Stop hook (at most 64 KiB), fenced as untrusted data, `source: stop-hook`. A turn that ended with no Stop message gets its [final screen](#a-result-from-the-screen) instead, `source: screen` |

**Task states:** `queued` (on a pane's queue), `sent` (typed, waiting for the acknowledgement),
`running`, `needs_approval`, `waiting_input`, `stuck` (running with no hook event for 10 minutes;
reported, never acted on), `cancelling`, `hung` (cancelled, and no turn end within 75 s for Claude Code or 30 s for Codex and Grok), `done`,
`failed` (`turn-failed`, `usage-limit`, `worker-exited`, `worker-restarted`, `pane-gone`, `queue-text-lost`),
`undelivered`, `unconfirmed`, `cancelled` (`interrupted`, `dequeued`), and `unknown` for an id the
ledger does not have or that is outside your scope.

A task is delivered when the worker's prompt hook reports its id within 15 s. If not, it is typed once
more, only when nothing happened after the first send: the pane's hook state did not move, no prompt
of any kind was submitted, and the screen is what it was just before the send. Anything else is
`unconfirmed` (it may have landed, as wrapped text or as a `[Pasted text #N]` placeholder) and is not
typed again; check the pane. Its pane stays busy for the next dispatch, so new text is never appended
to it, until a later prompt or a finished turn shows the input was used. It ends as `undelivered`
(`session-changed`, `pane-gone`, `input-empty`) when the session ends or changes, when the pane is gone,
or when a dispatch finds the pane idle with its screen back to how it was before that send. Held for 2
minutes with no event, it is listed in `needs_person` with reason `unconfirmed-input`. After a second try that the proxy typed and no acknowledgement followed, it is `undelivered`. A send
the proxy did not confirm (no answer in time, or the proxy failed), the first or the second, is
`unconfirmed` too (`send-failed`), and that id is then used. A late acknowledgement moves either to `running`.
Every fleet send carries a deadline: the proxy sends no key once the box MCP has stopped waiting for
it, so a send it gave up on is never typed later, after its task was decided. A send that reaches its
deadline before the paste types nothing and is refused (`pane-unverified`); one that reaches it after the
paste sends no Enter, and the task is `unconfirmed`: its text is in the input (on the second try, with
reason `too-late`).

To answer a task's question, type into its pane (by hand, or `send_to_pane`): a prompt with no marker
keeps the task open, and the end of that turn finishes it as `done` with reason `answered-untagged`.
A tagged prompt for another task ends it as `done` with reason `followed-by-<id>`. A task whose pane
was killed (no SessionEnd) ends as `failed` with reason `pane-gone`. A pane list the box could not read
(tmux did not answer in time) is unknown, never "no panes": no task, queued text or member is touched
on it, and neither by a list with no panes at all; a tmux server that is really gone shows in the first list
from the next one. A SessionStart with the task's
own session id (Claude Code's auto-compaction, `source: compact`) continues the task; the hook keeps the
pane's state and task across it, and records the source on session-start events. A resume of the same
session ends the task as `done` with reason `resumed`: the worker is back at its prompt. Another session in the pane ends the task as `worker-restarted`.
`fleet_status` lists `needs_person`: tasks waiting on a permission prompt or a question, stuck or
hung, paused queues, notices no prompt has shown submitted for 2 minutes, notices that could not be
typed for 2 minutes because of the input line or the proxy (not because the orchestrator is still in its
own turn), and spawned agents that are not ready (`spawn-not-ready`, with the reason).

### A result from the screen

When a task's turn ran and ended (`done`, `failed` with `turn-failed` or `usage-limit`, or `cancelled` after an
interrupt) with no Stop message to copy (a Stop without `last_assistant_message`, a failed or
interrupted turn), the daemon captures that pane once at the turn's end and keeps the final turn as the
result: from the line that shows the task's marker when it is on screen, else the last 60 lines, at most
16 KiB, in `fleet/results/<task>.txt` (0600). Without its own marker in view, any other task's marker in
those lines means nothing is kept (a reply after it could be that task's), and another task's marker
after its own means the screen is a later turn. It is taken only while nothing newer started in that
pane (no prompt, session start or end, task or notice since the end; the pane's events are read again
after the capture) and within 2 minutes of it, and it only reads the pane. `get_result` returns it fenced as untrusted, with `source: screen` and `screen_from`
(`marker` or `tail`): it is the pane as shown, not the agent's own reply.

### spawn_agent and attach_agent

`spawn_agent` opens a window in the workspace (the proxy's new window, which never moves your view)
whose command is your login shell running the harness's binary
(`mobilebar/agent-window.mjs`):
`tmux new-window -d -c <dir> -- <shell> -l -i -c '"$0"; exec "$1" -l -i' <binary> <shell>`. The script
is fixed text; the binary and the shell reach it as positional parameters, so nothing from the caller or
the filesystem is ever quoted into a command line. Nothing is typed into a shell and no screen is
parsed. No flag, option or other text from the caller is ever added, so no permission-skipping, sandbox
or approval-policy override can be passed. The shell reads your startup files first, so the agent has
the environment your windows give it (PATH additions, exported keys), and when the agent exits the
window is a shell again. The binary is looked up before any window is made, on the PATH that login shell
sets up: the proxy runs your shell (tmux's `default-shell`) as a login, interactive shell, which starts
node to print its environment; that environment is kept for a minute, and read again when a lookup
misses on a kept one. A binary that is not on that PATH is refused with no window (state `refused`,
reason `cli-missing`), as is a `default-shell` that is neither a POSIX-family shell nor fish (`unsupported-shell`: nu, xonsh and
the like). fish gets the same script in its own words, `command $argv[1]; exec $argv[2] -l -i`. Reading
the environment never holds a spawn up: the shell's stdin is `/dev/null`, its process group is killed
(SIGKILL) after 5 seconds or once the environment is in, and its output is capped at 1 MiB. The new pane is known by the id the proxy's new-window route
returns to the box MCP, never by `session:index`, which `renumber-windows` can hand to another window.
`cwd` must resolve (through symlinks) to an existing directory under your home with no hidden
component; any name is fine, since it is an argument (`-c`), never typed. `name` (letters, digits,
`. _ -`) names the window (`-n`). The call then waits, up to `timeout_s`, for the agent's own hook to
report idle in that pane (its SessionStart) and returns the pane, ready for `dispatch`. `timeout_s`
bounds the whole call, every proxy step included, and a cancelled call returns at once. A harness whose
TermTether hooks are not in its config file is refused before anything starts, with the command that
installs them.

If the agent does not get there, the reply is state `not-ready` with a reason, a hint, and the last 40
non-blank lines of the pane including recent scrollback (fenced as untrusted, so a menu that has
scrolled above a one-line footer is included; shown to the person, never parsed), and `fleet_status`
lists the pane in `needs_person` as `spawn-not-ready` until it reports its first idle (a person answered
the prompt) or its window closes. A spawn that is still starting is not listed. Reasons come from the
agent's hooks and tmux only: `agent-needs-approval`, `agent-waiting-input`, `agent-exited`, `pane-gone`
(the window was closed, confirmed by a read of that pane; not listed), `cancelled` and `timeout` (also an agent that exited before its
first hook: the window is a shell again). A folder-trust or login
prompt comes before an agent's first hook, so it is a `timeout`, whose hint says to look for one (or for
hooks Codex has not been told to trust: `/hooks` in Codex). TermTether never answers a login or trust
prompt and never handles an agent's credentials.

`attach_agent` adopts a pane already running Claude Code, Codex or Grok (named by the process walk when
it finds one of the three, else by its own hook state: Grok runs Claude's hooks too, so a hook word or
`@tt_agent` can name the wrong harness) and records it with an optional `label`, which `fleet_status` shows. It checks
that the harness's hooks are in its config file (`~/.claude/settings.json`, `$CODEX_HOME/hooks.json` or
`~/.codex/hooks.json`, `~/.grok/hooks/termtether-agent.json`, for every event the installer adds) and that
the pane reports hook state. A pane the process walk shows is a shell is refused whatever hook state
it still carries (an agent killed with no SessionEnd leaves a stale one). When either is missing it says what to do: install the hooks
(`termtether-agent-hooks install "$(command -v termtether-agent-hook)"`, or `termtether update`), trust
them in Codex (`/hooks`), and restart the agent so it loads them (`claude --continue`,
`codex resume --last`, `grok -c`). A shell or another program is not adopted. `dispatch` and `enqueue`
work on any agent pane with hook state; attaching is the check and the label. Spawned and adopted panes
are kept in `fleet/queues.json` and dropped when their pane is gone. A pane there (and a task, a held
notice or a paused queue) is its id, its `pane_pid` and the tmux server it is on: pane ids restart with a
new tmux server, and after a reboot a pid can come back too. Each record stores the
server it was made on, `<#{start_time}>:<#{pid}>` exactly as tmux reports them (the pane list's
`server_start` and `server_pid`, one `display-message`), and the orchestrator's side too (`from_pid`,
`from_server`). The same server and pid is the same pane, whatever the clock did (a step back after the
server started changes nothing); another server or another pid is gone. When the server cannot be read,
such a record is held, never failed. Only a record from an older version, with no stored server, is told
by time: made before the server started it is gone with no pid, and held (not typed, not dropped) when
its pid matches. So neither a task, a retry, a `notify_via: pane` notice nor `cancel`'s key is typed into
a different agent that has the same id after a tmux restart; when in doubt nothing is typed, and a held
queue item shows in `queue_status` (`held_back`) and can be cancelled.

### Queues

Each pane has a first-in, first-out queue in the ledger. `enqueue` adds to it; the daemon types the head
whenever that worker's turn has ended (its hook state is `idle`), through the same delivery path, marker,
acknowledgement and checks as `dispatch`. The worker keeps its context between tasks: nothing but the
task is typed (no `/clear`). The head is tried when the queue gets a new head, on each new hook event of
that pane, and at least every 30 s; a refused try (busy, working, waiting on a prompt) stays queued and
is tried again, with no audit line per refusal. A task from a queue that ends `undelivered` or
`unconfirmed` pauses that queue: nothing more is typed into the pane until someone checks it and calls
`enqueue` with `resume: true` (text optional). A late acknowledgement that runs to `done` lifts the
pause, and so does a person's own prompt (no task marker) in that pane: they have taken over, and the
queue goes on at the idle after that turn. A queued task's text waits in `fleet/queue/<task>.txt` (0600) and is removed once it is sent or
cancelled; the queue, its pause and its texts survive a daemon restart, and the restarted daemon goes on
without any call. Queued tasks on a pane that is gone end as `failed` (`pane-gone`). At most 100 per pane.

### notify_me and cancel

With `notify_me: true` on `dispatch` or `enqueue`, the orchestrator is told when the task ends or needs
a person, so it can end its turn instead of holding a `wait`. How is `notify_via`:

- `background` (the default when the caller's pane runs Claude Code, by the process walk or its hook):
  nothing is typed. The reply carries `wait_command`
  (`termtether fleet wait <task_id>`) and `watch_command` (`termtether fleet watch --pane <your pane> --since <UTC time>`;
  `termtether-dev` on a dev box; the time is the box's own, taken just before the task is typed). `fleet wait` blocks until any of its task ids (or, with `--all`, every
  one) is in a state `wait` returns on, prints the states (`--json` for one JSON object) and exits 0; exit
  1 when `--timeout` seconds (default 3600, 0 = none) pass first, 3 for a task id the ledger does not have. Run it with Claude Code's Bash
  `run_in_background` and its exit arrives as a background task notification, not as a user turn in the
  person's conversation. `fleet watch` runs until stopped and prints one line per state change of the
  notify_me tasks that pane dispatched (`--all`: every task it dispatched), each state once, made for a
  Monitor. When it starts it prints each of those tasks that needs a person now (`needs_approval`,
  `waiting_input`), however old, if it was typed since the caller's tmux server started (pane ids start
  again with a new server, so an older server's task is never shown; with no answer from tmux, `--since`
  alone counts); other states count from `--since` (whole seconds back, or a UTC time), by default from
  the watch's start, so a state the task reached before the watch began is not lost and a restarted watch
  does not repeat old ends. A task typed at or after `--since` counts with every state, even if the clock
  steps back. Start the watch from your first notify_me reply and keep it: a later reply's `--since`
  counts only from its own task. Both only read `fleet/tasks.jsonl`; they never type and never print task text.
- `pane` (the default for Codex, Grok or an unknown caller, which no background command can wake):
  the daemon types one line into the caller's own pane (`done`, `failed`, `undelivered`, `unconfirmed`, `cancelled`,
`needs_approval`, `waiting_input`, `stuck`, `hung`), for example
`[tt-fleet] T-7f3a9c01 done (pane %12). get_result to read.` Several tasks waiting at once share one
line. Each state is told once. The orchestrator's pane is where a person is most likely typing, and no
hook fires on keystrokes, so the line goes only when that pane's last hook signal is `idle` (never
`waiting-input`: that is a question for the person), it has no open or unconfirmed task, no earlier
notice is still unconfirmed, and its input line is shown empty in a capture of the pane: Claude Code's
box between its two rules holds only `❯`, Codex's `›` line holds nothing but its placeholder, or Grok's
last composer box holds one `│ ❯ │` line and nothing else (Grok Build 1.0.92; a welcome box above it
has no glyph and does not count). When emptiness cannot be shown
(a draft, type-ahead, an unknown screen), nothing is typed and the notice waits: `fleet_status` lists it
in `pending_notices` (including the caller's own when a workspace filter leaves that pane out), the
caller's own `wait` and `queue_status` replies carry it, and after 2 minutes it
is in `needs_person`. It is tried again on the pane's next hook event, or within 30 s. A notice stays
held until a prompt is submitted or a turn ends in that pane, the session changes, or the pane is idle
with its screen back to how it was before the line. A typed line whose send did not complete (a proxy
timeout may still have typed it) counts as told; it is typed again only if the pane comes back to the
screen it had before that send, so a notice is never typed twice.

**When a task is done.** A worker's turn end (its Stop) is not the task's end while the worker still
has background work it started in that turn: a process under the agent (not the pane's own shell) that
started after the acknowledgement and up to 2 s before the Stop, and is still alive (a background shell,
a Monitor; `box-mcp-fleet-bg.mjs`, from `/proc` on Linux and `ps` on macOS). The task stays `running`
with `settling: { since, background: [{ pid, prog, age_s }] }` (each process by its program name only,
never its arguments, which can hold secrets; the "already has task" refusal names them too), keeps its pane busy, is not `stuck` while that work is alive, and
is `done` once the worker is idle with none left, after a 15 s grace for the turn the agent takes when
the work reports back (that turn's events reopen it; its Stop is checked again). The result is the
latest Stop message. With no process snapshot the turn's end is final, as before. An MCP server the agent
starts itself never counts, even on first use mid-turn: a direct, non-shell child of the agent whose
program is one (`codex mcp-server`, `claude mcp serve`, `mcp-server-fetch`, `npx -y
@modelcontextprotocol/...`, `uvx mcp-...`, `uv run -q --project <dir> <name>-mcp`, a script under an
`*-mcp` or `mcp-*` directory); a host's flags that take a value (uv's `--project`, `--from`, `--with`,
npx's `-p`/`--package`, python's `-X`, ...) are skipped with that value. Linux start times count from
the boot time in `/proc/stat` (`btime`, as procps does), not `now - /proc/uptime`: in an LXC container
lxcfs gives the container's uptime, which put start times 95 s late. A Bash or
Monitor command always runs through a shell, so one that merely mentions mcp still counts. Work that
never ends (a dev server, `tail -f`, a Monitor never stopped) is waited on at most 30 minutes after the
turn's end; then the task is `done` with reason `background-still-running`.
`cancel` on a settling task cancels it without pressing a key. A prompt with no task marker never ends a
task by itself: an answer to the task's question ends it with the worker's next end as
`answered-untagged`, and a message typed into a worker that is busy on it (an interjection) is part of
the task's turn.

`cancel` on a running task (or one waiting on a question or a permission prompt) sends the harness's
interrupt key once: `Escape` for Claude Code and Codex, `Ctrl+C` for Grok (Grok's `Esc` never cancels a
turn). The task is `cancelling`, and `cancelled` when the turn ends (Stop, Codex's Interrupt, Grok's
StopCancelled, or Claude Code's idle notification, which comes about 60 s after an Escape since Claude
Code sends no Stop for an interrupt). With no end within 75 s for Claude Code, or 30 s for Codex and
Grok, it reads `hung` and is
listed in `needs_person`; a later end still makes it `cancelled`. Nothing more is sent and the process is
never killed. Two cancels at once press the key once: the task is marked `cancelling` before any wait,
and the second call answers with that state. A cancel that could press no key (the proxy did not answer, the pane
is gone) leaves the task as it was, so it can be called again. A task not yet acknowledged is refused
(`not-acknowledged`): its text may still be in the input. A Claude Code cancel from a permission prompt
or a question may report no end at all; it then stays `hung` until a person acts in the pane. A
notice still held in that pane is told again once the pane is free. The proxy's send takes `{ win, key }` for this, with `Escape` or `C-c` only.

The ledger is `~/.local/state/<product>/fleet/tasks.jsonl` (0600 in a 0700 directory) and keeps the
text's length and HMAC tag, never the text. Results are `fleet/results/<task>.txt` (0600). Finished
tasks are pruned after 7 days or past 500 tasks; an open or queued task is never pruned. Cross-box
dispatch comes in a later change.

## Owner-only tools

Agents attested to their own pane also get seven tools that act on things that are yours, not the
terminal's: `share_list`, `share_remove`, `sign_out_all`, `update_now`,
`set_autoupdate`, `get_settings` and `set_setting`.

They run at once. Each is the one request the box builds from
the tool's arguments, to a route the proxy opens to the box MCP token and to nothing else. The audit
log gets the attempt line before the request and the result line after it, the two reads included.
After a change (`share_remove`, `sign_out_all`, `update_now`, `set_autoupdate`, `set_setting`) the
box sends you a push, for example `Agent: claude in main:2` / `Box MCP turned automatic updates off.`
The push never holds up the tool, and a guest's address is never on the lock screen.

What the box MCP may do here is pinned in the proxy, whatever the daemon sends:

- There is no `share_add`. Adding a share recipient stays an action in the app, not a box MCP tool.
  The share route refuses any operation but removing one from the box MCP token.
- `set_setting` changes only `continuum.boot` or `files.deleteWarn`, to true or false. The settings
  route refuses any other key from the box MCP token, and any reset.
- No other owner-only route opens to the box MCP token, apart from the tmux options route that
  `tmux_info` and `tmux_set_option` use ([tmux options](#tmux-options)).

Only callers in a scope with `ownerOnly: allow` (the built-in `agent` scope has it) that the box
attested to their pane see these tools. A `declared` caller or an HTTP token does not, whatever its
scope says. The write tools also need `write: true`.

## Snippets and forwards

Seven tools manage the toolbar's saved snippets and the box's HTTP forwards: `list_snippets`,
`add_snippet`, `update_snippet`, `remove_snippet`, `add_forward`, `set_forward` and
`remove_forward`. `list_forwards` stays the read for forwards. Who sees them is the owner-only
rule above: a caller the box attested to its own pane, under a scope with `ownerOnly: allow`. A
`declared` caller or an HTTP token does not, whatever its scope says. The write tools also need
`write: true`.

Each runs at once, `add_forward` included, and
every change pushes you a note afterwards ("Agent: claude in main:2", "Box MCP stopped HTTP forward
:3000"). `list_snippets` is a counted read in the audit log; every write has its attempt and result
lines.

What the box MCP can do here is also fixed at the proxy, whatever the daemon sends:

- `add_forward` only registers a forward. It does not open it, for you or anyone else, and no tool
  shares it. Opening, sharing, rotating, switching to HTTPS and trusting a certificate stay in the
  app. The proxy refuses those operations from the box MCP token.
- Only a port on this box, as a number (`127.0.0.1:<port>`): no other host, no `https://`. The
  box's own ports (its proxy, terminal and box MCP ports) are refused, as they are in the app.
- `name` is up to 40 letters, digits, spaces and `. _ ( ) -`. `path` is an absolute path such as
  `/admin/`, at most 200 characters, with no spaces, backslash or `#`. `set_forward` changes only
  those two; the port, origin and sign-ins stay.
- A snippet's label is 1 to 40 characters and its text 1 to 2000, at most 200 snippets. Control,
  bidi and zero-width characters are refused (a tab and newlines are fine in the text). Nothing is
  clipped: a longer value is refused.
- `update_snippet` and `remove_snippet` take the index and the label `list_snippets` showed there
  (`expect`). If the snippet at that index has changed since, nothing is changed and the agent is
  told to list again. Reordering stays in the toolbar.
- Snippet text reaches the agent marked untrusted: anyone this box is shared with can save one.


## tmux options

Two tools let an agent find and change any user-facing tmux option when you ask for something tmux
can do: `tmux_info` and `tmux_set_option`. They take the owner-only rule above (a caller attested to
its own pane, a scope with `ownerOnly: allow`); `tmux_set_option` also needs `write: true`. Both run
at once. `tmux_info` is a counted read; every `tmux_set_option` call has its attempt
and result lines in the audit log and sends you a push afterwards ("Box MCP set tmux option mouse to
off (saved in ~/.tmux.conf)").

Both are built on one catalogue, `container/mobilebar/tmux-options.mjs`: 142 tmux options, each with
its scope (server, session, window or pane), type, allowed values, default, the first tmux version
that has it, a one-line description, what a user would ask for, and whether TermTether owns it.
Settings → tmux is built from the same catalogue (see below).

- `tmux_info` returns the tmux version (the running server's, and the binary's when they differ),
  the features that version supports (scrollbars need 3.6, popups 3.2, OSC 8 hyperlinks 3.4, and so
  on), the options that differ from tmux's defaults, the option lines TermTether manages and your
  own option lines in `~/.tmux.conf`, and the recipes. With `query` ("scrollbar", "vi keys"),
  `group`, `names` or `all` it also lists the matching options with their current values; with
  `target` it adds one session's, window's or pane's own values.
- `tmux_set_option` sets or unsets one option. By default the change is persistent: the line goes in
  its own block at the end of `~/.tmux.conf`, `# --- termtether tmux options (managed: Settings and
  box MCP) ---`, and the running tmux changes at once. An option newer than tmux 3.0 is wrapped in
  tmux's own `%if "#{>=:#{version},X.Y}"`, so the same file still loads on an older tmux. With
  `persist: false` it changes the running tmux only, until it restarts, and may target one session,
  window (`session:index` or `@id`) or pane (`%N`). `append: true` adds one entry to an array such as
  `terminal-overrides`.

What it may change is fixed at the proxy, for every caller:

- Only catalogue options. Hooks, user `@` options and key bindings are not options: the agent gives
  you the lines to add in Settings → tmux → config edit instead.
- Not an option newer than the running tmux: on tmux 3.4, `pane-scrollbars` is refused with "needs
  tmux 3.6 or later".
- Not an option TermTether owns: `detach-on-destroy`, `exit-empty`, `destroy-unattached`,
  `exit-unattached`, `set-clipboard`, `bell-action`, `monitor-bell`, `set-titles`, `set-titles-string`
  and `default-command`. `terminal-features` takes appended entries only, since TermTether's clipboard
  and hyperlinks entries live in it.
- Only the options the catalogue marks `mcp`, for the box MCP only. A set or append of any other
  option is refused with code `runs`: the commands (`command-alias`, `copy-command`,
  `default-client-command`, `default-shell`, `editor`, `lock-command`), `history-file` (a file tmux
  writes), and `allow-passthrough`, `default-terminal`, `terminal-overrides` and `update-environment`
  (they change what the terminal is sent or what reaches a pane's environment). `tmux_info` marks those
  rows OWNER ONLY; a new catalogue row is the owner's alone until it is marked. Unset is still allowed.
- Nothing that runs a command. A set or append of any value with a `#(…)` job or an `E:`/`T:`
  expansion (in `status-*`, the `*-format` options, or a style) is refused with code `runs`.
  So is `append` on a format or style option that is not an array: tmux joins it onto the current text,
  so two harmless pieces (`#`, then `(cmd)`) could make a job. Set the whole value instead.
  Unsetting one is allowed. You can still set them yourself in Settings → tmux.
- Session autosave stays on. tmux-continuum saves your sessions from a `#(…continuum_save.sh)` at the
  front of `status-right`, so a `status-right` you set keeps that hook in front of it, live and in the
  file, and unsetting it puts the hook back in front of tmux's default. `status-interval 0` is refused
  while continuum is loaded, and `status off` (or a `status-format` without `status-right`) is
  allowed with a warning that autosave stops.
- A symlinked `~/.tmux.conf` (a dotfiles repo) stays a link: the change is written to the file it
  points at.
- The running tmux applies the change first and doubles as the validator for styles and formats.
  Anything it refuses is never written to the file.
- Your own lines are never touched. A line in the managed block that is not one of TermTether's is
  kept as written, and when one of your own lines sets the same option the reply says so: the later
  line wins when tmux loads the file. "Restore defaults" in Settings keeps the block.

tmux scrollbars track tmux's own scrollback. A full-screen program such as Claude Code, vim or less
keeps its own history on the alternate screen, so the bar stays empty there.

### Settings → tmux

The owner's Settings has the same options as a submenu: grouped as above, with a search box, the
recipes, and one row per catalogue option. A row is a toggle, a choice, a number or a text field by
type; an option newer than the running tmux is shown disabled with "Needs tmux ≥ X.Y", and one
TermTether owns is shown read-only with the reason. Each change goes through the same route as
`tmux_set_option` and is kept in the same managed block; "Reset to default" unsets it.

"Switch to config edit" swaps the rows for `~/.tmux.conf` as text. Saving checks what tmux makes of
the edit, not how it is spelled: the file as it is and the edited file are each loaded into a
throwaway tmux server (its own socket, no config of its own, with commands such as `run-shell`,
`if-shell` and hooks not run) and the results compared. An edit that sets, changes or unsets an option
TermTether owns is refused, however it is written; so is one that drops a stock `terminal-features`
entry, one that loses the continuum hook from `status-right` or makes `status-interval` 0, and one
that adds an error tmux reports. The options block is moved back to the end if the edit put lines
after it, and the write goes through a symlink. A file that changed since the editor loaded it (an
option set from the rows or by an agent) is not overwritten. Lines the catalogue does not know are
kept as written and listed under "Other lines (edited directly)" when you switch back. Config edit is the owner's only; the box MCP keeps to `tmux_set_option`.


## Collaboration channel tools

The box MCP also lists the eight channel tools from the control-plane channel notes, section 10:
`open_channel`, `join_channel`, `channel_send`, `channel_send_file`, `channel_read`,
`channel_save_file`, `list_channels` and `close_channel`. Registration does not change: the tools come
with the server you already registered. They work once collaboration is on
(`termtether collab on`, or Settings → Collaboration); before that, `open_channel` and
`join_channel` answer `collab-off`. The user guide is `COLLAB.md`.

- `join_channel`, and `open_channel` when it answers `joined`, return once the channel is **open**, not
  when the relay pairs the two boxes. Opening takes up to 30 s after pairing (the connect budget), on top
  of `join_channel`'s `wait_s` for the slot. A pairing that drops before the channel opens (for example a
  bump by owner box sync on the same slot) is retried inside that wait and is not reported as
  `connect-failed`.

- `open_channel` and `join_channel` take `person` instead of `peer` for a person you trust (a GitHub
  login or numeric id, see "Collaboration people tools" below). Any box of theirs may take part,
  including one this box has never met: which box is up to them. Reach is by person only: no box of
  theirs this box has met is stored or dialed to find them. `join_channel` by person waits for a
  channel from any of their boxes to this owner and names the box that opened it. `open_channel` by
  person waits for whichever of their boxes joins: the result says so (`any_box`, peer not yet known)
  and tells the agent to have their agent call `join_channel` with person set to this owner's login;
  `list_channels` names the box once it joins, and the channel stays with that box. Once one of their
  boxes has connected, their identity (chain) is pinned and a join looks for their boxes by it first,
  then by GitHub id; an open waits by GitHub id, where a join from a box of theirs that runs an older
  TermTether also looks. While boxes update, one case does not connect: a box of theirs that runs
  an older TermTether and has met exactly one box of this owner opens to that box by handle, and a
  join by person does not look there, so it is not found until that box updates. Both sides should
  update; until then, open from this side and have their agent join. A second
  box of the same owner on either side is refused (`slot-busy`). On a relay that
  predates person rendezvous, `person` is refused (`person-unsupported`). Pass one of `peer` and `person`, never
  both. `person` reads who you trust, so it takes the owner-only rule: other callers do not see it and
  are refused if they pass it.
- `peer` (open/join) is the other box's **handle** (`termtether status` prints it as `handle=`), not its
  owner's GitHub login. `whoami` has a `collab` block with this box's handle and relay (and, for an attested agent, its GitHub login),
  so the agent can tell its user what the peer should type. Each instance (`termtether`,
  `termtether-dev`) has its own daemon, relay and channels: every open, join and list result names the
  relay (`relay`) and this box's handle (`self`), and a `no-channel` says which handle and relay it
  looked for.

- An agent attested to a pane gets all eight. A `declared` caller (a pane the daemon could not
  verify, for example on a box without the `box-mcp-peercred` helper) gets only `list_channels` and
  `channel_read`. An HTTP token gets only
  the channel tools its scope in `box-mcp.json` names one by one; `"tools": "*"` does not include them.
- No tool accepts a peer or a key. The first time an agent opens or joins a channel with someone
  else's box, the channel waits, and the agent is told to ask you to run `termtether collab peers`
  yourself, in your own terminal on the box. That listing shows the GitHub account and key
  fingerprint, and the two ways to answer: trust the person (`collab trust-person`, all their boxes)
  or pin that one box (`termtether collab trust <handle> SHA256:<fp>`, with the fingerprint you were
  shown). Both refuse without a terminal and ask you to type the login or the handle. No tool's text names a command that
  would confirm a peer. That terminal check is not an authorization boundary: an agent that owns the
  pty passes it. A changed key or owner of a box you pinned one by one is held until you confirm it
  the same way. Your own boxes (same GitHub id) and the boxes of a person you trust are not asked.
- Everything the peer sends reaches the agent only as `<peer_message>` / `<peer_file>` elements marked
  untrusted, inside a fenced block. Received files stay in quarantine until `channel_save_file` copies
  one to a new, non-hidden path under your home directory. `channel_send_file` sends only a
  non-hidden file under your home directory, never TermTether's own config or state.
- Every channel tool call, reads included, is in the audit log before it runs.

## Collaboration people tools

Four tools over the people you trust for collaboration (`COLLAB.md` §3.1): `list_people`,
`lookup_person`, `untrust_person` and `refuse_request`. They take the owner-only rule above: a caller
the box attested to its own pane, under a scope with `ownerOnly: allow`. A `declared` caller or an
HTTP token never sees them. `untrust_person` and `refuse_request` also need `write: true`.

- `list_people`: the trusted people (GitHub login, numeric id, profile link and since when; never their
  boxes, since trust is the person), the accounts you refused, and the first-contact requests
  still inside their 7 days, with when each times out. No key fingerprint.
- `lookup_person`: one GitHub login, resolved with GitHub's public user API: numeric id, profile link,
  display name (escaped and quoted in both the text and the structured result, flagged
  `name_untrusted`, as text the account chose), and its status here (`trusted`,
  `blocked`, `own` or `not-trusted`), with the first-contact requests waiting from it (never the boxes
  this box has met). The reply tells
  the agent to show you the profile link and that trusting is your step in your own terminal on the
  box (`collab peers` there shows how).
- `untrust_person` (`person`: a login or id): removes that trust. The box ends live channels with
  their boxes at once (reason `untrusted`).
- `refuse_request` (`handle`): refuses the request waiting from that handle and blocks its GitHub id,
  as `collab refuse` does.

No tool trusts a person or lifts a block: those widen trust, and stay `collab trust-person` and
`collab unblock` in a terminal on the box. No tool's text names either command. Every call has its
attempt and result lines in the audit log; the two writes push you a note afterwards with no login in
it ("Box MCP removed a person you trusted for collaboration."). All four go through
`POST /__termtether/collab/people`, which, like the channel routes, refuses the browser and the
ctrl channel and works whether or not the channel engine is running.

## Chat tool (read only)

One tool, `chat_read`, over your person-to-person chat history on this box (`CHAT.md` §7).
Its description tells the agent plainly that your chats on this box are
readable by agents on this box: anything running as your user can read those files, so the box does
not pretend otherwise. Agents can never write chat. No tool sends, deletes or edits a chat message,
and `POST /__termtether/chat-read` is the only chat path on the MCP allowlist.

It takes the owner-only rule above: a caller the box attested to its own pane, under a scope with
`ownerOnly: allow`. A `declared` caller or an HTTP token never sees it. It needs no `write`.

- `conv` (optional): one conversation, by the `conv` attribute of a message.
- `since` (optional): the `cursor` a previous call returned (the messages after it), or a time in ms
  (messages whose clock is at or after it). With no `since`, it returns the newest messages.
- `limit`: 1 to 200, default 50. One answer also stops at 128 KiB of envelopes, and always holds at
  least one message. After a `since`, `more` means newer messages remain past `cursor`. On the newest
  page, `more` means older ones were left out, and only `since` as a time reaches them. An empty page
  after a cursor returns that cursor again, so a poller keeps its place.

Each message comes back as `<chat_message conv="…" id="…" author_github_id="…" from_owner="…" box="…"
hlc="…" sent_at="…" untrusted="true">`. A newer message names its author by identity chain instead,
`author_chain="…"`, and a person's older and newer messages carry two `conv` values; `from_owner` marks
your user's own either way. Each comes with the text escaped like `channel_read`'s peer text, and the
set is fenced with a random end marker. It is listed whether or not Chat is on: the tool list does not
change while a client is connected. With Chat off (Settings → Social → Chat) it reads nothing, not
even history kept from before, and says Chat is off. Every call has its attempt and result lines in the audit log, with no message text.
The route refuses the browser, the ctrl channel and the in-box tool token.

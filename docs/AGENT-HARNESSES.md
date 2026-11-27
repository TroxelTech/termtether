# Agent harnesses: Claude Code, Codex and Grok

How TermTether works with the agent CLIs that run in its panes, what is built, and what comes next.
The operator's side of the hooks and the fleet tools is in [BOX-MCP.md](BOX-MCP.md). This page is the
design and the plan.

Commands below use `termtether`; on the dev product it is `termtether-dev`.

## Rules for every change

TermTether integrates only through extension points the user configures on their own box: lifecycle
hooks, MCP registration, and (later, opt-in) the status line.

- Never read a harness credential (`~/.codex/auth.json`, Claude or Grok token caches) and never proxy
  inference. Anthropic does not allow third parties to route requests through a user's Claude.ai plan
  or to "collect, store, or intermediate Claude.ai credentials or session tokens" [C9]. OpenAI says
  to treat `auth.json` like a password [X12]. xAI bars access "through unauthorized automated or
  non-human means" [G10].
- Never ship, patch or wrap a harness binary. A pane runs the user's own, unmodified CLI.
- Hook payloads are untrusted. The hook never writes prompt text or tool input to a log or to tmux.
  A reply text is kept only in a private per-pane file, capped, and is fenced as untrusted wherever
  it is shown to an agent.
- A hook never blocks a turn: it prints nothing, always exits 0, and takes at most about a second.
- The harness's own permission rules stay the boundary. Nothing TermTether adds widens them.

## One hook for three CLIs

All three CLIs ship lifecycle hooks with near-identical names and a JSON payload on stdin [C3][X4][G3].
`termtether-agent-hook <claude|codex|grok>` (`notify/agent-hook.sh`) is registered in each CLI's own
hook config and maps the events to one set of pane states:

| Internal kind | Claude Code | Codex | Grok |
| --- | --- | --- | --- |
| `session-start` / `session-end` | `SessionStart` / `SessionEnd` | same | same |
| `prompt-submitted` | `UserPromptSubmit` | same | same |
| `working` (heartbeat) | `PostToolUse`, `PostToolUseFailure` | `PostToolUse` | `PostToolUse`, `PostToolUseFailure` |
| `needs-approval` | `PermissionRequest`, `Notification` `permission_prompt` | `PermissionRequest` | `Notification` `permission_prompt` (no `PermissionRequest` event) |
| `waiting-input` | `PreToolUse` `AskUserQuestion`, elicitation notifications | none documented | none documented |
| `finished` / `failed` | `Stop` / `StopFailure` | `Stop`, `Interrupt` | `Stop`, `StopCancelled` / `StopFailure` |

States: `idle`, `working`, `needs-approval`, `waiting-input`, `ended`. They are written as tmux pane
options and as one line per event in `~/.local/state/termtether-agent-hooks/events.jsonl`. On a turn
end the CLI's last reply goes to `last/<pane number>.txt` there.

Per-CLI details that shape the code:

- **Claude Code** documents `last_assistant_message` on `Stop` as the way to get the turn's final
  text "instead of reading the transcript" [C3].
- **Codex** documents `last_assistant_message` on `Stop` too [X4]. Its hooks can live in `hooks.json`
  or inline under `[hooks]` in `config.toml`. Non-managed hooks are hash-pinned: a new or changed hook
  is skipped until the user trusts it in `/hooks` [X4]. The installed command line therefore never
  changes between releases. Codex has no `Notification` event, so "asked a question" is not visible
  from hooks.
- **Grok** reads its own `~/.grok/hooks/*.json` and also Claude Code's hook files
  (`GROK_CLAUDE_HOOKS_ENABLED`, on by default) [G3][G11]. The hook ignores a Claude entry when Grok
  runs it. Grok's public hook docs list `hookEventName`, `sessionId`, `cwd` and tool fields; a
  last-reply field on `Stop` is not documented [G3]. The hook reads `lastAssistantMessage` when it is
  there, and Grok falls back to the screen when it is not.

## What is built

| Area | State |
| --- | --- |
| Hook shim and installer | Built for all three: `notify/agent-hook.sh`, `notify/agent-hooks.sh`. Codex needs a one-time `/hooks` trust. |
| Pane state | Hook state wins; Claude's spinner line and an activity guess are the fallback when a pane has no hook state or a stale `working` (`win-state.mjs`). |
| Detection | Process walk under `pane_pid` first, then the hook's harness. The fleet takes the outermost agent process and skips MCP servers, so an agent started by another agent's tool is not mistaken for the pane's agent. |
| Window symbols | Workspaces tree: red bell (needs you), ellipsis (working), green check (finished, not opened), exit code. |
| Box MCP fleet | `dispatch`, `enqueue`, `queue_status`, `cancel`, `wait`, `fleet_status`, `spawn_agent`, `attach_agent`, `get_result`. Results come from the `Stop` reply, then the screen. |
| Waking an orchestrator | `notify_via: background` by default for Claude Code: nothing is typed into the orchestrator's pane; `termtether fleet wait <id>` and `termtether fleet watch --pane %N` read the ledger. Codex and Grok callers default to `pane`. |
| Resume | `claude --resume`, `codex resume` and `grok --resume` from resurrect. Grok's id is the one its hook recorded for the pane. |
| Usage | Claude and Codex token counts from their session files (Settings → Usage). Opt-in per window (Settings → "Show agent usage per window", `agents.costView`, off by default): each agent pane's session tokens for Claude, Codex and Grok, and dollars for Grok (its `usage.json`). No status line or CLI config is read or changed. |

Still Claude-only before the slice below: read-aloud, the window recap (`get_recap`), the Auto
pre-cache, and the finished and permission-request pushes (`claude-notify.sh`). Those pushes have no
Approve action: it is parked ([parked-notification-approve.md](parked-notification-approve.md)).

## Capability matrix (the parts the plan depends on)

| Integration point | Claude Code | Codex | Grok |
| --- | --- | --- | --- |
| Turn-end reply in the hook | `Stop.last_assistant_message` [C3] | `Stop.last_assistant_message` [X4]; also `notify` `agent-turn-complete` [X5] | Not documented [G3] |
| Hook can answer a permission prompt | Yes: `decision.behavior` allow or deny [C3] | Yes: allow or deny; any deny wins; no decision shows the normal prompt [X4] | No: `PreToolUse` can only deny (exit 2) [G3] |
| Hook can keep the agent going | `Stop` `decision: "block"` with a `reason` [C3] | Not checked | Not documented |
| Hook trust gate | Settings files | Hash-pinned, `/hooks` [X4] | User hooks run; project hooks need folder trust [G3] |
| Resume | `--resume <id>`, `--continue` [C6] | `codex resume <id>` [X8] | `-r <id>`, `-c` [G6] |
| Status line with cost | External command, `cost.total_cost_usd` [C7] | Built-in items only [X9] | External command [G7] |
| Transcript format | Internal, may change on any release [C6] | Not a stable interface [X4] | `grok export` [G6] |

## Plan, ranked

1. **Recaps and read-aloud from the `Stop` reply** (first slice, below). Codex and Grok get the same
   recap as Claude, and Claude stops depending on its transcript format in the common case.
2. **Finished and needs-you pushes for Codex and Grok.** Today only `claude-notify.sh` posts the
   window event that drives the push, the notification list and the Auto pre-cache. The daemon (or
   the hook) posts the same event for Codex and Grok turn ends and approval states. The push says
   which CLI and the tool name only, never the command. Decided (Q65, 2026-11-25): on by default with
   `termtether update`, as Claude's are, with a one-line notice. Built in `agent-hook.sh`: the same
   window event and `termtether-notify` as Claude's (box notifications and browser push; no native app
   push, no Approve action), off with the `notify.agentPushes` setting, or `TT_AGENT_PUSHES=0` in a
   product's `site.env` (the operator value Settings shows) or in one agent's environment.
3. **Grok in resurrect**, with `grok -r <id>` from the session id the hook records. Small.
4. **Status and cost**, opt-in only, starting from the token counts TermTether already has. Wrapping a
   user's status line is intrusive.

Out of scope: approving agent actions from a phone (considered, then reversed and parked until there
is a solid mobile device ecosystem), a full transcript view (all three call the format unstable), driving agents through
headless or SDK modes instead of panes, and becoming a Claude channel.

## First slice: the reply from the `Stop` hook

Read-aloud (`/__termtether/say`), the window summary (`/__termtether/summary`, which `get_recap` and
the app use) and the Auto pre-cache read the window's active pane's `last/<n>.txt` first. The file is
used only when:

- the pane's `@tt_agent_kind` is `finished` or `failed` (a turn ended and nothing started since),
- the file is no older than the pane's `@tt_agent_ts`, with two seconds of slack (a turn that ended
  with no reply, or a pane id reused by a new tmux server, leaves an older file),
- the file is a regular file and both directories are ours with no group or other access.

Otherwise Claude's transcript is read as before. No hook, installer or setting changes. The text is
summarized by the same tool-less one-shot as today.

## Questions for the owner

1. Send finished and needs-you pushes for Codex and Grok by default after `termtether update`?
   Recommended: yes, with a one-line notice. Decided: yes (Q65).
2. Cost stays opt-in and the user's status line is left alone? Recommended: yes.

## Sources

Checked against the public pages when this was written. developers.openai.com/codex pages now
redirect to learn.chatgpt.com.

- [C3] Claude Code hooks: https://code.claude.com/docs/en/hooks.md
- [C6] Claude Code sessions: https://code.claude.com/docs/en/sessions.md
- [C7] Claude Code status line: https://code.claude.com/docs/en/statusline.md
- [C9] Claude Code legal and compliance: https://code.claude.com/docs/en/legal-and-compliance.md
- [X4] Codex hooks: https://learn.chatgpt.com/docs/hooks
- [X5] Codex advanced config (`notify`): https://learn.chatgpt.com/docs/config-file/config-advanced
- [X8] Codex CLI reference: https://developers.openai.com/codex/cli/reference
- [X9] Codex config reference: https://developers.openai.com/codex/config-reference
- [X12] Codex authentication: https://developers.openai.com/codex/auth
- [G3] Grok Build hooks: https://docs.x.ai/build/features/hooks
- [G6] Grok Build sessions: bundled user guide `17-sessions.md`, `grok --help`
- [G7] Grok Build status line: bundled user guide `25-status-line.md`
- [G10] xAI acceptable use policy: https://x.ai/legal/acceptable-use-policy
- [G11] Grok Build settings reference: https://docs.x.ai/build/settings/reference.md

#!/usr/bin/env bash
set -u
op="${1:-}"
pane="${TMUX_PANE:-}"
[ -n "${TMUX:-}" ] && [ -n "$pane" ] || exit 0

live_harness() {
  local dir="$1" pane="$2" pid line h s rest sess
  command -v jq >/dev/null 2>&1 || return 0
  [ -f "$dir/events.jsonl" ] || [ -f "$dir/events.jsonl.1" ] || return 0
  pid="$(tmux display-message -p -t "$pane" '#{pid}' 2>/dev/null || true)"
  case "$pid" in ''|*[!0-9]*) return 0 ;; esac
  line="$(
    {
      [ -f "$dir/events.jsonl.1" ] && cat "$dir/events.jsonl.1"
      [ -f "$dir/events.jsonl" ] && cat "$dir/events.jsonl"
    } 2>/dev/null | jq -Rr --arg p "$pane" --argjson pid "$pid" '
      (try fromjson catch empty)
      | select(type == "object" and .pane == $p and .server_pid == $pid)
      | select(.harness == "claude" or .harness == "codex" or .harness == "grok")
      | select(.state == "idle" or .state == "working" or .state == "needs-approval" or .state == "waiting-input" or .state == "limited" or .state == "ended")
      | [.harness, .state, (.session // "")] | @tsv
    ' 2>/dev/null | tail -n 1 || true
  )"
  [ -n "${line:-}" ] || return 0
  h="${line%%$'\t'*}"
  rest="${line#*$'\t'}"
  s="${rest%%$'\t'*}"
  sess="${rest#*$'\t'}"
  [ "$s" = ended ] && return 0
  if [ -n "$want_session" ] && [ -n "$sess" ] && [ "$sess" != "$want_session" ] && ! harness_running "$(tmux display-message -p -t "$pane" '#{pane_pid}' 2>/dev/null)" "$h"; then return 0; fi
  printf '%s' "$h"
}

harness_running() {
  local root="$1" h="$2" out
  case "$root" in ''|*[!0-9]*) return 0 ;; esac
  out="$(ps -ax -o pid= -o ppid= -o args= 2>/dev/null)" || return 0
  [ -n "$out" ] || return 0
  printf '%s\n' "$out" | awk -v root="$root" -v h="$h" '
    { pid=$1; pp=$2; $1=""; $2=""; args[pid]=$0; kids[pp]=kids[pp] " " pid }
    END {
      n=split(kids[root], q, " "); found=0
      while (n > 0) {
        p=q[n]; n--
        if (p == "" || seen[p]++) continue
        k=split(args[p], w, " ")
        # The program or, past node/npx/bun, its script or package (`node …/codex.js`, `npx @openai/codex`).
        for (i=1; i<=k && i<=4; i++) { b=w[i]; sub(/.*\//, "", b); sub(/\.(m|c)?js$/, "", b); if (b == h) found=1 }
        m=split(kids[p], c, " "); for (j=1; j<=m; j++) { n++; q[n]=c[j] }
      }
      exit(found ? 0 : 1)
    }'
}

tt_outer_agent() {
  local stop="$1" mode="${2:-up}" out
  case "$stop" in ''|*[!0-9]*) stop=0 ;; esac
  out="$(ps -ax -o pid= -o ppid= -o args= 2>/dev/null)" || { printf '?'; return 0; }
  [ -n "$out" ] || { printf '?'; return 0; }
  printf '%s\n' "$out" | awk -v start="$PPID" -v stop="$stop" -v mode="$mode" '
    function who(a,   n, w, b, i, t) {
      n = split(a, w, " ")
      if (n < 1) return ""
      if (w[1] ~ /\/claude\/versions\/[^\/]+$/ || w[1] ~ /@anthropic-ai\/claude-code\/bin\/claude(\.exe)?$/) return "claude"
      b = w[1]; sub(/.*\//, "", b); sub(/^-/, "", b); sub(/\.exe$/, "", b)
      if (b == "claude" || b == "codex" || b == "grok") return b
      if (b ~ /^tmux/) return "|"
      # A script run by a shell (a `claude` wrapper script), not a `sh -c` command line.
      if (b == "sh" || b == "bash" || b == "dash" || b == "zsh") { if (w[2] ~ /^-/) return "" }
      else if (b != "node" && b != "nodejs" && b != "bun" && b != "deno" && b != "npx" && b != "bunx") return ""
      for (i = 2; i <= n; i++) if (w[i] !~ /^-/) break
      if (i > n) return ""
      t = w[i]
      if (t ~ /@anthropic-ai\/claude-code(\/|$)/) return "claude"
      if (t ~ /@openai\/codex(\/|$)/) return "codex"
      sub(/.*\//, "", t); sub(/\.(m|c)?js$/, "", t); sub(/\.exe$/, "", t)
      if (t == "claude" || t == "codex" || t == "grok") return t
      return ""
    }
    { p = $1; pp[p] = $2; kids[$2] = kids[$2] " " p; $1 = ""; $2 = ""; args[p] = $0 }
    END {
      found = ""; near = ""
      p = start; hops = 0
      while (p != "" && p + 0 > 1 && (p in args) && hops < 64) {
        w = who(args[p])
        if (w == "|") break
        if (w != "") { if (near == "") near = " " p; if (mode != "pane") found = w }
        if (p + 0 == stop + 0) break
        p = pp[p]; hops++
      }
      if (mode == "pane") {
        # Breadth first from the pane process: the first agent found is the shallowest.
        if (!(stop in args)) { print near; exit }
        q[1] = stop; head = 1; tail = 1
        while (head <= tail && tail < 4096) {
          p = q[head]; head++
          if (seen[p]++) continue
          w = who(args[p])
          if (w != "" && w != "|") { found = w; break }
          if (w == "|") continue
          m = split(kids[p], c, " ")
          for (j = 1; j <= m; j++) { tail++; q[tail] = c[j] }
        }
      }
      print found near
    }' 2>/dev/null || true
}

case "$op" in
  set)
    name="${2:-}"
    case "$name" in
      ''|*[!A-Za-z0-9._-]*) exit 0 ;;
    esac
    [ "${#name}" -le 32 ] || exit 0
    want_session="${3:-}"
    case "$want_session" in *[!A-Za-z0-9._:-]*) want_session='' ;; esac
    want_session="${want_session:0:64}"
    if [ -n "${GROK_HOOK_EVENT:-}" ] && [ "$name" != grok ]; then exit 0; fi
    ppane="$(tmux display-message -p -t "$pane" '#{pane_pid}' 2>/dev/null || true)"
    if [ "$name" = codex ]; then outer="$(tt_outer_agent "$ppane" pane)"; else outer="$(tt_outer_agent "$ppane")"; fi
    outer="${outer%% *}"
    case "$outer" in
      "$name"|'?') ;;
      '') [ "$name" = claude ] && exit 0 ;;
      *) exit 0 ;;
    esac
    dir="${TT_AGENT_HOOK_DIR:-}"
    if [ -z "$dir" ] && [ -n "${HOME:-}" ]; then
      dir="${HOME}/.local/state/termtether-agent-hooks"
    fi
    if [ -n "$dir" ]; then
      have="$(live_harness "$dir" "$pane" || true)"
      if [ -n "$have" ] && [ "$have" != "$name" ]; then exit 0; fi
    fi
    tmux set-option -p -t "$pane" @tt_agent "$name" >/dev/null 2>&1 || true
    ;;
  clear)
    tmux set-option -p -u -t "$pane" @tt_agent >/dev/null 2>&1 || true
    ;;
esac
exit 0

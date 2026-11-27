#!/usr/bin/env bash
set -euo pipefail

payload="$(cat)"
[ -z "${TMUX:-}" ] && exit 0   # only meaningful inside tmux
pane="${TMUX_PANE:-}"
[ -z "$pane" ] && exit 0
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
      found = ""
      if (mode == "pane") {
        # Breadth first from the pane process: the first agent found is the shallowest.
        if (!(stop in args)) { print ""; exit }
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
        print found; exit
      }
      p = start; hops = 0
      while (p != "" && p + 0 > 1 && (p in args) && hops < 64) {
        w = who(args[p])
        if (w == "|") break
        if (w != "") found = w
        if (p + 0 == stop + 0) break
        p = pp[p]; hops++
      }
      print found
    }' 2>/dev/null || true
}
sid="$(printf '%s' "$payload" | jq -r '.session_id // empty' 2>/dev/null | tr -cd 'A-Za-z0-9._:-' | cut -c1-64 || true)"
if [ -n "${TT_AGENT_OPTION:-}" ] && [ -x "${TT_AGENT_OPTION}" ]; then
  "${TT_AGENT_OPTION}" set claude "$sid" >/dev/null 2>&1 || true
elif [ -x "${HOME}/.local/bin/termtether-agent-option" ]; then
  "${HOME}/.local/bin/termtether-agent-option" set claude "$sid" >/dev/null 2>&1 || true
elif [ -x /usr/local/bin/termtether-agent-option ]; then
  /usr/local/bin/termtether-agent-option set claude "$sid" >/dev/null 2>&1 || true
elif [ -z "${GROK_HOOK_EVENT:-}" ]; then
  case "$(tt_outer_agent "$(tmux display-message -p -t "$pane" '#{pane_pid}' 2>/dev/null || true)")" in
    claude|'?') tmux set-option -p -t "$pane" @tt_agent claude >/dev/null 2>&1 || true ;;
  esac
fi
tr="$(printf '%s' "$payload" | jq -r '.transcript_path // empty')"
[ -z "$tr" ] && exit 0
tt_transcript_ok() {
  local p="$1" root
  [[ "$p" == *[[:cntrl:]]* || "$p" == */./* || "$p" == */../* ]] && return 1
  [[ "${p##*/}" =~ ^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\.jsonl$ ]] || return 1
  for root in "${CLAUDE_CONFIG_DIR:-}" "${HOME%/}/.claude"; do
    [ -n "$root" ] || continue
    case "$p" in "${root%/}/projects/"?*) return 0 ;; esac
  done
  return 1
}
tt_transcript_ok "$tr" || exit 0   # not a Claude transcript: leave the window name alone

WATCH="$HOME/.local/bin/termtether-title-watch"
rundir="${TERMTETHER_TITLEWATCH_DIR:-/tmp/termtether-titlewatch-$(id -u)}"
mkdir -m 700 "$rundir" 2>/dev/null || true
{ [ -d "$rundir" ] && [ ! -L "$rundir" ] && [ -O "$rundir" ] && chmod 700 "$rundir"; } 2>/dev/null || exit 0
enc="$(printf '%s' "$pane" | tr -c 'A-Za-z0-9' _)"
ppid_="$(tmux display-message -p -t "$pane" '#{pane_pid}' 2>/dev/null || true)"
[ -n "$ppid_" ] || exit 0        # no pane pid, no key we can trust — better no entry than a guessable one
pidf="$rundir/$enc-$ppid_.pid"
legacy=()
old_tw="${TT_TITLEWATCH_LEGACY_DIR:-}"
[ -n "$old_tw" ] || [ -n "${TERMTETHER_TITLEWATCH_DIR:-}" ] || old_tw=/tmp/termtether-titlewatch
if [ -n "$old_tw" ] && [ -d "$old_tw" ] && [ ! -L "$old_tw" ] && [ -O "$old_tw" ]; then
  legacy=("$old_tw/$enc.pid" "$old_tw/$enc"-*.pid)
fi
tt_entry_pane_pid() {
  local f="$1" st w a n=-1
  st="${f##*/}"; st="${st%.pid}"; st="${st%.transcript}"
  case "$st" in *-*) st="${st##*-}"; case "$st" in ''|*[!0-9]*) return 0 ;; esac; printf '%s' "$st"; return 0 ;; esac
  case "$f" in *.pid) ;; *.transcript) f="${f%.transcript}.pid" ;; *) return 0 ;; esac
  w="$(cat -- "$f" 2>/dev/null || true)"
  case "$w" in ''|*[!0-9]*) return 0 ;; esac
  [ -r "/proc/$w/cmdline" ] || return 0
  while IFS= read -r -d '' a; do
    if [ "$n" -ge 0 ]; then
      n=$((n + 1))
      if [ "$n" -eq 4 ]; then case "$a" in ''|*[!0-9]*) ;; *) printf '%s' "$a" ;; esac; return 0; fi
    else
      case "$a" in *termtether-title-watch) n=0 ;; esac
    fi
  done < "/proc/$w/cmdline" 2>/dev/null
  return 0
}
tt_other_server_pane() {
  local pid="$1" st pp
  case "$pid" in ''|*[!0-9]*) return 1 ;; esac
  st="$(cat "/proc/$pid/stat" 2>/dev/null || true)"
  [ -n "$st" ] || return 1
  st="${st##*") "}"                            # comm may hold spaces and parens: fields start after the last ") "
  case "$st" in Z\ *|X\ *) return 1 ;; esac      # a zombie or dead shell is no live pane
  pp="${st#* }"; pp="${pp%% *}"
  case "$pp" in ''|*[!0-9]*) return 1 ;; esac
  case "$(cat "/proc/$pp/comm" 2>/dev/null || true)" in tmux*) return 0 ;; esac
  return 1
}
for f in "$pidf" "$rundir/$enc.pid" "$rundir/$enc"-*.pid ${legacy[@]+"${legacy[@]}"}; do
  [ -f "$f" ] || continue
  if [ "$f" != "$pidf" ]; then
    epp="$(tt_entry_pane_pid "$f")"
    if [ -n "$epp" ] && [ "$epp" != "$ppid_" ] && tt_other_server_pane "$epp"; then continue; fi
  fi
  oldpid="$(cat "$f" 2>/dev/null || true)"
  rm -f "$f"
  if [ -n "$oldpid" ] && grep -qa termtether-title-watch "/proc/$oldpid/cmdline" 2>/dev/null; then
    kill "$oldpid" 2>/dev/null || true
  fi
done

setsid "$WATCH" "$pane" "$tr" "$pidf" "$ppid_" >/dev/null 2>&1 < /dev/null &
exit 0

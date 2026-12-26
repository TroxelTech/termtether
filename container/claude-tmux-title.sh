#!/usr/bin/env bash
set -euo pipefail

payload="$(cat)"
[ -z "${TMUX:-}" ] && exit 0   # only meaningful inside tmux
pane="${TMUX_PANE:-}"
[ -z "$pane" ] && exit 0
sid="$(printf '%s' "$payload" | jq -r '.session_id // empty' 2>/dev/null | tr -cd 'A-Za-z0-9._:-' | cut -c1-64 || true)"
if [ -n "${TT_AGENT_OPTION:-}" ] && [ -x "${TT_AGENT_OPTION}" ]; then
  "${TT_AGENT_OPTION}" set claude "$sid" >/dev/null 2>&1 || true
elif [ -x "${HOME}/.local/bin/termtether-agent-option" ]; then
  "${HOME}/.local/bin/termtether-agent-option" set claude "$sid" >/dev/null 2>&1 || true
elif [ -x /usr/local/bin/termtether-agent-option ]; then
  /usr/local/bin/termtether-agent-option set claude "$sid" >/dev/null 2>&1 || true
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

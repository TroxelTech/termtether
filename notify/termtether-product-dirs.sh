# shellcheck shell=bash
tt_product_dirs() {
  if [ -n "${TT_CONFIG_DIR:-}" ]; then
    printf '%s\n' "$TT_CONFIG_DIR"
    return 0
  fi
  local root="${XDG_CONFIG_HOME:-$HOME/.config}" d
  for d in "$root"/termtether "$root"/termtether-*; do
    [ -d "$d" ] && [ -f "$d/webpush.env" ] || continue
    printf '%s\n' "$d"
  done
  if [ -f /etc/termtether/webpush.env ]; then
    printf '%s\n' /etc/termtether
  fi
}

tt_env_get() {
  local cr
  cr="$(printf '\r')"
  sed -n -e "s/${cr}\$//" -e "s/^[[:space:]]*\(export[[:space:]][[:space:]]*\)\{0,1\}$2[[:space:]]*=//p" "$1" 2>/dev/null \
    | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' \
        -e '/^"/{' -e '/^".*"$/!d' -e 's/^"\(.*\)"$/\1/' -e '}' \
        -e "/^'/{" -e "/^'.*'\$/!d" -e "s/^'\(.*\)'\$/\1/" -e '}' \
    | tail -n 1
  return 0   # a missing file is no value, never a failure (the hooks run under set -e and pipefail)
}

tt_proxy_socket() {
  local d="$1"
  case "$d" in /*) ;; *) return 1 ;; esac
  while [ "$d" != "${d%/}" ]; do d="${d%/}"; done
  printf '%s/proxy-run/proxy.sock\n' "$d"
}

tt_stat_uid() { stat -c '%u' "$1" 2>/dev/null || stat -f '%u' "$1" 2>/dev/null || true; }
tt_stat_mode() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1" 2>/dev/null || true; }

tt_proxy_socket_for() {
  local sock dir parent me m
  sock="$(tt_proxy_socket "$1")" || return 1
  dir="${sock%/*}"
  parent="${dir%/*}"
  [ -n "$parent" ] || parent=/
  me="$(id -u)"
  [ -d "$parent" ] && [ ! -L "$parent" ] || return 1
  [ "$(tt_stat_uid "$parent")" = "$me" ] || return 1
  m="$(tt_stat_mode "$parent")"
  case "$m" in ''|*[!0-7]*) return 1 ;; esac
  [ $(( 8#$m & 8#022 )) -eq 0 ] || return 1
  [ -d "$dir" ] && [ ! -L "$dir" ] || return 1
  [ "$(tt_stat_uid "$dir")" = "$me" ] || return 1
  m="$(tt_stat_mode "$dir")"
  [ "$m" = 700 ] || return 1
  printf '%s\n' "$sock"
}

tt_mcp_notified_recently() {
  local t now
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  t="$(head -c 20 "${TT_AGENT_HOOK_DIR:-${HOME}/.local/state/termtether-agent-hooks}/mcp/$1.notified" 2>/dev/null | tr -cd '0-9' || true)"
  case "$t" in '') return 1 ;; esac
  [ "${#t}" -le 15 ] || return 1
  now="$(date +%s 2>/dev/null || true)"
  case "$now" in ''|*[!0-9]*) return 1 ;; esac
  now=$((now * 1000))
  t=$((10#$t)); [ $((now - t)) -lt 120000 ] && [ $((t - now)) -lt 5000 ]
}

tt_turn_end_word() {
  local s
  s="$(printf '%s' "$1" | tr -d '[:space:]"'"'" | tr '[:upper:]' '[:lower:]' || true)"
  case "$s" in 1|on|true|yes) echo on ;; 0|off|false|no) echo off ;; esac
  return 0
}
tt_turn_end_site() {
  local root="${XDG_CONFIG_HOME:-$HOME/.config}" d w out=''
  if [ -n "${TT_CONFIG_DIR:-}" ]; then set -- "$TT_CONFIG_DIR"
  else set -- "$root"/termtether "$root"/termtether-* /etc/termtether; fi
  for d in "$@"; do
    [ -f "$d/site.env" ] || continue
    w="$(tt_turn_end_word "$(tt_env_get "$d/site.env" TT_TURN_END_PUSHES)")"
    [ "$w" = off ] && { echo off; return 0; }
    [ "$w" = on ] && out=on
  done
  echo "$out"
  return 0
}

tt_turn_end_push() {
  local n="$1" keep="${2:-}" dir t w
  dir="${TT_AGENT_HOOK_DIR:-${HOME}/.local/state/termtether-agent-hooks}/mcp"
  case "$n" in ''|*[!0-9]*) return 0 ;; esac
  tt_mcp_notified_recently "$n" && return 1
  w="$(tt_turn_end_word "${TT_TURN_END_PUSHES:-}")"
  [ -n "$w" ] || w="$(tt_turn_end_site)"
  [ "$w" = on ] && return 0
  if [ -z "$w" ] && command -v jq >/dev/null 2>&1; then
    t="${TT_SHARED_TERM_DIR:-${HOME}/.config/termtether}/prefs.json"
    case "$(jq -r '.settings["notify.turnEndPushes"] | if . == true then "on" elif . == false then "off" else "" end' "$t" 2>/dev/null || true)" in
      on) return 0 ;; off) w=off ;;
    esac
  fi
  [ -z "$w" ] && [ "$keep" = on ] && return 0
  for t in "$dir/$n".*.seen; do [ -f "$t" ] && return 1; done
  return 0
}

tt_question_dir() { printf '%s\n' "${TT_AGENT_HOOK_DIR:-${HOME}/.local/state/termtether-agent-hooks}/question"; }
tt_question_id() {
  local q
  q="$(printf '%s' "$1" | jq -ce 'select(.tool_name == "AskUserQuestion" and (has("mcp_server") | not))
    | .tool_input.questions | select(type == "array" and length > 0) | map(.question)
    | select(all(type == "string"))' 2>/dev/null)" || return 1
  [ -n "$q" ] || return 1
  q="$(printf '%s' "$q" | cksum 2>/dev/null)" || return 1
  q="p${q// /-}"
  case "$q" in p|*[!p0-9-]*) return 1 ;; esac
  printf '%s\n' "$q"
}
tt_question_who() {
  printf '%s' "$1" | jq -er '(.session_id // "" | tostring | gsub("[^A-Za-z0-9._:-]"; "") | .[0:64]) as $s
    | (.prompt_id // "" | tostring | if test("^[0-9A-Fa-f-]{8,64}$") then . else "-" end) as $p
    | if $s == "" then empty else "\($s) \($p)" end' 2>/dev/null
}
tt_question_asked() {
  local dir who f s
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  who="$(tt_question_who "$3")" || return 1
  [ -n "$who" ] || return 1
  dir="$(tt_question_dir)"
  (umask 077; mkdir -p "$dir") 2>/dev/null || return 1
  for f in "$dir/$1".*; do   # left by another session in this pane
    [ -f "$f" ] || continue
    s=''; read -r _ s _ < "$f" 2>/dev/null || true
    [ "$s" = "${who%% *}" ] || rm -f "$f" 2>/dev/null || true
  done
  f="$dir/$1.$2"
  if [ "$2" = form ]; then (umask 077; printf 'a %s\n' "$who" >> "$f") 2>/dev/null
  else (umask 077; printf 'a %s\n' "$who" > "$f") 2>/dev/null; fi
}
tt_question_open() { [ -f "$(tt_question_dir)/$1.$2" ]; }
tt_question_event() {
  local dir n="$1" f who id s p over=''
  dir="$(tt_question_dir)"
  for f in "$dir/$n".*; do [ -f "$f" ] && over=1; done
  [ -n "$over" ] || return 0
  over=''
  who="$(tt_question_who "$4")" || return 0
  case "$2:$3" in
    PostToolUse:*|PostToolUseFailure:*) id="$(tt_question_id "$4")" || return 0 ;;
    Notification:elicitation_response) id=form ;;
    Stop:*|StopFailure:*|Interrupt:*|SessionEnd:*|UserPromptSubmit:*) id='' ;;
    *) return 0 ;;
  esac
  for f in "$dir/$n".*; do
    [ -f "$f" ] || continue
    s=''; p=''; read -r _ s p < "$f" 2>/dev/null || true
    [ "$s" = "${who%% *}" ] || continue
    if [ -n "$id" ]; then
      [ "${f##*/}" = "$n.$id" ] || continue
      if [ "$id" = form ]; then
        printf 'r\n' >> "$f" 2>/dev/null || true
        [ "$(grep -c '^r' "$f" 2>/dev/null)" -ge "$(grep -c '^a' "$f" 2>/dev/null)" ] || continue
      fi
    elif [ "$2" = UserPromptSubmit ]; then   # a newer prompt: the turn that asked is over (Esc in an older Claude Code)
      [ "$p" != - ] && [ "${who#* }" != - ] && [ "$p" != "${who#* }" ] || continue
    elif [ "$2" != SessionEnd ] && [ "$p" != - ] && [ "${who#* }" != - ] && [ "$p" != "${who#* }" ]; then
      continue   # a late event of an older turn
    fi
    rm -f "$f" 2>/dev/null || continue
    s="${f##*/}"; over="$over ${s#*.}"
  done
  [ -n "$over" ] || return 0
  ( for id in $over; do
      tt_product_dirs | while IFS= read -r dir; do
        [ -n "$dir" ] || continue
        s="$(tt_env_get "$dir/webpush.env" PUSH_TOKEN)"; [ -n "$s" ] || continue
        p="$(tt_proxy_socket_for "$dir")" || continue
        curl -fsS -m5 --unix-socket "$p" -X POST -H "X-termtether-Token: $s" -H 'content-type: application/json' \
          -d "{\"pane\":\"%$n\",\"id\":\"$id\"}" "http://localhost/__termtether/question-over" || true
      done
    done ) </dev/null >/dev/null 2>&1 &
  return 0
}

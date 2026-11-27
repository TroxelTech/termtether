#!/usr/bin/env bash
set -euo pipefail
[ -n "${TT_TTS:-}" ] && exit 0
[ -n "${GROK_HOOK_EVENT:-}" ] && exit 0
ev="$(cat 2>/dev/null || true)"
evt="$(printf '%s' "$ev" | jq -r '.hook_event_name // ""' 2>/dev/null || echo '')"
if [ -n "${TMUX_PANE:-}" ]; then T=(-t "$TMUX_PANE"); else T=(); fi
tgt="$(tmux display-message -p ${T[@]+"${T[@]}"} '#{session_name}:#{window_index}' 2>/dev/null || true)"
wname="$(tmux display-message -p ${T[@]+"${T[@]}"} '#{window_name}' 2>/dev/null || true)"
pfx=""; [ -n "$wname" ] && pfx="${wname} · "

tt_notify_bin() {
  if [ -n "${TT_NOTIFY:-}" ]; then printf '%s\n' "$TT_NOTIFY"; return 0; fi
  if [ -x "${HOME}/.local/bin/termtether-notify" ]; then printf '%s\n' "${HOME}/.local/bin/termtether-notify"; return 0; fi
  if [ -x /usr/local/bin/termtether-notify ]; then printf '%s\n' /usr/local/bin/termtether-notify; return 0; fi
  printf '%s\n' termtether-notify
}

# shellcheck source=termtether-product-dirs.sh
. "$(CDPATH="" cd -- "$(dirname -- "$0")" && pwd)/termtether-product-dirs.sh"

feed_auto() { # $1=kind $2=msg
  [ -n "$tgt" ] || return 0
  local dir token sock body
  body="$(jq -nc --arg w "$tgt" --arg wn "$wname" --arg k "$1" --arg m "$2" '{win:$w,winName:$wn,kind:$k,msg:$m}' 2>/dev/null)" || return 0
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    token="$(sed -n 's/^PUSH_TOKEN=//p' "$dir/webpush.env" 2>/dev/null | head -1 || true)"
    [ -n "$token" ] || continue
    sock="$(tt_proxy_socket_for "$dir")" || continue
    curl -fsS -m5 --unix-socket "$sock" -X POST -H "X-termtether-Token: ${token}" -H 'content-type: application/json' \
      -d "$body" "http://localhost/__termtether/winevent" >/dev/null 2>&1 || true
  done < <(tt_product_dirs)
}

NOTIFY="$(tt_notify_bin)"
if [ "$evt" = "Stop" ]; then
  feed_auto stop 'turn complete'
  exec "$NOTIFY" "${pfx}Claude finished" 'turn complete / idle' default white_check_mark "$tgt"
fi
tt_tool_name() {
  LC_ALL=C tr -cd 'A-Za-z0-9_-' | cut -c1-64
}
tt_transcript_tool() {
  local tp
  tp="$(printf '%s' "$ev" | jq -r '.transcript_path // ""' 2>/dev/null || true)"
  [ -n "$tp" ] && [ -f "$tp" ] || return 0
  tail -n 200 "$tp" 2>/dev/null | jq -Rrn '
    [inputs | fromjson? | objects | .message.content? | arrays | .[] | objects] as $b
    | [$b[] | select(.type == "tool_result") | .tool_use_id] as $done
    | [$b[] | select(.type == "tool_use") | select(.id as $i | any($done[]; . == $i) | not)] | last // empty
    | (.name // "") | tostring' 2>/dev/null || true
}
permission_summary() { # $1 = the hook message
  local t
  t="$(tt_transcript_tool | tt_tool_name)"
  if [ -z "$t" ]; then
    case "$1" in
      *" to use "*)
        t="${1##* to use }"
        t="${t%%[[:space:]]*}"
        t="$(printf '%s' "$t" | tt_tool_name)"
        ;;
    esac
  fi
  if [ -n "$t" ]; then printf 'Claude wants to use %s.' "$t"; else printf 'Claude wants to use a tool.'; fi
}

msg="$(printf '%s' "$ev" | jq -r '.message // "needs input"' 2>/dev/null || echo 'needs input')"
case "$msg" in
  *"needs your permission"*|*"needs your approval"*)
    feed_auto permission "$msg"
    TT_PUSH_BODY="$(permission_summary "$msg")" exec "$NOTIFY" "${pfx}Permission request" "$msg" high bell "$tgt" ;;
  *)
    feed_auto waiting "$msg"
    exec "$NOTIFY" "${pfx}Claude waiting" "$msg" default zzz "$tgt" ;;
esac

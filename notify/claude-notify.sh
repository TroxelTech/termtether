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
    token="$(tt_env_get "$dir/webpush.env" PUSH_TOKEN)"
    [ -n "$token" ] || continue
    sock="$(tt_proxy_socket_for "$dir")" || continue
    curl -fsS -m5 --unix-socket "$sock" -X POST -H "X-termtether-Token: ${token}" -H 'content-type: application/json' \
      -d "$body" "http://localhost/__termtether/winevent" >/dev/null 2>&1 || true
  done < <(tt_product_dirs)
}

NOTIFY="$(tt_notify_bin)"
pane_n="${TMUX_PANE:-}"; pane_n="${pane_n#%}"
if [ "$evt" = "Stop" ]; then
  feed_auto stop 'turn complete'
  tt_turn_end_push "$pane_n" || exit 0
  exec "$NOTIFY" "${pfx}Claude finished" 'turn complete / idle' default white_check_mark "$tgt"
fi
tt_tool_name() {
  LC_ALL=C tr -cd 'A-Za-z0-9_-' | cut -c1-64
}

if [ "$evt" = "PermissionRequest" ]; then
  t="$(printf '%s' "$ev" | jq -r '.tool_name // "" | tostring' 2>/dev/null | tt_tool_name || true)"
  if [ -n "$t" ]; then summary="Claude wants to use ${t}."; msg="Claude needs your permission to use ${t}"
  else summary='Claude wants to use a tool.'; msg='Claude needs your permission to use a tool'; fi
  title='Permission request'; qid=''
  if qid="$(tt_question_id "$ev")"; then
    title='Claude has a question'; msg="$title"; summary='Open the window to answer.'
    tt_question_asked "$pane_n" "$qid" "$ev" || qid=''
  else qid=''; fi
  ( feed_auto permission "$msg"
    if [ -n "$qid" ] && ! tt_question_open "$pane_n" "$qid"; then exit 0; fi
    TT_PUSH_QUESTION="${qid:+%$pane_n $qid}" TT_PUSH_BODY="$summary" "$NOTIFY" "${pfx}${title}" "$msg" high bell "$tgt" ) </dev/null >/dev/null 2>&1 &
  exit 0
fi

msg="$(printf '%s' "$ev" | jq -r '.message // "needs input"' 2>/dev/null || echo 'needs input')"
ntype="$(printf '%s' "$ev" | jq -r '.notification_type // ""' 2>/dev/null || echo '')"
[ "$ntype" = permission_prompt ] && exit 0
form=''
case "$ntype" in elicitation_dialog|elicitation_url_dialog) if tt_question_asked "$pane_n" form "$ev"; then form="%$pane_n form"; fi ;; esac
case "$ntype" in
  idle_prompt|quota_auto_resume_fired|quota_auto_resume_stale)
    lim="$(tmux display-message -p ${T[@]+"${T[@]}"} '#{@tt_agent_state}|#{@tt_agent_limit}' 2>/dev/null || true)"
    case "$ntype:$lim" in
      idle_prompt:limited\|[0-9]*) exit 0 ;;
      quota_auto_resume_*:*\|[0-9]*) exit 0 ;;
    esac ;;
esac
case "$msg" in
  *"needs your permission"*|*"needs your approval"*) exit 0 ;;
esac
feed_auto waiting "$msg"
if [ "$ntype" = idle_prompt ]; then tt_turn_end_push "$pane_n" || exit 0
elif tt_mcp_notified_recently "$pane_n"; then exit 0; fi
case "$ntype" in
  elicitation_dialog|elicitation_url_dialog)
    [ -z "$form" ] || export TT_PUSH_QUESTION="$form"
    export TT_PUSH_BODY='Open the window to answer.'
    exec "$NOTIFY" "${pfx}Claude has a question" 'Claude has a question' default zzz "$tgt" ;;
esac
exec "$NOTIFY" "${pfx}Claude waiting" "$msg" default zzz "$tgt"

#!/usr/bin/env bash
set -euo pipefail

TT_ROOT_PATH=/usr/sbin:/usr/bin:/sbin:/bin
if [ "$EUID" = 0 ]; then TT_CALLER_PATH="$PATH"; PATH="$TT_ROOT_PATH"; export PATH; fi

if [ -z "${TT_NOTIFY_BIN:-}" ]; then SRC="$(cd "$(dirname "$0")" && pwd)"; fi

tt_notify_bin_problem() {
  local rest
  rest="$(printf '%sx' "$1" | LC_ALL=C tr -d '\200-\377')"; rest="${rest%x}"
  case "$1" in
    '') ;;
    *) case "$rest" in *[![:alnum:]_./~+@:,=-]*) ;; *) return 0 ;; esac ;;
  esac
  echo 'notifier path contains a character that is not safe unquoted in a shell command'
}

tt_require_root_owned() {
  [ ! -e "$1" ] || [ -O "$1" ] && return 0
  echo "install-hooks.sh: REFUSED: $1 is owned by $(ls -ld "$1" | awk '{print $3}'), not root. It is in root's PATH, so" >&2
  echo "  its owner can plant a command root runs. Check it, then: chown root:root $1, and re-run" >&2
  return 1
}

if [ "$(id -u)" = 0 ]; then
  DEV_USER="${DEV_USER:?set DEV_USER when running as root}"
  if [ ! -f "$0" ] || [ -n "${TT_NOTIFY_BIN:-}" ]; then
    echo "install-hooks.sh: as root, run it from its file: DEV_USER=<user> bash /path/to/notify/install-hooks.sh" >&2
    echo "  (not from stdin or bash -c, and without TT_NOTIFY_BIN, which only its re-run as \$DEV_USER sets)" >&2
    exit 1
  fi
  HOME_DIR="$(getent passwd "$DEV_USER" | cut -d: -f6)"
  BIN=/usr/local/bin
  NOTIFY="${BIN}/termtether-notify"
  CLAUDE_NOTIFY="${BIN}/termtether-claude-notify"
  AGENT_OPTION="${BIN}/termtether-agent-option"
  AGENT_HOOK="${BIN}/termtether-agent-hook"
  OWNER_ARGS=()
  tt_require_root_owned "$BIN" || exit 1
else
  HOME_DIR="$HOME"
  DEV_USER="$(id -un)"
  BIN="${TT_NOTIFY_BIN:-${HOME_DIR}/.local/bin}"
  NOTIFY="${BIN}/termtether-notify"
  CLAUDE_NOTIFY="${BIN}/termtether-claude-notify"
  AGENT_OPTION="${BIN}/termtether-agent-option"
  AGENT_HOOK="${BIN}/termtether-agent-hook"
  OWNER_ARGS=()
fi

if [ -z "${TT_NOTIFY_BIN:-}" ]; then
  echo "==> install termtether-notify -> ${NOTIFY}"
  install -d ${OWNER_ARGS[@]+"${OWNER_ARGS[@]}"} -m 0755 "$BIN"
  install -m 0755 "${SRC}/notify.sh" "$NOTIFY"
  echo "==> install termtether-claude-notify -> ${CLAUDE_NOTIFY}"
  install -m 0755 "${SRC}/claude-notify.sh" "$CLAUDE_NOTIFY"
  echo "==> install termtether-agent-option -> ${AGENT_OPTION}"
  install -m 0755 "${SRC}/agent-option.sh" "$AGENT_OPTION"
  echo "==> install termtether-agent-hook -> ${AGENT_HOOK} (+ termtether-agent-hooks)"
  install -m 0755 "${SRC}/agent-hook.sh" "$AGENT_HOOK"
  install -m 0755 "${SRC}/agent-hooks.sh" "${BIN}/termtether-agent-hooks"
  echo "==> install termtether-product-dirs -> ${BIN}/termtether-product-dirs.sh"
  install -m 0755 "${SRC}/termtether-product-dirs.sh" "${BIN}/termtether-product-dirs.sh"
fi
if [ "$(id -u)" = 0 ]; then
  if [ "$DEV_USER" != root ]; then
    # shellcheck source=container/as-user.sh
    . "${SRC}/../container/as-user.sh"
    tt_rerun_as_user "$DEV_USER" "$HOME_DIR" "$0" TT_NOTIFY_BIN="$BIN" PATH="$TT_CALLER_PATH"
  fi
fi

echo "==> Claude Code hooks (merge into ${HOME_DIR}/.claude/settings.json)"
install -d ${OWNER_ARGS[@]+"${OWNER_ARGS[@]}"} "${HOME_DIR}/.claude"
SETTINGS="${HOME_DIR}/.claude/settings.json"
rewrite_claude_hooks() {
  local settings="$1" cmd="$2" opt="$3" tmp
  tmp=$(mktemp)
  if [ -f "$settings" ]; then
    jq --arg cmd "$cmd" --arg opt "$opt" '
      def is_old:
        (.command // "") | test("termtether-claude-notify");
      def rewrite:
        if type == "object" and has("command") and is_old then .command = $cmd
        elif type == "array" then map(rewrite)
        elif type == "object" then with_entries(.value |= rewrite)
        else . end;
      .hooks = ((.hooks // {}) | rewrite)
      | .hooks.Notification = (
          (.hooks.Notification // []) as $n
          | if ([ $n[]? | .. | objects | .command? // empty ] | index($cmd)) != null then $n
            else $n + [{hooks:[{type:"command", command:$cmd}]}] end)
      | .hooks.Stop = (
          (.hooks.Stop // []) as $n
          | if ([ $n[]? | .. | objects | .command? // empty ] | index($cmd)) != null then $n
            else $n + [{hooks:[{type:"command", command:$cmd}]}] end)
      | .hooks.PermissionRequest = (
          (.hooks.PermissionRequest // []) as $n
          | if ([ $n[]? | .. | objects | .command? // empty ] | index($cmd)) != null then $n
            else $n + [{hooks:[{type:"command", command:$cmd}]}] end)
      | .hooks.SessionEnd = (
          (.hooks.SessionEnd // []) as $n
          | if ([ $n[]? | .. | objects | .command? // empty ] | index($opt)) != null then $n
            else $n + [{hooks:[{type:"command", command:$opt}]}] end)
    ' "$settings" > "$tmp" && mv "$tmp" "$settings"
  else
    jq -n --arg cmd "$cmd" --arg opt "$opt" '{
      hooks: {
        Notification: [{hooks:[{type:"command", command:$cmd}]}],
        Stop: [{hooks:[{type:"command", command:$cmd}]}],
        PermissionRequest: [{hooks:[{type:"command", command:$cmd}]}],
        SessionEnd: [{hooks:[{type:"command", command:$opt}]}]
      }
    }' > "$settings"
  fi
}
rewrite_claude_hooks "$SETTINGS" "$CLAUDE_NOTIFY" "$AGENT_OPTION clear"
if [ "$(id -u)" = 0 ]; then
  chown "$DEV_USER:$DEV_USER" "$SETTINGS"
fi
echo "    settings.json hooks: $(jq -c '.hooks | keys' "$SETTINGS")"

"${BIN}/termtether-agent-hooks" install "$AGENT_HOOK" || echo "    (agent lifecycle hooks not installed; re-run to retry)"

echo "==> tmux notifiers (${HOME_DIR}/.tmux.conf)"
TMUXCONF="${HOME_DIR}/.tmux.conf"
NOTIFY_PROBLEM="$(tt_notify_bin_problem "$NOTIFY")"
[ -n "$NOTIFY_PROBLEM" ] || touch "$TMUXCONF"
BELL_CMD="run-shell \"${NOTIFY} Bell #{q:session_name}:#{q:window_name} default bell #{q:session_name}:#{window_index}\""
SILENCE_CMD="run-shell \"${NOTIFY} \\\"Session quiet\\\" #{q:session_name}:#{q:window_name}\\\" idle 20s\\\" default zzz #{q:session_name}:#{window_index}\""
BELL_HOOK="set-hook -g alert-bell '${BELL_CMD}'"
SILENCE_HOOK="set-hook -g alert-silence '${SILENCE_CMD}'"

repair_live_hooks() {
  command -v tmux >/dev/null 2>&1 || return 0
  local uid sock line hook idx cmd bin fixed=0
  local -a as=() socks=()
  if [ "$(id -u)" = 0 ]; then
    command -v runuser >/dev/null 2>&1 || { echo "    (no runuser: live tmux hooks not repaired — restart tmux or re-run as ${DEV_USER})"; return 0; }
    as=(runuser -u "$DEV_USER" --)
  fi
  uid="$(id -u "$DEV_USER")"
  if [ -n "${TT_TMUX_SOCKETS+x}" ]; then read -r -a socks <<< "$TT_TMUX_SOCKETS"
  else socks=("${TMUX_TMPDIR:-/tmp}/tmux-${uid}"/*); fi
  for sock in ${socks[@]+"${socks[@]}"}; do
    [ -S "$sock" ] || continue
    while IFS= read -r line; do
      [[ "$line" =~ ^(alert-bell|alert-silence)\[([0-9]{1,4})\]\ (.*)$ ]] || continue
      hook="${BASH_REMATCH[1]}"; idx="${BASH_REMATCH[2]}"; cmd="${BASH_REMATCH[3]}"
      [[ "$cmd" == *'#{window_name}'* || "$cmd" == *'#{session_name}'* ]] || continue
      [[ "$cmd" =~ ^run-shell[[:space:]]+\"?([A-Za-z0-9_./~-]*-notify)[[:space:]\"\\] ]] || continue
      bin="${BASH_REMATCH[1]}"
      if [ "$hook" = alert-bell ]; then
        cmd="run-shell \"${bin} Bell #{q:session_name}:#{q:window_name} default bell #{q:session_name}:#{window_index}\""
      else
        cmd="run-shell \"${bin} \\\"Session quiet\\\" #{q:session_name}:#{q:window_name}\\\" idle 20s\\\" default zzz #{q:session_name}:#{window_index}\""
      fi
      ${as[@]+"${as[@]}"} tmux -S "$sock" set-hook -g "${hook}[${idx}]" "$cmd" 2>/dev/null && fixed=$((fixed + 1))
    done < <(TMUX="" ${as[@]+"${as[@]}"} tmux -S "$sock" show-hooks -g 2>/dev/null)
  done
  [ "$fixed" -eq 0 ] || echo "    replaced ${fixed} unquoted notify hook(s) on running tmux server(s)"
}
if [ -n "$NOTIFY_PROBLEM" ]; then
  echo "    NOT writing the notify hooks into tmux.conf: ${NOTIFY_PROBLEM}."
  echo "    tmux bells and silence alerts will not ping your phone until the path is a plain word."
elif grep -q 'termtether-notify' "$TMUXCONF" 2>/dev/null; then
  if grep -q '/usr/local/bin/termtether-notify' "$TMUXCONF"; then
    tmp=$(mktemp)
    sed -e "s|/usr/local/bin/termtether-notify|${NOTIFY}|g" \
        "$TMUXCONF" > "$tmp" && mv "$tmp" "$TMUXCONF"
    echo "    updated leftover notify paths in tmux.conf"
  fi
  tmp=$(mktemp)
  TT_BELL_HOOK="$BELL_HOOK" TT_SILENCE_HOOK="$SILENCE_HOOK" awk '
    /^set-hook -g alert-bell .run-shell / && /-notify/ && index($0, "#{window_name}") { print ENVIRON["TT_BELL_HOOK"]; next }
    /^set-hook -g alert-silence .run-shell / && /-notify/ && index($0, "#{window_name}") { print ENVIRON["TT_SILENCE_HOOK"]; next }
    { print }' "$TMUXCONF" > "$tmp"
  if ! cmp -s "$tmp" "$TMUXCONF"; then
    cat "$tmp" > "$TMUXCONF"
    echo "    notify hooks now shell-quote window/session names"
  else
    echo "    tmux.conf already has termtether-notify"
  fi
  rm -f "$tmp"
else
  cat >> "$TMUXCONF" <<TMUX

# --- termtether notifications ---
# Ring the bell from any app => phone ping (low noise: only on actual bell char).
set -g monitor-bell on
set -g bell-action any
${BELL_HOOK}
# OPT-IN silence watch for the CURRENT window (arm it when you launch grok/codex/a long build):
#   prefix + e  -> toggle; pings when the window goes quiet 20s (agent likely waiting)
set -g visual-silence off
bind e if -F '#{monitor-silence}' 'setw monitor-silence 0 ; display "silence-watch OFF"' 'setw monitor-silence 20 ; display "silence-watch ON (20s)"'
${SILENCE_HOOK}
# --- end termtether ---
TMUX
  echo "    appended notify hooks to tmux.conf"
fi
if [ "$(id -u)" = 0 ] && [ -e "$TMUXCONF" ]; then
  chown "$DEV_USER:$DEV_USER" "$TMUXCONF"
fi
repair_live_hooks
echo "DONE. Reload tmux config in a running session with:  tmux source-file ${HOME_DIR}/.tmux.conf"

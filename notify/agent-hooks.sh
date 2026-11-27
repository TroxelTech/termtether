#!/usr/bin/env bash
# termtether-agent-hooks install <hook command> | remove | status
#
# Registers termtether-agent-hook (agent-hook.sh) in each installed agent CLI's own hook config, run as the
# box user (install-hooks.sh calls `install`):
#   Claude Code  ~/.claude/settings.json      merged: SessionStart, UserPromptSubmit, PreToolUse
#                                             (AskUserQuestion only), PermissionRequest, PostToolUse,
#                                             PostToolUseFailure, Notification, Stop, StopFailure, SessionEnd
#   Codex        ${CODEX_HOME:-~/.codex}/hooks.json   merged: SessionStart, UserPromptSubmit,
#                                             PermissionRequest, PostToolUse, Stop, Interrupt, SessionEnd
#   Grok         ~/.grok/hooks/termtether-agent.json  a file of its own: SessionStart, UserPromptSubmit,
#                                             PostToolUse, PostToolUseFailure, Notification, Stop,
#                                             StopFailure, StopCancelled, SessionEnd
# Codex and Grok are touched only when their config dir exists. A merged file keeps every entry that is not
# ours: ours is any handler whose command runs termtether-agent-hook, and only those are replaced or
# removed. A file is written only when its content changes, after a copy to
# <file>.termtether-bak-<UTC time> (0600); it is rewritten in place, so it keeps its owner and mode. Our
# entries are byte-identical on every run, so Codex's hash-pinned trust (/hooks) survives an update.
# A file that is not a JSON object is left alone and reported. `remove` takes out exactly our handlers
# (and the Grok file). The hook only observes: it prints nothing and never blocks or decides anything.
set -euo pipefail

MARK='termtether-agent-hook'
CLAUDE_EVENTS='SessionStart UserPromptSubmit PreToolUse:AskUserQuestion PermissionRequest PostToolUse PostToolUseFailure Notification Stop StopFailure SessionEnd'
CODEX_EVENTS='SessionStart UserPromptSubmit PermissionRequest PostToolUse Stop Interrupt SessionEnd'
GROK_EVENTS='SessionStart UserPromptSubmit PostToolUse PostToolUseFailure Notification Stop StopFailure StopCancelled SessionEnd'

op="${1:-}"
HOME_DIR="${HOME:?HOME is not set}"
CLAUDE_FILE="${HOME_DIR}/.claude/settings.json"
CODEX_DIR="${CODEX_HOME:-${HOME_DIR}/.codex}"
CODEX_FILE="${CODEX_DIR}/hooks.json"
GROK_DIR="${HOME_DIR}/.grok"
GROK_FILE="${GROK_DIR}/hooks/termtether-agent.json"

command -v jq >/dev/null 2>&1 || { echo "termtether-agent-hooks: jq is required" >&2; exit 1; }

# Our matcher groups for one harness, as a JSON object {Event: [group]}. Codex caps SessionEnd and
# Interrupt at 3 s; every other entry gets 10 s (the hook takes a few milliseconds).
ours_json() { # $1 = hook command, $2 = harness, $3 = event list
  local cmd="$1 $2" e name matcher out='{}'
  for e in $3; do
    name="${e%%:*}"; matcher=''
    [ "$e" != "$name" ] && matcher="${e#*:}"
    out="$(jq -c --arg n "$name" --arg m "$matcher" --arg c "$cmd" '
      .[$n] = [ (if $m != "" then {matcher:$m} else {} end)
                + {hooks:[{type:"command", command:$c,
                           timeout:(if $n == "SessionEnd" or $n == "Interrupt" then 3 else 10 end)}]} ]' <<<"$out")"
  done
  printf '%s\n' "$out"
}

# jq: drop our handlers everywhere, then the groups and events that are left empty by that.
STRIP='
  def ours: type == "object" and ((.command // "") | tostring | contains($mark));
  if (.hooks | type) == "object" then
    .hooks |= with_entries(
      if (.value | type) == "array" then
        .value |= map(
          if type == "object" and (.hooks | type) == "array" and any(.hooks[]; ours)
          then .hooks |= map(select(ours | not)) | select(.hooks | length > 0)
          else . end)
      else . end)
    | .hooks |= with_entries(select((.value | type) != "array" or (.value | length) > 0))
  else . end'

stamp() { date -u +%Y%m%dT%H%M%SZ; }

# Write $2 into $1 when it differs; back the old file up first.
write_if_changed() {
  local file="$1" new="$2"
  if [ -f "$file" ] && [ "$(jq -S . "$file")" = "$(jq -S . <<<"$new")" ]; then return 1; fi
  if [ -f "$file" ]; then
    local bak; bak="${file}.termtether-bak-$(stamp)"
    (umask 077; cp -p "$file" "$bak"); chmod 600 "$bak"
    printf '%s\n' "$new" > "$file"
  else
    (umask 077; printf '%s\n' "$new" > "$file")
  fi
  return 0
}

# True when the file is absent, empty, or a JSON object whose `hooks` (if any) is an object of arrays: the
# only shape this script edits. Anything else (a non-object file, `"hooks": [...]`, an event whose value
# is not a list) is left exactly as it is and reported, never replaced.
json_object_or_skip() { # $1 file
  [ ! -e "$1" ] && return 0
  [ -n "$(tr -d '[:space:]' < "$1" 2>/dev/null)" ] || return 0
  if [ "$(jq -r 'type' "$1" 2>/dev/null || true)" != object ]; then
    echo "    $1 is not a JSON object: left alone (add the hooks by hand, or fix the file and re-run)"
    return 1
  fi
  if ! jq -e '(.hooks == null) or ((.hooks | type) == "object" and ([.hooks[] | type] | all(. == "array")))' "$1" >/dev/null 2>&1; then
    echo "    $1 has a \"hooks\" value this script does not edit (not an object of lists): left alone (add the hooks by hand)"
    return 1
  fi
  return 0
}

merge_file() { # $1 file, $2 hook command, $3 harness, $4 events
  local file="$1" ours cur new
  json_object_or_skip "$file" || return 0
  mkdir -p "$(dirname "$file")"
  ours="$(ours_json "$2" "$3" "$4")"
  if [ -f "$file" ]; then cur="$(cat "$file")"; else cur='{}'; fi
  [ -n "$(tr -d '[:space:]' <<<"$cur")" ] || cur='{}'
  new="$(jq --arg mark "$MARK" --argjson ours "$ours" "$STRIP"'
    | .hooks = ((if (.hooks | type) == "object" then .hooks else {} end) as $h
        | reduce ($ours | to_entries[]) as $e ($h; .[$e.key] = ((.[$e.key] // []) + $e.value)))' <<<"$cur")"
  if write_if_changed "$file" "$new"; then
    echo "    $3: hooks written to $file"
    [ "$3" != codex ] || echo "    codex: Codex runs new or changed hooks only after you trust them: run /hooks in Codex once"
  else
    echo "    $3: $file already has the hooks"
  fi
}

strip_file() { # $1 file, $2 label
  local file="$1" new
  [ -f "$file" ] || return 0
  json_object_or_skip "$file" || return 0
  [ -n "$(tr -d '[:space:]' < "$file")" ] || return 0
  new="$(jq --arg mark "$MARK" "$STRIP" "$file")"
  if write_if_changed "$file" "$new"; then echo "    $2: hooks removed from $file"; fi
}

# Codex and Grok send "finished" and "needs you" notifications
# (agent-hook.sh) by default, the way Claude Code does. The first install that has Codex or Grok says so in
# one line, once per user (a marker in the hook's state dir); an owner who turned them off is not told.
NOTICE_DIR="${TT_AGENT_HOOK_DIR:-${HOME_DIR}/.local/state/termtether-agent-hooks}"
NOTICE_FILE="${NOTICE_DIR}/pushes-notice-shown"
pushes_notice() {
  [ -d "$CODEX_DIR" ] || [ -d "$GROK_DIR" ] || return 0
  [ -e "$NOTICE_FILE" ] && return 0
  local prefs="${TT_SHARED_TERM_DIR:-${HOME_DIR}/.config/termtether}/prefs.json" d v
  # Nor one whose operator turned them off in a product's site.env (agent-hook.sh site_env_pushes).
  for d in "${XDG_CONFIG_HOME:-${HOME_DIR}/.config}"/termtether "${XDG_CONFIG_HOME:-${HOME_DIR}/.config}"/termtether-*; do
    [ -f "$d/site.env" ] || continue
    v="$(sed -n 's/^[[:space:]]*\(export[[:space:]][[:space:]]*\)\{0,1\}TT_AGENT_PUSHES=//p' "$d/site.env" 2>/dev/null | tail -1 | tr -d " \t\"'" | tr '[:upper:]' '[:lower:]')"
    case "$v" in 0|off|false|no) return 0 ;; esac
  done
  if [ -f "$prefs" ] && [ "$(jq -r '.settings["notify.agentPushes"] | if . == false then "off" else "on" end' "$prefs" 2>/dev/null || echo on)" = off ]; then
    return 0
  fi
  echo "    New: Codex and Grok now notify you when they finish or need you, as Claude Code does. Turn off: Settings, \"Codex and Grok notifications\"."
  (umask 077; mkdir -p "$NOTICE_DIR" && : > "$NOTICE_FILE") 2>/dev/null || true
}

case "$op" in
  install)
    cmd="${2:-}"
    # The command goes into three configs as one word: an absolute path of plain characters.
    case "$cmd" in /*) ;; *) echo "usage: $0 install /abs/path/to/termtether-agent-hook" >&2; exit 2 ;; esac
    case "$cmd" in *[!A-Za-z0-9_./~+@-]*) echo "termtether-agent-hooks: hook path has a character that is not safe in a command" >&2; exit 2 ;; esac
    echo "==> agent lifecycle hooks (termtether-agent-hook)"
    merge_file "$CLAUDE_FILE" "$cmd" claude "$CLAUDE_EVENTS"
    if [ -d "$CODEX_DIR" ]; then
      merge_file "$CODEX_FILE" "$cmd" codex "$CODEX_EVENTS"
    fi
    if [ -d "$GROK_DIR" ]; then
      mkdir -p "$GROK_DIR/hooks"
      if write_if_changed "$GROK_FILE" "$(jq -n --argjson ours "$(ours_json "$cmd" grok "$GROK_EVENTS")" '{hooks:$ours}')"; then
        echo "    grok: hooks written to $GROK_FILE"
      else
        echo "    grok: $GROK_FILE already has the hooks"
      fi
    fi
    pushes_notice
    ;;
  remove)
    strip_file "$CLAUDE_FILE" claude
    strip_file "$CODEX_FILE" codex
    if [ -f "$GROK_FILE" ]; then rm -f "$GROK_FILE"; echo "    grok: removed $GROK_FILE"; fi
    ;;
  status)
    for f in "$CLAUDE_FILE" "$CODEX_FILE" "$GROK_FILE"; do
      n=0
      [ -f "$f" ] && n="$(jq --arg mark "$MARK" '[.. | objects | select(has("command")) | .command | tostring | select(contains($mark))] | length' "$f" 2>/dev/null || echo 0)"
      echo "$f: $n hook(s)"
    done
    ;;
  *) echo "usage: $0 install <hook command> | remove | status" >&2; exit 2 ;;
esac

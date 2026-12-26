#!/usr/bin/env bash
# termtether-agent-hooks install <hook command> | remove | status | claude-recheck
#
# Registers termtether-agent-hook (agent-hook.sh) in each installed agent CLI's own hook config, run as the
# box user (install-hooks.sh calls `install`):
#   Claude Code  ~/.claude/settings.json      merged: SessionStart, UserPromptSubmit, PreToolUse
#                                             (AskUserQuestion only), PermissionRequest, PostToolUse,
#                                             PostToolUseFailure, Notification, Stop, StopFailure, SessionEnd,
#                                             and Interrupt only on Claude Code 2.1.335 or later (claude_has_interrupt)
#   Codex        ${CODEX_HOME:-~/.codex}/hooks.json   merged: SessionStart, UserPromptSubmit,
#                                             PermissionRequest, PostToolUse, Stop, Interrupt, SessionEnd
#   Grok         ~/.grok/hooks/termtether-agent.json  a file of its own: SessionStart, UserPromptSubmit,
#                                             PostToolUse, PostToolUseFailure, Notification, Stop,
#                                             StopFailure, StopCancelled, SessionEnd
# Codex and Grok are touched only when their config dir exists. A merged file keeps every entry that is not
# ours: ours is any handler whose command runs termtether-agent-hook, and only those are replaced or
# removed. A file is written only when its content changes, after a copy to
# <file>.termtether-bak-<UTC time> (0600). The write is atomic and keeps the mode and any symlink, and it is
# dropped when the file changed meanwhile (write_if_changed). A file the user cannot write or does not own, or
# one with other hard links, is left alone and reported. Our entries are byte-identical on every run, so Codex's
# hash-pinned trust (/hooks) survives an update.
# A file that is not a JSON object is left alone and reported. `remove` takes out exactly our handlers
# (and the Grok file). The hook only observes: it prints nothing and never blocks or decides anything.
set -euo pipefail
# A write that is stopped leaves no temp file, and no backup of a file it did not change: bash runs the EXIT trap
# when a TERM ends it, too (3.2 included). The backup is let go of just before the rename, so a stop in the
# instant after it keeps the backup of the file that changed.
WRITE_TMP=''
WRITE_BAK=''
WRITE_WHY=''
trap 'rm -f ${WRITE_TMP:+"$WRITE_TMP"} ${WRITE_BAK:+"$WRITE_BAK"}' EXIT

MARK='termtether-agent-hook'
CLAUDE_EVENTS='SessionStart UserPromptSubmit PreToolUse:AskUserQuestion PermissionRequest PostToolUse PostToolUseFailure Notification Stop StopFailure SessionEnd'
# Claude Code's Interrupt exists from 2.1.335. An older one must never see it: before 2.1.101 an unknown hook event
# makes Claude Code ignore the whole settings.json, and from 2.1.101 it shows a warning at every start.
CLAUDE_EVENTS_2_1_335='Interrupt'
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

# Whether the installed Claude Code is 2.1.335 or later, from `claude --version` (`2.1.346 (Claude Code)`), parsed
# strictly. No claude, no answer within CLAUDE_VERSION_WAIT_S, a failing run, or any other output is "no": it is left
# out, the safe side. Every install asks again, so the next `termtether update` after an upgrade adds it, and one
# after a downgrade takes it out (merge_file replaces all of our entries). Between a downgrade and that update, the
# hook's Claude SessionStart runs `claude-recheck` (below), which takes it out once it sees a clear older version.
# A Claude Code before 2.1.101 ignores the whole settings.json, so no hook runs to do that: after a downgrade that
# far, run `termtether update`.
CLAUDE_VERSION_WAIT_S=10

# The claude binaries to ask, one per line. The one on the PATH is the one a shell runs, so when there is one it is
# the only answer. Otherwise every install place that has one: Claude Code's native and local installs, the npm
# prefix from the environment or ~/.npmrc, the usual npm-global, nvm, Volta and Bun places, and Homebrew's and
# /usr/local's bin (a launchd or cron PATH may have neither). With more than one, each must pass (fails closed).
claude_bins() {
  local b p seen=''
  b="$(command -v claude 2>/dev/null || true)"
  case "$b" in /*) [ -x "$b" ] && { printf '%s\n' "$b"; return 0; } ;; esac
  p="$(sed -n 's/^[[:space:]]*prefix[[:space:]]*=[[:space:]]*//p' "$HOME_DIR/.npmrc" 2>/dev/null | tail -n 1 | tr -d "\"'\r")" || p=''
  case "$p" in \~/*) p="$HOME_DIR/${p#\~/}" ;; /*) ;; *) p='' ;; esac
  for b in "$HOME_DIR/.local/bin/claude" "$HOME_DIR/.claude/local/claude" \
      ${NPM_CONFIG_PREFIX:+"$NPM_CONFIG_PREFIX/bin/claude"} ${npm_config_prefix:+"$npm_config_prefix/bin/claude"} \
      ${p:+"$p/bin/claude"} "$HOME_DIR/.npm-global/bin/claude" "$HOME_DIR/.npm-packages/bin/claude" \
      "$HOME_DIR"/.nvm/versions/node/*/bin/claude "$HOME_DIR/.volta/bin/claude" "$HOME_DIR/.bun/bin/claude" \
      "${TT_CLAUDE_SYSTEM_BIN:-/opt/homebrew/bin}/claude" "${TT_CLAUDE_SYSTEM_BIN:-/usr/local/bin}/claude"; do
    case "$b" in /*) ;; *) continue ;; esac
    [ -f "$b" ] && [ -x "$b" ] || continue
    case "$seen" in *"|$b|"*) continue ;; esac
    seen="$seen|$b|"
    printf '%s\n' "$b"
  done
}

# The first line `$1 --version` prints, given at most CLAUDE_VERSION_WAIT_S; empty when it fails. coreutils
# `timeout` kills the whole process group. Without it (macOS) a background watcher kills the probe's process group:
# job control (set -m, in bash 3.2 too) gives the probe a group of its own, so a wrapper that does not exec and the
# child it waits for both go. The output goes to a temp file, not a pipe, so a child left behind holding the output
# open cannot keep this waiting.
claude_version_line() {
  local bin="$1" tmp pid w out='' ok=''
  if command -v timeout >/dev/null 2>&1 && [ -z "${TT_CLAUDE_NO_TIMEOUT:-}" ]; then
    # head -n 1 keeps only the first line; output after a valid first line is ignored.
    # A run that was killed, or one that exited non-zero, gives nothing (pipefail).
    out="$(timeout -s KILL "$CLAUDE_VERSION_WAIT_S" "$bin" --version </dev/null 2>/dev/null | head -n 1)" || out=''
    printf '%s\n' "$out"
    return 0
  fi
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/tt-claude-version.XXXXXX" 2>/dev/null)" || return 0
  set -m
  "$bin" --version </dev/null >"$tmp/out" 2>/dev/null &
  pid=$!
  set +m
  # The watcher kills nothing once the probe was reaped (the `reaped` mark): its pid may be someone else's by then.
  ( trap 'kill "$s" 2>/dev/null; exit 0' TERM
    sleep "$CLAUDE_VERSION_WAIT_S" & s=$!
    wait "$s"
    [ -e "$tmp/reaped" ] || kill -KILL -- -"$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null ) </dev/null >/dev/null 2>&1 &
  w=$!
  # A run that was killed, or one that exited non-zero, gives nothing.
  if wait "$pid" 2>/dev/null; then ok=1; fi
  : > "$tmp/reaped"
  kill "$w" 2>/dev/null || true
  wait "$w" 2>/dev/null || true
  [ -z "$ok" ] || out="$(head -n 1 "$tmp/out")"
  rm -rf "$tmp"
  printf '%s\n' "$out"
}

# One word per claude binary: `yes` (2.1.335 or later), `old` (a clear version before that) or `unknown`.
claude_verdicts() {
  local bins bin out re maj min pat
  re='^([0-9]{1,4})\.([0-9]{1,4})\.([0-9]{1,6})( \(Claude Code\))?$'
  bins="$(claude_bins)"
  while IFS= read -r bin; do
    [ -n "$bin" ] || continue
    out="$(claude_version_line "$bin")" || out=''
    out="${out%$'\r'}"
    if ! [[ "$out" =~ $re ]]; then echo unknown; continue; fi
    maj=$((10#${BASH_REMATCH[1]})); min=$((10#${BASH_REMATCH[2]})); pat=$((10#${BASH_REMATCH[3]}))
    if [ "$maj" -gt 2 ] || { [ "$maj" -eq 2 ] && { [ "$min" -gt 1 ] || { [ "$min" -eq 1 ] && [ "$pat" -ge 335 ]; }; }; }; then
      echo yes
    else
      echo old
    fi
  done <<BINS
$bins
BINS
}

# Yes only when at least one claude was found and every one answered 2.1.335 or later.
claude_has_interrupt() {
  local v
  v="$(claude_verdicts)"
  [ -n "$v" ] || return 1
  case "$v" in *old*|*unknown*) return 1 ;; esac
  return 0
}

# What claude-recheck compares, so that it runs `--version` only after a binary changed: each binary's path, its
# symlink target (a native install's names the version), and the size and mtime of the file it resolves to. Then
# settings.json's owner, mode and link count, so that fixing a file the recheck could not replace (a chmod, a
# chown, a hard link removed) makes it look again. Empty when there is no claude.
claude_stamp() {
  local bins bin
  bins="$(claude_bins)"
  while IFS= read -r bin; do
    [ -n "$bin" ] || continue
    printf '%s>%s %s\n' "$bin" "$(readlink "$bin" 2>/dev/null || true)" \
      "$(stat -L -c '%s %Y' "$bin" 2>/dev/null || stat -L -f '%z %m' "$bin" 2>/dev/null || echo '?')"
  done <<BINS
$bins
BINS
  [ -n "$bins" ] || return 0
  printf 'settings %s\n' "$(stat -L -c '%u %a %h' "$CLAUDE_FILE" 2>/dev/null || stat -L -f '%u %Lp %l' "$CLAUDE_FILE" 2>/dev/null || echo '?')"
}

# Whether ~/.claude/settings.json has our Interrupt handler.
claude_file_has_interrupt() {
  [ -f "$CLAUDE_FILE" ] || return 1
  jq -e --arg mark "$MARK" '
    (.hooks | type) == "object" and (.hooks.Interrupt | type) == "array"
    and any(.hooks.Interrupt[]; type == "object" and (.hooks | type) == "array"
      and any(.hooks[]; type == "object" and ((.command // "") | tostring | contains($mark))))' \
    "$CLAUDE_FILE" >/dev/null 2>&1
}

# jq: drop our handler from Interrupt only, then the group and the event if that leaves them empty.
STRIP_INTERRUPT='
  def ours: type == "object" and ((.command // "") | tostring | contains($mark));
  .hooks.Interrupt |= map(
    if type == "object" and (.hooks | type) == "array" and any(.hooks[]; ours)
    then .hooks |= map(select(ours | not)) | select(.hooks | length > 0)
    else . end)
  | if (.hooks.Interrupt | length) == 0 then del(.hooks.Interrupt) else . end'

# The hook's Claude SessionStart runs this in the background. It does nothing unless our
# Interrupt entry is there, and runs `--version` only when a claude binary changed since the last clear answer. It
# takes out only our Interrupt handler, and only on a clear version before 2.1.335: no answer, odd output or no
# claude at all change nothing (the next update decides). It never adds Interrupt; the next update does that.
# The strip is computed from one read of the file, checked again after that read; when the file is not that read any
# more by the time of the write, nothing is written and the stamp is not saved, so the next session tries again. A
# file it may not replace (write_if_changed's 3) does save it: sessions ask again only after a binary changes or an
# install. A closed pane's SIGHUP does not stop it halfway.
claude_recheck() {
  local stamp v snap new rc=0
  trap '' HUP
  claude_file_has_interrupt || return 0
  json_object_or_skip "$CLAUDE_FILE" >/dev/null || return 0
  stamp="$(claude_stamp)"
  [ -n "$stamp" ] || return 0
  [ "$stamp" = "$(cat "$CLAUDE_STAMP_FILE" 2>/dev/null || true)" ] && return 0
  v="$(claude_verdicts)"
  case "$v" in
    *old*)
      snap="$(file_snapshot "$CLAUDE_FILE")"
      case "$snap" in +*) ;; *) return 0 ;; esac
      claude_file_has_interrupt && json_object_or_skip "$CLAUDE_FILE" >/dev/null || return 0
      new="$(jq --arg mark "$MARK" "$STRIP_INTERRUPT" <<<"${snap#+}")" || return 0
      write_if_changed "$CLAUDE_FILE" "$new" "$snap" || rc=$?
      # Changed meanwhile: the next session tries again. A file it may not replace: not until a binary changes.
      [ "$rc" != 2 ] || return 0 ;;
    *unknown*) return 0 ;;
  esac
  (umask 077; mkdir -p "$NOTICE_DIR" && printf '%s\n' "$stamp" > "$CLAUDE_STAMP_FILE") 2>/dev/null || true
}

# A file's content behind a `+`, or `-` when there is none: what write_if_changed compares.
file_snapshot() { if [ -e "$1" ]; then printf '+'; cat "$1"; else printf '%s' -; fi; }

# The file a path names, past any symlinks (a relative link is read from the link's directory); fails on a loop.
real_path() {
  local p="$1" l n=0
  while [ -L "$p" ]; do
    n=$((n + 1)); [ "$n" -le 40 ] || return 1
    l="$(readlink "$p")" || return 1
    case "$l" in /*) p="$l" ;; *) p="$(dirname "$p")/$l" ;; esac
  done
  printf '%s\n' "$p"
}

# A file's hard link count (1 when stat cannot tell).
link_count() { stat -c %h "$1" 2>/dev/null || stat -f %l "$1" 2>/dev/null || echo 1; }

# Write $2 into $1 when it differs from $3, the file_snapshot that $2 was made from; back the old file up first.
# Atomic: the new content goes into a temp file beside the real file (past any symlink, so a link stays a link),
# made as a copy of it so it keeps the mode, and is renamed over it, so a reader never sees a part-written file.
# Just before the rename the file is read again; when it differs from $3, someone changed it meanwhile and nothing
# is written. A rename could replace what a write in place could not, so it is refused for a file the user cannot
# write, or does not own (root may), and for one with other hard links (they would keep the old content).
# Returns 0 written, 1 unchanged, 2 not written this time (changed meanwhile, or a step failed), 3 not written and
# will not be until the user changes something (WRITE_WHY says what).
write_if_changed() {
  local file="$1" new="$2" snap="$3" real dir tmp bak=''
  WRITE_WHY=''
  case "$snap" in +*) [ "$(jq -S . <<<"${snap#+}" 2>/dev/null)" = "$(jq -S . <<<"$new")" ] && return 1 ;; esac
  real="$(real_path "$file")" || { WRITE_WHY='it is a symlink loop'; return 3; }
  dir="$(dirname "$real")"
  if [ ! -d "$dir" ]; then WRITE_WHY="its folder $dir is missing"; return 3; fi
  if [ ! -w "$dir" ]; then WRITE_WHY="its folder $dir is not writable"; return 3; fi
  if [ -e "$real" ]; then
    if [ ! -w "$real" ]; then WRITE_WHY="it is not writable"; return 3; fi
    if [ ! -O "$real" ] && [ "$EUID" != 0 ]; then WRITE_WHY="it belongs to another user"; return 3; fi
    if [ "$(link_count "$real")" != 1 ]; then WRITE_WHY="it has other hard links"; return 3; fi
  fi
  tmp="$(mktemp "${real}.tt-new.XXXXXX" 2>/dev/null)" || return 2
  WRITE_TMP="$tmp"
  if { [ ! -e "$real" ] || cp -p "$real" "$tmp"; } && { printf '%s\n' "$new" > "$tmp"; } 2>/dev/null; then
    if [ -e "$real" ]; then
      bak="${file}.termtether-bak-$(stamp)"
      # Never over an earlier backup from the same second (an install and the recheck after it); two writers in
      # the same instant may still share one, which holds the same content either way, and a stopped one may
      # remove it.
      [ ! -e "$bak" ] || bak="$(mktemp "${bak}.XXXXXX")" || bak=''
      WRITE_BAK="$bak"
      [ -n "$bak" ] && (umask 077; cp -p "$real" "$bak") && chmod 600 "$bak" || { rm -f "$tmp"; WRITE_TMP=''; return 2; }
    fi
    if [ "$(file_snapshot "$file")" = "$snap" ] && { WRITE_BAK=''; mv -f "$tmp" "$real"; }; then WRITE_TMP=''; return 0; fi
  fi
  rm -f "$tmp" ${bak:+"$bak"}
  WRITE_TMP=''; WRITE_BAK=''
  return 2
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

# What a write that write_if_changed refused says: $1 label, $2 file, $3 its return code.
not_written() {
  if [ "$3" = 3 ]; then echo "    $1: $2 left as it was: $WRITE_WHY (add the hooks by hand, or fix that and re-run)"
  else echo "    $1: $2 changed while this ran, or could not be written (check it and its folder are writable): left as it was"; fi
}

merge_file() { # $1 file, $2 hook command, $3 harness, $4 events
  local file="$1" ours snap cur new rc=0
  json_object_or_skip "$file" || return 0
  mkdir -p "$(dirname "$file")"
  ours="$(ours_json "$2" "$3" "$4")"
  snap="$(file_snapshot "$file")"
  case "$snap" in +*) cur="${snap#+}" ;; *) cur='{}' ;; esac
  [ -n "$(tr -d '[:space:]' <<<"$cur")" ] || cur='{}'
  new="$(jq --arg mark "$MARK" --argjson ours "$ours" "$STRIP"'
    | .hooks = ((if (.hooks | type) == "object" then .hooks else {} end) as $h
        | reduce ($ours | to_entries[]) as $e ($h; .[$e.key] = ((.[$e.key] // []) + $e.value)))' <<<"$cur")"
  write_if_changed "$file" "$new" "$snap" || rc=$?
  case "$rc" in
    0) echo "    $3: hooks written to $file"
       [ "$3" != codex ] || echo "    codex: Codex runs new or changed hooks only after you trust them: run /hooks in Codex once" ;;
    1) echo "    $3: $file already has the hooks" ;;
    *) not_written "$3" "$file" "$rc" ;;
  esac
  case "$rc" in 0|1) record_install "$3" "$2" ;; esac
}

# The hook command an install left in a harness's file, one line in the hook's state dir. doctor and Settings read it
# (box-mcp-register.mjs agentHooksCheck): hooks that were there at install and are gone now were taken out by
# something else. Best effort: a record that cannot be written only loses that one sentence.
record_install() { # $1 harness, $2 hook command
  (umask 077; mkdir -p "$NOTICE_DIR" && printf '%s\n' "$2" > "$NOTICE_DIR/$1-hooks-installed") 2>/dev/null || true
}

strip_file() { # $1 file, $2 label
  local file="$1" snap new rc=0
  [ -f "$file" ] || return 0
  json_object_or_skip "$file" || return 0
  snap="$(file_snapshot "$file")"
  [ -n "$(tr -d '[:space:]' <<<"${snap#?}")" ] || return 0
  new="$(jq --arg mark "$MARK" "$STRIP" <<<"${snap#?}")"
  write_if_changed "$file" "$new" "$snap" || rc=$?
  case "$rc" in 0) echo "    $2: hooks removed from $file" ;; 1) ;; *) not_written "$2" "$file" "$rc" ;; esac
}

# Codex and Grok send "finished" and "needs you" notifications
# (agent-hook.sh) by default, the way Claude Code does. The first install that has Codex or Grok says so in
# one line, once per user (a marker in the hook's state dir); an owner who turned them off is not told.
NOTICE_DIR="${TT_AGENT_HOOK_DIR:-${HOME_DIR}/.local/state/termtether-agent-hooks}"
NOTICE_FILE="${NOTICE_DIR}/pushes-notice-shown"
CLAUDE_STAMP_FILE="${NOTICE_DIR}/claude-version-stamp"   # claude_recheck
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
    claude_events="$CLAUDE_EVENTS"
    # This install decides afresh, so claude-recheck's next run asks `--version` again.
    rm -f "$CLAUDE_STAMP_FILE" 2>/dev/null || true
    if claude_has_interrupt; then claude_events="$claude_events $CLAUDE_EVENTS_2_1_335"; fi
    merge_file "$CLAUDE_FILE" "$cmd" claude "$claude_events"
    if [ -d "$CODEX_DIR" ]; then
      merge_file "$CODEX_FILE" "$cmd" codex "$CODEX_EVENTS"
    fi
    if [ -d "$GROK_DIR" ]; then
      mkdir -p "$GROK_DIR/hooks"
      rc=0
      write_if_changed "$GROK_FILE" "$(jq -n --argjson ours "$(ours_json "$cmd" grok "$GROK_EVENTS")" '{hooks:$ours}')" \
        "$(file_snapshot "$GROK_FILE")" || rc=$?
      case "$rc" in
        0) echo "    grok: hooks written to $GROK_FILE" ;;
        1) echo "    grok: $GROK_FILE already has the hooks" ;;
        *) not_written grok "$GROK_FILE" "$rc" ;;
      esac
      case "$rc" in 0|1) record_install grok "$cmd" ;; esac
    fi
    pushes_notice
    ;;
  remove)
    rm -f "$NOTICE_DIR/claude-hooks-installed" "$NOTICE_DIR/codex-hooks-installed" "$NOTICE_DIR/grok-hooks-installed" 2>/dev/null || true
    strip_file "$CLAUDE_FILE" claude
    strip_file "$CODEX_FILE" codex
    if [ -f "$GROK_FILE" ]; then rm -f "$GROK_FILE"; echo "    grok: removed $GROK_FILE"; fi
    ;;
  claude-recheck) claude_recheck || true ;;
  status)
    for f in "$CLAUDE_FILE" "$CODEX_FILE" "$GROK_FILE"; do
      n=0
      [ -f "$f" ] && n="$(jq --arg mark "$MARK" '[.. | objects | select(has("command")) | .command | tostring | select(contains($mark))] | length' "$f" 2>/dev/null || echo 0)"
      echo "$f: $n hook(s)"
    done
    ;;
  *) echo "usage: $0 install <hook command> | remove | status | claude-recheck" >&2; exit 2 ;;
esac

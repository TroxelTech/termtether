#!/usr/bin/env bash
pane="$1"; tr="$2"; pidf="$3"; own_ppid="${4:-}"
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
tt_transcript_ok "$tr" || exit 0   # the hook checks too; this is the process that uses it
tt_drop_own_pidfile() {
  local own=''
  read -r own 2>/dev/null < "$pidf"
  if [ "$own" = "$$" ]; then rm -f "$pidf"; fi
}
trap tt_drop_own_pidfile EXIT
echo $$ > "$pidf"
if [ -z "$own_ppid" ]; then
  own_ppid="$(tmux display-message -p -t "$pane" '#{pane_pid}' 2>/dev/null || true)"
fi
[ -n "$own_ppid" ] || exit 0

store_dir="$HOME/.config/termtether/autonames"
mkdir -p "$store_dir" 2>/dev/null || true
key="$(basename "$tr" .jsonl 2>/dev/null)"
store="$store_dir/$key"

wname() { tmux display-message -p -t "$pane" '#{window_name}' 2>/dev/null; }
is_generic() {
  local n="$1" cmd
  [ -z "$n" ] && return 0
  cmd="$(tmux display-message -p -t "$pane" '#{pane_current_command}' 2>/dev/null)"
  [ "$n" = "$cmd" ] && return 0
  case "$n" in
    bash|-bash|sh|zsh|-zsh|fish|login|tmux|node|claude|codex|grok|dev|"") return 0 ;;
  esac
  return 1
}
read_title() {
  [ -f "$tr" ] || return 0
  local ct at
  ct="$(grep -e '"type":"custom-title"' -- "$tr" 2>/dev/null | tail -1 | jq -r '.customTitle // empty' 2>/dev/null)"
  at="$(grep -e '"type":"ai-title"'     -- "$tr" 2>/dev/null | tail -1 | jq -r '.aiTitle // empty'     2>/dev/null)"
  printf '%s' "${ct:-$at}"
}
clean_title() { printf '%s' "$1" | tr '\n\t' '  ' | tr -d '[:cntrl:]' | sed 's/^ *//;s/ *$//' | cut -c1-48; }
tmux_literal() { printf '%s' "$1" | sed -E 's/(#+)([^[#]|$)/\1\1\2/g'; }

start_name="$(wname)"
recorded="$(cat "$store" 2>/dev/null || true)"
[ -z "$recorded" ] && recorded="$(tmux show -wqv -t "$pane" @termtether_autoname 2>/dev/null || true)"  # in-server fallback
lasttitle=""
manual=0

if [ -n "$recorded" ] && [ "$start_name" = "$recorded" ]; then
  lasttitle="$(read_title)"   # name is exactly what we last set -> keep syncing; don't re-rename to the same thing
elif is_generic "$start_name"; then
  :                           # fresh/default name -> allowed to auto-name
else
  manual=1                    # a meaningful name we didn't set (custom, incl. one restored by resurrect) -> back off
fi

misses=0
max_misses="${TERMTETHER_TITLEWATCH_MAX_MISSES:-40}"
while true; do
  if live="$(tmux list-panes -a -F '#{pane_id} #{pane_pid}' 2>/dev/null)" && [ -n "$live" ]; then
    misses=0
    printf '%s\n' "$live" | grep -qx -- "$pane $own_ppid" || break
    [ -e "$pidf" ] || ( set -C; echo "$$" > "$pidf" ) 2>/dev/null || true
  else
    misses=$((misses + 1))
    [ "$misses" -lt "$max_misses" ] || break
    sleep "${TERMTETHER_TITLEWATCH_POLL:-3}"
    continue
  fi

  if [ "$manual" = "0" ]; then
    cur="$(wname)"
    ours="$(tmux show -wqv -t "$pane" @termtether_autoname 2>/dev/null || true)"
    [ -z "$ours" ] && ours="$recorded"
    if [ -n "$ours" ]; then
      [ "$cur" != "$ours" ] && manual=1          # the name we set changed -> user renamed it
    else
      [ "$cur" != "$start_name" ] && manual=1     # renamed before we ever auto-named it
    fi
  fi

  if [ "$manual" = "0" ] && [ -f "$tr" ]; then
    title="$(read_title)"                         # prefer the user's /rename title, else Claude's auto title
    if [ -n "$title" ] && [ "$title" != "$lasttitle" ]; then
      clean="$(clean_title "$title")"
      if tmux rename-window -t "$pane" "$(tmux_literal "$clean")" 2>/dev/null; then
        tmux set -w -t "$pane" @termtether_autoname "$clean" 2>/dev/null   # remember what we set (in-server)
        printf '%s' "$clean" > "$store" 2>/dev/null || true          # ...and durably (survives restarts)
        recorded="$clean"
        lasttitle="$title"
      fi
    fi
  fi
  sleep "${TERMTETHER_TITLEWATCH_POLL:-3}"
done

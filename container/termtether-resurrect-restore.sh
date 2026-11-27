#!/usr/bin/env bash
dir="$(tmux show -gv @resurrect-dir 2>/dev/null)"
case "$dir" in "~"*) dir="$HOME${dir#\~}";; esac
[ -n "$dir" ] || dir="$HOME/.local/share/tmux/resurrect"
mkdir -p "$dir" 2>/dev/null || true
map="$dir/termtether-claude.map"
outcome="$dir/termtether-restore-outcome.json"
history="$dir/termtether-restore-history.jsonl"
projects="$HOME/.claude/projects"
codex_sessions="${CODEX_HOME:-$HOME/.codex}/sessions"
grok_sessions="${GROK_HOME:-$HOME/.grok}/sessions"
at="$(date -u +%FT%TZ)"

READY_WAIT="${TT_RESTORE_READY_WAIT:-20}"      # for an idle shell in each pane
VERIFY_WAIT="${TT_RESTORE_VERIFY_WAIT:-30}"    # for claude to be in front after the command is typed
VERIFY_HOLD_MS="${TT_RESTORE_VERIFY_HOLD_MS:-2000}"   # ...and to have stayed there this long
POLL="${TT_RESTORE_POLL:-0.5}"
MAX_AGE="${TT_RESTORE_MAX_AGE:-300}"

lost_json=""
lost_seen=$'\n'
json_str() {
  local s="${1//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="$(printf '%s' "$s" | tr -d '[:cntrl:]')"
  printf '"%s"' "$s"
}
note_lost() {
  local sess="${1%:*}"
  case "$lost_seen" in *$'\n'"$sess"$'\n'*) return;; esac
  lost_seen="$lost_seen$sess"$'\n'
  [ -n "$lost_json" ] && lost_json="$lost_json,"
  lost_json="$lost_json$(json_str "$sess")"
}
restore_age=-1   # seconds the parent restore.sh has run; -1 = unknown
write_outcome() {
  local tmp="$outcome.tmp.$$" line
  line="$(printf '{"at":"%s","kind":"conversation-resume","platform":"linux","verified":true,"mapEntries":%s,"resumed":%s,"skippedMissingPane":%s,"skippedMissingTranscript":%s,"failed":%s,"notReady":%s,"unverified":%s,"stale":%s,"restoreAgeS":%s,"note":"%s","lostSessions":[%s],"codexEntries":%s,"codexResumed":%s,"grokEntries":%s,"grokResumed":%s}' \
    "$at" "$1" "$2" "$3" "$4" "$5" "${7:-0}" "${8:-0}" "${9:-0}" "$restore_age" "$6" "$lost_json" "${codex_entries:-0}" "${codex_resumed:-0}" "${grok_entries:-0}" "${grok_resumed:-0}")"
  printf '%s\n' "$line" > "$tmp" && mv -f "$tmp" "$outcome"
  printf '%s\n' "$line" >> "$history"
  if [ "$(wc -l < "$history" 2>/dev/null || echo 0)" -gt 400 ]; then
    local size
    size="$(wc -c < "$history" | tr -d ' ')"
    { head -c "$size" "$history" | tail -n 200; tail -c +"$((size + 1))" "$history"; } > "$history.tmp.$$" \
      && mv -f "$history.tmp.$$" "$history"
  fi
}

if [ ! -f "$map" ]; then
  write_outcome 0 0 0 0 0 "no-map" 0 0
  exit 0
fi

logf="$dir/termtether-claude.log"
log() { printf '%s resurrect-restore: %s\n' "$(date -u +%FT%TZ)" "$*" >> "$logf" 2>/dev/null; }
now_ms() {
  local t="${EPOCHREALTIME:-}"
  if [ -n "$t" ]; then t="${t//[.,]/}"; printf '%s' "$((10#$t / 1000))"; else date +%s%3N; fi
}
fg_cmd() { tmux display-message -p -t "$1" '#{pane_current_command}' 2>/dev/null; }
is_shell() {
  case "${1#-}" in
    bash|zsh|sh|dash|fish|ksh|mksh|tcsh|csh) return 0 ;;
  esac
  [ -n "${SHELL:-}" ] && [ "${1#-}" = "${SHELL##*/}" ]
}
screen_sum() { tmux capture-pane -p -t "$1" 2>/dev/null | cksum; }
resume_cmd() {
  case "$1" in
    codex) printf 'codex resume %s' "$2" ;;
    grok) printf 'grok --resume %s' "$2" ;;
    *) printf 'claude --resume %s' "$2" ;;
  esac
}
is_agent_fg() {
  if [ "$1" = codex ]; then case "$2" in codex|node) return 0 ;; esac; return 1; fi
  [ "$2" = "$1" ]
}

panes="$(tmux list-panes -a -F '#{session_name}:#{window_index}.#{pane_index}' 2>/dev/null)"
map_entries=0
tgt=(); sids=(); agents=(); state=(); last=(); seen=()
codex_entries=0; codex_resumed=0; grok_entries=0; grok_resumed=0
resumed=0
skip_pane=0
skip_transcript=0
failed=0

while read -r line; do
  [ -n "$line" ] || continue
  sid="${line##* }"
  target="${line% *}"
  agent=claude
  case "$target" in
    *" codex") agent=codex; target="${target% codex}" ;;
    *" grok") agent=grok; target="${target% grok}" ;;
  esac
  [ -n "$target" ] && [ -n "$sid" ] && [ "$target" != "$sid" ] || continue
  map_entries=$((map_entries + 1))
  [ "$agent" = codex ] && codex_entries=$((codex_entries + 1))
  [ "$agent" = grok ] && grok_entries=$((grok_entries + 1))
  if ! printf '%s\n' "$panes" | grep -qxF "$target"; then
    skip_pane=$((skip_pane + 1))
    note_lost "$target"
    continue
  fi
  if ! [[ "$sid" =~ ^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$ ]]; then
    skip_transcript=$((skip_transcript + 1))
    continue
  fi
  if [ "$agent" = codex ]; then
    found="$(find "$codex_sessions" -name "rollout-*-$sid.jsonl" -print -quit 2>/dev/null)"
  elif [ "$agent" = grok ]; then
    found="$(find "$grok_sessions" -mindepth 2 -maxdepth 2 -type d -name "$sid" -print -quit 2>/dev/null)"
  else
    found="$(find "$projects" -name "$sid.jsonl" -print -quit 2>/dev/null)"
  fi
  if [ -z "$found" ]; then
    skip_transcript=$((skip_transcript + 1))
    continue
  fi
  dup=0
  for t in "${tgt[@]}"; do [ "$t" = "$target" ] && dup=1 && break; done
  if [ "$dup" = 1 ]; then log "$target: a second map entry ($agent $sid) — ignored, one resume per pane"; continue; fi
  tgt+=("$target"); sids+=("$sid"); agents+=("$agent"); state+=(wait); last+=(""); seen+=(0)
done < "$map"

parent_restore_age() {
  local pid="$PPID" et base
  local -a argv=()
  if [ -r "/proc/$pid/cmdline" ]; then
    mapfile -d '' -t argv < "/proc/$pid/cmdline" 2>/dev/null
  else
    read -r -a argv <<< "$(ps -o args= -p "$pid" 2>/dev/null)"
  fi
  local hit=0 suffix='/tmux-resurrect/scripts/restore.sh'
  if [[ "${argv[0]:-}" == *"$suffix" ]]; then hit=1
  else
    base="${argv[0]:-}"; base="${base##*/}"
    if { [ "$base" = bash ] || [ "$base" = sh ]; } && [[ "${argv[1]:-}" == *"$suffix" ]]; then hit=1; fi
  fi
  [ "$hit" = 1 ] || return 1
  et="$(ps -o etimes= -p "$pid" 2>/dev/null | tr -d '[:space:]')"
  [[ "$et" =~ ^[0-9]+$ ]] || return 1
  printf '%s' "$et"
}
if [[ "${TT_RESTORE_AGE_S:-}" =~ ^[0-9]+$ ]]; then
  restore_age="$TT_RESTORE_AGE_S"
elif a="$(parent_restore_age)"; then
  restore_age="$a"
else
  log "restore age unknown (parent is not tmux-resurrect restore.sh) — not checked"
fi
n=${#tgt[@]}
if [ "$restore_age" -ge 0 ] && [ "$restore_age" -gt "$MAX_AGE" ] && [ "$n" -gt 0 ]; then
  stale=0
  for ((i = 0; i < n; i++)); do
    state[i]=stale; stale=$((stale + 1)); failed=$((failed + 1)); note_lost "${tgt[i]}"
  done
  log "restore finished ${restore_age}s after it started (limit ${MAX_AGE}s): typed nothing into ${n} pane(s) — they may be in use now"
  write_outcome "$map_entries" 0 "$skip_pane" "$skip_transcript" "$failed" "stale" 0 0 "$stale"
  exit 0
fi

not_ready=0; unverified=0
deadline=$(( $(now_ms) + READY_WAIT * 1000 ))
while :; do
  left=0
  for ((i = 0; i < n; i++)); do
    [ "${state[i]}" = wait ] || continue
    left=$((left + 1))
    if ! is_shell "$(fg_cmd "${tgt[i]}")"; then last[i]=""; continue; fi
    sum="$(screen_sum "${tgt[i]}")"
    if [ -z "${last[i]}" ] || [ "$sum" != "${last[i]}" ]; then last[i]="$sum"; continue; fi
    if tmux send-keys -t "${tgt[i]}" "$(resume_cmd "${agents[i]}" "${sids[i]}")" Enter; then
      state[i]=sent
    else
      state[i]=failed; failed=$((failed + 1)); note_lost "${tgt[i]}"
      log "${tgt[i]}: send-keys refused — not resumed"
    fi
  done
  [ "$left" -gt 0 ] && [ "$(now_ms)" -lt "$deadline" ] || break
  sleep "$POLL"
done
for ((i = 0; i < n; i++)); do
  [ "${state[i]}" = wait ] || continue
  state[i]=notready; not_ready=$((not_ready + 1)); failed=$((failed + 1)); note_lost "${tgt[i]}"
  log "${tgt[i]}: no idle shell within ${READY_WAIT}s (foreground: $(fg_cmd "${tgt[i]}" | tr -d '[:cntrl:]')) — did not type $(resume_cmd "${agents[i]}" "${sids[i]}")"
done

deadline=$(( $(now_ms) + VERIFY_WAIT * 1000 ))
while :; do
  left=0
  for ((i = 0; i < n; i++)); do
    [ "${state[i]}" = sent ] || continue
    left=$((left + 1))
    if ! is_agent_fg "${agents[i]}" "$(fg_cmd "${tgt[i]}")"; then seen[i]=0; continue; fi
    t="$(now_ms)"
    [ "${seen[i]}" != 0 ] || seen[i]="$t"
    if [ $((t - seen[i])) -ge "$VERIFY_HOLD_MS" ]; then
      state[i]=ok; resumed=$((resumed + 1)); left=$((left - 1))
      [ "${agents[i]}" = codex ] && codex_resumed=$((codex_resumed + 1))
      [ "${agents[i]}" = grok ] && grok_resumed=$((grok_resumed + 1))
    fi
  done
  [ "$left" -gt 0 ] && [ "$(now_ms)" -lt "$deadline" ] || break
  sleep "$POLL"
done
for ((i = 0; i < n; i++)); do
  [ "${state[i]}" = sent ] || continue
  unverified=$((unverified + 1)); failed=$((failed + 1)); note_lost "${tgt[i]}"
  log "${tgt[i]}: typed $(resume_cmd "${agents[i]}" "${sids[i]}") but ${agents[i]} was not in the foreground within ${VERIFY_WAIT}s (foreground: $(fg_cmd "${tgt[i]}" | tr -d '[:cntrl:]'))"
done

write_outcome "$map_entries" "$resumed" "$skip_pane" "$skip_transcript" "$failed" "ok" "$not_ready" "$unverified"

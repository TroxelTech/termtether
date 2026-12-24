#!/usr/bin/env bash
set -u
exec 1>/dev/null 2>/dev/null

[ -n "${TT_TTS:-}" ] && exit 0
harness="${1:-}"
case "$harness" in claude|codex|grok) ;; *) exit 0 ;; esac
[ -n "${GROK_HOOK_EVENT:-}" ] && [ "$harness" != grok ] && exit 0
pane="${TMUX_PANE:-}"
[ -n "${TMUX:-}" ] || exit 0
case "$pane" in %[0-9]*) ;; *) exit 0 ;; esac
case "${pane#%}" in *[!0-9]*) exit 0 ;; esac
command -v jq >/dev/null 2>&1 || exit 0
command -v tmux >/dev/null 2>&1 || exit 0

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
      found = ""; near = ""
      p = start; hops = 0
      while (p != "" && p + 0 > 1 && (p in args) && hops < 64) {
        w = who(args[p])
        if (w == "|") break
        if (w != "") { if (near == "") near = " " p; if (mode != "pane") found = w }
        if (p + 0 == stop + 0) break
        p = pp[p]; hops++
      }
      if (mode == "pane") {
        # Breadth first from the pane process: the first agent found is the shallowest.
        if (!(stop in args)) { print near; exit }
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
      }
      print found near
    }' 2>/dev/null || true
}

tt_proc_id() {
  local pid="$1" boot='' st='' f
  proc=''
  case "$pid" in ''|*[!0-9]*) return 0 ;; esac
  { read -r boot < /proc/sys/kernel/random/boot_id && read -r st < "/proc/$pid/stat"; } 2>/dev/null || return 0
  read -r -a f <<< "${st##*) }"
  case "${f[19]:-}" in ''|*[!0-9]*) return 0 ;; esac
  proc="$boot $pid ${f[19]}"
}

STATE_DIR="${TT_AGENT_HOOK_DIR:-${HOME}/.local/state/termtether-agent-hooks}"
EVENTS_MAX=1048576       # events.jsonl rotates to events.jsonl.1 past this
LAST_MAX=65536           # last/<n>.txt cap
HEARTBEAT_MS=10000       # a tool-use heartbeat while already working is recorded at most this often

ev="$(head -c 4194304 2>/dev/null || true)"
fields="$(printf '%s' "$ev" | jq -r '
  def tok: tostring | gsub("[^A-Za-z0-9._:-]"; "") | .[0:64];
  [ (.hook_event_name // "" | tok),
    (.notification_type // .notificationType // "" | tok),
    (.session_id // .sessionId // "" | tok),
    (.turn_id // .promptId // "" | tok),
    (if (.subagentType // .subagent_type // "") != "" then "sub" else "" end),
    ((.tool_name // .toolName // "") | tok),
    (((.prompt // "") | tostring | capture("\\[tt-task (?<t>T-[0-9a-f]{6,12}) from %[0-9]{1,6}\\]")? | .t) // ""),
    (.source // "" | tok),
    (.error // "" | tok),
    (.tt_resets_at // "" | tok),
    (.tt_seen_ts // "" | tok),
    (.reason // "" | tok),
    # prompt_id from Claude Code (a UUID): the user prompt a Claude event belongs to. Only hex and dashes,
    # so it can go into a tmux format below.
    (.prompt_id // "" | tostring | if test("^[0-9A-Fa-f-]{8,64}$") then . else "" end),
    # A prompt nobody typed: one the CLI wrote (<task-notification>, a message from another session) opens with a tag,
    # and a notice line from the box with [tt-fleet].
    (if (.prompt // "" | tostring | test("^\\s*(<[a-z]+(-[a-z]+)*[ >]|\\[tt-fleet\\])")) then "auto" else "" end)
  ] | join("\u001f")' 2>/dev/null)" || exit 0
IFS=$'\037' read -r event ntype session turn sub tool task src err resets seen reason prompt auto <<EOF
$fields
EOF
[ -n "$event" ] || exit 0
[ -n "$sub" ] && exit 0

if [ "$harness" = claude ]; then
  # shellcheck source=termtether-product-dirs.sh
  . "$(CDPATH="" cd -- "$(dirname -- "$0")" && pwd)/termtether-product-dirs.sh" && tt_question_event "${pane#%}" "$event" "$ntype" "$ev"
fi

kind=''
case "$event" in
  SessionStart) kind='session-start' ;;
  UserPromptSubmit) kind='prompt-submitted' ;;
  PostToolUse|PostToolUseFailure) kind=working ;;
  PermissionRequest) kind='needs-approval' ;;
  PreToolUse) [ "$tool" = AskUserQuestion ] && kind='waiting-input' ;;
  Stop|StopCancelled|Interrupt) kind=finished ;;
  StopFailure) kind=failed ;;
  SessionEnd) kind='session-end' ;;
  Notification)
    case "$ntype" in
      permission_prompt) kind='needs-approval' ;;
      elicitation_dialog|elicitation_url_dialog) kind='waiting-input' ;;
      idle_prompt) kind=finished ;;
      quota_auto_resume_fired) kind=working ;;
    esac ;;
esac
[ -n "$kind" ] || exit 0

case "$kind" in
  session-start|finished|failed) state=idle ;;
  prompt-submitted|working) state=working ;;
  needs-approval|waiting-input) state="$kind" ;;
  session-end) state=ended ;;
esac

if [ "$harness:$kind" = claude:session-start ] && [ "$src" != compact ]; then
  hooks_sh="${0%/*}/termtether-agent-hooks"
  [ -f "$hooks_sh" ] || hooks_sh="${0%/*}/agent-hooks.sh"
  if [ -f "$hooks_sh" ]; then ( bash "$hooks_sh" claude-recheck </dev/null >/dev/null 2>&1 & ); fi
fi

now_ms() {
  case "${TT_AGENT_HOOK_NOW_MS:-}" in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]) printf '%s\n' "$TT_AGENT_HOOK_NOW_MS"; return ;;
  esac
  local t="${EPOCHREALTIME:-}"
  if [ -n "$t" ]; then t="${t/,/.}"; printf '%s%s\n' "${t%.*}" "$(printf '%s000' "${t#*.}" | cut -c1-3)"; return; fi
  printf '%s000\n' "$(date +%s)"
}
ts="$(now_ms)"
case "$ts" in ''|*[!0-9]*) exit 0 ;; esac

prev="$(tmux display-message -p -t "$pane" '#{@tt_agent_state}|#{@tt_agent_ts}|#{@tt_agent_turn}|#{@tt_agent_session}|#{session_id}|#{window_id}|#{window_index}|#{pid}|#{pane_pid}|#{@tt_agent_limit}|#{session_name}' 2>/dev/null)" || exit 0
IFS='|' read -r pstate pts pturn psession tsess twin twidx tpid ppid_pane plimit wsname <<EOF
$prev
EOF
was="$pts"      # what the checked write below expects to find
case "$pts" in ''|*[!0-9]*) was=''; pts=0 ;; esac
ts0="$ts"
if [ "$ts" -le "$pts" ] && [ $((pts - ts)) -lt 1000 ]; then ts=$((pts + 1)); fi

compact=''
if [ "$kind" = session-start ] && [ "$src" = compact ]; then
  compact=1
  case "$pstate" in idle|working|needs-approval|waiting-input) state="$pstate" ;; esac
fi

if [ "$harness" = grok ] && [ -n "$turn" ] && [ -n "$pturn" ] && [ "$turn" != "$pturn" ]; then
  case "$kind" in finished|failed) exit 0 ;; esac
fi
if [ "$event" = Notification ] && [ "$kind" = finished ]; then
  case "$pstate" in needs-approval|waiting-input|limited|idle|ended) exit 0 ;; esac
fi
intr=''
[ "$harness:$event" = claude:Interrupt ] && intr=1
if [ "$kind" = working ] && [ "$pstate" = working ] && [ $((ts - pts)) -lt "$HEARTBEAT_MS" ]; then
  exit 0
fi

if [ "$harness" = codex ]; then outer="$(tt_outer_agent "$ppid_pane" pane)"; else outer="$(tt_outer_agent "$ppid_pane")"; fi
case "$outer" in *' '*) agent_pid="${outer##* }" ;; *) agent_pid='' ;; esac
outer="${outer%% *}"
case "$outer" in
  "$harness"|'?') ;;
  '') [ "$harness" = claude ] && exit 0 ;;
  *) exit 0 ;;
esac

LIMIT_MAX_S=3456000      # 40 days: a later reset time is not one
usage_limit() {
  local now=$((ts / 1000)) at='' file i
  case "$harness:$err" in
    codex:usage_limit_exceeded) at="$resets" ;;
    claude:rate_limit)
      file="$(printf '%s' "$ev" | jq -r '.transcript_path // "" | strings' 2>/dev/null)"
      case "$file" in /*.jsonl) ;; *) return 0 ;; esac
      for i in 1 2 3 4 5 6; do
        [ -f "$file" ] || return 0
        at="$(tail -c 262144 "$file" 2>/dev/null | jq -Rrn --argjson now "$now" --arg s "$session" '
          [ inputs | fromjson? | objects
            | select(.isApiErrorMessage == true and .error == "rate_limit" and .sessionId == $s and .isSidechain != true)
            | select((try (.timestamp | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601) catch 0) >= $now - 60)
          ] | last | .quotaLimits? | objects | select(.status == "rejected") | .resetsAt | numbers | floor' 2>/dev/null)"
        [ -n "$at" ] && break
        [ "$i" = 6 ] || sleep 0.2 2>/dev/null || break
      done ;;
  esac
  case "$at" in ''|*[!0-9]*|???????????*) return 0 ;; esac
  [ "$at" -gt "$now" ] && [ "$at" -le $((now + LIMIT_MAX_S)) ] && printf '%s' "$at"
}
limit=''
[ "$kind" = failed ] && limit="$(usage_limit)"
set_limit=()
if [ -n "$limit" ]; then state=limited; set_limit=(';' set-option -p -t "$pane" @tt_agent_limit "$limit"); fi
[ "$kind" = session-start ] && [ -z "$compact" ] && set_limit=(';' set-option -p -t "$pane" -u @tt_agent_limit)
ended_limit=''
if [ "$event" = Stop ] && [ "$pstate" != limited ]; then
  case "$plimit" in
    ''|*[!0-9]*|???????????*) ;;
    *) if [ "$plimit" -gt $((ts / 1000)) ]; then ended_limit="$plimit"; set_limit=(';' set-option -p -t "$pane" -u @tt_agent_limit); fi ;;
  esac
fi

set_session=()
if [ -n "$session" ] && ! { [ "$harness:$event" = codex:StopFailure ] && [ "$session" = "$psession" ]; }; then
  tt_proc_id "$agent_pid"
  set_session=(';' set-option -p -t "$pane" @tt_agent_session "$session" ';' set-option -p -t "$pane" @tt_agent_proc "${proc:+$session $proc}")
fi
[ -n "$session" ] || [ "$kind" = session-start ] || session="$psession"
set_turn=()
if [ "$kind" = prompt-submitted ]; then
  set_turn=(';' set-option -p -t "$pane" @tt_agent_turn "$turn" ';' set-option -p -t "$pane" @tt_agent_task "$task")
fi
if [ "$kind" = prompt-submitted ] && [ -z "$task$auto" ]; then
  while read -r at since on; do
    case "$at$since" in ''|*[!0-9]*) continue ;; esac
    if [ "$on" = "$pane" ] && [ $((ts / 1000 - at)) -le 3 ] && [ $((ts / 1000 - since)) -gt 3 ]; then
      set_turn+=(';' set-option -p -t "$pane" @tt_agent_replied "$ts"); break
    fi
  done <<EOF
$(tmux list-clients -F '#{client_activity} #{client_created} #{pane_id}' 2>/dev/null)
EOF
fi
[ "$kind" = session-start ] && [ -z "$compact" ] && set_turn=(';' set-option -p -t "$pane" -u @tt_agent_task ';' set-option -p -t "$pane" -u @tt_agent_turn ';' set-option -p -t "$pane" -u @tt_agent_prompt)
set_prompt=()
[ -n "$prompt" ] && set_prompt=(';' set-option -p -t "$pane" @tt_agent_prompt "$prompt")
if [ "$kind" = session-end ]; then who=(set-option -p -u -t "$pane" @tt_agent); else who=(set-option -p -t "$pane" @tt_agent "$harness"); fi
write=(${who[@]+"${who[@]}"}
  ';' set-option -p -t "$pane" @tt_agent_state "$state"
  ';' set-option -p -t "$pane" @tt_agent_kind "$kind"
  ';' set-option -p -t "$pane" @tt_agent_ts "$ts"
  ${set_limit[@]+"${set_limit[@]}"}
  ${set_session[@]+"${set_session[@]}"}
  ${set_turn[@]+"${set_turn[@]}"}
  ${set_prompt[@]+"${set_prompt[@]}"})
newest=''
case "$kind:$harness:$err" in
  failed:claude:rate_limit) newest="$ts" ;;
  failed:codex:usage_limit_exceeded) case "$seen" in ''|*[!0-9]*) newest="$ts" ;; *) newest="$seen"; was="$seen" ;; esac ;;
esac
cond=''
[ -n "$newest" ] && cond="#{||:#{==:#{@tt_agent_ts},$was},#{<:#{@tt_agent_ts},$newest}}"
if [ -n "$intr" ]; then
  ok="#{==:#{@tt_agent_state},working}"
  if [ -n "$prompt" ]; then
    ok="#{&&:$ok,#{||:#{==:#{@tt_agent_prompt},},#{==:#{@tt_agent_prompt},$prompt}}}"
    if [ "$reason" = permission_denied ]; then
      asked="#{||:#{==:#{@tt_agent_state},needs-approval},#{==:#{@tt_agent_state},waiting-input}}"
      ok="#{||:$ok,#{&&:$asked,#{==:#{@tt_agent_prompt},$prompt}}}"
    fi
  fi
  cond="#{&&:#{<:#{@tt_agent_ts},$ts0},$ok}"
fi
if [ -n "$cond" ]; then
  cmd=''
  for a in ${write[@]+"${write[@]}"}; do if [ "$a" = ';' ]; then cmd="$cmd ;"; else cmd="$cmd '$a'"; fi; done
  cmd="$cmd ; display-message -p written"
  wrote="$(tmux if-shell -F -t "$pane" "$cond" "$cmd" 2>/dev/null)"
  [ "$wrote" = written ] || exit 0
else
  tmux ${write[@]+"${write[@]}"} || exit 0
fi
[ "$kind" = prompt-submitted ] || task="$(tmux display-message -p -t "$pane" '#{@tt_agent_task}' 2>/dev/null || true)"
case "$task" in T-[0-9a-f]*) ;; *) task='' ;; esac

umask 077
mkdir -p "$STATE_DIR/last" 2>/dev/null || exit 0
chmod 700 "$STATE_DIR" "$STATE_DIR/last" 2>/dev/null || true
lastb=''
n="${pane#%}"
if [ "$kind" = finished ] || [ "$kind" = failed ]; then
  if printf '%s' "$ev" | jq -j '(.last_assistant_message // .lastAssistantMessage // empty) | strings' 2>/dev/null \
      | head -c "$LAST_MAX" > "$STATE_DIR/last/$n.txt.tmp" 2>/dev/null; then
    if [ -s "$STATE_DIR/last/$n.txt.tmp" ]; then
      mv -f "$STATE_DIR/last/$n.txt.tmp" "$STATE_DIR/last/$n.txt"
      lastb="$(wc -c < "$STATE_DIR/last/$n.txt" | tr -cd 0-9)"
    else
      rm -f "$STATE_DIR/last/$n.txt.tmp"
    fi
  fi
fi
[ "$kind" = prompt-submitted ] && rm -f "$STATE_DIR/last/$n.txt"

log="$STATE_DIR/events.jsonl"
line="$(jq -nc --argjson ts "$ts" --arg pane "$pane" --arg h "$harness" --arg kind "$kind" --arg state "$state" \
  --arg event "$event" --arg session "$session" --arg task "$task" --arg turn "$turn" --arg lastb "$lastb" \
  --arg tsess "$tsess" --arg twin "$twin" --arg twidx "$twidx" --arg ws "$wsname" --arg tpid "$tpid" --arg src "$src" --arg limit "$limit" \
  '{v:1, ts:$ts, pane:$pane, harness:$h, kind:$kind, state:$state, event:$event}
   + (if ($tsess | test("^\\$[0-9]{1,6}$")) then {tmux_session:$tsess} else {} end)
   + (if ($twin | test("^@[0-9]{1,6}$")) then {window_id:$twin} else {} end)
   + (if ($tpid | test("^[0-9]{1,10}$")) then {server_pid:($tpid|tonumber)} else {} end)
   + (if ($ws | test("^[A-Za-z0-9 ._-]{1,60}$")) and ($twidx | test("^[0-9]{1,4}$"))
      then {workspace:$ws, window:($ws + ":" + $twidx)} else {} end)
   + (if $session != "" then {session:$session} else {} end)
   + (if $turn != "" then {turn:$turn} else {} end)
   + (if $kind == "session-start" and ($src | test("^[a-z_]{1,20}$")) then {source:$src} else {} end)
   + (if $task != "" then {task:$task} else {} end)
   + (if $limit != "" then {resets_at:($limit|tonumber)} else {} end)
   + (if $lastb != "" then {last_message_bytes:($lastb|tonumber)} else {} end)' 2>/dev/null)" || exit 0
[ -n "$line" ] || exit 0

LOCK_TRIES=20            # x 50 ms = about 1 s at most; a stale-lock takeover counts as a try
LOCK_STALE_S=10
lockdir="$STATE_DIR/.lock.d"
mtime_of() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || echo 0; }
rotate_if_full() {
  local size
  size="$(wc -c < "$log" 2>/dev/null | tr -cd 0-9)"
  if [ -n "$size" ] && [ "$size" -gt "$EVENTS_MAX" ]; then mv -f "$log" "$log.1"; fi
}
locked=''
if [ -z "${TT_AGENT_HOOK_NO_FLOCK:-}" ] && command -v flock >/dev/null 2>&1; then
  exec 9>>"$STATE_DIR/.lock"
  if flock -w 1 9; then locked='flock'; fi
else
  i=0
  while [ "$i" -lt "$LOCK_TRIES" ]; do
    if mkdir "$lockdir" 2>/dev/null; then locked='mkdir'; break; fi
    m="$(mtime_of "$lockdir")"
    if [ "${m:-0}" -gt 0 ] && [ $(( $(date +%s) - m )) -gt "$LOCK_STALE_S" ]; then
      if [ -d "$lockdir" ] && [ ! -L "$lockdir" ]; then rmdir "$lockdir" 2>/dev/null; else rm -f "$lockdir" 2>/dev/null; fi
      i=$((i + 1))
      continue
    fi
    sleep 0.05 2>/dev/null || sleep 1
    i=$((i + 1))
  done
fi
[ -n "$locked" ] && rotate_if_full
printf '%s\n' "$line" >> "$log" 2>/dev/null || true
case "$locked" in
  flock) flock -u 9 ;;
  mkdir) rmdir "$lockdir" 2>/dev/null ;;
esac
if [ "$kind" = session-end ]; then
  tmux set-option -p -u -t "$pane" @tt_agent >/dev/null 2>&1 || true
else
  tmux set-option -p -t "$pane" @tt_agent "$harness" >/dev/null 2>&1 || true
fi

bool_word() {
  local s="$1"
  s="${s#"${s%%[![:space:]]*}"}"; s="${s%"${s##*[![:space:]]}"}"
  case "$s" in \"*\") s="${s#\"}"; s="${s%\"}" ;; \'*\') s="${s#\'}"; s="${s%\'}" ;; esac
  s="$(printf '%s' "$s" | tr '[:upper:]' '[:lower:]')"
  case "$s" in 1|on|true|yes) echo on ;; 0|off|false|no) echo off ;; esac
}
site_env_pushes() {
  local root="${XDG_CONFIG_HOME:-$HOME/.config}" d v w out=''
  # shellcheck source=termtether-product-dirs.sh
  . "$(CDPATH="" cd -- "$(dirname -- "$0")" && pwd)/termtether-product-dirs.sh" 2>/dev/null || return 0
  if [ -n "${TT_CONFIG_DIR:-}" ]; then set -- "$TT_CONFIG_DIR"
  else set -- "$root"/termtether "$root"/termtether-* /etc/termtether; fi
  for d in "$@"; do
    [ -f "$d/site.env" ] || continue
    v="$(tt_env_get "$d/site.env" TT_AGENT_PUSHES)"
    w="$(bool_word "$v")"
    [ "$w" = off ] && { echo off; return 0; }
    [ "$w" = on ] && out=on
  done
  echo "$out"
}
agent_pushes_on() {
  local w f
  w="$(bool_word "${TT_AGENT_PUSHES:-}")"
  [ -n "$w" ] || w="$(site_env_pushes)"
  case "$w" in off) return 1 ;; on) return 0 ;; esac
  f="${TT_SHARED_TERM_DIR:-${HOME}/.config/termtether}/prefs.json"
  [ -f "$f" ] || return 0
  [ "$(jq -r '.settings["notify.agentPushes"] | if . == false then "off" else "on" end' "$f" 2>/dev/null || echo on)" != off ]
}
agent_pushes_chosen() {
  local w
  w="$(bool_word "${TT_AGENT_PUSHES:-}")"
  [ -n "$w" ] || w="$(site_env_pushes)"
  [ "$w" = on ] && echo on
  return 0
}
notify_bin() {
  if [ -n "${TT_NOTIFY:-}" ]; then printf '%s' "$TT_NOTIFY"
  elif [ -x "${HOME}/.local/bin/termtether-notify" ]; then printf '%s' "${HOME}/.local/bin/termtether-notify"
  elif [ -x /usr/local/bin/termtether-notify ]; then printf '%s' /usr/local/bin/termtether-notify
  else printf termtether-notify; fi
}
agent_push() {
  local what label msg title body prio tag tgt wname dir token sock wbody nbin
  case "$kind" in
    finished)
      case "$event" in Stop|Notification) ;; *) return 0 ;; esac
      what=stop ;;
    needs-approval) what=permission ;;
    waiting-input) what=waiting ;;
    *) return 0 ;;
  esac
  case "$harness" in codex) label=Codex ;; grok) label=Grok ;; *) return 0 ;; esac
  agent_pushes_on || return 0
  case "$wsname" in ''|*[!A-Za-z0-9\ ._-]*) return 0 ;; esac
  case "$twidx" in ''|*[!0-9]*) return 0 ;; esac
  [ "${#wsname}" -le 60 ] || return 0
  tgt="${wsname}:${twidx}"
  wname="$(tmux display-message -p -t "$pane" '#{window_name}' 2>/dev/null || true)"
  tool="$(printf '%s' "$tool" | LC_ALL=C tr -cd 'A-Za-z0-9_-' | cut -c1-64)"
  case "$what" in
    stop) msg='turn complete'; title="${label} finished"; body='turn complete / idle'; prio=default; tag=white_check_mark ;;
    permission)
      if [ -n "$tool" ]; then msg="${label} wants to use ${tool}."; else msg="${label} wants to use a tool."; fi
      title='Permission request'; body="$msg"; prio=high; tag=bell ;;
    waiting) msg='needs input'; title="${label} waiting"; body='needs input'; prio=default; tag=zzz ;;
  esac
  [ -n "$wname" ] && title="${wname} · ${title}"
  wbody="$(jq -nc --arg w "$tgt" --arg wn "$wname" --arg k "$what" --arg m "$msg" '{win:$w,winName:$wn,kind:$k,msg:$m}' 2>/dev/null)" || wbody=''
  # shellcheck source=termtether-product-dirs.sh
  if [ -n "$wbody" ] && . "$(CDPATH="" cd -- "$(dirname -- "$0")" && pwd)/termtether-product-dirs.sh" 2>/dev/null; then
    while IFS= read -r dir; do
      [ -n "$dir" ] || continue
      token="$(tt_env_get "$dir/webpush.env" PUSH_TOKEN)"
      [ -n "$token" ] || continue
      sock="$(tt_proxy_socket_for "$dir")" || continue
      curl -fsS -m5 --unix-socket "$sock" -X POST -H "X-termtether-Token: ${token}" -H 'content-type: application/json' \
        -d "$wbody" "http://localhost/__termtether/winevent" >/dev/null 2>&1 || true
    done < <(tt_product_dirs)
  fi
  # shellcheck source=termtether-product-dirs.sh
  . "$(CDPATH="" cd -- "$(dirname -- "$0")" && pwd)/termtether-product-dirs.sh" 2>/dev/null || return 0
  case "$what" in
    stop) tt_turn_end_push "${pane#%}" "$(agent_pushes_chosen)" || return 0 ;;
    waiting) tt_mcp_notified_recently "${pane#%}" && return 0 ;;
  esac
  nbin="$(notify_bin)"
  TT_PUSH_BODY="$body" "$nbin" "$title" "$body" "$prio" "$tag" "$tgt" </dev/null >/dev/null 2>&1 || true
}
limit_push() {
  local label dir="$STATE_DIR/limits" f n wname tgt='' when body nbin
  [ -n "$limit" ] || return 0
  case "$harness" in claude) label='Claude' ;; codex) label=Codex; agent_pushes_on || return 0 ;; *) return 0 ;; esac
  mkdir -p "$dir" 2>/dev/null || return 0
  chmod 700 "$dir" 2>/dev/null || true
  for f in "$dir/$harness"-*; do
    n="${f##*-}"
    case "$n" in ''|*[!0-9]*) continue ;; esac
    [ $((n - limit)) -le 600 ] && [ $((limit - n)) -le 600 ] && return 0
  done
  case "$wsname" in ''|*[!A-Za-z0-9\ ._-]*) ;; *) case "$twidx" in ''|*[!0-9]*) ;; *) tgt="${wsname}:${twidx}" ;; esac ;; esac
  ( set -C; printf '%s\n' "$tgt" > "$dir/$harness-$limit" ) 2>/dev/null || return 0
  wname="$(tmux display-message -p -t "$pane" '#{window_name}' 2>/dev/null || true)"
  when="$(LC_ALL=C date -d "@$limit" '+%b %e at %H:%M %Z' 2>/dev/null || LC_ALL=C date -r "$limit" '+%b %e at %H:%M %Z' 2>/dev/null || true)"
  case "$when" in *' '[+-]*) when="${when% *} UTC${when##* }" ;; esac
  body="${when:+It resets on $(printf '%s' "$when" | tr -s ' ').}"
  [ -n "$body" ] || body='The window list shows when it resets.'
  nbin="$(notify_bin)"
  TT_PUSH_BODY="$body" "$nbin" "${wname:+$wname · }${label} hit its usage limit" "$body" default hourglass "$tgt" </dev/null >/dev/null 2>&1 || true
}
limit_ended() {
  local f n
  [ -n "$ended_limit" ] || return 0
  for f in "$STATE_DIR/limits/$harness"-*; do
    n="${f##*-}"
    case "$n" in ''|*[!0-9]*) continue ;; esac
    if [ $((n - ended_limit)) -le 600 ] && [ $((ended_limit - n)) -le 600 ]; then rm -f "$f"; fi
  done
}
limit_ended
agent_push
limit_push
exit 0

#!/usr/bin/env bash
dir="$(tmux show -gv @resurrect-dir 2>/dev/null)"
case "$dir" in "~"*) dir="$HOME${dir#\~}";; esac
[ -n "$dir" ] || dir="$HOME/.local/share/tmux/resurrect"
mkdir -p "$dir" 2>/dev/null
map="$dir/termtether-claude.map"; tmp="$map.tmp.$$"
logf="$dir/termtether-claude.log"
rundir="${TERMTETHER_TITLEWATCH_DIR:-/tmp/termtether-titlewatch-$(id -u)}"   # per uid, 0700
projects="$HOME/.claude/projects"
work="$(mktemp -d "${TMPDIR:-/tmp}/tt-resurrect-save.XXXXXX")" || exit 1
trap 'rm -rf "$work"' EXIT
if ! { [ -d "$rundir" ] && [ ! -L "$rundir" ] && [ -O "$rundir" ] && chmod 700 "$rundir"; } 2>/dev/null; then
  if [ -e "$rundir" ] || [ -L "$rundir" ]; then
    printf '%s resurrect-save: %s\n' "$(date -u +%FT%TZ)" "titlewatch dir $rundir is not a private directory of this user — ignoring it" | tee -a "$logf" >&2
  fi
  rundir="$work/titlewatch"; mkdir "$rundir"
fi
: > "$tmp"

log() { printf '%s resurrect-save: %s\n' "$(date -u +%FT%TZ)" "$*" | tee -a "$logf" >&2; }
enc() { printf '%s' "$1" | tr -c 'A-Za-z0-9' _; }                 # pane id -> file-name-safe form (%43 -> _43)
stem() { printf '%s-%s' "$(enc "$1")" "$2"; }                     # pane id + pane_pid -> file stem (_43-9182)
pstart() { awk '{ n = split($0, a, ") "); split(a[n], f, " "); print f[20] }' "/proc/$1/stat" 2>/dev/null; }
ident() { printf '%s %s' "$1" "$(pstart "$1")"; }
mangle() { printf '%s' "$1" | sed 's/[^A-Za-z0-9]/-/g'; }        # cwd -> Claude project dir name
alive() { [ -n "$1" ] && [ -d "/proc/$1" ]; }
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
claude_age() {
  [ -f "$work/ps" ] || ps -A -o pid=,ppid=,etime=,comm= > "$work/ps" 2>/dev/null || : > "$work/ps"
  awk -v p="$1" '{ n = $4; sub(/.*\//, "", n) }
    ($1 == p || $2 == p) && n == "claude" {
      e = $3; d = 0
      if (index(e, "-")) { d = substr(e, 1, index(e, "-") - 1); e = substr(e, index(e, "-") + 1) }
      k = split(e, t, ":"); s = 0
      for (i = 1; i <= k; i++) s = s * 60 + t[i]
      print d * 86400 + s; exit
    }' "$work/ps"
}
new_pane_s="${TT_RESURRECT_NEW_PANE_S:-60}"
case "$new_pane_s" in ''|*[!0-9]*) new_pane_s=60 ;; esac
claimed() { grep -qxF -- "$1" "$work/claimed" 2>/dev/null; }
claim() { printf '%s %s\n' "$1" "$2" >> "$tmp"; printf '%s\n' "$2" >> "$work/claimed"; }

last_ts() {
  local ts=""
  command -v jq >/dev/null 2>&1 && ts="$(tail -n 40 -- "$1" 2>/dev/null | jq -r 'select(type=="object" and .timestamp != null) | .timestamp' 2>/dev/null | tail -1)"
  [ -n "$ts" ] || ts="$(date -u -r "$1" +%FT%TZ 2>/dev/null)"
  printf '%s' "$ts"
}
norm() { tr -d '*`_#' | tr -s '[:space:]' ' '; }
fingerprint() {
  command -v jq >/dev/null 2>&1 || return 1
  local txt
  txt="$(tail -c 262144 -- "$1" 2>/dev/null | grep -a '"type":"assistant"' | tail -1 |
    jq -r '.message.content | if type=="array" then map(select(.type=="text") | .text) | join("\n") else tostring end' 2>/dev/null |
    norm | tr ' ' '\n' | awk 'length>0' | tr '\n' ' ' | sed 's/ $//')"
  [ "${#txt}" -le 64 ] || txt="${txt: -64}"
  [ "${#txt}" -ge 24 ] || return 1
  printf '%s' "$txt"
}

pane_conv_title() {
  local t first
  t="$(tmux display-message -p -t "$1" '#{pane_title}' 2>/dev/null | head -n 1 | tr -d '[:cntrl:]')"
  first="${t%% *}"
  if [ "$first" != "$t" ]; then
    case "$first" in *[A-Za-z0-9]*) ;; *) t="${t#* }" ;; esac
  fi
  t="$(printf '%s' "$t" | sed 's/^ *//;s/ *$//')"
  [ "${#t}" -ge 4 ] || return 0
  case "$t" in "Claude Code"|claude|bash|zsh|sh|fish|tmux|"$(hostname 2>/dev/null)"|"$(hostname -s 2>/dev/null)") return 0 ;; esac
  printf '%s' "$t"
}
title_index() {
  local pdir="$1" idx f ct at
  idx="$work/titles.$(enc "$pdir")"
  if [ ! -f "$idx" ]; then
    : > "$idx"
    command -v jq >/dev/null 2>&1 || { printf '%s' "$idx"; return 0; }
    for f in "$pdir"/*.jsonl; do
      [ -s "$f" ] || continue
      ct="$(LC_ALL=C grep -aF '"type":"custom-title"' -- "$f" 2>/dev/null | tail -n 1 | jq -r '.customTitle // empty' 2>/dev/null | tr -d '[:cntrl:]')"
      at="$(LC_ALL=C grep -aF '"type":"ai-title"' -- "$f" 2>/dev/null | tail -n 1 | jq -r '.aiTitle // empty' 2>/dev/null | tr -d '[:cntrl:]')"
      [ -n "$ct$at" ] && printf '%s\t%s\t%s\n' "$f" "$ct" "$at" >> "$idx"
    done
  fi
  printf '%s' "$idx"
}
title_matches() {
  TT_T="$2" awk -F '\t' '$2 == ENVIRON["TT_T"] || $3 == ENVIRON["TT_T"] { print $1 }' "$(title_index "$1")"
}

reattach_watcher() {
  local pane="$1" ppid="$2" trp="$3" target="$4" watch pidf
  [ "${TT_RESURRECT_REATTACH:-1}" = 1 ] || return 0
  [ "$rundir" = "$work/titlewatch" ] && return 0
  watch="${TT_TITLEWATCH_BIN:-$HOME/.local/bin/termtether-title-watch}"
  [ -x "$watch" ] || return 0
  pidf="$rundir/$(stem "$pane" "$ppid").pid"
  [ -e "$pidf" ] && return 0
  if command -v setsid >/dev/null 2>&1; then
    setsid "$watch" "$pane" "$trp" "$pidf" "$ppid" >/dev/null 2>&1 < /dev/null &
  else
    nohup "$watch" "$pane" "$trp" "$pidf" "$ppid" >/dev/null 2>&1 < /dev/null &
  fi
  log "$target ($pane): re-attached a title watcher for $(basename "$trp" .jsonl)"
}

tmux list-panes -a -F '#{pane_id} #{pane_pid} #{pane_current_command} #{session_name}:#{window_index}.#{pane_index}' 2>/dev/null > "$work/panes"
: > "$work/claimed"; : > "$work/fallback"; : > "$work/young"

total=0; pending=0
while read -r pane ppid cmd target; do
  [ "$cmd" = "claude" ] || continue
  total=$((total + 1))
  wp="$rundir/$(stem "$pane" "$ppid").pid"
  wpid=""; [ -f "$wp" ] && wpid="$(cat "$wp" 2>/dev/null)"
  if [ -z "$wpid" ]; then
    oldwp="$rundir/$(enc "$pane").pid"
    if [ -f "$oldwp" ]; then
      owpid="$(cat "$oldwp" 2>/dev/null || true)"
      if alive "$owpid"; then
        wst="$(pstart "$owpid")"; pst="$(pstart "$ppid")"
        if [ -n "$wst" ] && [ -n "$pst" ] && [ "$wst" -ge "$pst" ]; then
          wp="$oldwp"; wpid="$owpid"
        fi
      fi
    fi
  fi
  if [ -z "$wpid" ]; then
    [ -f "$rundir/$(stem "$pane" "$ppid").pid" ] && rm -f -- "$rundir/$(stem "$pane" "$ppid").pid"
    age="$(claude_age "$ppid")"
    if [ -n "$age" ] && [ "$age" -lt "$new_pane_s" ]; then
      printf '%s %s\n' "$age" "$target" >> "$work/young"
      log "$target ($pane): no titlewatch pid file yet (claude started ${age}s ago) — trying cwd fallback"
    else
      log "$target ($pane): no titlewatch pid file — trying cwd fallback"
    fi
  elif ! alive "$wpid"; then
    rm -f -- "$wp"                                                 # stale: let the pane recover
    log "$target ($pane): titlewatch pid $wpid is dead; removed stale $wp — trying cwd fallback"
  else
    trp="$(tr '\0' '\n' < "/proc/$wpid/cmdline" 2>/dev/null | grep -E '\.jsonl$' | head -1)"
    if [ -n "$trp" ] && [ -f "$trp" ]; then
      claim "$target" "$(basename "$trp" .jsonl)"
      rm -f -- "$rundir/$(stem "$pane" "$ppid").transcript"        # a live watcher supersedes any cached fallback
      continue
    fi
    if [ -n "$trp" ]; then
      pending=$((pending + 1)); printf '%s\n' "$target" >> "$work/pendingt"; log "$target ($pane): watcher transcript $trp does not exist yet — skipped"
    else log "$target ($pane): watcher pid $wpid carries no transcript path — trying cwd fallback"; fi
    [ -n "$trp" ] && continue
  fi
  printf '%s %s %s\n' "$pane" "$ppid" "$target" >> "$work/fallback"
done < "$work/panes"

: > "$work/ftitles"
while read -r pane _ _; do
  [ -n "$pane" ] || continue
  printf '%s\t%s\n' "$pane" "$(pane_conv_title "$pane")" >> "$work/ftitles"
done < "$work/fallback"
while read -r pane ppid target; do
  [ -n "$pane" ] || continue
  cwd="$(tmux display-message -p -t "$pane" '#{pane_current_path}' 2>/dev/null)"
  pdir=""; [ -n "$cwd" ] && pdir="$projects/$(mangle "$cwd")"
  cache="$rundir/$(stem "$pane" "$ppid").transcript"
  if [ -f "$cache" ]; then
    ctr="$(head -n 1 -- "$cache" 2>/dev/null)"; csid="$(basename "$ctr" .jsonl)"
    cid="$(sed -n 2p -- "$cache" 2>/dev/null)"
    if [ -n "$ctr" ] && [ -s "$ctr" ] && [ -n "$pdir" ] && [ "$(dirname -- "$ctr")" = "$pdir" ] &&
       [ -n "$cid" ] && [ "$cid" = "$(ident "$ppid")" ] && ! claimed "$csid"; then
      claim "$target" "$csid"; log "$target ($pane): saved via cached fallback $csid"; continue
    fi
    rm -f -- "$cache"
    if [ -n "$cid" ] && [ "$cid" != "$(ident "$ppid")" ]; then
      log "$target ($pane): cached fallback $cache was written for a different process ($cid, now $(ident "$ppid")) — re-resolving"
    else
      log "$target ($pane): cached fallback $cache no longer valid — re-resolving"
    fi
  fi
  if [ -z "$cwd" ]; then log "$target ($pane): NOT SAVED — tmux gave no pane_current_path"; continue; fi
  if [ ! -d "$pdir" ]; then log "$target ($pane): NOT SAVED — no project dir $pdir for cwd $cwd"; continue; fi
  ptitle="$(awk -F '\t' -v p="$pane" '$1 == p { print $2; exit }' "$work/ftitles")"
  if [ -n "$ptitle" ]; then
    same="$(TT_T="$ptitle" awk -F '\t' -v p="$pane" '$1 != p && $2 == ENVIRON["TT_T"]' "$work/ftitles" | wc -l | tr -d ' ')"
    title_matches "$pdir" "$ptitle" > "$work/tmatch"
    ntm="$(wc -l < "$work/tmatch" | tr -d ' ')"
    if [ "$ntm" -eq 1 ] && [ "$same" -eq 0 ]; then
      hit="$(head -n 1 "$work/tmatch")"; sid="$(basename "$hit" .jsonl)"
      if ! claimed "$sid"; then
        claim "$target" "$sid"; printf '%s\n%s\n' "$hit" "$(ident "$ppid")" > "$cache"
        log "$target ($pane): saved via title fallback $sid (pane title matches exactly one transcript in $pdir; watcher was dead)"
        reattach_watcher "$pane" "$ppid" "$hit" "$target"
        continue
      fi
      log "$target ($pane): title \"$ptitle\" matches $sid, which another pane already holds — not using the title"
    elif [ "$ntm" -gt 1 ]; then
      log "$target ($pane): title \"$ptitle\" matches $ntm transcripts in $pdir — ambiguous, not using the title"
    elif [ "$same" -gt 0 ] && [ "$ntm" -eq 1 ]; then
      log "$target ($pane): title \"$ptitle\" is shown by $same other unsaved pane(s) — ambiguous, not using the title"
    fi
  fi
  : > "$work/cands"
  for f in "$pdir"/*.jsonl; do
    [ -s "$f" ] || continue                                        # a 0-byte transcript has nothing to resume
    sid="$(basename "$f" .jsonl)"; claimed "$sid" && continue
    printf '%s %s\n' "$(last_ts "$f")" "$f" >> "$work/cands"
  done
  ncand="$(wc -l < "$work/cands" | tr -d ' ')"
  if [ "$ncand" -eq 0 ]; then log "$target ($pane): NOT SAVED — no unclaimed transcript in $pdir"; continue; fi
  peers=0
  while read -r opane _ _; do
    [ "$opane" = "$pane" ] && continue
    ocwd="$(tmux display-message -p -t "$opane" '#{pane_current_path}' 2>/dev/null)"
    [ "$(mangle "$ocwd")" = "$(mangle "$cwd")" ] && peers=$((peers + 1))
  done < "$work/fallback"
  screen="$(tmux capture-pane -p -J -t "$pane" -S -400 2>/dev/null | norm)"
  hit=""; nhit=0; checked=0
  while read -r _ f; do
    checked=$((checked + 1)); [ "$checked" -le 12 ] || break                 # newest 12 only
    fp="$(fingerprint "$f")" || continue
    if [ -n "$screen" ] && [ "${screen#*"$fp"}" != "$screen" ]; then nhit=$((nhit + 1)); [ -n "$hit" ] || hit="$f"; fi
  done < <(sort -r -- "$work/cands")
  if [ "$nhit" -eq 1 ]; then
    sid="$(basename "$hit" .jsonl)"
    claim "$target" "$sid"; printf '%s\n%s\n' "$hit" "$(ident "$ppid")" > "$cache"
    log "$target ($pane): saved via cwd fallback $sid (of $ncand unclaimed in $pdir; watcher was dead)"
    reattach_watcher "$pane" "$ppid" "$hit" "$target"
  elif [ "$nhit" -gt 1 ]; then
    log "$target ($pane): NOT SAVED — ambiguous: $nhit of $ncand unclaimed transcripts in $pdir match the screen; refusing to guess"
  elif [ "$ncand" -eq 1 ] && [ "$peers" -eq 0 ]; then
    sid="$(basename "$(cut -d' ' -f2- < "$work/cands")" .jsonl)"          # sole candidate, sole claimant
    claim "$target" "$sid"; printf '%s/%s.jsonl\n%s\n' "$pdir" "$sid" "$(ident "$ppid")" > "$cache"
    log "$target ($pane): saved via cwd fallback $sid (only unclaimed transcript in $pdir; screen match unavailable)"
  else
    log "$target ($pane): NOT SAVED — $ncand unclaimed transcripts in $pdir, none confirmed on screen ($peers other pane(s) share this cwd); refusing to guess"
  fi
done < "$work/fallback"

if [ -d "$rundir" ] && [ -s "$work/panes" ]; then
  : > "$work/live"; : > "$work/live_pairs"
  while read -r p pp _ _; do
    [ -n "$p" ] || continue
    printf '%s\n' "$(stem "$p" "$pp")" >> "$work/live"
    printf '%s %s\n' "$p" "$pp" >> "$work/live_pairs"
  done < "$work/panes"
  other=0
  for f in "$rundir"/*.pid "$rundir"/*.transcript; do
    [ -f "$f" ] || continue
    st="$(basename "$f")"; st="${st%.pid}"; st="${st%.transcript}"
    grep -qxF -- "$st" "$work/live" && continue
    epp="$(tt_entry_pane_pid "$f")"
    if [ -n "$epp" ] && tt_other_server_pane "$epp"; then
      grep -q " $epp\$" "$work/live_pairs" || other=$((other + 1)); continue
    fi
    case "$st" in
      *-[0-9]*) ;;
      *)
        case "$f" in *.pid)
          oldpid="$(cat "$f" 2>/dev/null || true)"
          if [ -n "$oldpid" ] && grep -qa termtether-title-watch "/proc/$oldpid/cmdline" 2>/dev/null; then
            wst="$(pstart "$oldpid")"
            keep=0
            while read -r lp lpp; do
              [ "$(enc "$lp")" = "$st" ] || continue
              pst="$(pstart "$lpp")"
              if [ -n "$wst" ] && [ -n "$pst" ] && [ "$wst" -ge "$pst" ]; then keep=1; fi
              break
            done < "$work/live_pairs"
            [ "$keep" = 1 ] && continue
          fi
          ;;
        esac
        ;;
    esac
    case "$st" in
      *-[0-9]*) log "reaped stale titlewatch file $f (no live pane with that id and shell pid)" ;;
      *)        log "reaped legacy titlewatch file $f (keyed by pane id alone)" ;;
    esac
    case "$f" in
      *.pid)
        oldpid="$(cat "$f" 2>/dev/null || true)"
        if [ -n "$oldpid" ] && grep -qa termtether-title-watch "/proc/$oldpid/cmdline" 2>/dev/null; then
          kill "$oldpid" 2>/dev/null || true
        fi
        ;;
    esac
    rm -f -- "$f"
  done
  [ "$other" -eq 0 ] || log "left $other titlewatch file(s) of panes on another tmux server"
fi

in_map() { TT_T="$1" awk '{ sub(/ [^ ]+$/, ""); if ($0 == ENVIRON["TT_T"]) f = 1 } END { exit !f }' "$2" 2>/dev/null; }
while read -r age target; do
  [ -n "$target" ] || continue
  in_map "$target" "$tmp" && continue
  pending=$((pending + 1)); printf '%s\n' "$target" >> "$work/pendingt"
  log "$target: claude process ${age}s old (under ${new_pane_s}s) and no title watcher yet — counted pending, not unsaved; re-checked next save"
done < "$work/young"

codex_home="${CODEX_HOME:-$HOME/.codex}"
codex_sessions="$codex_home/sessions"
codex_total=0; codex_saved=0
: > "$work/codex_panes"; : > "$work/codex_shared"; : > "$work/codex_unsaved"
ps -A -o pid=,ppid=,comm= > "$work/ptree" 2>/dev/null || : > "$work/ptree"
argv_has() { tr '\0' '\n' < "/proc/$1/cmdline" 2>/dev/null | grep -qxF -- "$2"; }
codex_tui() {
  local level=0 cur="$1" next p
  while [ "$level" -le 3 ] && [ -n "$cur" ]; do
    for p in $cur; do
      if [ "$(awk -v p="$p" '$1 == p { n = $3; sub(/.*\//, "", n); print n; exit }' "$work/ptree")" = codex ] &&
         ! argv_has "$p" app-server; then printf '%s' "$p"; return 0; fi
    done
    next="$(awk -v l=" $cur " 'index(l, " " $2 " ") { printf "%s ", $1 }' "$work/ptree")"
    cur="${next% }"; level=$((level + 1))
  done
  return 1
}
subtree() {   # $1 and every descendant, one per line
  awk -v r="$1" '{ kid[$2] = kid[$2] " " $1 } END {
    q[1] = r; n = 1
    for (i = 1; i <= n; i++) { print q[i]; c = split(kid[q[i]], k, " "); for (j = 1; j <= c; j++) q[++n] = k[j] }
  }' "$work/ptree"
}
under_app_server() {
  local p="$1" i=0
  while [ -n "$p" ] && [ "$p" -gt 1 ] 2>/dev/null && [ "$i" -lt 64 ]; do
    argv_has "$p" app-server && return 0
    p="$(awk -v p="$p" '$1 == p { print $2; exit }' "$work/ptree")"; i=$((i + 1))
  done
  return 1
}
pstart_epoch() {
  local st bt hz
  st="$(pstart "$1")"; bt="$(awk '$1 == "btime" { print $2 }' /proc/stat 2>/dev/null)"; hz="$(getconf CLK_TCK 2>/dev/null)"
  [ -n "$st" ] && [ -n "$bt" ] && [ -n "$hz" ] || return 1
  printf '%s' $((bt + st / hz))
}
codex_uuid_re='^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$'
codex_open_rollouts() {
  local pid path id meta typ mid cwd sub ts born shared
  : > "$work/codex_holders"; : > "$work/codex_rollouts"; : > "$work/codex_seen"
  command -v jq >/dev/null 2>&1 || { log "codex: jq is missing — cannot read rollout metadata"; return 0; }
  [ -d "$codex_sessions" ] || return 0
  find /proc/[0-9]*/fd -maxdepth 1 -type l -lname "$codex_sessions/*" -printf '%h %l\n' 2>/dev/null |
  while read -r pid path; do
    pid="${pid#/proc/}"; pid="${pid%/fd}"
    case "$path" in "$codex_sessions"/*/rollout-*.jsonl) ;; *) continue ;; esac
    id="${path%.jsonl}"; id="${id: -36}"
    [[ "$id" =~ $codex_uuid_re ]] || continue
    if ! grep -qxF -- "$id" "$work/codex_seen"; then
      printf '%s\n' "$id" >> "$work/codex_seen"
      meta="$(head -n 1 -- "$path" 2>/dev/null | jq -r 'select(.type == "session_meta") | [.type, .payload.id // "", .payload.cwd // "",
        (.payload.source | if type == "object" and .subagent != null then "sub" else "top" end), .payload.timestamp // ""]
        | map(tostring | gsub("[\u0000-\u001f]"; "")) | join("\u001f")' 2>/dev/null)"
      IFS=$'\x1f' read -r typ mid cwd sub ts <<< "$meta"
      if [ "$typ" != session_meta ] || [ "$mid" != "$id" ]; then
        log "codex: $path has no session_meta for $id — ignored"
      elif [ "$sub" = sub ]; then
        :                                                           # a subagent thread: never a pane's session
      else
        born="$(date -u -d "$ts" +%s 2>/dev/null)"
        printf '%s\t%s\t%s\n' "$id" "$cwd" "${born:-0}" >> "$work/codex_rollouts"
      fi
    fi
    shared=0; under_app_server "$pid" && shared=1
    printf '%s %s %s\n' "$pid" "$shared" "$id" >> "$work/codex_holders"
  done
}
codex_top() { awk -F '\t' -v i="$1" '$1 == i { f = 1 } END { exit !f }' "$work/codex_rollouts"; }
codex_claim() {
  printf '%s codex %s\n' "$1" "$2" >> "$tmp"; printf '%s\n' "$2" >> "$work/claimed"; codex_saved=$((codex_saved + 1))
}
codex_unsaved() { log "$1 ($2): NOT SAVED (codex) — $3"; printf '%s\n' "$1" >> "$work/codex_unsaved"; }
codex_pane_title() {
  local t first
  t="$(tmux display-message -p -t "$1" '#{pane_title}' 2>/dev/null | head -n 1 | tr -d '[:cntrl:]')"
  first="${t%% *}"
  if [ "$first" != "$t" ]; then case "$first" in *[A-Za-z0-9]*) ;; *) t="${t#* }" ;; esac; fi
  printf '%s' "$t"
}
codex_name() {   # the last thread_name recorded for an id
  [ -f "$codex_home/session_index.jsonl" ] || return 0
  LC_ALL=C grep -aF -- "\"$1\"" "$codex_home/session_index.jsonl" 2>/dev/null |
    jq -r --arg i "$1" 'select(.id == $i) | .thread_name // empty' 2>/dev/null | tail -n 1 | tr -d '[:cntrl:]'
}

while read -r pane ppid cmd target; do
  case "$cmd" in codex|node) ;; *) continue ;; esac              # the foreground program is the TUI or its node launcher
  tui="$(codex_tui "$ppid")" || continue
  codex_total=$((codex_total + 1))
  printf '%s %s %s %s\n' "$pane" "$ppid" "$tui" "$target" >> "$work/codex_panes"
done < "$work/panes"
if [ "$codex_total" -gt 0 ]; then
  codex_open_rollouts
  while read -r pane ppid tui target; do
    [ -n "$pane" ] || continue
    subtree "$tui" > "$work/sub"
    ids="$(awk 'NR == FNR { s[$1] = 1; next } ($1 in s) && $2 == 0 { print $3 }' "$work/sub" "$work/codex_holders" | sort -u |
      while read -r i; do codex_top "$i" && printf '%s\n' "$i"; done)"
    n="$(printf '%s' "$ids" | grep -c . || true)"
    if [ "$n" -eq 1 ]; then
      if claimed "$ids"; then codex_unsaved "$target" "$pane" "its open rollout $ids is already mapped to another pane"; continue; fi
      codex_claim "$target" "$ids"; log "$target ($pane): saved codex $ids (rollout open in the pane's own codex process)"
    elif [ "$n" -gt 1 ]; then
      codex_unsaved "$target" "$pane" "$n top-level rollouts are open in the pane's codex process; refusing to guess"
    else
      printf '%s %s %s %s\n' "$pane" "$ppid" "$tui" "$target" >> "$work/codex_shared"
    fi
  done < "$work/codex_panes"
  : > "$work/codex_meta"
  while read -r pane ppid tui target; do
    [ -n "$pane" ] || continue
    cwd="$(readlink "/proc/$tui/cwd" 2>/dev/null)"
    printf '%s\t%s\t%s\n' "$pane" "$cwd" "$(codex_pane_title "$pane")" >> "$work/codex_meta"
  done < "$work/codex_shared"
  while read -r pane ppid tui target; do
    [ -n "$pane" ] || continue
    cwd="$(awk -F '\t' -v p="$pane" '$1 == p { print $2; exit }' "$work/codex_meta")"
    ptitle="$(awk -F '\t' -v p="$pane" '$1 == p { print $3; exit }' "$work/codex_meta")"
    if [ -z "$cwd" ]; then codex_unsaved "$target" "$pane" "cannot read the working directory of codex pid $tui"; continue; fi
    start="$(pstart_epoch "$tui")" || start=""
    awk '$2 == 1 { print $3 }' "$work/codex_holders" | sort -u > "$work/held"
    TT_C="$cwd" awk -F '\t' 'NR == FNR { h[$1] = 1; next } ($1 in h) && $2 == ENVIRON["TT_C"] { print $1 "\t" $3 }' \
      "$work/held" "$work/codex_rollouts" | while IFS=$'\t' read -r i b; do claimed "$i" || printf '%s\t%s\n' "$i" "$b"; done > "$work/cc"
    ncc="$(wc -l < "$work/cc" | tr -d ' ')"
    if [ "$ncc" -eq 0 ]; then
      codex_unsaved "$target" "$pane" "no open top-level rollout for $cwd (a session with no rollout yet has nothing to resume)"; continue
    fi
    peers="$(TT_C="$cwd" awk -F '\t' -v p="$pane" '$1 != p && $2 == ENVIRON["TT_C"]' "$work/codex_meta" | wc -l | tr -d ' ')"
    if [ "${#ptitle}" -ge 2 ]; then
      : > "$work/ctm"
      while IFS=$'\t' read -r i _; do
        nm="$(codex_name "$i")"; [ -n "$nm" ] || continue
        if [ "$ptitle" = "$nm" ] || [ "${ptitle#"$nm | "}" != "$ptitle" ]; then printf '%s\n' "$i" >> "$work/ctm"; fi
      done < "$work/cc"
      same="$(TT_T="$ptitle" awk -F '\t' -v p="$pane" '$1 != p && $3 == ENVIRON["TT_T"]' "$work/codex_meta" | wc -l | tr -d ' ')"
      ntm="$(wc -l < "$work/ctm" | tr -d ' ')"
      if [ "$ntm" -eq 1 ] && [ "$same" -eq 0 ]; then
        sid="$(cat "$work/ctm")"; codex_claim "$target" "$sid"
        log "$target ($pane): saved codex $sid (pane title names that thread; of $ncc open in $cwd)"; continue
      elif [ "$ntm" -gt 1 ] || { [ "$ntm" -eq 1 ] && [ "$same" -gt 0 ]; }; then
        log "$target ($pane): codex title matches $ntm open thread(s) and is shown by $same other pane(s) — not using the title"
      fi
    fi
    rid="$(tr '\0' '\n' < "/proc/$tui/cmdline" 2>/dev/null | awk 'r && /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/ { print; exit } $0 == "resume" { r = 1 }')"
    if [ -n "$rid" ] && [ -n "$start" ] && awk -F '\t' -v i="$rid" '$1 == i { f = 1 } END { exit !f }' "$work/cc"; then
      younger="$(awk -F '\t' -v i="$rid" -v s="$start" '$1 != i && $2 >= s - 5' "$work/cc" | wc -l | tr -d ' ')"
      if [ "$younger" -eq 0 ]; then
        codex_claim "$target" "$rid"; log "$target ($pane): saved codex $rid (started as codex resume $rid, still open)"; continue
      fi
      log "$target ($pane): started as codex resume $rid, but $younger thread(s) in $cwd were born after it started — not using argv"
    fi
    codex_unsaved "$target" "$pane" "$ncc open thread(s) in $cwd, $peers other codex pane(s) there, none named by the pane title or a codex resume argv; refusing to guess"
  done < "$work/codex_shared"
  [ "$codex_saved" -eq "$codex_total" ] || log "saved $codex_saved of $codex_total codex panes — see lines above for each one NOT SAVED"
fi

grok_home="${GROK_HOME:-$HOME/.grok}"
grok_sessions="$grok_home/sessions"
grok_total=0; grok_saved=0
: > "$work/grok_unsaved"
proc_named() {   # the first process named $2 in $1's tree, breadth first, three levels deep
  local level=0 cur="$1" next p
  while [ "$level" -le 3 ] && [ -n "$cur" ]; do
    for p in $cur; do
      if [ "$(awk -v p="$p" '$1 == p { n = $3; sub(/.*\//, "", n); print n; exit }' "$work/ptree")" = "$2" ]; then
        printf '%s' "$p"; return 0; fi
    done
    next="$(awk -v l=" $cur " 'index(l, " " $2 " ") { printf "%s ", $1 }' "$work/ptree")"
    cur="${next% }"; level=$((level + 1))
  done
  return 1
}
grok_unsaved() { log "$1 ($2): NOT SAVED (grok) — $3"; printf '%s\n' "$1" >> "$work/grok_unsaved"; }
while read -r pane ppid cmd target; do
  [ -n "$pane" ] || continue
  case "$cmd" in claude|codex) continue ;; esac                  # already handled above
  if [ "$cmd" != grok ]; then proc_named "$ppid" grok > /dev/null || continue; fi
  grok_total=$((grok_total + 1))
  opts="$(tmux display-message -p -t "$pane" '#{@tt_agent_session}|#{@tt_agent_state}|#{@tt_agent}' 2>/dev/null | head -n 1 | tr -d '[:cntrl:]')"
  gsid="${opts%%|*}"; gstate="${opts#*|}"; gharness="${gstate#*|}"; gstate="${gstate%%|*}"
  if [ -z "$gsid" ]; then
    grok_unsaved "$target" "$pane" "no session id recorded for this pane (Grok's TermTether hooks are not installed, or it was started before them)"; continue
  fi
  if [ "$gharness" != grok ]; then
    grok_unsaved "$target" "$pane" "the pane's recorded harness is '${gharness:-none}', not grok, so the session id is not Grok's; refusing to use it"; continue
  fi
  if ! [[ "$gsid" =~ $codex_uuid_re ]]; then
    grok_unsaved "$target" "$pane" "the recorded session id is not a UUID; refusing to use it"; continue
  fi
  if [ "$gstate" = ended ]; then
    grok_unsaved "$target" "$pane" "its recorded session $gsid has ended"; continue
  fi
  if [ -z "$(find "$grok_sessions" -mindepth 2 -maxdepth 2 -type d -name "$gsid" -print -quit 2>/dev/null)" ]; then
    grok_unsaved "$target" "$pane" "session $gsid is not under $grok_sessions (an earlier agent's id?); refusing to guess"; continue
  fi
  if claimed "$gsid"; then grok_unsaved "$target" "$pane" "session $gsid is already mapped to another pane"; continue; fi
  printf '%s grok %s\n' "$target" "$gsid" >> "$tmp"; printf '%s\n' "$gsid" >> "$work/claimed"; grok_saved=$((grok_saved + 1))
  log "$target ($pane): saved grok $gsid (session id from Grok's hook for this pane)"
done < "$work/panes"
[ "$grok_saved" -eq "$grok_total" ] || log "saved $grok_saved of $grok_total grok panes — see lines above for each one NOT SAVED"

saved=$(( $(wc -l < "$tmp" | tr -d ' ') - codex_saved - grok_saved ))
unsaved=$((total - saved - pending)); [ "$unsaved" -ge 0 ] || unsaved=0
if [ "$saved" -ne "$total" ]; then
  log "saved $saved of $total claude panes ($pending new with no transcript yet, $unsaved unsaved) — see lines above for each one NOT SAVED"
fi
mv -f "$tmp" "$map" 2>/dev/null

json_str() {
  local s="${1//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="$(printf '%s' "$s" | tr -d '[:cntrl:]')"
  printf '"%s"' "$s"
}
write_save_outcome() {
  local out="$dir/termtether-save-outcome.json" list="" n=0 target
  while read -r _ _ cmd target; do
    [ "$cmd" = "claude" ] || continue
    grep -qxF -- "$target" "$work/pendingt" 2>/dev/null && continue
    in_map "$target" "$map" && continue
    n=$((n + 1)); [ "$n" -le 20 ] || continue
    [ -n "$list" ] && list="$list,"
    list="$list$(json_str "$target")"
  done < "$work/panes"
  local clist="" cn=0
  while read -r target; do
    [ -n "$target" ] || continue
    cn=$((cn + 1)); [ "$cn" -le 20 ] || continue
    [ -n "$clist" ] && clist="$clist,"
    clist="$clist$(json_str "$target")"
  done < "$work/codex_unsaved"
  local glist="" gn=0
  while read -r target; do
    [ -n "$target" ] || continue
    gn=$((gn + 1)); [ "$gn" -le 20 ] || continue
    [ -n "$glist" ] && glist="$glist,"
    glist="$glist$(json_str "$target")"
  done < "$work/grok_unsaved"
  printf '{"at":"%s","kind":"resurrect-save","claudePanes":%s,"saved":%s,"pending":%s,"unsaved":%s,"unsavedTargets":[%s],"codexPanes":%s,"codexSaved":%s,"codexUnsaved":%s,"codexUnsavedTargets":[%s],"grokPanes":%s,"grokSaved":%s,"grokUnsaved":%s,"grokUnsavedTargets":[%s]}\n' \
    "$(date -u +%FT%TZ)" "$total" "$saved" "$pending" "$unsaved" "$list" "$codex_total" "$codex_saved" "$((codex_total - codex_saved))" "$clist" \
    "$grok_total" "$grok_saved" "$((grok_total - grok_saved))" "$glist" > "$out.tmp.$$" && mv -f "$out.tmp.$$" "$out"
}
write_save_outcome

literal_save_file() {
  local last="$dir/last" name file state="$dir/termtether-literal.done" out prev
  [ -L "$last" ] || return 0
  name="$(readlink "$last" 2>/dev/null)" || return 0
  case "$name" in ''|*/*) return 0 ;; esac                          # the plugin writes a bare basename
  file="$dir/$name"
  [ -f "$file" ] || return 0
  prev="$(cat "$state" 2>/dev/null)"
  [ "$prev" = "$name" ] && return 0
  out="$file.tt-literal.$$"
  awk 'function lit(s,   o, r) {
      o = ""
      while (match(s, /#+/)) {
        r = substr(s, RSTART, RLENGTH)
        o = o substr(s, 1, RSTART - 1) r (substr(s, RSTART + RLENGTH, 1) == "[" ? "" : r)
        s = substr(s, RSTART + RLENGTH)
      }
      return o s
    }
    BEGIN { FS = OFS = "\t" }
    $1 == "window" && NF >= 4 { $4 = lit($4) }
    $1 == "pane" && NF >= 8 { $7 = lit($7); $8 = lit($8) }
    $1 == "pane" && NF >= 11 {
      # fields 1-10 and an empty command (":"). A command containing a tab spans NF > 11; all of it goes.
      o = $1; for (i = 2; i <= 10; i++) o = o OFS $i
      print o OFS ":"; next
    }
    { print }' "$file" > "$out" \
    || { rm -f "$out"; log "could not rewrite $file for literal restore — left as saved"; return 0; }
  case "$prev" in ''|*/*) ;; *)
    if [ "$prev" != "$name" ] && [ -f "$dir/$prev" ] && cmp -s "$out" "$dir/$prev"; then
      rm -f -- "$out" "$file"                                         # same state as the previous save
      ln -fs "$prev" "$last"
      return 0
    fi ;;
  esac
  if cmp -s "$out" "$file"; then
    rm -f -- "$out"                                                   # nothing to rewrite
  else
    touch -r "$file" "$out" && mv -f "$out" "$file" \
      || { rm -f "$out"; log "could not rewrite $file for literal restore — left as saved"; return 0; }
  fi
  printf '%s\n' "$name" > "$state"
}
literal_save_file

if [ -f "$logf" ] && [ "$(wc -l < "$logf")" -gt 2000 ]; then tail -n 1000 "$logf" > "$logf.tmp.$$" && mv -f "$logf.tmp.$$" "$logf"; fi
exit 0

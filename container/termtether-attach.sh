#!/usr/bin/env bash
boot_mode=0; [ "${TT_ATTACH_MODE:-}" = boot ] && boot_mode=1; unset TT_ATTACH_MODE
[ "$boot_mode" = 1 ] && umask 077
s=""; cid=""
s_from_arg=0   # did the page NAME the session (?arg=), or is it last-ws / the default?
sub=""    # the proxy-stamped owner tag; never part of session selection
sock=""   # the proxy-stamped tmux socket name; never part of session selection either
grant=""  # the proxy-issued one-time grant; never part of session selection
ro=0      # the box stamped "role:ro" (a read-only viewer). Sticky: no later arg can clear it.
for a in "$@"; do
  case "$a" in
    cid:*) cid="${a#cid:}" ;;
    sub:*) sub="${a#sub:}" ;;
    sock:*) sock="${a#sock:}" ;;
    grant:*) grant="${a#grant:}" ;;
    role:ro) ro=1 ;;
    role:*) ;;   # any other role value changes nothing: only "ro" means anything, and it only takes away
    *) [ -z "$s" ] && [ -n "$a" ] && { s="$a"; s_from_arg=1; } ;;
  esac
done

tt_argv_tcp_listener() {
  local w want="" is_ttyd=0 on_sock=0 on_tcp=0 url_arg=0 rest c
  tt_iface() { case "$1" in *.sock|*.socket) on_sock=1 ;; *) on_tcp=1 ;; esac; }
  for w in "$@"; do
    if [ -n "$want" ]; then
      case "$want" in port) on_tcp=1 ;; iface) tt_iface "$w" ;; esac
      want=""; continue
    fi
    case "$w" in ttyd|ttyd.*|ttyd-[0-9]*|*/ttyd|*/ttyd.*|*/ttyd-[0-9]*) is_ttyd=1 ;; esac   # a versioned name too (ttyd-1.7.4), not a path that merely contains ttyd-
    case "$w" in
      --po*=*) on_tcp=1 ;;                       # --port=7681, --po=7681
      --po*) want=port ;;                        # --port 7681, --po 7681
      --int*=*) tt_iface "${w#*=}" ;;            # --interface=…, --int=…
      --int*) want=iface ;;                      # --interface …, --int …
      --url-arg|--url-a*|--url|--ur|--u) url_arg=1 ;;   # --url-arg and its unambiguous prefixes
      --*) ;;                                    # some other long option: not a listener
      -?*)
        rest="${w#-}"
        while [ -n "$rest" ]; do
          c="${rest%"${rest#?}"}"; rest="${rest#?}"
          case "$c" in
            p) if [ -n "$rest" ]; then on_tcp=1; else want=port; fi; break ;;
            i) if [ -n "$rest" ]; then tt_iface "$rest"; else want=iface; fi; break ;;
            a) url_arg=1 ;;
            U|c|H|u|g|s|w|t|T|m|I|b|P|C|K|A|d) if [ -z "$rest" ]; then want=skip; fi; break ;;
          esac
        done ;;
    esac
  done
  [ "$on_tcp" = 1 ] && return 0
  { [ "$is_ttyd" = 1 ] || [ "$url_arg" = 1 ]; } && [ "$on_sock" = 0 ]
}
tt_parent_tcp_ttyd() {
  local pa
  local -a words=()
  local ps_bin
  ps_bin="$(command -v ps 2>/dev/null)" || ps_bin=""
  for ps_bin in $ps_bin /bin/ps /usr/bin/ps; do [ -x "$ps_bin" ] && break; done
  pa="$("$ps_bin" -ww -o args= -p "$PPID" 2>/dev/null)" || pa=""
  [ -n "$pa" ] || return 0   # argv unreadable: fail closed
  read -r -a words <<<"$pa"
  tt_argv_tcp_listener "${words[@]}"
}
granted=0
# SAFETY: Only a 32-hex grant is used as a path component, so a client-chosen value cannot traverse out of the grant directory.
case "$grant" in *[!a-f0-9]*) grant="" ;; esac
if [ "${#grant}" = 32 ]; then
  g="$HOME/.config/termtether/ttyd-grants/$grant"
  # SAFETY: One unlink without -f consumes the grant, so exactly one terminal opens per grant, and a symlink is never accepted.
  [ -f "$g" ] && [ ! -L "$g" ] && rm -- "$g" 2>/dev/null && granted=1
fi
# SAFETY: Without a grant, no shell under a TCP-listening ttyd: any web page on the machine can dial a loopback port.
if [ "$granted" != 1 ] && tt_parent_tcp_ttyd; then
  printf '\r\ntermtether: refused - this terminal was not opened through TermTether.\r\n' >&2
  printf 'ttyd is still listening on a TCP port; run `termtether repair` to move it to its private socket.\r\n' >&2
  sleep 1   # ttyd closes the WebSocket when this exits; let the reason reach the screen first
  exit 1
fi
[[ "$cid" =~ ^[A-Za-z0-9_-]{1,64}$ ]] || cid=""
case "$sub" in ''|*[!a-f0-9]*) sub="" ;; esac          # owner tag is fixed-shape hex, or nothing
case "$sock" in ''|.|..|default|*[!A-Za-z0-9._-]*) sock="" ;; esac
[ "${#sock}" -gt 32 ] && sock=""
TM=(tmux)
[ -n "$sock" ] && TM+=(-L "$sock")
if [ -n "$sock" ]; then
  term_dir="$HOME/.config/termtether/sockets/$sock"
  lock_name="attach.$sock.lock"
  halt_file="$HOME/tmux_no_auto_restore.$sock"
  resurrect_default="$HOME/.local/share/tmux/resurrect/by-socket/$sock"
else
  term_dir="$HOME/.config/termtether"
  lock_name="attach.lock"
  halt_file="$HOME/tmux_no_auto_restore"
  resurrect_default="$HOME/.local/share/tmux/resurrect"
fi
[ -z "$s" ] && s="$(cat "$term_dir/last-ws" 2>/dev/null)"
[ -z "$s" ] && s="main"
case "$s" in ''|*[!A-Za-z0-9._-]*) s=main ;; esac

TM_CANDIDATES="/opt/homebrew/bin/tmux /home/linuxbrew/.linuxbrew/bin/tmux /usr/local/bin/tmux /snap/bin/tmux /usr/bin/tmux"
TM_KEPT_FLOOR="3.5"   # = depver.mjs DEPS tmux floor = product.sh TT_TMUX_FLOOR (tmux-kept.test.mjs pins it)
tm_vkey() {
  local r=0
  [[ "$1" =~ ^([0-9]+)\.([0-9]+)([a-z]?)$ ]] || return 1
  [ -n "${BASH_REMATCH[3]}" ] && r=$(( $(printf '%d' "'${BASH_REMATCH[3]}") - 96 ))
  printf '%d' $(( 10#${BASH_REMATCH[1]} * 100000 + 10#${BASH_REMATCH[2]} * 100 + r ))
}
tm_kept=""
tm_kv="$("$HOME/.local/bin/tmux" -V 2>/dev/null)" && tm_kv="${tm_kv#tmux }" && tm_kk="$(tm_vkey "$tm_kv")" &&
  [ "$tm_kk" -ge "$(tm_vkey "$TM_KEPT_FLOOR")" ] && tm_kept="$HOME/.local/bin/tmux"
tm_path="$(command -v tmux 2>/dev/null || true)"
if [ -n "${TT_TMUX:-}" ]; then
  TM[0]="$TT_TMUX"
else
  case " $TM_CANDIDATES /bin/tmux $HOME/.local/bin/tmux " in
    *" $tm_path "*) tm_path="" ;;
  esac
  if [ -z "$tm_path" ]; then
    tm_first=""; tm_pick=""
    for tm_c in $tm_kept $TM_CANDIDATES; do
      [ -x "$tm_c" ] || continue
      [ -n "$tm_first" ] || tm_first="$tm_c"
      if "$tm_c" "${TM[@]:1}" has-session >/dev/null 2>&1; then tm_pick="$tm_c"; break; fi
    done
    [ -n "${tm_pick:-$tm_first}" ] && TM[0]="${tm_pick:-$tm_first}"
  fi
fi
[ -n "$tm_kept" ] && [ "${TM[0]}" = "$tm_kept" ] && { PATH="$HOME/.local/bin:$PATH"; export PATH; }

tt_ro_version_ok() {
  local v="${1#tmux }"
  v="${v#next-}"; v="${v%%-*}"
  [[ "$v" =~ ^([0-9]+)\.([0-9]+)[a-z]?$ ]] || return 1
  local maj=$((10#${BASH_REMATCH[1]})) min=$((10#${BASH_REMATCH[2]}))
  [ "$maj" -gt 3 ] || { [ "$maj" -eq 3 ] && [ "$min" -ge 2 ]; }
}
if [ "$ro" = 1 ]; then
  if ! tt_ro_version_ok "$("${TM[0]}" -V 2>/dev/null)"; then
    printf '\r\nView-only access needs tmux 3.2 or newer on this box. Ask the box owner to update tmux.\r\n'
    exit 1
  fi
  ro_s=""; ro_first=""
  while IFS= read -r n; do
    case "$n" in ''|auto-update-*|*[!A-Za-z0-9._-]*) continue ;; esac
    [ -n "$ro_first" ] || ro_first="$n"
    [ "$n" = "$s" ] && { ro_s="$n"; break; }
  done < <("${TM[@]}" list-sessions -F '#{session_name}' 2>/dev/null)
  ro_s="${ro_s:-$ro_first}"
  if [ -z "$ro_s" ] || ! "${TM[@]}" has-session -t "=$ro_s" 2>/dev/null; then
    printf '\r\nNothing to watch: no tmux session is running on this box.\r\n'
    exit 1
  fi
  exec "${TM[@]}" attach -f read-only,ignore-size -t "=$ro_s"
fi

lock=""
if command -v flock >/dev/null 2>&1; then lock=flock
elif [ -x /usr/bin/perl ]; then lock=perl
fi
if [ -n "$lock" ] &&
   { [ -d "$HOME/.tmux/plugins/tmux-continuum" ] || [ -d "$HOME/.tmux/plugins/tmux-resurrect" ] ||
     [ -e "$HOME/.local/share/tmux/resurrect/last" ] || grep -qs '@resurrect-dir' "$HOME/.tmux.conf"; }; then
  lockdir="${XDG_RUNTIME_DIR:-$HOME/.config/termtether}"
  # shellcheck disable=SC2174
  mkdir -p -m 700 "$lockdir" 2>/dev/null
  chmod 700 "$lockdir" 2>/dev/null
  (umask 077; : >> "$lockdir/$lock_name") 2>/dev/null
  chmod 600 "$lockdir/$lock_name" 2>/dev/null
  (
    case "$lock" in
      flock) flock -w 60 9 ;;
      perl) /usr/bin/perl -e 'open(my $f, ">&=9") or exit 1; $SIG{ALRM} = sub { exit 1 }; alarm 60; exit(flock($f, 2) ? 0 : 1)' ;;
      *) false ;;
    esac || exit 0
    "${TM[@]}" has-session 2>/dev/null 9>&- && exit 0   # server is up: another tab already did this
    halt="$halt_file"
    mark='# termtether-attach: borrowed for one server start — safe to delete'
    borrowed='# termtether-attach( \([^)]*\))?: borrowed for one server start — safe to delete'
    if [ -e "$halt" ] && grep -qxE "$borrowed" "$halt" 2>/dev/null; then rm -f "$halt"; fi
    if [ -e "$halt" ]; then
      "${TM[@]}" new-session -d -s "$s" 2>/dev/null 9>&-
      exit 0
    fi
    settle() {
      "${TM[@]}" has-session 2>/dev/null 9>&- || "${TM[@]}" new-session -d -s "$s" 2>/dev/null 9>&-
      "${TM[@]}" set -s exit-empty on 2>/dev/null 9>&-
    }
    trap 'rm -f "$halt"; settle' EXIT
    printf '%s\n' "$mark" > "$halt" || exit 0
    "${TM[@]}" start-server \; set -s exit-empty off 2>/dev/null 9>&- || exit 0
    restore="$("${TM[@]}" show -gv @resurrect-restore-script-path 2>/dev/null 9>&-)"
    dir="$("${TM[@]}" show -gv @resurrect-dir 2>/dev/null 9>&-)"
    case "$dir" in "~"*) dir="$HOME${dir#\~}";; esac
    [ -n "$dir" ] || dir="$resurrect_default"
    [ -x "$restore" ] && [ -e "$dir/last" ] || exit 0
    sock_path="$("${TM[@]}" display-message -p '#{socket_path}' 2>/dev/null 9>&-)"
    [ -n "$sock_path" ] || exit 0
    TMUX="$sock_path,$$,0" "$restore" >/dev/null 2>&1 9>&-
  ) 9>"$lockdir/$lock_name"
fi
if [ "$boot_mode" = 1 ]; then exit 0; fi

tt_stale_spinners() {
  local all pid ppid a0 a1 p2 b0 b1 parent
  all="$(cat)"
  tt_runs() {
    case "$2" in */tmux-resurrect/scripts/"$1") return 0 ;; bash|sh|*/bash|*/sh) ;; *) return 1 ;; esac
    case "$3" in */tmux-resurrect/scripts/"$1") return 0 ;; esac
    return 1
  }
  while read -r pid ppid a0 a1 _; do
    case "$pid" in ''|*[!0-9]*) continue ;; esac
    tt_runs tmux_spinner.sh "$a0" "$a1" || continue
    parent=0
    while read -r p2 _ b0 b1 _; do
      [ "$p2" = "$ppid" ] || continue
      { tt_runs restore.sh "$b0" "$b1" || tt_runs save.sh "$b0" "$b1"; } && parent=1
      break
    done <<< "$all"
    [ "$parent" = 1 ] || printf '%s\n' "$pid"
  done <<< "$all"
}
tt_stale_spinners < <(ps -u "$(id -u)" -o pid= -o ppid= -o args= 2>/dev/null) 2>/dev/null |
  while read -r p; do kill -TERM "$p" 2>/dev/null; done
if [ -n "$cid" ]; then
  d="$term_dir/clients"; mkdir -p "$d" 2>/dev/null
  t="$(tty 2>/dev/null)"; case "$t" in /dev/*) printf '%s\t%s\t%s' "$t" "$$" "$sub" > "$d/$cid" 2>/dev/null ;; esac
  trap 'rm -f "$d/$cid"' EXIT
fi
tt_pick_session() {
  local want="$1" may="${2:-1}" first="" n
  while IFS= read -r n; do
    [ -n "$n" ] || continue
    [ "$n" = "$want" ] && { printf '%s' "$want"; return 0; }
    [ "$may" = 1 ] || continue
    case "$n" in auto-update-*|*[!A-Za-z0-9._-]*) continue ;; esac
    [ -n "$first" ] || first="$n"
  done
  printf '%s' "${first:-$want}"
}
tab_cid=""; [[ "$cid" =~ ^[A-Za-z0-9_-]{1,64}$ ]] && tab_cid="$cid"
may_fallback=0
if [ "$s_from_arg" != 1 ]; then
  may_fallback=1
else
  lw="$(cat "$term_dir/last-ws" 2>/dev/null)"; lw="${lw//[[:space:]]/}"
  [ -n "$lw" ] && [ "$lw" = "$s" ] && may_fallback=1
  if [ "$may_fallback" != 1 ] && [ -n "$tab_cid" ] && [ -f "$term_dir/tabs/$tab_cid" ]; then
    rec="$(cat "$term_dir/tabs/$tab_cid" 2>/dev/null)"
    case "$rec" in
      *$'\t'*) [ "${rec%%$'\t'*}" = "$sub" ] && [ "${rec#*$'\t'}" = "$s" ] && may_fallback=1 ;;
    esac
  fi
fi
s_live="$("${TM[@]}" list-sessions -F '#{session_name}' 2>/dev/null | tt_pick_session "$s" "$may_fallback")"
case "$s_live" in *[!A-Za-z0-9._-]*) s_live="" ;; esac   # belt and braces, the same rule as "$s"
if [ -n "$s_live" ] && [ "$s_live" != "$s" ]; then
  s="$s_live"
  mkdir -p "$term_dir" 2>/dev/null && printf '%s' "$s" > "$term_dir/last-ws" 2>/dev/null
fi
if [ -n "$tab_cid" ]; then
  td="$term_dir/tabs"
  (umask 077; mkdir -p "$td") 2>/dev/null
  find "$td" -type f -mtime +7 -delete 2>/dev/null
  (umask 077; printf '%s\t%s' "$sub" "$s" > "$td/$tab_cid") 2>/dev/null
fi
exec "${TM[@]}" new -A -s "$s" \; set -g detach-on-destroy off

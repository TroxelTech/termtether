# shellcheck shell=bash

TT_PKG_LOCK_FILES="${TT_PKG_LOCK_FILES:-/var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/lib/apt/lists/lock /var/cache/apt/archives/lock}"
TT_PKG_HB_MARK='  ... '

tt_pkg_secs() {
  local s="${1:-0}"
  if [ "$s" -ge 60 ]; then printf '%dm%02ds' $((s / 60)) $((s % 60)); else printf '%ds' "$s"; fi
}

tt_pkg_now() { date +%s; }

tt_pkg_proc_name() {
  local n
  n="$(ps -o comm= -p "$1" 2>/dev/null | head -n 1)" || n=""
  [ -n "$n" ] || n="$(cat "/proc/$1/comm" 2>/dev/null)" || n=""
  printf '%s' "${n:-unknown}"
}

tt_pkg_lock_holders() {
  local pids="" p seen=" "
  if command -v fuser >/dev/null 2>&1; then
    # shellcheck disable=SC2086  # the lock-file list is word-split on purpose
    pids="$(sudo -n fuser $TT_PKG_LOCK_FILES 2>/dev/null || fuser $TT_PKG_LOCK_FILES 2>/dev/null || true)"
  fi
  if [ -z "$(printf '%s' "$pids" | tr -dc '0-9')" ] && command -v pgrep >/dev/null 2>&1; then
    pids="$(pgrep -x 'apt|apt-get|aptitude|dpkg' 2>/dev/null || true) $(pgrep -f '/unattended-upgrade( |$)' 2>/dev/null || true)"
  fi
  for p in $pids; do
    p="$(printf '%s' "$p" | tr -dc '0-9')"
    [ -n "$p" ] || continue
    case "$seen" in *" $p "*) continue ;; esac
    seen="$seen$p "
    printf '%s %s\n' "$p" "$(tt_pkg_proc_name "$p")"
  done
  return 0
}

tt_pkg_wait_lock() {
  local start now waited holders last="" pid name hb="${TT_PKG_HEARTBEAT:-10}" max="${TT_PKG_LOCK_WAIT:-600}"
  start="$(tt_pkg_now)"
  while :; do
    holders="$(tt_pkg_lock_holders)"
    [ -n "$holders" ] || break
    while read -r pid name; do
      [ -n "$pid" ] || continue
      case " $last " in *" $pid "*) continue ;; esac
      last="$last $pid"
      tt_say "  waiting for ${name} (pid ${pid}) to release the package lock — normal on a freshly booted cloud VM"
    done <<EOF
$holders
EOF
    now="$(tt_pkg_now)"; waited=$((now - start))
    if [ "$waited" -ge "$max" ]; then
      tt_warn "the package lock is still held after $(tt_pkg_secs "$waited") — trying anyway; apt waits up to $(tt_pkg_secs "$max") more for it."
      return 0
    fi
    sleep "$hb"
    now="$(tt_pkg_now)"
    tt_say "${TT_PKG_HB_MARK}still waiting for the package lock — $(tt_pkg_secs $((now - start))) elapsed"
  done
  if [ -n "$last" ]; then tt_ok "package lock released after $(tt_pkg_secs $(($(tt_pkg_now) - start)))"; fi
  return 0
}

tt_pkg_sudo_prime() {
  local out
  declare -F tt_sudo_state >/dev/null || { sudo -v 2>/dev/null || true; return 0; }
  tt_sudo_once
  case "$TT_SUDO_STATE" in root|nopasswd) return 0 ;; esac
  if ! tt_sudo_usable; then tt_warn "not using sudo: $(tt_sudo_why)."; return 1; fi
  out="$(sudo -v 2>&1 >/dev/null)" && return 0
  tt_sudo_mark_refused "$out"
  tt_warn "sudo refused${TT_SUDO_DETAIL:+: $TT_SUDO_DETAIL} — not using sudo for the rest of this install."
  return 1
}

# shellcheck disable=SC2034  # TT_PKG_APT is read by the callers (setup.sh, node-runtime.sh)
tt_pkg_apt_argv() {
  local env=(DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a) why
  why="$(sudo -n "${env[@]}" apt-get --version 2>&1 >/dev/null)" || true
  case "$why" in
    *"not allowed to set"*)
      tt_log "--- sudo refuses to set ${env[*]} (sudoers without SETENV): running apt-get without them"
      tt_warn "sudo here may not set DEBIAN_FRONTEND — running apt-get without it (see the log)."
      env=() ;;
  esac
  TT_PKG_APT=(sudo "${env[@]}" apt-get -q -y
    -o "DPkg::Lock::Timeout=${TT_PKG_LOCK_WAIT:-600}"
    -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)
}

tt_pkg_alive() {
  local st
  st="$(cat "/proc/$1/stat" 2>/dev/null)" || return 1
  st="${st##*) }"
  [ -n "$st" ] && [ "${st%% *}" != Z ]
}

tt_pkg_tree() {
  local all="" f st pid ppid out=" " frontier="$*" next p
  for f in /proc/[0-9]*/stat; do
    st="$(cat "$f" 2>/dev/null)" || continue
    pid="${st%% *}"; st="${st##*) }"; st="${st#* }"; ppid="${st%% *}"
    all="$all$pid:$ppid "
  done
  for p in $frontier; do out="$out$p "; done
  while [ -n "$frontier" ]; do
    next=""
    for p in $all; do
      case " $frontier " in *" ${p#*:} "*) ;; *) continue ;; esac
      case "$out" in *" ${p%%:*} "*) continue ;; esac
      out="$out${p%%:*} "; next="$next ${p%%:*}"
    done
    frontier="${next# }"
  done
  out="${out# }"; printf '%s' "${out% }"
}

tt_pkg_start() {
  local st
  st="$(cat "/proc/$1/stat" 2>/dev/null)" || return 1
  st="${st##*) }"   # field 3 on; comm (field 2) may hold spaces and parens
  # shellcheck disable=SC2086  # split into fields on purpose
  set -- $st
  [ "$#" -ge 20 ] || return 1
  printf '%s' "${20}"
}

tt_pkg_ids() {
  local p t out=""
  for p in "$@"; do t="$(tt_pkg_start "$p")" && out="$out $p:$t"; done
  printf '%s' "${out# }"
}

tt_pkg_same() {
  local t
  tt_pkg_alive "${1%%:*}" || return 1
  t="$(tt_pkg_start "${1%%:*}")" || return 1
  [ "$t" = "${1#*:}" ]
}

tt_pkg_signal() {
  local sig="$1" id pids=""
  shift
  for id in "$@"; do tt_pkg_same "$id" && pids="$pids ${id%%:*}"; done
  [ -n "$pids" ] || return 0
  # shellcheck disable=SC2086  # a pid list
  kill -s "$sig" $pids 2>/dev/null || true
  # shellcheck disable=SC2086
  sudo -n kill -s "$sig" $pids >/dev/null 2>&1 || true
}

tt_pkg_stop() {
  local tree ids left kids pids id p i grace="${TT_PKG_KILL_GRACE:-30}"
  tree="$(tt_pkg_tree "$1")"
  # shellcheck disable=SC2086  # a pid list
  ids="$(tt_pkg_ids $tree)"
  tt_log "--- time limit: TERM to ${tree}"
  # shellcheck disable=SC2086  # an id list
  tt_pkg_signal TERM $ids
  i=0
  while :; do
    left=""
    for id in $ids; do tt_pkg_same "$id" && left="$left $id"; done
    [ -n "$left" ] || return 0
    [ "$i" -lt $((grace * 5)) ] || break
    sleep 0.2 2>/dev/null || sleep 1
    i=$((i + 1))
  done
  pids=""; for id in $left; do pids="$pids ${id%%:*}"; done
  kids=""
  # shellcheck disable=SC2086  # a pid list
  for p in $(tt_pkg_tree $pids); do
    case " $left " in *" $p:"*) continue ;; esac
    kids="$kids $p"
  done
  # shellcheck disable=SC2086
  left="${left# } $(tt_pkg_ids $kids)"
  pids=""; for id in $left; do pids="$pids ${id%%:*}"; done
  tt_log "--- still running after ${grace}s: KILL to ${pids# }"
  # shellcheck disable=SC2086
  tt_pkg_signal KILL $left
  return 0
}

tt_pkg_last_line() {
  local max="${TT_PKG_HB_MAX:-100}"
  tail -c 16384 "$1" 2>/dev/null \
    | LC_ALL=C tr '\r\t' '\n ' \
    | LC_ALL=C tr -d '\000-\010\013-\037\177' \
    | LC_ALL=C sed 's/\xc2[\x80-\x9f]//g' \
    | grep -v "^${TT_PKG_HB_MARK}" | grep -v '^[[:space:]]*$' | tail -n 1 | LC_ALL=C cut -b "1-${max}"
}

tt_pkg_installing() {
  tt_say ""
  tt_say "  installing — this can take a few minutes, nothing to do but wait…"
  if [ -n "${TT_INSTALL_LOG:-}" ] && [ "$TT_INSTALL_LOG" != /dev/null ]; then
    tt_hint "a progress line appears here every ${TT_PKG_HEARTBEAT:-10}s; the package output goes to this log: $TT_INSTALL_LOG"
  else
    tt_hint "package output goes to the log; a progress line appears here every ${TT_PKG_HEARTBEAT:-10}s."
  fi
}

tt_pkg_heartbeat() {
  local label="$1" start="$2" hb="${TT_PKG_HEARTBEAT:-10}" sp="" last now
  trap '[ -z "$sp" ] || kill "$sp" 2>/dev/null; exit 0' TERM
  while :; do
    sleep "$hb" & sp=$!
    wait "$sp" || true
    sp=""
    now="$(tt_pkg_now)"
    last=""
    if [ -n "${TT_INSTALL_LOG:-}" ] && [ "$TT_INSTALL_LOG" != /dev/null ] && [ -r "$TT_INSTALL_LOG" ]; then
      last="$(tt_pkg_last_line "$TT_INSTALL_LOG")" || last=""
    fi
    tt_say "${TT_PKG_HB_MARK}${label}: still running — $(tt_pkg_secs $((now - start))) elapsed${last:+ · $last}"
  done
}

tt_pkg_run() {
  local quiet=""
  [ "${1:-}" != -q ] || { quiet=1; shift; }
  local label="$1"; shift
  local secs="${TT_PKG_TIMEOUT:-900}" start hb rc=0 took cpid
  start="$(tt_pkg_now)"
  TT_PKG_RC=""; TT_PKG_TIMED_OUT=""
  tt_log "--- ${label}: $* (limit ${secs}s)"
  tt_pkg_heartbeat "$label" "$start" &
  hb=$!
  "$@" </dev/null &
  cpid=$!
  # shellcheck disable=SC2034  # read by setup.sh's EXIT trap (ttyd-socket.sh: tt_ttyd_pkg_exit)
  TT_PKG_CPID="$cpid"   # for an EXIT trap: is a package step still running as this shell dies?
  while tt_pkg_alive "$cpid"; do
    if [ $(($(tt_pkg_now) - start)) -ge "$secs" ]; then
      TT_PKG_TIMED_OUT=1
      tt_pkg_stop "$cpid"
      break
    fi
    sleep 0.2 2>/dev/null || sleep 1
  done
  wait "$cpid" || rc=$?
  # shellcheck disable=SC2034
  TT_PKG_CPID=""
  [ -z "$TT_PKG_TIMED_OUT" ] || rc=124
  kill "$hb" 2>/dev/null || true
  wait "$hb" 2>/dev/null || true
  took=$(($(tt_pkg_now) - start))
  TT_PKG_RC="$rc"
  tt_log "--- ${label}: exit ${rc} after ${took}s"
  [ "$rc" = 0 ] && return 0
  [ -n "$quiet" ] || tt_pkg_report "$label"
  return "$rc"
}

# shellcheck disable=SC2016  # the backticks are text for the human, not expansions
tt_pkg_recovery() {
  if   command -v apt-get >/dev/null 2>&1; then printf '%s' 'run `sudo dpkg --configure -a` then re-run the installer'
  elif command -v dnf     >/dev/null 2>&1; then printf '%s' 'run `sudo dnf check` (and `sudo dnf history` to review the last transaction), then re-run the installer'
  elif command -v pacman  >/dev/null 2>&1; then printf '%s' 'if no pacman is still running and it reports a locked database, run `sudo rm -f /var/lib/pacman/db.lck`, then re-run the installer'
  elif command -v apk     >/dev/null 2>&1; then printf '%s' 'run `sudo apk fix` then re-run the installer'
  elif command -v zypper  >/dev/null 2>&1; then printf '%s' 'run `sudo zypper verify` then re-run the installer'
  fi
}

tt_pkg_report() {
  if [ -n "${TT_PKG_TIMED_OUT:-}" ]; then
    tt_err "$1 did not finish within $(tt_pkg_secs "${TT_PKG_TIMEOUT:-900}") — stopped it."
    tt_hint "Something is still holding it up (a package lock, a slow mirror, a prompt). Re-run once the box"
    tt_hint "has settled, or raise the limit with TT_PKG_TIMEOUT=<seconds>."
  else
    tt_err "$1 failed (exit ${TT_PKG_RC:-?})."
  fi
  local fix
  fix="$(tt_pkg_recovery)"
  [ -z "$fix" ] || tt_hint "if it stopped part-way through installing: $fix."
  if [ -n "${TT_INSTALL_LOG:-}" ] && [ "$TT_INSTALL_LOG" != /dev/null ]; then
    tt_hint "its full output is in the log: $TT_INSTALL_LOG"
  fi
  return 0
}

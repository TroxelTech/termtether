# shellcheck shell=bash

TT_PKG_HB_MARK='  ... '

tt_pkg_secs() {
  local s="${1:-0}"
  if [ "$s" -ge 60 ]; then printf '%dm%02ds' $((s / 60)) $((s % 60)); else printf '%ds' "$s"; fi
}

tt_pkg_now() { date +%s; }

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
  TT_PKG_APT=(sudo "${env[@]}" apt-get -y -o quiet=0
    -o "DPkg::Lock::Timeout=${TT_PKG_LOCK_WAIT:-600}"
    -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)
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
  local label="$1" start="$2" hb="${TT_PKG_HEARTBEAT:-10}" slow="${TT_PKG_SLOW:-900}" sp="" last now told=""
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
    if [ -z "$told" ] && [ $((now - start)) -ge "$slow" ]; then
      told=1
      tt_warn "${label} has been running for $(tt_pkg_secs $((now - start))). It is left to finish: stopping a package manager part-way can leave the system's packages half-installed."
      if [ -n "${TT_INSTALL_LOG:-}" ] && [ "$TT_INSTALL_LOG" != /dev/null ]; then
        tt_hint "the log shows what it is doing or waiting for: $TT_INSTALL_LOG"
      fi
    fi
  done
}

tt_pkg_run() {
  local quiet=""
  [ "${1:-}" != -q ] || { quiet=1; shift; }
  local label="$1"; shift
  local start hb rc=0 took cpid
  start="$(tt_pkg_now)"
  TT_PKG_RC=""
  tt_log "--- ${label}: $*"
  tt_pkg_heartbeat "$label" "$start" &
  hb=$!
  "$@" </dev/null &
  cpid=$!
  wait "$cpid" || rc=$?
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
  tt_err "$1 failed (exit ${TT_PKG_RC:-?})."
  local fix
  fix="$(tt_pkg_recovery)"
  [ -z "$fix" ] || tt_hint "if it stopped part-way through installing: $fix."
  if [ -n "${TT_INSTALL_LOG:-}" ] && [ "$TT_INSTALL_LOG" != /dev/null ]; then
    tt_hint "its full output is in the log: $TT_INSTALL_LOG"
  fi
  return 0
}

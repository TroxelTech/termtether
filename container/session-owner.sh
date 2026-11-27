# shellcheck shell=bash

tt_session_owner_uid() {
  local v=""
  { IFS= read -r v || :; } 2>/dev/null < "${TT_LOGINUID_FILE:-/proc/self/loginuid}" || v=""
  case "$v" in ''|4294967295|*[!0-9]*) v="${SUDO_UID:-}" ;; esac
  case "$v" in ''|*[!0-9]*) return 0 ;; esac
  printf '%s\n' "$v"
}

tt_session_foreign() {
  local o
  o="$(tt_session_owner_uid)"
  [ -n "$o" ] && [ "$o" != "$(id -u)" ]
}

tt_session_bus_foreign() {
  local a="${1%%;*}" p o
  case "$a" in
    unix:path=*)
      p="${a#unix:path=}"; p="${p%%,*}"
      if [ -n "$p" ] && [ -e "$p" ]; then
        o="$(tt_owner_uid "$p")"
        if [ -n "$o" ]; then
          if [ "$o" = "$(id -u)" ]; then return 1; fi
          return 0
        fi
      fi ;;
  esac
  tt_session_foreign
}

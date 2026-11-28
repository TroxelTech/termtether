# shellcheck shell=bash

tt_consent_tty() { (: < "${TT_TTY:-/dev/tty}") 2>/dev/null; }

tt_consent_ask() {
  local reply
  if [ "${2:-}" = yes ]; then
    printf '\n    %s [Y/n] ' "$1" >> "${TT_TTY_OUT:-${TT_TTY:-/dev/tty}}"
    read -r reply < "${TT_TTY:-/dev/tty}" || return 1
    case "$reply" in ''|y|Y|yes|YES|Yes) return 0 ;; *) return 1 ;; esac
  fi
  printf '\n    %s [y/N] ' "$1" >> "${TT_TTY_OUT:-${TT_TTY:-/dev/tty}}"
  read -r reply < "${TT_TTY:-/dev/tty}" || reply=""
  case "$reply" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}

tt_consent_pick() {
  local q="$1" reply c
  shift
  printf '\n    %s ' "$q" >> "${TT_TTY_OUT:-${TT_TTY:-/dev/tty}}"
  read -r reply < "${TT_TTY:-/dev/tty}" || reply=""
  reply="$(printf '%s' "$reply" | tr '[:upper:]' '[:lower:]')"
  [ -n "$reply" ] || return 1
  for c in "$@"; do
    case "$reply" in "$c"|"$(printf '%s' "$c" | cut -c1)") printf '%s' "$c"; return 0 ;; esac
  done
  return 1
}

tt_consent_possible() {
  [ -z "${TT_AUTO_UPDATE:-}" ] || return 1
  [ -z "${TERMTETHER_YES:-}" ] || return 0
  [ -z "${TT_UPDATE:-}" ] || return 1
  tt_consent_tty
}

tt_consent() {
  if [ -n "${TT_AUTO_UPDATE:-}" ]; then
    tt_hint "the unattended auto-update never installs or fetches anything."; return 1
  fi
  if [ -n "${TERMTETHER_YES:-}" ]; then
    tt_hint "TERMTETHER_YES is set — ${2:-install}ing without asking."; return 0
  fi
  if [ -n "${TT_UPDATE:-}" ]; then
    tt_hint "an update does not ask, so nothing is ${2:-install}ed. TERMTETHER_YES=1 allows it for one run."; return 1
  fi
  if ! tt_consent_tty; then
    tt_hint "no interactive terminal to ask on, so nothing is ${2:-install}ed. TERMTETHER_YES=1 allows it for one run."; return 1
  fi
  tt_consent_ask "$1" "${3:-}"
}

tt_consent_pkgs() { tt_consent "$1" install; }
tt_consent_pkgs_default_yes() { tt_consent "$1" install yes; }
tt_consent_fetch() { tt_consent "$1" fetch; }

tt_prereq_missing() {
  local bin="$1" c b v out="" ok=""
  shift
  for c in "$@"; do command -v "$c" >/dev/null 2>&1 || out="$out $c"; done
  for b in "$bin/ttyd" "$(command -v ttyd 2>/dev/null || true)"; do
    [ -n "$b" ] && [ -x "$b" ] || continue
    v="$(tt_ttyd_version "$b" 2>/dev/null)" || continue
    tt_version_ge "$v" "${TT_TTYD_SOCKET_MIN:-1.4.0}" && { ok=1; break; }
  done
  [ -n "$ok" ] || out="$out ttyd"
  printf '%s' "${out# }"
}

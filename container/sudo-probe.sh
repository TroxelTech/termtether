# shellcheck shell=bash

TT_SUDO_STATE=""
TT_SUDO_DETAIL=""

tt_sudo_probe() {
  local out g
  TT_SUDO_DETAIL=""
  if [ "$(id -u)" = 0 ]; then TT_SUDO_STATE=root; return 0; fi
  if ! command -v sudo >/dev/null 2>&1; then TT_SUDO_STATE=nosudo; return 0; fi
  if out="$(sudo -n true 2>&1 </dev/null)"; then TT_SUDO_STATE=nopasswd; return 0; fi
  TT_SUDO_DETAIL="$(printf '%s\n' "$out" | sed -n '/./{p;q;}')"
  if sudo -n -l >/dev/null 2>&1 </dev/null; then TT_SUDO_STATE=password; return 0; fi
  case "$out" in
    *"password is required"*) ;;
    *) TT_SUDO_STATE=none; return 0 ;;   # "may not run sudo", "not in the sudoers file", a broken sudo ...
  esac
  if [ -n "${TT_TRY_SUDO:-}" ]; then TT_SUDO_STATE=password; return 0; fi
  for g in $(id -nG 2>/dev/null); do
    case "$g" in sudo|admin|wheel) TT_SUDO_STATE=password; return 0 ;; esac
  done
  TT_SUDO_STATE=none
}

tt_sudo_once() { [ -n "$TT_SUDO_STATE" ] || tt_sudo_probe; }

tt_sudo_state() {
  tt_sudo_once
  printf '%s' "$TT_SUDO_STATE"
}

tt_sudo_tty() {
  if declare -F tt_consent_tty >/dev/null; then tt_consent_tty; else (: < /dev/tty) 2>/dev/null; fi
}

tt_sudo_usable() {
  tt_sudo_once
  case "$TT_SUDO_STATE" in
    root|nopasswd) return 0 ;;
    password) [ -z "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ] && tt_sudo_tty ;;
    *) return 1 ;;
  esac
}

tt_sudo_why() {
  local me; me="$(id -un 2>/dev/null || echo "$USER")"
  tt_sudo_once
  case "$TT_SUDO_STATE" in
    nosudo) printf 'this system has no sudo command' ;;
    none)
      printf "this account (%s) can't use sudo" "$me"
      if [ -n "$TT_SUDO_DETAIL" ]; then printf ': sudo says "%s", and %s is not in the sudo, admin or wheel group' "$TT_SUDO_DETAIL" "$me"; fi ;;
    password)
      tt_sudo_usable && return 0
      if [ -n "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ]; then printf "sudo needs %s's password, and an update never asks for one" "$me"
      else printf "sudo needs %s's password, and this run has no terminal to type it on" "$me"; fi ;;
  esac
}

tt_sudo_mark_refused() {
  TT_SUDO_STATE=none
  TT_SUDO_DETAIL="$(printf '%s\n' "${1:-}" | sed -n '/./{p;q;}')"
}

tt_sudo_admin_pkg_cmd() {
  if   command -v apt-get >/dev/null 2>&1; then printf 'sudo apt-get install -y %s' "$*"
  elif command -v dnf     >/dev/null 2>&1; then printf 'sudo dnf install -y %s' "$*"
  elif command -v pacman  >/dev/null 2>&1; then printf 'sudo pacman -S --needed %s' "$*"
  elif command -v apk     >/dev/null 2>&1; then printf 'sudo apk add %s' "$*"
  elif command -v zypper  >/dev/null 2>&1; then printf 'sudo zypper install -y %s' "$*"
  else printf 'install with the package manager: %s' "$*"; fi
}

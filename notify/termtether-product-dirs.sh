# shellcheck shell=bash
tt_product_dirs() {
  if [ -n "${TT_CONFIG_DIR:-}" ]; then
    printf '%s\n' "$TT_CONFIG_DIR"
    return 0
  fi
  local root="${XDG_CONFIG_HOME:-$HOME/.config}" d
  for d in "$root"/termtether "$root"/termtether-*; do
    [ -d "$d" ] && [ -f "$d/webpush.env" ] || continue
    printf '%s\n' "$d"
  done
  if [ -f /etc/termtether/webpush.env ]; then
    printf '%s\n' /etc/termtether
  fi
}

tt_proxy_socket() {
  local d="$1"
  case "$d" in /*) ;; *) return 1 ;; esac
  while [ "$d" != "${d%/}" ]; do d="${d%/}"; done
  printf '%s/proxy-run/proxy.sock\n' "$d"
}

tt_stat_uid() { stat -c '%u' "$1" 2>/dev/null || stat -f '%u' "$1" 2>/dev/null || true; }
tt_stat_mode() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1" 2>/dev/null || true; }

tt_proxy_socket_for() {
  local sock dir parent me m
  sock="$(tt_proxy_socket "$1")" || return 1
  dir="${sock%/*}"
  parent="${dir%/*}"
  [ -n "$parent" ] || parent=/
  me="$(id -u)"
  [ -d "$parent" ] && [ ! -L "$parent" ] || return 1
  [ "$(tt_stat_uid "$parent")" = "$me" ] || return 1
  m="$(tt_stat_mode "$parent")"
  case "$m" in ''|*[!0-7]*) return 1 ;; esac
  [ $(( 8#$m & 8#022 )) -eq 0 ] || return 1
  [ -d "$dir" ] && [ ! -L "$dir" ] || return 1
  [ "$(tt_stat_uid "$dir")" = "$me" ] || return 1
  m="$(tt_stat_mode "$dir")"
  [ "$m" = 700 ] || return 1
  printf '%s\n' "$sock"
}

# shellcheck shell=bash

tt_socket_normalise() {
  local s="$1"
  s="$(printf '%s' "$s" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
  case "$s" in
    '' | default | . | ..) return 0 ;;
    *[!A-Za-z0-9._-]*) return 0 ;;
  esac
  [ "${#s}" -le 32 ] || return 0
  printf '%s' "$s"
}

tt_socket_reason() {
  local trimmed
  trimmed="$(printf '%s' "$1" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
  [ -n "$trimmed" ] || return 0
  [ "$trimmed" != default ] || return 0
  [ -z "$(tt_socket_normalise "$trimmed")" ] || return 0
  case "$trimmed" in
    . | ..) echo "TT_TMUX_SOCKET=$trimmed is reserved — it would escape the per-socket directories" ;;
    */*) echo "TT_TMUX_SOCKET=$trimmed is a path, not a socket NAME — tmux -L puts the name under \$TMUX_TMPDIR" ;;
    *) if [ "${#trimmed}" -gt 32 ]; then
         echo "TT_TMUX_SOCKET is ${#trimmed} characters — the limit is 32"
       else
         echo "TT_TMUX_SOCKET=$trimmed has characters outside A-Z a-z 0-9 . _ -"
       fi ;;
  esac
  return 1
}

tt_socket_conflict() {
  local name="$1" self="$2" root="$3" f other
  [ -n "$name" ] || return 0
  if ! type tt_env_get >/dev/null 2>&1; then
    # shellcheck source=../notify/termtether-product-dirs.sh
    . "$(CDPATH="" cd -- "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/../notify/termtether-product-dirs.sh"
  fi
  for f in "$root"/termtether*/relay.env; do
    [ -f "$f" ] || continue
    [ "$f" != "$self" ] || continue
    other="$(tt_env_get "$f" TT_TMUX_SOCKET)"
    if [ "$(tt_socket_normalise "$other")" = "$name" ]; then printf '%s' "$f"; return 0; fi
  done
}

tt_socket_write() {
  if ! type tt_relay_set >/dev/null 2>&1; then
    # shellcheck source=product.sh
    . "$(CDPATH="" cd -- "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/product.sh"
  fi
  local env_file="$1" name="$2"
  if [ -z "$name" ]; then
    tt_relay_unset "$env_file" TT_TMUX_SOCKET
  else
    tt_relay_set "$env_file" TT_TMUX_SOCKET "$name"
  fi
}

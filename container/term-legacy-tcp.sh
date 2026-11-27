# shellcheck shell=bash

tt_linux_term_migrate() {
  # shellcheck disable=SC2034  # read by tt_term_notice_path in the functions called below
  local rc=0 before TT_TERM_NOTICE_PRODUCT="${4:-termtether}"
  before="$(cat "$(tt_term_notice_path "$2")" 2>/dev/null || true)"
  tt_linux_term_migrate_once "$@" || rc=$?
  tt_term_legacy_tcp_sweep "$1" "$(tt_term_unit "${4:-termtether}")" "$2" "$before"
  tt_term_left_port_check "${TT_TERM_LEFT_PORT:-}" "$(tt_term_unit "${4:-termtether}")"
  return "$rc"
}

tt_term_left_port_check() {
  local port="$1" own="$2"
  [ -n "$port" ] || return 0
  if tt_ttyd_tcp_answers "$port" 3; then
    tt_warn "something still answers on 127.0.0.1:$port after the move — not $own."
    tt_hint "find it: ss -ltnp 'sport = :$port'   (an old ttyd started by hand, another product's terminal, or a bridge?)"
  fi
  return 0
}

tt_term_legacy_tcp_sweep() {
  local ud="$1" own="$2" home="$3" before="${4:-}" f mid after keep=""
  f="$(tt_term_notice_path "$home")"
  mid="$(cat "$f" 2>/dev/null || true)"
  tt_term_legacy_tcp "$ud" "$own" "$home"
  after="$(cat "$f" 2>/dev/null || true)"
  [ "$after" != "$mid" ] || return 0
  case "$mid" in
    '{"kind":"term-down"'*) keep="$mid" ;;
    *) [ -n "$before" ] && [ "${before%%,\"at\":*}" = "${after%%,\"at\":*}" ] && keep="$before" ;;
  esac
  [ -n "$keep" ] || return 0
  printf '%s\n' "$keep" > "$f.tmp" && mv -f "$f.tmp" "$f"
  return 0
}

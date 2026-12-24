#!/usr/bin/env bash
set -euo pipefail
CFGDIR="${XDG_CONFIG_HOME:-$HOME/.config}/termtether"
for _f in /etc/termtether/site.env "$CFGDIR/site.env" /etc/termtether/notify.env /etc/termtether/webpush.env \
          "$CFGDIR/notify.env" "$CFGDIR/webpush.env"; do
  # shellcheck disable=SC1090
  [ -f "$_f" ] && . "$_f"
done
helper="$(CDPATH="" cd -- "$(dirname -- "$0")" && pwd)/../notify/termtether-product-dirs.sh"
# shellcheck source=../notify/termtether-product-dirs.sh
[ -f "$helper" ] && . "$helper"
if [ -f "$CFGDIR/relay.env" ] && command -v tt_env_get >/dev/null 2>&1; then
  [ -n "${TT_HANDLE:-}" ] || TT_HANDLE="$(tt_env_get "$CFGDIR/relay.env" TT_HANDLE)"
  [ -n "${RELAY_BASE_DOMAIN:-}" ] || RELAY_BASE_DOMAIN="$(tt_env_get "$CFGDIR/relay.env" RELAY_BASE_DOMAIN)"
fi
BASE_URL="${TT_BASE_URL:-}"
[ -z "$BASE_URL" ] && [ -n "${TT_HANDLE:-}" ] && [ -n "${RELAY_BASE_DOMAIN:-}" ] && BASE_URL="https://sh.${RELAY_BASE_DOMAIN}/${TT_HANDLE}"
[ -z "$BASE_URL" ] && [ -n "${TT_DOMAIN:-}" ] && BASE_URL="https://${TT_DOMAIN}"
BASE_URL="${BASE_URL%/}"
[ -z "$BASE_URL" ] && echo "dl: set TT_HANDLE + RELAY_BASE_DOMAIN (relay.env) or TT_DOMAIN (site.env) in $CFGDIR for full URLs (showing paths)" >&2
SHARE_DIR="${TT_SHARE_DIR:-$HOME/shared}"
mkdir -p "$SHARE_DIR"
if [ $# -eq 0 ]; then
  body="$(jq -nc --arg p "$PWD" --arg pane "${TMUX_PANE:-}" '{path:$p,pane:$pane}' 2>/dev/null)"
  sock=""
  if command -v tt_proxy_socket_for >/dev/null 2>&1; then
    sock="$(tt_proxy_socket_for "$CFGDIR")" || sock=""
  fi
  if [ -n "$body" ] && [ -n "$sock" ] && curl -fsS -m3 --unix-socket "$sock" -X POST -H 'content-type: application/json' \
       ${PUSH_TOKEN:+-H "X-termtether-Token: ${PUSH_TOKEN}"} -d "$body" \
       http://localhost/__termtether/openfiles >/dev/null 2>&1; then
    echo "opening the File pane at $PWD …"
  else
    echo "usage: dl <file>...   (dl - lists shared; dl with no args opens the File pane here)"
  fi
  exit 0
fi
if [ "$1" = "-" ]; then echo "${BASE_URL}/files/"; ls -1 "$SHARE_DIR" 2>/dev/null; exit 0; fi
jail="$(printf '%s' "${TT_FS_JAIL:-}" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
case "$jail" in 1|on|true|yes) jail=1 ;; *) jail= ;; esac
jail_home="$(readlink -f "$HOME" 2>/dev/null || printf '%s' "$HOME")"
in_home() { [ "$jail_home" = / ] || [ "$1" = "$jail_home" ] || case "$1" in "$jail_home"/*) true ;; *) false ;; esac; }
urlenc() {
  local LC_ALL=C s="$1" i c n h out=""
  for ((i = 0; i < ${#s}; i++)); do
    c="${s:i:1}"
    case "$c" in
      [A-Za-z0-9_.~-]) out+="$c" ;;
      *) printf -v n '%d' "'$c"; printf -v h '%%%02X' $((n & 255)); out+="$h" ;;
    esac
  done
  printf '%s' "$out"
}
for f in "$@"; do
  if [ ! -e "$f" ]; then echo "not found: $f" >&2; continue; fi
  real=$(readlink -f "$f")
  base=$(basename "$real")
  if [ -n "$jail" ] && ! in_home "$real"; then
    echo "dl: warning: $real is outside \$HOME and TT_FS_JAIL is on here, so this link will answer 403 (copy it under \$HOME to share it)" >&2
  fi
  ln -sfn "$real" "$SHARE_DIR/$base"
  enc="$(urlenc "$base")"
  echo "${BASE_URL}/files/$enc"
done

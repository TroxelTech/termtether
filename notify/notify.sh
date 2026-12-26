#!/usr/bin/env bash
set -euo pipefail
TITLE="${1:-termtether}"; BODY="${2:-}"; PRIORITY="${3:-default}"; TAGS="${4:-robot}"; WIN="${5:-}"

# shellcheck source=termtether-product-dirs.sh
. "$(CDPATH="" cd -- "$(dirname -- "$0")" && pwd)/termtether-product-dirs.sh"


tt_source_dir() {
  local dir="$1" f v
  for f in notify.env webpush.env site.env; do
    # shellcheck disable=SC1090
    [ -f "$dir/$f" ] && . "$dir/$f"
  done
  if [ -f "$dir/relay.env" ]; then
    v="$(tt_env_get "$dir/relay.env" TT_HANDLE)";          [ -n "$v" ] && TT_HANDLE="$v"
    v="$(tt_env_get "$dir/relay.env" RELAY_BASE_DOMAIN)";  [ -n "$v" ] && RELAY_BASE_DOMAIN="$v"
  fi
}

tt_ntfy_base() {
  local dir="$1" handle relay base
  # shellcheck disable=SC1090
  [ -f "$dir/site.env" ] && . "$dir/site.env"
  handle="${TT_HANDLE:-}"; relay="${RELAY_BASE_DOMAIN:-}"
  if [ -f "$dir/relay.env" ]; then
    [ -n "$handle" ] || handle="$(tt_env_get "$dir/relay.env" TT_HANDLE)"
    [ -n "$relay" ] || relay="$(tt_env_get "$dir/relay.env" RELAY_BASE_DOMAIN)"
  fi
  if [ -n "${TT_BASE_URL:-}" ]; then
    base="${TT_BASE_URL%/}"
  elif [ -n "$handle" ] && [ -n "$relay" ]; then
    printf 'https://sh.%s/%s\n' "$relay" "$handle"
    return 0
  elif [ -n "${TT_DOMAIN:-}" ]; then
    base="https://${TT_DOMAIN%/}"
  else
    return 0
  fi
  case "$base" in
    */"$handle") ;;
    *) [ -n "$handle" ] && base="${base}/${handle}" ;;
  esac
  printf '%s\n' "$base"
}

ENVF="${TT_NOTIFY_ENV:-/etc/termtether/notify.env}"
[ -f "$ENVF" ] && . "$ENVF"

_TT_DIRS=()
while IFS= read -r _d; do _TT_DIRS+=("$_d"); done < <(tt_product_dirs | awk 'NF && !seen[$0]++')
if [ "${#_TT_DIRS[@]}" -eq 0 ]; then
  _TT_DIRS=("${XDG_CONFIG_HOME:-$HOME/.config}/termtether")
fi

urgent=false; [ "$PRIORITY" = "high" ] && urgent=true
tt_strip_urlish() {
  printf '%s\n' "$1" | LC_ALL=C sed -E \
    -e 's#[[:alpha:]][[:alnum:]+.-]*://[^[:space:]]*##g' \
    -e 's#(^|[[:space:]])//[^[:space:]]*#\1#g' \
    -e 's#(^|[^[:alnum:]_-])([^[:space:]@/?#]+@)?([0-9]{1,3}\.){3}[0-9]{1,3}(:[0-9]{1,5})?([/?#][^[:space:]]*)?#\1#g' \
    -e 's#(^|[^[:alnum:]_-])([^[:space:]@/?#]+@)?([A-Za-z0-9_-]+\.)+[A-Za-z]{2,}\.?(:[0-9]{1,5})?([/?#][^[:space:]]*)?#\1#g' \
    -e 's#(^|[^[:alnum:]_-])([^[:space:]@/?#]+@)?[Ll][Oo][Cc][Aa][Ll][Hh][Oo][Ss][Tt](:[0-9]{1,5})?([/?#][^[:space:]]*)?#\1#g' \
    | LC_ALL=C sed -E \
      -e 's/ {2,}/ /g' \
      -e 's/( ·){2,}/ ·/g' \
      -e 's/^ · //' \
      -e 's/ · $//' \
      -e 's/^ //' \
      -e 's/ $//'
}
PUSH_BODY="${TT_PUSH_BODY:-$BODY}"
PUSH_TITLE="$(tt_strip_urlish "$TITLE")"
PUSH_BODY="$(tt_strip_urlish "$PUSH_BODY")"
body_json="$(jq -nc --arg t "$PUSH_TITLE" --arg b "$PUSH_BODY" --arg w "$WIN" --argjson u "$urgent" --arg q "${TT_PUSH_QUESTION:-}" \
  '{title:$t,body:$b,win:$w,urgent:$u} + (if $q == "" then {} else {question:($q | split(" ") | {pane:.[0], id:.[1]})} end)')"

for _dir in ${_TT_DIRS[@]+"${_TT_DIRS[@]}"}; do
  (
    tt_source_dir "$_dir" >/dev/null 2>&1
    [ -n "${PUSH_TOKEN:-}" ] || exit 0
    sock="$(tt_proxy_socket_for "$_dir")" || exit 0
    curl -fsS -m5 --unix-socket "$sock" -X POST -H "X-termtether-Token: ${PUSH_TOKEN}" -H 'content-type: application/json' \
      -d "$body_json" "http://localhost/__termtether/push" >/dev/null 2>&1 || true
  ) || true
done

if [ -z "${NTFY_TOPIC:-}" ]; then
  for _dir in ${_TT_DIRS[@]+"${_TT_DIRS[@]}"}; do
    [ -f "$_dir/notify.env" ] || continue
    # shellcheck disable=SC1090
    . "$_dir/notify.env"
    [ -n "${NTFY_TOPIC:-}" ] && break
  done
fi
if [ -n "${NTFY_TOPIC:-}" ]; then
  BASE_URL=""
  for _dir in ${_TT_DIRS[@]+"${_TT_DIRS[@]}"}; do
    BASE_URL="$(tt_ntfy_base "$_dir")"
    [ -n "$BASE_URL" ] && break
  done
  : "${NTFY_SERVER:=https://ntfy.sh}"
  hdr() { printf '%s' "$1" | tr -d '[:cntrl:]'; }
  TITLE="$(hdr "$TITLE")"; PRIORITY="$(hdr "$PRIORITY")"; TAGS="$(hdr "$TAGS")"
  BODY="$(printf '%s' "$BODY" | tr -d '\000-\010\013-\037\177')"
  auth=(); [ -n "${NTFY_TOKEN:-}" ] && auth=(-H "Authorization: Bearer ${NTFY_TOKEN}")
  extra=()
  if [ -n "$BASE_URL" ]; then
    CLICK="$BASE_URL"
    if [ -n "$WIN" ]; then
      enc="$(printf '%s' "$WIN" | jq -sRr @uri 2>/dev/null || hdr "$WIN")"
      CLICK="${BASE_URL}?win=${enc}"
      acts="view, Open, ${CLICK}, clear=true"
      extra+=(-H "Actions: ${acts}")
    fi
    extra+=(-H "Click: ${CLICK}")
  fi
  curl -fsS -m10 -H "Title: ${TITLE}" -H "Priority: ${PRIORITY}" -H "Tags: ${TAGS}" \
    ${extra[@]+"${extra[@]}"} ${auth[@]+"${auth[@]}"} --data-raw "${BODY}" "${NTFY_SERVER%/}/${NTFY_TOPIC}" >/dev/null 2>&1 || true
fi

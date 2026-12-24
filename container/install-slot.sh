# shellcheck shell=bash

TT_PROXY_PORT_FIRST=4020
TT_PROXY_PORTS_RESERVED='4021'
TT_KEYED_SLOT_FILES='relay.env site.env webpush.env notify.env'
TT_KEYED_SLOT_DIRS='tls'

tt_pick_proxy_port() {
  local p="$TT_PROXY_PORT_FIRST" taken
  taken="$1
$TT_PROXY_PORTS_RESERVED"
  while grep -qx -- "$p" <<<"$taken"; do p=$((p + 1)); done
  printf '%s' "$p"
}

tt_used_ports_systemd() {
  grep -hoE '^Environment=LISTEN_PORT=[0-9]+' "$1"/termtether*.service 2>/dev/null | grep -oE '[0-9]+$' || true
  if command -v ss >/dev/null 2>&1; then
    ss -ltn 2>/dev/null | awk 'NR > 1 { for (i = 1; i <= NF; i++) if ($i ~ /:[0-9]+$/) { sub(/.*:/, "", $i); print $i } }' || true
  fi
}

tt_used_ports_launchd() {
  local f
  if [ -z "${1:-}" ] || [ ! -d "$1" ] || [ ! -r "$1" ]; then
    echo "tt_used_ports_launchd: LaunchDaemons dir missing or unreadable: ${1-unset}" >&2
    return 1
  fi
  for f in "$1"/io.termtether*.mobilebar.plist "$1"/io.termtether*.term*.plist; do
    [ -f "$f" ] || continue
    tr -s '[:space:]' ' ' < "$f" | grep -oE '<key>(LISTEN_PORT|TTYD_PORT)</key> *<string>[0-9]+|<string>--port</string> *<string>[0-9]+' || true
  done | grep -oE '[0-9]+$' | sort -un || true
}

tt_pick_listen_port() {
  local used
  case "${1:-}" in
    linux) used="$(tt_used_ports_systemd "$2")" ;;
    macos) used="$(tt_used_ports_launchd "$2")" || return 1 ;;
    *) echo "tt_pick_listen_port: unknown platform '${1:-}'" >&2; return 1 ;;
  esac
  tt_pick_proxy_port "$used"
}

tt_resolve_link() {
  local t
  if t="$(readlink -f "$1" 2>/dev/null)" && [ -n "$t" ]; then printf '%s' "$t"; return 0; fi
  t="$(readlink "$1" 2>/dev/null || true)"
  case "$t" in ''|/*) ;; *) t="$(dirname "$1")/$t" ;; esac
  printf '%s' "$t"
}

tt_migrate_keyed_slot() {
  local base="$1" home="$2" config_dir="$3" product="$4" relay_env old_slug old_dir f src
  TT_KEYED_SLOT_MIGRATED=''
  relay_env="$config_dir/relay.env"
  old_slug="$(printf '%s' "$base" | tr '[:upper:]' '[:lower:]' | tr '.' '-')"
  old_dir="$home/.config/termtether/$old_slug"
  [ -f "$old_dir/relay.env" ] || return 0
  if [ -f "$relay_env" ] && grep -q '^TT_HANDLE=' "$relay_env" 2>/dev/null; then
    echo "==> keyed leftover $old_dir (product $product already has $relay_env — leaving it)"
    return 0
  fi
  echo "==> migrating keyed '$old_slug' -> product '$product' ($config_dir)"
  for f in $TT_KEYED_SLOT_FILES; do
    [ -e "$old_dir/$f" ] || continue
    [ -e "$config_dir/$f" ] && continue
    if [ -L "$old_dir/$f" ]; then
      src="$(tt_resolve_link "$old_dir/$f")"
      if [ -n "$src" ] && [ -f "$src" ]; then cp -a "$src" "$config_dir/$f"
      else cp -a "$old_dir/$f" "$config_dir/$f"
      fi
    else
      mv "$old_dir/$f" "$config_dir/$f"
    fi
  done
  for f in $TT_KEYED_SLOT_DIRS; do
    if [ -d "$old_dir/$f" ] && [ ! -e "$config_dir/$f" ]; then mv "$old_dir/$f" "$config_dir/$f"; fi
  done
  rmdir "$old_dir" 2>/dev/null || true
  # shellcheck disable=SC2034 # the caller reads it
  TT_KEYED_SLOT_MIGRATED="$old_slug"
  echo "  ✓ config now at $relay_env"
}

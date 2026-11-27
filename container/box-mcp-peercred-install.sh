#!/bin/sh
set -eu

say() { printf '%s\n' "$*" >&2; }

if [ "$(uname -s)" != "Darwin" ]; then
  exit 0
fi

case "${TT_CONN_DIR:-}" in
  /*/connector) ;;
  *) say "box-mcp-peercred-install: TT_CONN_DIR is not a connector directory — macOS callers stay declared"; exit 0 ;;
esac
NL=$(printf '\n.')
NL=${NL%.}
case "$TT_CONN_DIR" in
  *"$NL"*) say "box-mcp-peercred-install: TT_CONN_DIR has a newline — macOS callers stay declared"; exit 0 ;;
esac

SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
SRC_C="$(dirname "$SELF")/box-mcp-peercred.c"
if [ ! -f "$SRC_C" ]; then
  say "box-mcp-peercred-install: no source beside this script — macOS callers stay declared"
  exit 0
fi
if ! command -v cc >/dev/null 2>&1; then
  say "box-mcp-peercred-install: cc not found — macOS callers stay declared"
  exit 0
fi
if [ "$(command -v cc)" = /usr/bin/cc ] && ! xcode-select -p >/dev/null 2>&1; then
  say "box-mcp-peercred-install: no command line tools (xcode-select --install) — macOS callers stay declared"
  exit 0
fi

install -d "$TT_CONN_DIR"
tmp="$TT_CONN_DIR/box-mcp-peercred.new.$$"
rm -f "$tmp"
if ! cc -O2 -o "$tmp" "$SRC_C"; then
  rm -f "$tmp"
  say "box-mcp-peercred-install: compile failed — macOS callers stay declared"
  exit 0
fi
chmod 0755 "$tmp"
mv -f "$tmp" "$TT_CONN_DIR/box-mcp-peercred"
printf '==> box-mcp peercred helper (%s)\n' "$TT_CONN_DIR/box-mcp-peercred"

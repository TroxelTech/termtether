#!/usr/bin/env bash

_tt_root() {
  local r
  if r=$(git rev-parse --show-toplevel 2>/dev/null); then printf '%s' "$r"; return; fi
  ( cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd )
}
: "${TT_SERVER_VERSION_FILE:=$(_tt_root)/SERVER_VERSION}"

server_version_name() { tr -d '[:space:]' < "$TT_SERVER_VERSION_FILE"; }

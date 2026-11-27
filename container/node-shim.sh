#!/bin/sh
# shellcheck disable=SC3013 # `-ef` (same file): dash, bash (macOS /bin/sh) and busybox ash all have it.
TT_NODE_FLOOR=18   # == TT_NODE_FLOOR in node-runtime.sh; node-shim.test.mjs fails if they differ

case "$0" in */*) tt_self="$0" ;; *) tt_self="$(command -v "$0" 2>/dev/null || printf '%s' "$0")" ;; esac
tt_dir="$(cd "$(dirname "$tt_self")" 2>/dev/null && pwd)" || tt_dir="$(dirname "$tt_self")"
tt_rec=""
[ -r "$tt_dir/node.path" ] && IFS= read -r tt_rec < "$tt_dir/node.path"

if [ -n "$tt_rec" ] && [ -f "$tt_rec" ] && [ -x "$tt_rec" ] && ! [ "$tt_rec" -ef "$tt_self" ]; then
  exec "$tt_rec" "$@"
fi

tt_best="" tt_best_major=0
tt_try() {
  [ -z "$tt_best" ] || [ "${2:-}" = newest ] || return 0
  case "$1" in /*) ;; *) return 0 ;; esac
  [ -f "$1" ] && [ -x "$1" ] || return 0
  [ "$1" -ef "$tt_self" ] && return 0
  case "$1" in "$tt_dir"/*) return 0 ;; esac
  tt_m="$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null)" || return 0
  case "$tt_m" in ''|*[!0-9]*) return 0 ;; esac
  [ "$tt_m" -ge "$TT_NODE_FLOOR" ] && [ "$tt_m" -gt "$tt_best_major" ] && { tt_best="$1"; tt_best_major="$tt_m"; }
  return 0
}
tt_ifs="$IFS"; IFS=:
for tt_d in $PATH; do IFS="$tt_ifs"; tt_try "$tt_d/node"; IFS=:; done
IFS="$tt_ifs"
IFS=:
for tt_d in ${TT_NODE_SHIM_DIRS-/usr/local/bin:/usr/bin:/opt/homebrew/bin:/bin:/snap/bin}; do IFS="$tt_ifs"; tt_try "$tt_d/node"; IFS=:; done
IFS="$tt_ifs"
for tt_c in "$HOME/.volta/bin/node" "${FNM_DIR:-$HOME/.local/share/fnm}/aliases/default/bin/node" \
    "$HOME/.fnm/aliases/default/bin/node"; do
  tt_try "$tt_c"
done
if [ -z "$tt_best" ]; then
  for tt_c in "${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin/node; do tt_try "$tt_c" newest; done
fi

if [ -n "$tt_best" ]; then
  echo "termtether: node ${tt_rec:-(none recorded)} is gone; using $tt_best (node $tt_best_major). Run \`termtether doctor\` (or termtether-dev) to record it." >&2
  exec "$tt_best" "$@"
fi
echo "termtether: no Node.js ${TT_NODE_FLOOR}+ found (recorded: ${tt_rec:-none}; searched PATH, the system dirs, nvm, fnm, volta)." >&2
echo "termtether: install Node.js ${TT_NODE_FLOOR}+ (https://nodejs.org or your package manager); the service picks it up on its next restart." >&2
exit 127

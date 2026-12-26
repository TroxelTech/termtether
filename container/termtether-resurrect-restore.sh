#!/bin/sh
what=restore
share="$HOME/.local/share"
run_from() {
  if [ -n "$1" ] && [ -x "$1/bin/node" ] && [ -f "$1/mobilebar/resurrect.mjs" ]; then
    exec "$1/bin/node" "$1/mobilebar/resurrect.mjs" "$what"
  fi
}
find_install() (
  LC_ALL=C
  for d in "$share/termtether" "$share"/termtether-*; do
    case "${d##*/}" in *[!a-z0-9-]*|*-|*--*) continue ;; esac
    [ -d "$d" ] && [ ! -L "$d" ] && [ -x "$d/bin/node" ] && [ -f "$d/$1" ] || continue
    [ -n "$(find "$d" -prune -user "$(id -u)" 2>/dev/null)" ] || continue
    printf '%s' "$d"
    exit 0
  done
)
product="$(sed -n 's/^# tt-helper-product: *\([A-Za-z0-9._-][A-Za-z0-9._-]*\)[[:space:]]*$/\1/p' "$0" 2>/dev/null | head -n 1)"
run_from "${TT_INSTALL_ROOT:-}"
run_from "${product:+$share/$product}"
run_from "$(find_install mobilebar/resurrect.mjs)"
old="$(find_install src/container/install-helpers.sh)"
if [ -n "$old" ] && [ ! -f "$old/src/container/mobilebar/resurrect.mjs" ]; then
  fix="$old is too old for this hook. Put its own hooks back with: TT_FORCE_HELPER_DOWNGRADE=1 TT_PRODUCT=${old##*/} bash \"$old/src/container/install-helpers.sh\""
else
  fix="install TermTether again"
fi
dir="$(tmux show -gv @resurrect-dir 2>/dev/null)"
case "$dir" in "~"*) dir="$HOME${dir#\~}" ;; esac
[ -n "$dir" ] || dir="$HOME/.local/share/tmux/resurrect"
msg="no TermTether install under $share can run this hook: $fix"
mkdir -p "$dir" 2>/dev/null && printf '%s resurrect-%s: %s\n' "$(date -u +%FT%TZ)" "$what" "$msg" >> "$dir/termtether-claude.log"
printf 'termtether-resurrect-%s: %s\n' "$what" "$msg" >&2
exit 0

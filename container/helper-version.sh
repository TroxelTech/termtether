# shellcheck shell=bash

TT_HELPER_VERSION_MARKER='tt-helper-version'

tt_src_version() {
  local v
  for v in "$1/VERSION" "$1/../SERVER_VERSION"; do
    if [ -f "$v" ]; then head -n 1 "$v" | tr -d '[:space:]'; return 0; fi
  done
  return 0
}

tt_helper_version_of() {
  [ -f "$1" ] || return 0
  sed -n "s/^# ${TT_HELPER_VERSION_MARKER}: *\\([^[:space:]]*\\)[[:space:]]*\$/\\1/p" "$1" | head -n 1
}

tt_version_gt() {
  awk -v a="$1" -v b="$2" 'BEGIN {
    na = split(a, x, "."); nb = split(b, y, "."); n = (na > nb) ? na : nb
    for (i = 1; i <= n; i++) { p = x[i] + 0; q = y[i] + 0; if (p > q) exit 0; if (p < q) exit 1 }
    exit 1
  }'
}

TT_HELPER_PRODUCT_MARKER='tt-helper-product'
tt_helper_product_of() {
  [ -f "$1" ] || return 0
  sed -n "s/^# ${TT_HELPER_PRODUCT_MARKER}: *\\([^[:space:]]*\\)[[:space:]]*\$/\\1/p" "$1" | head -n 1
}

tt_helper_warn() {
  if [ -n "${TT_UI_ACTIVE:-}" ] && command -v tt_warn >/dev/null 2>&1; then
    tt_warn "$1"; tt_hint "$2"
  else
    printf 'WARNING: %s\n         %s\n' "$1" "$2" >&2
  fi
}

TT_HELPER_KEPT_N=0
TT_HELPER_KEPT_VER=''

tt_helper_note_kept() {
  local dst="$1" theirs="$2" tp mp="${TT_PRODUCT:-}"
  tp="$(tt_helper_product_of "$dst")"
  if [ -n "$tp" ] && [ -n "$mp" ] && [ "$tp" != "$mp" ]; then
    echo "kept $dst: written by the sibling product $tp ($theirs)"
    return 0
  fi
  echo "kept $dst: written by TermTether $theirs, newer than this installer"
  TT_HELPER_KEPT_N=$((TT_HELPER_KEPT_N + 1))
  if [ -z "$TT_HELPER_KEPT_VER" ] || tt_version_gt "$theirs" "$TT_HELPER_KEPT_VER"; then TT_HELPER_KEPT_VER="$theirs"; fi
}

tt_helper_kept_report() {
  [ "$TT_HELPER_KEPT_N" -gt 0 ] || return 0
  local n="$TT_HELPER_KEPT_N" what="shared helper scripts" msg
  [ "$n" = 1 ] && what="shared helper script"
  msg="$n $what kept: a newer TermTether ($TT_HELPER_KEPT_VER) installed them."
  if command -v tt_notice >/dev/null 2>&1 && [ -n "${TT_NOTICES_FILE:-}" ]; then
    tt_notice info "$msg"
  elif [ -n "${TT_NOTICES_FILE:-}" ] && [ -w "$TT_NOTICES_FILE" ]; then
    printf 'info\t%s\t\n' "$msg" >> "$TT_NOTICES_FILE" 2>/dev/null || true
    echo "$msg"
  else
    echo "$msg"
  fi
  TT_HELPER_KEPT_N=0
}

tt_helper_may_replace() {
  local dst="$1" mine="$2" theirs
  theirs="$(tt_helper_version_of "$dst")"
  [ -n "$theirs" ] || return 0                                  # absent or unmarked: older by definition
  if [ -n "$mine" ] && ! tt_version_gt "$theirs" "$mine"; then return 0; fi
  if [ "${TT_FORCE_HELPER_DOWNGRADE:-}" = 1 ]; then
    tt_helper_warn "overwriting $dst (written by TermTether $theirs) with ${mine:-an unknown version}: TT_FORCE_HELPER_DOWNGRADE=1." \
      "Every product under this user now runs the older helper."
    return 0
  fi
  tt_helper_note_kept "$dst" "$theirs" "$mine"
  return 1
}

tt_stamp_helper() {
  if [ -z "$1" ]; then cat "$2"; return 0; fi
  head -n 1 "$2"
  printf '# %s: %s\n' "$TT_HELPER_VERSION_MARKER" "$1"
  if [ -n "${TT_PRODUCT:-}" ]; then printf '# %s: %s\n' "$TT_HELPER_PRODUCT_MARKER" "$TT_PRODUCT"; fi
  tail -n +2 "$2"
}

tt_install_helper() {
  local mode="$1" src="$2" dst="$3" ver="$4" tmp
  tt_helper_may_replace "$dst" "$ver" || return 0
  tmp="$dst.tt-new.$$"
  tt_stamp_helper "$ver" "$src" > "$tmp"
  chmod "$mode" "$tmp"
  mv -f "$tmp" "$dst"
}

# shellcheck shell=bash

tt_brew_deps() {
  local brew="$1" f have="" missing=""
  shift
  for f in "$@"; do
    if "$brew" list --formula --versions "$f" >/dev/null 2>&1; then have="$have $f"; else missing="$missing $f"; fi
  done
  if [ -n "$have" ]; then
    echo "==> upgrading (installed but too old):$have"
    # shellcheck disable=SC2086  # one word per formula
    "$brew" upgrade $have || { tt_brew_pinned_hint "$brew" $have; return 1; }
  fi
  if [ -n "$missing" ]; then
    echo "==> deps:$missing"
    # shellcheck disable=SC2086  # one word per formula
    "$brew" install $missing || return 1
  fi
  return 0
}

tt_brew_pinned_hint() {
  local brew="$1" f pinned="" hit=""
  shift
  pinned=" $("$brew" list --pinned 2>/dev/null | tr '\n' ' ') " || pinned=" "
  for f in "$@"; do
    case "$pinned" in *" $f "*) hit="$hit $f" ;; esac
  done
  [ -n "$hit" ] || return 0
  echo "==> hint: Homebrew will not upgrade a pinned formula (pinned:$hit). Run: brew unpin$hit   then re-run the install."
  return 0
}

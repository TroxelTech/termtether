# shellcheck shell=bash

tt_as_user() {
  local user="$1"; shift
  if [ "$(id -un)" = "$user" ]; then (cd / && "$@"); return; fi
  if [ "$(id -u)" != 0 ]; then
    echo "tt_as_user: cannot run as '$user' from '$(id -un)'" >&2; return 1
  fi
  if ! command -v runuser >/dev/null 2>&1; then
    echo "tt_as_user: runuser not found — refusing to write '$user' files as root" >&2; return 1
  fi
  (cd / && runuser -u "$user" -- "$@")
}

tt_rerun_as_user() {
  local user="$1" home="$2" script="$3" text rc=0 v
  local -a keep=()
  shift 3
  text="$(cat -- "$script")" || exit 1
  for v in PATH LANG TT_TMUX_SOCKETS TMUX_TMPDIR; do
    if [ -n "${!v+x}" ]; then keep+=("$v=${!v}"); fi
  done
  tt_as_user "$user" env -i HOME="$home" ${keep[@]+"${keep[@]}"} "$@" bash -c "$text" "${script##*/}" || rc=$?
  exit "$rc"
}

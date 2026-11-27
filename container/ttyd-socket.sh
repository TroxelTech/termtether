# shellcheck shell=bash disable=SC2034  # TT_TTYD_UPSTREAM is read by the installer that sources this

TT_TTYD_SOCK_NAME=ttyd.sock

tt_ttyd_runtime_base() { printf '%s' "${TT_TTYD_RUNTIME_BASE:-/run/user/${1:-$(id -u)}}"; }
# shellcheck disable=SC2120  # both arguments are optional; callers mostly mean "me, this product"
tt_ttyd_socket_linux() { printf '%s/%s/%s' "$(tt_ttyd_runtime_base "${1:-}")" "$(tt_term_rundir "${2:-termtether}")" "$TT_TTYD_SOCK_NAME"; }
tt_ttyd_run_dir_mac() { printf '%s/.config/termtether/run' "${1:?tt_ttyd_run_dir_mac: home}"; }
tt_ttyd_socket_mac() { printf '%s/%s' "$(tt_ttyd_run_dir_mac "$1")" "$TT_TTYD_SOCK_NAME"; }
tt_ttyd_interim_socket_linux() { tt_ttyd_socket_mac "$1"; }

tt_ttyd_socket_max() { case "$(uname -s)" in Linux) echo 107 ;; *) echo 103 ;; esac; }

# SAFETY: The path is baked unquoted into a systemd unit and plist XML, so only a narrow ASCII charset passes; a space or newline could inject arguments or directives.
tt_ttyd_socket_reason() {
  local p="$1" max
  max="$(tt_ttyd_socket_max)"
  case "$p" in /*) ;; *) echo "the terminal socket path '$p' is not absolute"; return 1 ;; esac
  case "$p" in *[!A-Za-z0-9._/@+-]*)
    echo "the terminal socket path '$p' contains a character the service definition cannot carry (space, quote, %, &, …)"
    return 1 ;;
  esac
  if [ "${#p}" -gt "$max" ]; then
    echo "the terminal socket path '$p' is ${#p} bytes; this OS binds at most $max"
    return 1
  fi
  case "${p##*/}" in *.sock) ;; *) echo "ttyd only treats an --interface ending in .sock as a socket: '$p'"; return 1 ;; esac
  return 0
}

tt_owner_uid() { stat -c '%u' "$1" 2>/dev/null || stat -f '%u' "$1" 2>/dev/null || true; }

tt_ttyd_run_dir_ensure() {
  local d="$1" uid me
  me="$(id -u)"
  # SAFETY: A symlinked directory could point the socket somewhere another user controls; refuse it.
  if [ -L "$d" ]; then echo "$d is a symlink — refusing to put the terminal socket behind it" >&2; return 1; fi
  # SAFETY: Created under umask 077, so the directory is never briefly traversable by other users.
  ( umask 077; mkdir -p "$d" ) || return 1
  uid="$(tt_owner_uid "$d")"
  # SAFETY: A directory owned by someone else is refused, not repaired: its owner could swap or reach the socket.
  if [ "$uid" != "$me" ]; then echo "$d is owned by uid ${uid:-?}, not $me" >&2; return 1; fi
  chmod 0700 "$d" || return 1
  # SAFETY: The 0700 directory is the socket's access control, so confirm the mode actually took.
  if [ "$(tt_mode "$d")" != 700 ]; then echo "$d is mode $(tt_mode "$d"), not 700" >&2; return 1; fi
  return 0
}

tt_ttyd_socket_answers() {
  local s="$1" n="${2:-100}" i=0
  if [ -n "${TT_TTYD_ANSWERS_TRIES:-}" ]; then n="$TT_TTYD_ANSWERS_TRIES"; fi
  while [ "$i" -lt "$n" ]; do
    if [ -S "$s" ] && curl -fsS -m 2 -o /dev/null --unix-socket "$s" http://localhost/ 2>/dev/null; then return 0; fi
    sleep 0.1
    i=$((i + 1))
  done
  return 1
}

tt_ttyd_tcp_answers() {
  local p="$1" n="${2:-100}" i=0
  if [ -n "${TT_TTYD_ANSWERS_TRIES:-}" ]; then n="$TT_TTYD_ANSWERS_TRIES"; fi
  while [ "$i" -lt "$n" ]; do
    curl -fsS -m 2 -o /dev/null "http://127.0.0.1:$p/" 2>/dev/null && return 0
    sleep 0.1
    i=$((i + 1))
  done
  return 1
}

tt_ttyd_socket_probe() {
  local bin="$1" dir sock pid rc=1
  [ -x "$bin" ] || return 1
  dir="$(mktemp -d /tmp/ttp.XXXXXX)" || return 1
  sock="$dir/p.sock"
  "$bin" --interface "$sock" true >/dev/null 2>&1 &
  pid=$!
  tt_ttyd_socket_answers "$sock" 50 && rc=0
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  rm -rf "$dir"
  return "$rc"
}

command -v tt_notice >/dev/null 2>&1 || tt_notice() { tt_warn "$2"; [ -z "${3:-}" ] || tt_hint "fix: $3"; }

# shellcheck disable=SC2120  # the user argument is optional
tt_ttyd_linger_on() {
  [ "$("${TT_LOGINCTL:-loginctl}" show-user "${1:-$(id -un)}" -p Linger --value 2>/dev/null)" = yes ]
}

# SAFETY: The runtime base must be a real directory owned by the caller, not a symlink or another user's directory.
tt_ttyd_runtime_ok() {
  [ -d "$1" ] && [ ! -L "$1" ] && [ "$(tt_owner_uid "$1")" = "$(id -u)" ]
}

# shellcheck source=session-owner.sh
. "$(dirname "${BASH_SOURCE[0]}")/session-owner.sh"
tt_user_bus_env() {
  local base cur="${DBUS_SESSION_BUS_ADDRESS:-}"
  base="$(tt_ttyd_runtime_base)"
  export XDG_RUNTIME_DIR="$base"
  if [ -S "$base/bus" ] || [ -z "$cur" ]; then
    export DBUS_SESSION_BUS_ADDRESS="unix:path=$base/bus"
  else
    case "$cur" in
      */run/user/*) export DBUS_SESSION_BUS_ADDRESS="unix:path=$base/bus" ;;
      *) if tt_session_bus_foreign "$cur"; then export DBUS_SESSION_BUS_ADDRESS="unix:path=$base/bus"; fi ;;
    esac
  fi
}

tt_user_manager_ready() {
  local tries="${1:-${TT_USER_MANAGER_WAIT:-300}}" base uid st="" i=0 linger
  uid="$(id -u)"
  base="$(tt_ttyd_runtime_base)"
  linger="$("${TT_LOGINCTL:-loginctl}" show-user "$(id -un)" -p Linger --value 2>/dev/null || true)"
  while :; do
    st="$("${TT_SYSTEMCTL:-systemctl}" is-active "user@$uid.service" 2>/dev/null || true)"
    case "$st" in
      activating|deactivating|inactive|failed) ;;
      *) if tt_ttyd_runtime_ok "$base" && { [ -S "$base/systemd/private" ] || [ -S "$base/bus" ]; }; then
           tt_user_bus_env
           return 0
         fi ;;
    esac
    i=$((i + 1))
    [ "$i" -ge "$tries" ] && break
    [ "$linger" != yes ] && [ ! -e "$base" ] && break
    sleep 0.1
  done
  if ! tt_ttyd_runtime_ok "$base"; then
    tt_err "$base does not exist (or is not yours) — systemd's user manager for $(id -un) is not running."
  else
    tt_err "systemd's user manager for $(id -un) did not come up (user@$uid.service: ${st:-unknown}; no $base/systemd/private or $base/bus)."
  fi
  tt_hint "waited $((i / 10))s. Without it no \`systemctl --user\` call can work."
  if [ "$linger" != yes ]; then
    tt_hint "Linger is off for $(id -un), so nothing starts the manager without a login, and it stops at logout."
    tt_hint "Fix: sudo loginctl enable-linger $(id -un)   then re-run this installer."
  else
    tt_hint "Fix: sudo systemctl start user@$uid.service   then re-run this installer."
  fi
  return 1
}

tt_ttyd_socket_blockers() {
  local home="$1" self="$2" f root
  shift 2
  for f in "$@"; do
    [ -f "$f" ] || continue
    root="$(tr -s '[:space:]' ' ' < "$f" 2>/dev/null | sed -n \
      -e 's#.*Environment="\{0,1\}TT_INSTALL_ROOT=\([^ "]*\).*#\1#p' \
      -e 's#.*<key>TT_INSTALL_ROOT</key> *<string>\([^<]*\)</string>.*#\1#p' | head -1)"
    [ -n "$root" ] || continue
    [ "$root" = "$self" ] && continue
    case "$root" in "$home"/*) ;; *) continue ;; esac
    [ -f "$root/mobilebar/config.mjs" ] || continue       # nothing installed there, nothing to break
    grep -q 'TTYD_SOCKET' "$root/mobilebar/config.mjs" 2>/dev/null || printf '%s\n' "$root"
  done
  return 0
}

TT_TTYD_PKG_UNIT=ttyd.service

tt_ttyd_pkg_marker() { printf '%s/.config/termtether/ttyd-pkg.state' "${HOME:?}"; }
tt_ttyd_pkg_mark_has() { grep -qx "$1=termtether" "$(tt_ttyd_pkg_marker)" 2>/dev/null; }
tt_ttyd_pkg_mark_del() {
  local m; m="$(tt_ttyd_pkg_marker)"
  [ -f "$m" ] || return 0
  { grep -vx "$1=termtether" "$m" > "$m.tmp" 2>/dev/null || true; } && chmod 0600 "$m.tmp" && mv -f "$m.tmp" "$m"
  [ -s "$m" ] || rm -f "$m"
}
tt_ttyd_pkg_mark_add() {
  local m; m="$(tt_ttyd_pkg_marker)"
  tt_ttyd_pkg_mark_has "$1" && return 0
  install -d -m 0700 "${m%/*}" && printf '%s=termtether\n' "$1" >> "$m" && chmod 0600 "$m"
}
tt_ttyd_pkg_mark_del_key() {
  local m; m="$(tt_ttyd_pkg_marker)"
  [ -f "$m" ] || return 0
  { grep -v "^$1=" "$m" > "$m.tmp" 2>/dev/null || true; } && chmod 0600 "$m.tmp" && mv -f "$m.tmp" "$m"
  [ -s "$m" ] || rm -f "$m"
}
tt_ttyd_pkg_pending_clear() {
  tt_ttyd_pkg_mark_del package_pending_by || true
  tt_ttyd_pkg_mark_del_key package_pending_pid || true
}
tt_ttyd_pkg_pending_pid_get() {
  local m v; m="$(tt_ttyd_pkg_marker)"
  [ -f "$m" ] || return 1
  v="$(sed -n 's/^package_pending_pid=//p' "$m" | head -n 1)"
  [[ "$v" =~ ^[0-9]+$ ]] || return 1
  printf '%s' "$v"
}
tt_ttyd_pkg_pending_pid_set() {
  local m pid="$1"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  m="$(tt_ttyd_pkg_marker)"
  tt_ttyd_pkg_mark_del_key package_pending_pid || true
  install -d -m 0700 "${m%/*}" || return 1
  printf 'package_pending_pid=%s\n' "$pid" >> "$m" && chmod 0600 "$m"
}
tt_ttyd_pkg_pid_alive() {
  local pid="$1" st
  [[ "$pid" =~ ^[0-9]+$ ]] && [ -r "/proc/$pid/stat" ] || return 1
  st="$(cat "/proc/$pid/stat" 2>/dev/null)" || return 1
  st="${st##*) }"
  [ -n "$st" ] && [ "${st%% *}" != Z ]
}
tt_ttyd_pkg_pid_cmdline() {
  local pid="$1"
  [[ "$pid" =~ ^[0-9]+$ ]] && [ -r "/proc/$pid/cmdline" ] || return 1
  tr '\0' ' ' < "/proc/$pid/cmdline"
}
tt_ttyd_pkg_cmdline_installs() {
  local cmd=" $1 "
  case "$cmd" in
    *" apt-get "*|*" apt "*)
      case "$cmd" in
        *" install "*|*" reinstall "*|*" dist-upgrade "*|*" full-upgrade "*) return 0 ;;
        *) return 1 ;;
      esac ;;
  esac
  return 0
}
tt_ttyd_pkg_pending_keep_pid() {
  local cmd
  tt_ttyd_pkg_pid_alive "$1" || return 1
  cmd="$(tt_ttyd_pkg_pid_cmdline "$1")" || return 1
  tt_ttyd_pkg_cmdline_installs "$cmd"
}

tt_ttyd_pkg_present() {
  if command -v dpkg-query >/dev/null 2>&1; then
    case "$(dpkg-query -W -f='${Status}' ttyd 2>/dev/null)" in
      ""|*" not-installed"|*" config-files") ;;
      *) return 0 ;;
    esac
  fi
  if command -v rpm >/dev/null 2>&1 && rpm -q --quiet ttyd 2>/dev/null; then return 0; fi
  if command -v pacman >/dev/null 2>&1 && pacman -Qq ttyd >/dev/null 2>&1; then return 0; fi
  if command -v apk >/dev/null 2>&1 && apk info -e ttyd >/dev/null 2>&1; then return 0; fi
  return 1
}

tt_ttyd_pkg_owner_config() {
  local root="${TT_TTYD_SYSROOT:-}" d f want got found=1
  for d in \
    "$root/etc/systemd/system/ttyd.service.d" \
    "$root/run/systemd/system/ttyd.service.d" \
    "$root/etc/systemd/system.control/ttyd.service.d" \
    "$root/run/systemd/system.control/ttyd.service.d"
  do
    for f in "$d"/*.conf; do
      [ -e "$f" ] || [ -L "$f" ] || continue
      echo "drop-in ${f#"$root"}"; found=0
    done
  done
  for f in \
    "$root/etc/systemd/system/ttyd.service" \
    "$root/etc/systemd/system.control/ttyd.service" \
    "$root/run/systemd/system.control/ttyd.service"
  do
    if [ -e "$f" ] || [ -L "$f" ]; then
      [ "$(readlink "$f" 2>/dev/null)" = /dev/null ] || { echo "unit file ${f#"$root"}"; found=0; }
    fi
  done
  want="$(dpkg-query -W -f='${Conffiles}\n' ttyd 2>/dev/null | awk '$1 == "/etc/default/ttyd" { print $2; exit }')"
  if [[ "$want" =~ ^[0-9a-f]{32}$ ]]; then
    f="$root/etc/default/ttyd"
    if [ ! -e "$f" ]; then echo "/etc/default/ttyd removed"; found=0
    elif [ ! -r "$f" ]; then :   # unreadable: cannot tell, so no claim either way
    else
      got="$(md5sum < "$f" 2>/dev/null | awk '{ print $1 }')"
      [ "$got" = "$want" ] || { echo "/etc/default/ttyd changed from the package's copy"; found=0; }
    fi
  fi
  return "$found"
}

tt_ttyd_pkg_unit_show() {
  "${TT_SYSTEMCTL:-systemctl}" show -p LoadState -p ActiveState -p UnitFileState -p FragmentPath "$TT_TTYD_PKG_UNIT" 2>/dev/null
}

tt_ttyd_pkg_unit_state() {
  local out load active frag
  out="$(tt_ttyd_pkg_unit_show)" || { echo none; return 0; }
  load="$(printf '%s\n' "$out" | sed -n 's/^LoadState=//p')"
  active="$(printf '%s\n' "$out" | sed -n 's/^ActiveState=//p')"
  frag="$(printf '%s\n' "$out" | sed -n 's/^FragmentPath=//p')"
  case "$load" in
    masked) case "$active" in active|activating|reloading|deactivating) echo on ;; *) echo masked ;; esac ;;
    loaded) case "$frag" in /usr/lib/systemd/system/*|/lib/systemd/system/*) echo on ;; *) echo none ;; esac ;;
    *) echo none ;;
  esac
}

tt_ttyd_pkg_unit_live() {
  local out
  out="$(tt_ttyd_pkg_unit_show)" || return 1
  case "$(printf '%s\n' "$out" | sed -n 's/^ActiveState=//p')" in
    active|activating|reloading|deactivating) echo active; return 0 ;;
  esac
  case "$(printf '%s\n' "$out" | sed -n 's/^UnitFileState=//p')" in
    enabled|enabled-runtime|linked|linked-runtime|alias) echo enabled; return 0 ;;
  esac
  return 1
}

tt_ttyd_pkg_unit_off() {
  [ "$(tt_ttyd_pkg_unit_state)" = on ] || return 0
  [ "$#" -eq 0 ] || "$@" true || return 1
  "$@" "${TT_SYSTEMCTL:-systemctl}" disable --now "$TT_TTYD_PKG_UNIT" || true
  "$@" "${TT_SYSTEMCTL:-systemctl}" mask --now "$TT_TTYD_PKG_UNIT" || return 1
  [ "$(tt_ttyd_pkg_unit_state)" = masked ]
}

tt_ttyd_pkg_before() {
  if ! tt_ttyd_pkg_present; then
    local pid=""; pid="$(tt_ttyd_pkg_pending_pid_get 2>/dev/null)" || pid=""
    if [ -z "$pid" ] || ! tt_ttyd_pkg_pid_alive "$pid"; then
      tt_ttyd_pkg_pending_clear >/dev/null 2>&1 || true
    fi
    echo no; return 0
  fi
  if tt_ttyd_pkg_mark_has package_pending_by; then echo no; else echo yes; fi
}

tt_ttyd_pkg_pending() {
  [ "${1:-yes}" = no ] || return 0
  tt_ttyd_pkg_present && return 0
  tt_ttyd_pkg_mark_add package_pending_by >/dev/null 2>&1 || true
}

tt_ttyd_pkg_settle() {
  tt_ttyd_pkg_mark_has package_pending_by || return 0
  [ "${1:-yes}" = no ] || return 0
  [ -z "${TT_TTYD_PKG_SETTLED:-}" ] || return 0
  tt_ttyd_pkg_present || return 0   # absent: a pending line stays — the package manager may still be running
  TT_TTYD_PKG_SETTLED=1
  tt_ttyd_pkg_pending_clear || true
  [ "$(tt_ttyd_pkg_unit_state)" = masked ] || tt_ttyd_pkg_mark_del unit_masked_by || true
  tt_ttyd_pkg_mark_add package_installed_by
}

tt_ttyd_pkg_exit() {
  local pid=""
  tt_ttyd_pkg_settle "${1:-yes}" || true
  tt_ttyd_pkg_present && return 0
  tt_ttyd_pkg_mark_has package_pending_by || { tt_ttyd_pkg_pending_clear || true; return 0; }
  if [ -n "${TT_PKG_CPID:-}" ] && tt_ttyd_pkg_pid_alive "$TT_PKG_CPID"; then
    if tt_ttyd_pkg_pending_keep_pid "$TT_PKG_CPID"; then
      tt_ttyd_pkg_pending_pid_set "$TT_PKG_CPID" >/dev/null 2>&1 || true
      return 0
    fi
    if [ -n "${2:-}" ]; then
      pid="$(tt_ttyd_pkg_pending_pid_get 2>/dev/null)" || pid=""
      if [ -n "$pid" ] && [ "$pid" != "$TT_PKG_CPID" ] && tt_ttyd_pkg_pid_alive "$pid"; then return 0; fi
    fi
    tt_ttyd_pkg_pending_clear || true
    return 0
  fi
  if [ -n "${2:-}" ]; then
    pid="$(tt_ttyd_pkg_pending_pid_get 2>/dev/null)" || pid=""
    if [ -n "$pid" ] && tt_ttyd_pkg_pid_alive "$pid"; then return 0; fi
  fi
  tt_ttyd_pkg_pending_clear || true
}

tt_ttyd_pkg_unit_install() {
  local before="${1:-no}" live why pid=""; shift || true
  pid="$(tt_ttyd_pkg_pending_pid_get 2>/dev/null)" || pid=""
  if tt_ttyd_pkg_present; then
    tt_ttyd_pkg_settle "$before" || true
  elif [ "$(tt_ttyd_pkg_unit_state)" != masked ]; then
    if [ -n "${TTYD_PKG_CARRIED:-}" ] && [ -n "$pid" ] && tt_ttyd_pkg_pid_alive "$pid" && tt_ttyd_pkg_mark_has package_pending_by; then
      :   # the earlier run's package manager may still install it: keep its pending line
    else
      rm -f "$(tt_ttyd_pkg_marker)"
    fi
  else
    tt_ttyd_pkg_pending_clear || true   # every package step of this run has finished
  fi
  [ "$(tt_ttyd_pkg_unit_state)" = on ] || return 0
  live="$(tt_ttyd_pkg_unit_live)" || return 0
  tt_step "The system ttyd package's own service (ttyd.service) — separate from termtether's terminal"
  if ! tt_ttyd_pkg_mark_has package_installed_by; then
    tt_warn "ttyd.service is ${live}: a root-run ttyd that listens on TCP (the package default is a login prompt on localhost:7681)."
    tt_hint "The ttyd package was already installed when this install began, and termtether has no record of installing it, so termtether leaves its service alone. termtether's own terminal is a separate ttyd on a private socket and does not use it."
    tt_hint "If you do not use it: sudo systemctl disable --now ttyd.service && sudo systemctl mask ttyd.service"
    return 0
  fi
  if why="$(tt_ttyd_pkg_owner_config)"; then
    tt_warn "ttyd.service is ${live} and has your configuration ($(printf '%s' "$why" | paste -sd ';' - | sed 's/;/; /g')): a root-run ttyd that listens on TCP."
    tt_hint "termtether installed the ttyd package, but you have configured its service, so termtether leaves it alone."
    tt_hint "If you do not use it: sudo systemctl disable --now ttyd.service && sudo systemctl mask ttyd.service"
    return 0
  fi
  if [ "$before" != no ] && tt_ttyd_pkg_mark_has unit_masked_by; then
    tt_warn "ttyd.service is ${live} again: termtether masked it once, and it has since been unmasked, so termtether leaves it alone. It is a root-run ttyd that listens on TCP (the package default is a login prompt on localhost:7681)."
    tt_hint "If you do not use it: sudo systemctl disable --now ttyd.service && sudo systemctl mask ttyd.service"
    return 0
  fi
  if [ -n "${TT_AUTO_UPDATE:-}" ] || { [ -n "${TT_UPDATE:-}" ] && { [ -z "${TERMTETHER_YES:-}" ] || [ "$before" != no ]; }; }; then
    tt_warn "ttyd.service is ${live}: the ttyd package termtether's installer installed started its own root login prompt on localhost:7681. An update changes no system service, so it is left on."
    tt_hint "Fix: sudo systemctl disable --now ttyd.service && sudo systemctl mask ttyd.service"
    return 0
  fi
  if tt_ttyd_pkg_unit_off "$@"; then
    tt_ttyd_pkg_mark_add unit_masked_by || true
    tt_ok "turned off ttyd.service: termtether's installer installed the ttyd package, and the package started its own service, a root login prompt on localhost:7681. termtether's terminal never uses that service."
    tt_hint "Recorded in $(tt_ttyd_pkg_marker). To undo: sudo systemctl unmask ttyd.service"
    return 0
  fi
  tt_warn "could not turn off ttyd.service, which the ttyd package termtether installed started: a root login prompt on localhost:7681 that this box does not need."
  tt_hint "Fix: sudo systemctl disable --now ttyd.service && sudo systemctl mask ttyd.service"
  tt_hint "\`termtether doctor\` reports this red until it is off."
  return 1
}


# SAFETY: No TCP listener: ttyd serves only a Unix socket in a 0700 runtime directory, and UMask plus the post-start chmod keep the socket owner-only.
tt_linux_term_unit() {
  local bin="$1" sock="$2" product="${3:-termtether}" rundir waits="" i=1
  rundir="$(tt_term_rundir "$product")"
  while [ "$i" -le 50 ]; do waits="$waits $i"; i=$((i + 1)); done
  cat <<UNIT
[Unit]
Description=termtether terminal (ttyd serving tmux) - reconnect from any device

[Service]
Type=simple
# KillMode=process: on stop/restart, only signal ttyd (MainPID), NOT the whole cgroup, so the
# daemonized tmux server + its panes/agents survive a restart (the new ttyd re-attaches).
KillMode=process
Environment=TERM=xterm-256color
WorkingDirectory=%h
# a Unix socket in a 0700 directory, never a TCP port. Browsers cannot dial a socket and
# other local users cannot traverse into the directory. Only ttyd's socket lives in it.
UMask=0077
RuntimeDirectory=${rundir}
RuntimeDirectoryMode=0700
ExecStart=${bin} --interface ${sock} --writable \\
  --client-option fontSize=14 --client-option titleFixed=termtether \\
  --client-option 'fontFamily=JetBrainsMono Nerd, monospace' \\
  --client-option rendererType=canvas \\
  --client-option disableLeaveAlert=true \\
  --url-arg %h/.local/bin/termtether-attach
ExecStartPost=-/bin/sh -c 'for _ in${waits}; do [ -S ${sock} ] && break; sleep 0.1; done; chmod 0600 ${sock}'
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
UNIT
}

tt_unit_ttyd_bin() { sed -n 's/^ExecStart=\([^ ]*\).*/\1/p' "$1" 2>/dev/null | head -1; }
tt_unit_ttyd_port() {
  tr '\n' ' ' < "$1" 2>/dev/null | grep -oE '(--port|-p)[ =][0-9]+' | grep -oE '[0-9]+$' | head -1 || true
}
tt_unit_ttyd_socket() {
  tr '\n' ' ' < "$1" 2>/dev/null | grep -oE '(--interface|-i)[ =][^ ]+\.sock' | sed -E 's/^(--interface|-i)[ =]//' | head -1 || true
}

tt_term_notice_path() { printf '%s/.config/%s/term-notice.json' "${1:-$HOME}" "${2:-${TT_TERM_NOTICE_PRODUCT:-termtether}}"; }
tt_term_notice_write() {   # <kind> <summary> <fix> [home]
  local kind="$1" summary="$2" fix="$3" f key
  f="$(tt_term_notice_path "${4:-$HOME}")"
  mkdir -p "${f%/*}" 2>/dev/null || return 0
  key="$(od -An -N8 -tx1 /dev/urandom 2>/dev/null | tr -d ' \n')"; [ -n "$key" ] || key="$(date +%s)"
  summary="$(printf '%s' "$summary" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"
  fix="$(printf '%s' "$fix" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"
  printf '{"kind":"%s","summary":"%s","fix":"%s","at":"%s","key":"%s"}\n' "$kind" "$summary" "$fix" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$key" > "$f.tmp" && mv -f "$f.tmp" "$f"
}
tt_term_notice_clear() { rm -f "$(tt_term_notice_path "${1:-$HOME}")"; }

tt_ttyd_heal_bin() {
  local c seen=" " v
  while IFS= read -r c; do
    [ -n "$c" ] && [ -x "$c" ] || continue
    case "$seen" in *" $c "*) continue ;; esac
    seen="$seen$c "
    if command -v tt_ttyd_version >/dev/null 2>&1 && command -v tt_version_ge >/dev/null 2>&1; then
      v="$(tt_ttyd_version "$c" 2>/dev/null)" || v=""
      { [ -n "$v" ] && tt_version_ge "$v" "${TT_TTYD_SOCKET_MIN:-1.4.0}"; } || continue
    fi
    tt_ttyd_socket_probe "$c" || continue
    printf '%s\n' "$c"
    return 0
  done <<EOF2
$(if [ -n "${TT_TTYD_CANDIDATES+x}" ]; then printf '%s\n' "$TT_TTYD_CANDIDATES"; else
     printf '%s\n' "$HOME/.local/bin/ttyd" "$(command -v ttyd 2>/dev/null || true)" /usr/local/bin/ttyd /usr/bin/ttyd; fi)
EOF2
  return 1
}

TT_TTYD_UPSTREAM=""

tt_term_proxy_follow() {
  [ -n "${TT_TERM_PROXY_WRITE:-}" ] || return 0
  "$TT_TERM_PROXY_WRITE" "$1" >&2 || { tt_warn "could not rewrite ${TT_TERM_PROXY_UNIT:-the proxy unit} for $1"; return 0; }
  printf '%s' "${TT_TERM_PROXY_UNIT:-}"
}

# SAFETY: Only real files with this product's unit names are touched; a symlink onto another product's unit, or a user's own unit, is never read, stopped or renamed.
tt_term_unit_is_product() {
  case "${1##*/}" in termtether-term.service|termtether-*-term.service) ;; *) return 1 ;; esac
  [ -f "$1" ] && [ ! -L "$1" ]
}

tt_term_sibling_bin() {
  local ud="$1" own="$2" f b
  for f in "$ud"/*-term.service; do
    tt_term_unit_is_product "$f" && [ "${f##*/}" != "$own" ] || continue
    b="$(tt_unit_ttyd_bin "$f")"
    [ -n "$b" ] && [ -x "$b" ] && { printf '%s\n' "$b"; return 0; }
  done
  return 1
}

tt_term_owner_proxy() {
  local n="${2##*/}" p h="${3:-$HOME}"
  n="${n%-term.service}"
  p="$(tt_proxy_unit "$n")"
  { [ -f "$1/$p" ] || [ -d "$h/.local/share/$n" ] || [ -e "$h/.local/bin/$n" ]; } && printf '%s' "$p"
}

tt_term_legacy_tcp() {
  local ud="$1" own="$2" home="$3" f p owner sysd="${TT_SYSTEMCTL:-systemctl}"
  for f in "$ud"/*-term.service; do
    tt_term_unit_is_product "$f" && [ "${f##*/}" != "$own" ] || continue
    p="$(tt_unit_ttyd_port "$f")"
    [ -n "$p" ] || continue
    if owner="$(tt_term_owner_proxy "$ud" "$f" "$home")"; then
      tt_warn "${f##*/} (${owner%-mobilebar.service}'s terminal) still listens on TCP 127.0.0.1:$p — reachable from every web page on this machine."
      tt_hint "it is not this product's to move: run \`${owner%-mobilebar.service} update\`."
      grep -q '^{"kind":"term-down"' "$(tt_term_notice_path "$home")" 2>/dev/null ||
        tt_term_notice_write tcp-exposed "${f##*/} still listens on TCP 127.0.0.1:$p" "run: ${owner%-mobilebar.service} update" "$home"
    else
      echo "==> ${f##*/} belongs to no installed product and listens on TCP 127.0.0.1:$p: stopping it"
      "$sysd" --user disable --now "${f##*/}" >/dev/null 2>&1 || true
      mv -f "$f" "$f.tcp-disabled" 2>/dev/null || true
      "$sysd" --user daemon-reload || true
      tt_term_tcp_dependents "$ud" "${f##*/}" "$(tt_proxy_unit "${own%-term.service}")" "$home" stopped
    fi
  done
  return 0
}

tt_term_tcp_dependents() {
  local ud="$1" tu="$2" own="$3" home="$4" f n how="which just moved to its socket" why="it moved to a socket"
  [ "${5:-}" = stopped ] && { how="which was just stopped (no installed product owns it)"; why="${tu} was stopped"; }
  for f in "$ud"/*-mobilebar.service; do
    [ -f "$f" ] && [ "${f##*/}" != "$own" ] || continue
    grep -q "^Requires=$tu\$" "$f" && grep -q '^Environment=TTYD_PORT=' "$f" && ! grep -q '^Environment=TTYD_SOCKET=' "$f" || continue
    n="${f##*/}"; n="${n%-mobilebar.service}"
    tt_warn "$n's proxy still dials this terminal over TCP, $how: $n's terminal is unavailable until \`$n update\`."
    tt_term_notice_write term-down "$n's proxy still dials the terminal over TCP ($why)" "run: $n update" "$home"
  done
  return 0
}

# shellcheck source=term-legacy-tcp.sh
. "$(dirname "${BASH_SOURCE[0]}")/term-legacy-tcp.sh"
tt_linux_term_migrate_once() {
  local ud="$1" home="$2" self="$3" product="${4:-termtether}" uname unit sock base cur port bin why bak prev desc probe_ok=1 sysd proxy fresh=""
  sysd="${TT_SYSTEMCTL:-systemctl}"
  TT_TERM_LEFT_PORT=""
  uname="$(tt_term_unit "$product")"
  unit="$ud/$uname"
  sock="$(tt_ttyd_socket_linux "" "$product")"
  base="${sock%/*}"; base="${base%/*}"
  TT_TTYD_UPSTREAM="socket:$sock"
  if [ ! -f "$unit" ]; then
    local f any=""
    for f in "$ud"/*-term.service; do tt_term_unit_is_product "$f" && any=1; done
    [ -n "$any" ] || return 0
    if ! bin="$(tt_term_sibling_bin "$ud" "$uname")"; then
      bin="$(tt_ttyd_heal_bin)" || {
        tt_err "no usable ttyd on this box to make $uname with (the other product's unit names one that is not executable)."
        tt_hint "re-run this product's installer with setup: curl -fsSL https://<base>/install | bash"
        return 1; }
    fi
    fresh=1; prev=""; desc="no terminal of its own"
  else
    cur="$(tt_unit_ttyd_socket "$unit")"
    port="$(tt_unit_ttyd_port "$unit")"
    if [ "$cur" = "$sock" ] && [ -z "$port" ]; then
      tt_ttyd_socket_answers "$sock" 1 && tt_term_notice_clear "$home"
      tt_ttyd_linger_on || tt_notice action "linger is OFF: /run/user/$(id -u), and the terminal's socket in it, go away when you log out." \
        "sudo loginctl enable-linger $(id -un)"
      return 0
    fi
    if [ -z "$port" ] && [ -n "$cur" ]; then prev="socket:$cur"; desc="its socket $cur"
    else port="${port:-4021}"; prev="port:$port"; desc="TCP 127.0.0.1:$port"; fi
    bin="$(tt_unit_ttyd_bin "$unit")"
  fi
  if ! why="$(tt_ttyd_socket_reason "$sock")"; then
    case "$prev" in
      socket:*) TT_TTYD_UPSTREAM="$prev"; tt_warn "the terminal stays on $desc for now: $why"; return 2 ;;
    esac
    tt_err "the terminal cannot move off $desc: $why"
    [ -n "$fresh" ] && return 1
    # SAFETY: A terminal that cannot move to a private socket is stopped, never left on TCP: an unauthenticated shell on a loopback port is reachable from any web page on the machine.
    "$sysd" --user disable --now "$uname" >/dev/null 2>&1 || true
    mv -f "$unit" "$unit.tcp-disabled" 2>/dev/null || true
    "$sysd" --user daemon-reload || true
    tt_err "so the TCP terminal is STOPPED and disabled ($unit.tcp-disabled) — an unauthenticated shell on a"
    tt_hint "loopback port is reachable from every web page on this machine. Re-run setup.sh once fixed."
    tt_term_notice_write term-down "The terminal is DOWN: it cannot move off $desc ($why), so the TCP listener was stopped" "re-run setup.sh once fixed" "$home"
    return 1
  fi
  if ! tt_ttyd_linger_on; then
    "${TT_LOGINCTL:-loginctl}" enable-linger "$(id -un)" >/dev/null 2>&1 || true
    if ! tt_ttyd_linger_on; then
      tt_notice action "linger is off: the terminal (on its socket, as it was on TCP) stops whenever you log out." \
        "sudo loginctl enable-linger $(id -un)"
    fi
  fi
  tt_ttyd_runtime_ok "$base" || tt_warn "$base is missing or not yours (is your systemd user manager running?) — the terminal starts on its socket when it is."
  if [ -z "$bin" ] || [ ! -x "$bin" ]; then
    probe_ok=0; tt_warn "the ttyd in $unit ('$bin') is not executable"
  elif ! tt_ttyd_socket_probe "$bin"; then
    probe_ok=0; tt_warn "$bin could not serve a Unix socket (a libwebsockets built without UNIX_SOCK?)"
  fi
  if [ "$probe_ok" = 0 ]; then
    local healed
    if healed="$(tt_ttyd_heal_bin)"; then
      tt_ok "another ttyd on this box serves a Unix socket: $healed — the terminal moves onto it"
      bin="$healed"; probe_ok=1
    else
      tt_warn "no other ttyd on this box can serve a Unix socket (looked in ~/.local/bin, PATH, /usr/local/bin, /usr/bin)"
    fi
  fi
  bak="$unit.pre-socket"
  case "$prev" in socket:*) cp -p "$unit" "$bak" || bak="" ;; *) bak="" ;; esac
  echo "==> moving the terminal ($uname) from $desc to $sock"
  tt_linux_term_unit "$bin" "$sock" "$product" > "$unit.new" && mv -f "$unit.new" "$unit"
  proxy="$(tt_term_proxy_follow "socket:$sock")"
  "$sysd" --user daemon-reload || true
  [ -n "$fresh" ] && { "$sysd" --user enable "$uname" >/dev/null 2>&1 || true; }
  # shellcheck disable=SC2086  # $proxy is one unit name or empty
  "$sysd" --user restart "$uname" $proxy || true
  if [ "$probe_ok" = 1 ] && tt_ttyd_socket_answers "$sock" 100; then
    [ -n "$bak" ] && rm -f "$bak"
    case "$prev" in socket:*)
      [ -S "${prev#socket:}" ] || rm -f "${prev#socket:}"
      rmdir "$(dirname "${prev#socket:}")" 2>/dev/null || true ;;
    esac
    tt_ok "the terminal now listens on a private socket ($sock), moved from $desc"
    tt_term_notice_clear "$home"
    case "$prev" in port:*) tt_term_tcp_dependents "$ud" "$uname" "${TT_TERM_PROXY_UNIT:-}" "$home"
      TT_TERM_LEFT_PORT="$port" ;;   # checked after the sweep, which may stop what holds it
    esac
    return 0
  fi
  case "$prev" in socket:*)
    if [ -n "$bak" ]; then
      mv -f "$bak" "$unit"
      proxy="$(tt_term_proxy_follow "$prev")"
      "$sysd" --user daemon-reload || true
      # shellcheck disable=SC2086
      "$sysd" --user restart "$uname" $proxy || true
      TT_TTYD_UPSTREAM="$prev"
      tt_err "the terminal did not come up on $sock — restored the previous unit ($desc), and the proxy with it."
      if tt_ttyd_socket_answers "${prev#socket:}" 100; then return 2; fi
      tt_err "the restored terminal is not answering on $desc either — the terminal is DOWN."
      tt_notice action "the terminal is DOWN: it did not come up on $sock and the restored one is not answering either." \
        "systemctl --user status ${uname%.service}; journalctl --user -u ${uname%.service}"
      return 1
    fi ;;
  esac
  # SAFETY: A failed move never falls back to the TCP port; a down terminal is safer than an exposed one.
  tt_err "the terminal did not come up on $sock — the terminal is DOWN. It is NOT put back on $desc:"
  tt_hint "an unauthenticated shell on a loopback port is reachable from every web page on this machine."
  [ "$probe_ok" = 1 ] || tt_hint "Fix: remove $bin (or install ttyd >= ${TT_TTYD_FLOOR:-1.7.7} from upstream) and re-run the installer."
  tt_hint "check: systemctl --user status ${uname%.service}; journalctl --user -u ${uname%.service}"
  if [ "$probe_ok" = 1 ]; then
    tt_term_notice_write term-down "The terminal is DOWN: ttyd did not come up on its private socket after the update" "check: systemctl --user status ${uname%.service}; journalctl --user -u ${uname%.service}" "$home"
  else
    tt_term_notice_write term-down "The terminal is DOWN: the ttyd on this box cannot serve a Unix socket and no other ttyd can" "install ttyd >= ${TT_TTYD_FLOOR:-1.7.7} and re-run the installer (setup.sh)" "$home"
  fi
  return 1
}


# SAFETY: launchd has no pre/post hooks and libwebsockets widens socket modes, so the launcher re-asserts the 0700 directory before ttyd binds and the 0600 socket after.
tt_ttyd_launcher() {
  cat <<'SH'
p=; t=; trap 't=1; [ -z "$p" ] || kill -TERM $p 2>/dev/null' TERM INT HUP; s=; n=; for a in "$@"; do [ "$n" = 1 ] && s=$a; n=; [ "$a" = --interface ] && n=1; done; [ -n "$s" ] || exit 64; d=${s%/*}; umask 077; mkdir -p "$d" && chmod 0700 "$d" || exit 73; [ -z "$t" ] || exit 143; "$0" "$@" & p=$!; [ -z "$t" ] || kill -TERM $p 2>/dev/null; for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40 41 42 43 44 45 46 47 48 49 50; do [ -S "$s" ] && break; [ -z "$t" ] || break; sleep 0.1; done; chmod 0600 "$s" 2>/dev/null; wait $p; r=$?; while kill -0 $p 2>/dev/null; do wait $p; r=$?; done; exit $r
SH
}

tt_xml_escape() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

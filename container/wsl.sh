# shellcheck shell=bash

TT_WSL_UPGRADE_URL='https://learn.microsoft.com/en-us/windows/wsl/install#upgrade-version-from-wsl-1-to-wsl-2'

_tt_wsl_say() {
  if [ -n "${TT_UI_ACTIVE:-}" ] && declare -F tt_ui_emit >/dev/null; then tt_ui_emit "$*"; else printf '%s\n' "$*" >&2; fi
}

tt_wsl_detect() {
  local k="" r="${TT_WSL_FS_ROOT:-}" envs="" fs=""
  k="$(cat "${TT_OSRELEASE_FILE:-/proc/sys/kernel/osrelease}" 2>/dev/null || true)"
  case "$k" in
    *-Microsoft*) printf 'wsl1\n'; return 0 ;;
  esac
  if [ -n "${WSL_DISTRO_NAME:-}" ] || [ -n "${WSL_INTEROP:-}" ]; then envs=1; fi
  if [ -d "$r/run/WSL" ] || [ -e "$r/proc/sys/fs/binfmt_misc/WSLInterop" ] \
     || [ -e "$r/proc/sys/fs/binfmt_misc/WSLInterop-late" ]; then fs=1; fi
  case "$k" in
    *[Mm]icrosoft*|*WSL*) if [ -n "$envs" ] || [ -n "$fs" ]; then printf 'wsl2\n'; return 0; fi ;;
    *) if [ -n "$envs" ] && [ -n "$fs" ]; then printf 'wsl2\n'; return 0; fi ;;
  esac
  printf 'none\n'
}

tt_wsl_systemd_pid1() {
  local c=""
  c="$(cat "${TT_PROC1_COMM:-/proc/1/comm}" 2>/dev/null || true)"
  [ "$c" = systemd ]
}

tt_wsl_conf_has_systemd() {
  local f="${TT_WSL_CONF:-/etc/wsl.conf}" boot=""
  [ -r "$f" ] || return 1
  boot="$(sed -n '/^[[:space:]]*\[boot\]/,/^[[:space:]]*\[/p' "$f" 2>/dev/null || true)"
  grep -Eiq '^[[:space:]]*systemd[[:space:]]*=[[:space:]]*true[[:space:]]*$' <<<"$boot"
}

tt_wsl_on_windows_drive() {
  local p="${1:-}" t=""
  [ -n "$p" ] || return 1
  p="$(readlink -m -- "$p" 2>/dev/null || printf '%s' "$p")"
  case "$p/" in /mnt/[a-zA-Z]/*) return 0 ;; esac
  while [ -n "$p" ] && [ ! -e "$p" ]; do p="${p%/*}"; done
  [ -n "$p" ] || p=/
  t="$(stat -f -c %T -- "$p" 2>/dev/null || true)"
  case "$t" in
    9p|v9fs|drvfs|*0x01021997*) return 0 ;;
  esac
  return 1
}

tt_wsl_pkg_mgr() {
  local m
  for m in apt-get dnf pacman apk zypper; do
    if command -v "$m" >/dev/null 2>&1; then printf '%s\n' "$m"; return 0; fi
  done
  return 1
}

tt_wsl_distro_desc() {
  local f="${TT_ETC_OS_RELEASE:-/etc/os-release}" v=""
  v="$(sed -n 's/^PRETTY_NAME=//p' "$f" 2>/dev/null | head -1 || true)"
  [ -n "$v" ] || v="$(sed -n 's/^ID=//p' "$f" 2>/dev/null | head -1 || true)"
  v="${v#\"}"; v="${v%\"}"; v="${v#\'}"; v="${v%\'}"
  printf '%s\n' "${v:-an unknown distro}"
}

tt_wsl_preflight() {
  local kind distro dname bad=0 p found="" m
  kind="$(tt_wsl_detect)"
  [ "$kind" != none ] || return 0
  distro="${WSL_DISTRO_NAME:-}"
  dname="${distro:-<distro>}"
  if [ "$kind" = wsl1 ]; then
    _tt_wsl_say "termtether: this is WSL 1${distro:+ (distro $distro)}, and WSL 1 cannot run TermTether. Nothing was installed."
    _tt_wsl_say "  TermTether needs WSL 2 with systemd. Either upgrade this distro to WSL 2 yourself, following"
    _tt_wsl_say "  Microsoft's instructions:"
    _tt_wsl_say "      $TT_WSL_UPGRADE_URL"
    _tt_wsl_say "  or install a fresh Ubuntu 24.04 distro, which uses WSL 2, and run this command inside it."
    return 1
  fi
  if ! tt_wsl_systemd_pid1; then
    bad=1
    _tt_wsl_say "termtether: systemd is not running in this WSL distro${distro:+ ($distro)}, and TermTether needs it. Nothing was installed."
    if tt_wsl_conf_has_systemd; then
      _tt_wsl_say "  /etc/wsl.conf already has systemd=true, but the distro has not restarted since it was set."
    else
      _tt_wsl_say "  Fix: add these two lines to /etc/wsl.conf in this distro (for example: sudo nano /etc/wsl.conf):"
      _tt_wsl_say "      [boot]"
      _tt_wsl_say "      systemd=true"
    fi
    _tt_wsl_say "  Then restart the distro. This closes open sessions in this distro: in Windows PowerShell run"
    _tt_wsl_say "      wsl --terminate $dname"
    [ -n "$distro" ] || _tt_wsl_say "  (wsl -l -v in Windows PowerShell lists the distro names.)"
    _tt_wsl_say "  then open the distro again and re-run this command. Use wsl --shutdown instead only if you also"
    _tt_wsl_say "  changed .wslconfig in your Windows user folder. systemd in WSL needs WSL 0.67.6 or later (wsl --update)."
  fi
  for p in "$@"; do
    [ -n "$p" ] || continue
    if tt_wsl_on_windows_drive "$p"; then
      bad=1
      _tt_wsl_say "termtether: $p is on a Windows drive, and TermTether cannot install there. Nothing was installed."
      _tt_wsl_say "  Linux file permissions (0700/0600) do not hold on a Windows drive, so the box's keys would not stay private."
      _tt_wsl_say "  Fix: install from a home directory inside the distro's own filesystem, such as /home/$(id -un 2>/dev/null || echo '<user>'):"
      _tt_wsl_say "  run this command from a normal login to the distro, with HOME (and TERMTETHER_SRC, if you set it) outside /mnt/."
      break
    fi
  done
  if ! tt_wsl_pkg_mgr >/dev/null; then
    bad=1
    for m in yum nix-env xbps-install emerge eopkg swupd; do
      if command -v "$m" >/dev/null 2>&1; then found="$found $m"; fi
    done
    _tt_wsl_say "termtether: this distro ($(tt_wsl_distro_desc)) has no package manager the installer supports. Nothing was installed."
    found="${found# }"
    _tt_wsl_say "  Supported: apt-get, dnf, pacman, apk, zypper. Found: ${found:-none of them}."
    _tt_wsl_say "  Fix: install TermTether in a supported distro, such as a fresh Ubuntu 24.04."
  fi
  return "$bad"
}

tt_linux_systemd_preflight() {
  local run="${TT_SYSTEMD_RUN:-/run/systemd/system}" sc="${TT_SYSTEMCTL:-systemctl}"
  if [ -d "$run" ]; then return 0; fi
  if [ "$(tt_wsl_detect)" != none ]; then return 0; fi
  if command -v "$sc" >/dev/null 2>&1 && "$sc" --user is-system-running >/dev/null 2>&1; then
    return 0
  fi
  _tt_systemd_refuse
  return 1
}

_tt_systemd_refuse() {
  local comm="" id="" who="" cfile="${TT_PROC1_COMM:-/proc/1/comm}" osf="${TT_ETC_OS_RELEASE:-/etc/os-release}"
  local alpine="${TT_ALPINE_RELEASE:-/etc/alpine-release}"
  comm="$(cat "$cfile" 2>/dev/null || true)"
  comm="${comm%%$'\n'*}"
  comm="${comm//$'\0'/}"
  id="$(grep -m1 '^ID=' "$osf" 2>/dev/null || true)"
  id="${id#ID=}"
  id="${id#\"}"; id="${id%\"}"; id="${id#\'}"; id="${id%\'}"
  if [ -n "$comm" ]; then who=" (PID 1 is $comm)"; fi
  if [ -f "$alpine" ] || [ "$id" = alpine ] || [ "$comm" = openrc ] || [ "$comm" = openrc-init ]; then
    _tt_wsl_say "termtether: this system is not running systemd${who}. Nothing was installed."
    _tt_wsl_say "  Alpine and OpenRC are not supported. TermTether needs systemd as PID 1."
    return 0
  fi
  if [ -e "${TT_DOCKERENV:-/.dockerenv}" ] || [ -e "${TT_CONTAINERENV:-/run/.containerenv}" ]; then
    _tt_wsl_say "termtether: systemd is not running${who}. Nothing was installed."
    _tt_wsl_say "  This is a container. Boot it with systemd, or install on a virtual machine."
    return 0
  fi
  _tt_wsl_say "termtether: systemd is not running${who}. Nothing was installed."
  _tt_wsl_say "  TermTether needs systemd as PID 1. Install on a machine that boots systemd."
}
tt_arch_preflight() {
  local s m bits
  s="${TT_UNAME_S:-$(uname -s 2>/dev/null || true)}"
  m="${TT_UNAME_M:-$(uname -m 2>/dev/null || true)}"
  bits="${TT_LONG_BIT:-$(getconf LONG_BIT 2>/dev/null || true)}"
  [ "$s" = Linux ] || return 0
  case "$m" in
    x86_64|amd64|aarch64|arm64)
      [ "${bits:-64}" = 64 ] && return 0
      m="$m with a 32-bit userland" ;;
  esac
  _tt_wsl_say "termtether: this machine is Linux on ${m:-an unknown CPU}. Nothing was installed."
  _tt_wsl_say "  Browsers reach a TermTether box only over WebRTC, and its WebRTC library has no build for this platform."
  _tt_wsl_say "  Supported: Linux on x86_64 or 64-bit ARM (glibc or musl), and macOS. On a Raspberry Pi, use a 64-bit OS."
  if [ -n "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ]; then
    _tt_wsl_say "  The update stopped. The box stays on the version it has and keeps working."
  fi
  return 1
}

tt_wsl_keepalive_notice() {
  local base="${1:-termtether.io}" dname fix
  [ "$(tt_wsl_detect)" = wsl2 ] || return 0
  [ "${TT_WSL_BOOTSTRAP:-}" != 1 ] || return 0
  dname="${WSL_DISTRO_NAME:-this WSL distro}"
  fix="in Windows PowerShell run   & ([scriptblock]::Create((irm https://$base/install.ps1))) -Repair"
  if (LC_ALL=C; [[ "${WSL_DISTRO_NAME:-}" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]]); then fix="$fix -Distro $WSL_DISTRO_NAME"
  elif [ -n "${WSL_DISTRO_NAME:-}" ]; then fix="keep a Windows terminal open on this distro"; fi
  tt_notice action "No keep-alive task for $dname: WSL stops this box when no Windows terminal is open." "$fix"
}

tt_wsl_import_pre_notices() {
  local f="${1:-${TT_PRE_NOTICES:-}}" n=0 line kind text fix tab=$'\t'
  [ -n "$f" ] && [ -f "$f" ] && [ -r "$f" ] || return 0
  declare -F tt_notice >/dev/null || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    [ "$n" -lt 20 ] || break
    n=$((n + 1))
    case "$line" in *"$tab"*) ;; *) continue ;; esac
    kind="${line%%"$tab"*}"; text="${line#*"$tab"}"
    case "$text" in *"$tab"*) fix="${text#*"$tab"}"; text="${text%%"$tab"*}" ;; *) fix="" ;; esac
    fix="${fix//"$tab"/ }"
    kind="$(printf '%s' "$kind" | LC_ALL=C tr -d '\000-\037\177')"
    case "$kind" in action|note|info) ;; *) continue ;; esac
    text="$(printf '%s' "$text" | LC_ALL=C tr -d '\000-\037\177')"
    fix="$(printf '%s' "$fix" | LC_ALL=C tr -d '\000-\037\177')"
    [ -n "$text" ] || continue
    tt_notice "$kind" "${text:0:300}" "${fix:0:300}"
  done < "$f"
  return 0
}

tt_wsl_install_notices() {
  tt_wsl_import_pre_notices "${TT_PRE_NOTICES:-}"
  tt_wsl_keepalive_notice "${1:-termtether.io}"
}

#!/usr/bin/env bash
# termtether one-line installer. Sets up the local terminal (ttyd + tmux), the mobilebar proxy and the
# product CLI, then tells you how to enroll this box (the command on your dashboard tile).
#
#   curl --proto '=https' --tlsv1.2 -fsSL https://<base>/install | bash
#
# Run it as your own user, not root. On Linux it uses sudo only for system packages and boot-start; on
# macOS it uses Homebrew as you, and sudo to install its launchd daemons. Sleep settings (pmset) are a
# separate question, default no, unless TERMTETHER_YES is set for this run. Uninstall does not put them
# back. Plus whatever Homebrew's own installer asks for when Homebrew is missing.
#
# Supported: Ubuntu 24.04 / 22.04, Debian 12, Rocky 9 (RHEL family), Arch, and macOS. The package manager
# (apt/dnf/pacman/apk/zypper) is detected. ttyd comes from the host, then its package manager, then, only
# if you say yes, a pinned and SHA256-verified upstream build. Linux needs systemd.
#
# Nothing is installed without your yes. From a terminal the installer asks, even under `curl … | bash`.
# With nobody at a terminal it names what is missing and stops, unless TERMTETHER_YES=1 is set.
#
# Environment:
#   RELAY_BASE_DOMAIN      relay base domain (default: the apex this installer was published for)
#   TT_BROKER_HOST         broker hostname (default: broker.<base>)
#   TERMTETHER_YES         1 = yes to every prerequisite (system packages or Homebrew formulae, Node.js,
#                          the pinned ttyd build) and to the macOS sleep change, for this run only. It does
#                          not install the Claude or Codex CLIs, and it does not edit ~/.claude/settings.json:
#                            curl --proto '=https' --tlsv1.2 -fsSL https://<base>/install | TERMTETHER_YES=1 bash
#   SKIP_AGENT_CLIS        set to skip the claude/codex CLIs. They are also skipped when nobody can
#                          answer. From a terminal the default is no.
#   TERMTETHER_SRC         install from an existing checkout instead of downloading
#   TERMTETHER_REPO        git URL to clone when TERMTETHER_SRC is unset
#   TT_TMUX_SOCKET         give this install its own named tmux server (A-Za-z0-9._-, up to 32 chars)
#                          instead of the one shared by every handle on the box; `default` = shared
#   TT_VERBOSE             1 = mirror the install log to the console, 0 = keep the console quiet
#   TT_INSTALL_LOG         where to write the install log (default ~/.local/state/termtether/install-*.log)
#   TT_MIN_VERSION         only install a release newer than this
#   TT_ALLOW_DOWNGRADE     1 = allow installing an older (or the same) release than this box already ran;
#                          the signature, tier and payload checks still apply
#   TT_ALLOW_UNSIGNED      1 = install a build with no published signature (development and self-host only;
#                          never on a box you care about)
#   TT_UPDATE_RESULT_FILE  set by `termtether update`; receives `current` when there was nothing to install
#   TT_WSL_BOOTSTRAP       1 = started by the Windows bootstrapper (install.ps1), which sets up the WSL keep-alive
#                          task itself; inside WSL without it the summary says there is no keep-alive task
#   TT_PRE_NOTICES         a file of notices (class<TAB>text<TAB>fix) collected on the Windows side, merged into
#                          this run's end-of-install summary
#   TT_UNINSTALL           1 = remove this product instead of installing. Nothing is redeemed or downloaded.
#                          TT_UNINSTALL_KEEP_CONFIG=1 leaves ~/.config/<product>. TT_UNINSTALL_PURGE=1 also
#                          removes shared helpers when no other TermTether product is installed.
#                          TT_UNINSTALL_YES=1 skips the terminal question and removes ~/.config/<product>.
#                          With no terminal and no yes, that directory is left in place.
#                          TT_UNINSTALL_UNDO_OUTSIDE=1 also removes Claude Code and Codex when the ledger
#                          says they were installed. Other outside changes are undone with the terminal
#                          yes, or all of them with TT_UNINSTALL_YES=1, only while they still match what
#                          was recorded (the tmux.conf sha256, and each plugin's origin and commit).

main() {
set -euo pipefail
unset TT_STALE_CRED TT_MOVE_FROM

# SAFETY: The release public key is embedded in the installer, so a tarball from a compromised host or CDN cannot also supply the key it is checked against.
SOURCE_SIGNING_PUB='-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEJ4w81P2nNPuAAdUYCrw4YcIs3jp9
FBgH/T2pVterp+WLgc1i+uJ4Pd7ex0riLFB89ILiYD3QoVJ8VHvRs/oGxQ==
-----END PUBLIC KEY-----'

_vkey() {
  case "$1" in
    *[!0-9.]*) return 1 ;;
    [0-9][0-9][0-9][0-9].[0-9][0-9].[0-9][0-9]*) ;;
    *) return 1 ;;
  esac
  local n s
  n="${1//./}"
  s="${n:8}"
  printf '%s %s\n' "${n:0:8}" "$((10#${s:-0}))"
}
_ver_gt() {
  local a b ad as bd bs
  a="$(_vkey "$1")" || return 2
  b="$(_vkey "$2")" || return 2
  ad="${a%% *}"; as="${a##* }"; bd="${b%% *}"; bs="${b##* }"
  [ "$ad" -gt "$bd" ] && return 0
  [ "$ad" -lt "$bd" ] && return 1
  [ "$as" -gt "$bs" ]
}
_flatjson_str() {
  local doc rest k v n val="" hit="" seen=" "
  [ -r "$1" ] && n="$(LC_ALL=C tr -d '\040-\176' < "$1" | LC_ALL=C wc -c)" && [ $((n)) -eq 0 ] || return 1
  doc="$(cat "$1")" || return 1
  case "$doc" in '{"'*'}') rest="${doc#\{}" ;; *) return 1 ;; esac
  while :; do
    case "$rest" in '"'*) rest="${rest#\"}" ;; *) return 1 ;; esac
    k="${rest%%\"*}"
    [ "$k" != "$rest" ] || return 1
    case "$k" in ''|*[![:alnum:]_]*) return 1 ;; esac
    case "$seen" in *" $k "*) return 1 ;; esac
    seen="$seen$k "
    rest="${rest#*\"}"
    case "$rest" in :*) rest="${rest#:}" ;; *) return 1 ;; esac
    case "$rest" in
      '"'*)
        rest="${rest#\"}"; v="${rest%%\"*}"
        [ "$v" != "$rest" ] || return 1
        case "$v" in *\\*) return 1 ;; esac
        rest="${rest#*\"}"
        [ "$k" != "$2" ] || { val="$v"; hit=1; } ;;
      -[[:digit:]]*|[[:digit:]]*)
        v="${rest#-}"; v="${v%%[![:digit:]]*}"
        case "$v" in 0?*) return 1 ;; esac
        rest="${rest#-}"; rest="${rest#"$v"}"
        [ "$k" != "$2" ] || return 1 ;;   # the key asked for is a string
      *) return 1 ;;
    esac
    case "$rest" in ,*) rest="${rest#,}" ;; '}') break ;; *) return 1 ;; esac
  done
  [ -n "$hit" ] || return 1
  printf '%s' "$val"
}

_product_from_base() {
  local b; b="$(printf '%s' "${1:-termtether.io}" | tr '[:upper:]' '[:lower:]')"; b="${b%.}"
  case "$b" in
    ''|termtether.io) printf '%s' termtether ;;
    termtether.dev) printf '%s' termtether-dev ;;
    *.termtether.io) printf 'termtether-%s' "${b%.termtether.io}" ;;
    *) printf 'termtether-%s' "$(printf '%s' "$b" | tr -c 'a-z0-9' '-' | sed 's/-\+/-/g; s/^-//; s/-$//')" ;;
  esac
}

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

tt_enroll_log() {
  if [ -n "${TT_INSTALL_LOG:-}" ] && [ "$TT_INSTALL_LOG" != /dev/null ]; then
    printf '%s\n' "$*" >> "$TT_INSTALL_LOG" 2>/dev/null || true
  fi
}
tt_enroll_pointer() {
  printf 'This setup command has expired or was already used. Get a new one from your dashboard: https://%s/dashboard\n' "$1" >&2
}
tt_enroll_incomplete() {
  printf '%s\n' "This setup command looks incomplete (the TT_ENROLL=… part was cut off). Copy it again from the tile; it still works for 60 minutes if you haven't run it." >&2
}
tt_enroll_b64url() {
  openssl base64 | tr -d '\n' | tr '+/' '-_' | tr -d '='
}
tt_enroll_hexbin() {
  local hex c
  hex="$(cat | tr -d ' \n')"
  while [ "${#hex}" -ge 2 ]; do
    c="${hex:0:2}"
    hex="${hex:2}"
    printf "\\x${c}"
  done
}
tt_enroll_sha256() {
  local out
  out="$(printf '%s' "$1" | openssl dgst -sha256 -r 2>/dev/null | awk '{print $1}' || true)"
  case "$out" in
    [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*)
      [ "${#out}" -eq 64 ] && { printf '%s' "$out"; return 0; }
      ;;
  esac
  out="$(printf '%s' "$1" | openssl dgst -sha256 2>/dev/null | awk '{print $NF}' || true)"
  [ "${#out}" -eq 64 ] || return 1
  case "$out" in
    *[!0-9a-f]*) return 1 ;;
  esac
  printf '%s' "$out"
}
tt_enroll_der_raw() {
  local hex len pos rlen slen r s
  hex="$(od -An -tx1 | tr -d ' \n')"
  [ "${#hex}" -ge 8 ] || return 1
  [ "${hex:0:2}" = 30 ] || return 1
  len=$((16#${hex:2:2}))
  [ "$len" -lt 128 ] || return 1
  pos=4
  [ "${hex:$pos:2}" = 02 ] || return 1
  pos=$((pos + 2))
  rlen=$((16#${hex:$pos:2}))
  pos=$((pos + 2))
  [ "$rlen" -gt 0 ] && [ "$rlen" -le 33 ] || return 1
  r="${hex:$pos:$((rlen * 2))}"
  [ "${#r}" -eq $((rlen * 2)) ] || return 1
  pos=$((pos + rlen * 2))
  [ "${hex:$pos:2}" = 02 ] || return 1
  pos=$((pos + 2))
  slen=$((16#${hex:$pos:2}))
  pos=$((pos + 2))
  [ "$slen" -gt 0 ] && [ "$slen" -le 33 ] || return 1
  s="${hex:$pos:$((slen * 2))}"
  [ "${#s}" -eq $((slen * 2)) ] || return 1
  if [ "$rlen" -eq 33 ]; then
    [ "${r:0:2}" = 00 ] || return 1
    r="${r:2}"
  elif [ "$rlen" -lt 32 ]; then
    while [ "${#r}" -lt 64 ]; do r="00$r"; done
  fi
  if [ "$slen" -eq 33 ]; then
    [ "${s:0:2}" = 00 ] || return 1
    s="${s:2}"
  elif [ "$slen" -lt 32 ]; then
    while [ "${#s}" -lt 64 ]; do s="00$s"; done
  fi
  [ "${#r}" -eq 64 ] && [ "${#s}" -eq 64 ] || return 1
  printf '%s%s' "$r" "$s" | tt_enroll_hexbin
}
tt_enroll_sign() {
  openssl dgst -sha256 -sign "$1" | tt_enroll_der_raw | tt_enroll_b64url
}
tt_enroll_genkey() {
  if ! openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1" 2>/dev/null; then
    openssl ecparam -name prime256v1 -genkey -noout -out "$1"
  fi
  chmod 600 "$1"
}
tt_enroll_pub_jwk() {
  local key="$1" der hex start xy x y
  der="$(mktemp "${TMPDIR:-/tmp}/tt-enroll-pub.XXXXXX")" || return 1
  if ! openssl pkey -in "$key" -pubout -outform DER -out "$der" 2>/dev/null; then
    if ! openssl ec -in "$key" -pubout -outform DER -out "$der" 2>/dev/null; then
      rm -f "$der"
      return 1
    fi
  fi
  hex="$(od -An -tx1 "$der" | tr -d ' \n')"
  rm -f "$der"
  [ "${#hex}" -ge 130 ] || return 1
  start=$((${#hex} - 130))
  xy="${hex:$start:130}"
  [ "${xy:0:2}" = 04 ] || return 1
  x="$(printf '%s' "${xy:2:64}" | tt_enroll_hexbin | tt_enroll_b64url)" || return 1
  y="$(printf '%s' "${xy:66:64}" | tt_enroll_hexbin | tt_enroll_b64url)" || return 1
  [ -n "$x" ] && [ -n "$y" ] || return 1
  printf '{"kty":"EC","crv":"P-256","x":"%s","y":"%s"}' "$x" "$y"
}
tt_enroll_json_str() {
  sed -n "s/.*\"$2\":\"\\([^\"]*\\)\".*/\\1/p" "$1" | head -1
}
tt_enroll_json_num() {
  sed -n "s/.*\"$2\":\\([0-9][0-9]*\\).*/\\1/p" "$1" | head -1
}
tt_enroll_sid_ok() {
  [ "${#1}" -eq 64 ] || return 1
  case "$1" in
    *[!0-9a-f]*) return 1 ;;
  esac
}
tt_enroll_handle_ok() {
  [ -n "${1:-}" ] && [ "${#1}" -le 39 ] || return 1
  case "$1" in
    *[!a-z0-9-]*|-*|*-) return 1 ;;
  esac
  return 0
}
tt_enroll_email_ok() {
  [ -n "${1:-}" ] && [ "${#1}" -le 254 ] || return 1
  printf '%s' "$1" | grep -Eq '^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'
}
tt_enroll_ticket_ok() {
  local rest
  case "$1" in
    tte_*) ;;
    *) return 1 ;;
  esac
  rest="${1#tte_}"
  [ "${#rest}" -eq 43 ] || return 1
  case "$rest" in
    *[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-]*) return 1 ;;
  esac
}
tt_enroll_fill() {
  local h hint lc_env lc_hint owner
  h="$(tt_enroll_json_str "$1" handle)"
  hint="$(tt_enroll_json_str "$1" owner_hint)"
  tt_enroll_email_ok "$hint" || hint=""
  if [ -n "${TT_HANDLE:-}" ] && [ "$(printf '%s' "$TT_HANDLE" | tr '[:upper:]' '[:lower:]')" != "$h" ]; then
    echo "termtether: REFUSING this setup command: it says TT_HANDLE=$TT_HANDLE, but its ticket is for ${h:-another handle}." >&2
    echo "  Nothing was installed or changed. Copy the command again from your own dashboard tile." >&2
    exit 1
  fi
  if tt_enroll_handle_ok "$h"; then TT_HANDLE="$h"; export TT_HANDLE; fi
  lc_hint="$(printf '%s' "$hint" | tr '[:upper:]' '[:lower:]')"
  owner="${TT_OWNER:-}"
  if [ -n "$owner" ]; then
    lc_env="$(printf '%s' "${owner#email:}" | tr '[:upper:]' '[:lower:]')"
    if [ "$lc_env" != "$lc_hint" ]; then
      echo "termtether: REFUSING this setup command: TT_OWNER names '${owner#email:}', but the command was made by ${hint:-an account termtether did not name}." >&2
      echo "  A setup command's owner is always the account that made it. Nothing was installed or changed." >&2
      echo "  If this is your own command, run it without TT_OWNER." >&2
      exit 1
    fi
  fi
  if [ -n "$hint" ]; then TT_OWNER_HINT="$hint"; export TT_OWNER_HINT; else unset TT_OWNER_HINT; fi
}
tt_enroll_write_session() {
  local line
  if [ -n "$5" ]; then
    line="$(printf '{"session_id":"%s","handle":"%s","kind":"%s","owner_hint":"%s","expires_at":%s}\n' "$2" "$3" "$4" "$5" "$6")"
  else
    line="$(printf '{"session_id":"%s","handle":"%s","kind":"%s","owner_hint":null,"expires_at":%s}\n' "$2" "$3" "$4" "$6")"
  fi
  printf '%s' "$line" > "$1/session.json"
  chmod 600 "$1/session.json"
  chmod 700 "$1"
}
tt_enroll_read_live() {
  local f="$1" sid h kind exp now
  [ -f "$f" ] && [ ! -L "$f" ] || return 1
  sid="$(tt_enroll_json_str "$f" session_id)"
  h="$(tt_enroll_json_str "$f" handle)"
  kind="$(tt_enroll_json_str "$f" kind)"
  exp="$(tt_enroll_json_num "$f" expires_at)"
  tt_enroll_sid_ok "$sid" || return 1
  tt_enroll_handle_ok "$h" || return 1
  case "$kind" in first|replace) ;; *) return 1 ;; esac
  case "$exp" in ''|*[!0-9]*) return 1 ;; esac
  now="$(date +%s)"
  [ "$exp" -gt "$now" ]
}
tt_enroll_prepare() {
  case $- in *x*) set +x; trap 'set -x; trap - RETURN' RETURN ;; esac
  local base="$1" prod dir parent t hash sig_at jwk sig body resp code sid h kind hint exp
  if [ -n "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ]; then unset TT_ENROLL TT_ENROLL_MODE; return 0; fi
  [ -n "${HOME:-}" ] || { echo "termtether: HOME is not set" >&2; exit 1; }
  case "$base" in
    ''|*[!A-Za-z0-9.-]*) echo "termtether: refusing a relay base that is not a hostname" >&2; exit 1 ;;
  esac
  prod="$(_product_from_base "$base")"
  case "$prod" in
    ''|*[!A-Za-z0-9._-]*) echo "termtether: refusing a product name" >&2; exit 1 ;;
  esac
  dir="$HOME/.local/state/$prod/enroll-session"
  if [ -L "$dir" ]; then echo "termtether: enroll session directory is a symlink" >&2; exit 1; fi
  if [ -L "$dir/session.json" ] || [ -L "$dir/key.pem" ]; then
    echo "termtether: enroll session file is a symlink" >&2; exit 1
  fi
  if [ -z "${TT_ENROLL:-}" ] && [ -f "$dir/session.json" ] && tt_enroll_read_live "$dir/session.json"; then
    export TT_ENROLL_MODE=session
    tt_enroll_fill "$dir/session.json"
    tt_enroll_log "enroll: resuming install session"
    unset TT_ENROLL
    return 0
  fi
  if [ -z "${TT_ENROLL:-}" ]; then
    if [ -e "$dir/session.json" ]; then tt_enroll_pointer "$base"; exit 1; fi
    return 0
  fi
  t="$TT_ENROLL"
  if ! tt_enroll_ticket_ok "$t"; then tt_enroll_incomplete; exit 1; fi
  command -v openssl >/dev/null 2>&1 || { echo "termtether: openssl is required to set up this machine" >&2; exit 1; }
  command -v curl >/dev/null 2>&1 || { echo "termtether: curl is required to set up this machine" >&2; exit 1; }
  if [ -e "$dir" ] && [ ! -d "$dir" ]; then echo "termtether: enroll session path is not a directory" >&2; exit 1; fi
  parent="$HOME/.local/state/$prod"
  mkdir -p "$parent"
  if [ -L "$dir" ]; then echo "termtether: enroll session directory is a symlink" >&2; exit 1; fi
  if [ ! -d "$dir" ]; then mkdir -m 700 "$dir"; fi
  if [ -L "$dir" ]; then echo "termtether: enroll session directory is a symlink" >&2; exit 1; fi
  chmod 700 "$dir"
  if [ -L "$dir" ] || [ -L "$dir/key.pem" ] || [ -L "$dir/session.json" ]; then
    echo "termtether: enroll session file is a symlink" >&2
    exit 1
  fi
  if [ ! -f "$dir/key.pem" ] || ! tt_enroll_pub_jwk "$dir/key.pem" >/dev/null; then
    tt_enroll_genkey "$dir/key.pem"
  fi
  jwk="$(tt_enroll_pub_jwk "$dir/key.pem")" || { echo "termtether: could not read the setup key" >&2; exit 1; }
  hash="$(tt_enroll_sha256 "$t")" || { echo "termtether: openssl could not hash the setup command" >&2; exit 1; }
  sig_at="$(date +%s)"
  sig="$(printf 'tt-enroll-redeem-v1\n%s\n%s' "$hash" "$sig_at" | tt_enroll_sign "$dir/key.pem")" \
    || { echo "termtether: openssl could not sign the setup command" >&2; exit 1; }
  body="$(printf '{"ticket":"%s","session_jwk":%s,"sig":"%s","sig_at":%s}' "$t" "$jwk" "$sig" "$sig_at")"
  resp="$(mktemp "${TMPDIR:-/tmp}/tt-enroll-redeem.XXXXXX")" || exit 1
  if ! code="$(printf '%s' "$body" | curl --proto '=https' --tlsv1.2 -sS -o "$resp" -w '%{http_code}' \
      -H 'content-type: application/json' --data-binary @- "https://auth.${base}/__enroll/redeem")"; then
    code=000
  fi
  code="${code//[^0-9]/}"
  [ -n "$code" ] || code=000
  case "$code" in
    200)
      sid="$(tt_enroll_json_str "$resp" session_id)"
      h="$(tt_enroll_json_str "$resp" handle)"
      kind="$(tt_enroll_json_str "$resp" kind)"
      hint="$(tt_enroll_json_str "$resp" owner_hint)"
      exp="$(tt_enroll_json_num "$resp" expires_at)"
      rm -f "$resp"
      if ! tt_enroll_sid_ok "$sid" || ! tt_enroll_handle_ok "$h" || { [ "$kind" != first ] && [ "$kind" != replace ]; }; then
        echo "the setup service did not answer; re-run the same command" >&2
        exit 1
      fi
      case "$exp" in
        ''|*[!0-9]*) echo "the setup service did not answer; re-run the same command" >&2; exit 1 ;;
      esac
      [ "$exp" -gt "$(date +%s)" ] || { echo "the setup service did not answer; re-run the same command" >&2; exit 1; }
      if [ -n "$hint" ] && ! tt_enroll_email_ok "$hint"; then hint=""; fi
      if [ -L "$dir" ] || [ -L "$dir/session.json" ]; then
        echo "termtether: enroll session file is a symlink" >&2
        exit 1
      fi
      tt_enroll_write_session "$dir" "$sid" "$h" "$kind" "$hint" "$exp"
      export TT_ENROLL_MODE=session
      tt_enroll_fill "$dir/session.json"
      tt_enroll_log "enroll: redeemed install session"
      unset TT_ENROLL
      ;;
    404)
      rm -f "$resp"
      case "$dir" in
        "$HOME/.local/state/"*) rm -rf "$dir" ;;
      esac
      export TT_ENROLL_MODE=legacy
      tt_enroll_log "enroll: setup endpoint not on this relay; using login"
      unset TT_ENROLL
      ;;
    403)
      rm -f "$resp"
      tt_enroll_pointer "$base"
      exit 1
      ;;
    *)
      rm -f "$resp"
      echo "the setup service did not answer; re-run the same command" >&2
      exit 1
      ;;
  esac
}

_derive_floor() {
  local p cfg stored installed best="" v
  p="$(_product_from_base "$1")"
  cfg="${TT_CONFIG_DIR:-${HOME:-/nonexistent}/.config/$p}"
  stored="$(_flatjson_str "$cfg/release-floor.json" version)" || stored=""
  installed="$(_installed_version "$1")"
  # SAFETY: Only state the box owns sets the floor, and unreadable values are ignored, so a corrupted file cannot block every future update.
  for v in "$stored" "$installed"; do
    [ -n "$v" ] || continue
    _vkey "$v" >/dev/null 2>&1 || continue
    if [ -z "$best" ]; then best="$v"; continue; fi
    if _ver_gt "$v" "$best"; then best="$v"; fi
  done
  printf '%s' "$best"
}

_install_root() {
  printf '%s' "${TT_INSTALL_ROOT:-${HOME:-/nonexistent}/.local/share/$(_product_from_base "$1")}"
}

_installed_version() {
  local root
  root="$(_install_root "$1")"
  tt_ver_file "$root/connector/VERSION"
}

tt_update_mark() {  # <install root> <pending|done> <version>
  local f="$1/update-state"
  install -d "$1" || return 1
  printf '%s %s\n' "$2" "$3" > "$f.part" && mv -f "$f.part" "$f"
}

tt_update_finished() {
  tt_update_done_at "$(_install_root "$1")" "$2"
}

tt_update_done_at() {
  local root="$1" state="" bar
  [ "$(tt_ver_file "$root/connector/VERSION")" = "$2" ] || return 1
  if [ -e "$root/update-state" ] || [ -L "$root/update-state" ]; then
    state="$({ tr -d '\r' < "$root/update-state"; } 2>/dev/null | sed -n 1p)" || state=""
    [ "$state" = "done $2" ]
    return
  fi
  bar="$(tt_ver_file "$root/mobilebar/VERSION")"
  [ -n "$bar" ] && [ "$bar" = "$2" ]
}

tt_update_step() {
  [ -n "${TT_UPDATE_STOP_AT:-}" ] && [ "$1" = "$TT_UPDATE_STOP_AT" ] || return 0
  kill -9 "$$"
}

tt_ver_file() {
  { tr -d '[:space:]' < "$1"; } 2>/dev/null || :
}

tt_same_version_current() {
  if ! tt_update_finished "$1" "$2"; then
    echo "termtether: the last install of $2 on this box did not finish — installing it again from the verified bundle."
    return 4
  fi
  echo "termtether: already on $2 — nothing to update."; return 3
}

tt_same_version_next() {
  local base="$1" v="$2" have="" want="${TT_HANDLE:-}"
  if [ -n "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ]; then
    tt_same_version_current "$base" "$v"; return
  fi
  if ! have="$(tt_box_registration "$base")"; then
    if [ -n "$want" ]; then
      echo "termtether $v is already installed — continuing with enrollment for $want."
    else
      echo "termtether $v is already installed, but this box is not enrolled yet — continuing with setup."
    fi
    return 4
  fi
  if [ -z "$want" ] && [ -z "${TT_ENROLL_MODE:-}" ]; then
    tt_same_version_current "$base" "$v"; return
  fi
  tt_registered_say "$base" "$have" "${want:-$have}"
  return 3
}

tt_box_registration() {
  local relay
  [ -z "${TT_STALE_CRED:-}${TT_MOVE_FROM:-}" ] || return 1
  relay="$(tt_box_relay "$1")"
  grep -q '^TT_CONNECTOR_CRED=' "$relay" 2>/dev/null || return 1
  sed -n 's/^TT_HANDLE=//p' "$relay" 2>/dev/null | head -1
  return 0
}

tt_box_relay() {
  printf '%s/.config/%s/relay.env' "${HOME:-/nonexistent}" "$(_product_from_base "$1")"
}

tt_box_base_ok() {
  local want have
  want="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"; want="${want%.}"
  have="$(sed -n 's/^RELAY_BASE_DOMAIN=//p' "$(tt_box_relay "$1")" 2>/dev/null | head -1 | tr '[:upper:]' '[:lower:]')"; have="${have%.}"
  if [ -z "$have" ]; then [ "$want" = termtether.io ]; return; fi
  [ "$want" = "$have" ]
}

tt_box_call() {
  case $- in *x*) set +x; trap 'set -x; trap - RETURN' RETURN ;; esac
  local base="$1" out="$2" path="$3" handle="${4:-}" relay code
  case "$base" in ''|*[!A-Za-z0-9.-]*) printf '000'; return 0 ;; esac
  tt_box_base_ok "$base" || { printf '000'; return 0; }
  relay="$(tt_box_relay "$base")"
  code="$( {
      sed -n 's/^TT_CONNECTOR_CRED=\([A-Za-z0-9._~+\/=-]\{16,512\}\)$/header = "X-TT-Cred: \1"/p' "$relay" 2>/dev/null | head -1
      if [ -n "$handle" ]; then
        printf 'header = "content-type: application/json"\n'
        printf 'data = "{\\"handle\\":\\"%s\\"}"\n' "$handle"
      fi
    } | curl --proto '=https' --tlsv1.2 -sS --max-time 15 -o "$out" -w '%{http_code}' -K - "https://auth.$base$path" 2>/dev/null)" || :
  code="${code//[^0-9]/}"
  printf '%s' "${code:-000}"
}

tt_registration_live() {
  local base="$1" h="$2" out code
  TT_LIVE_WHY=""
  tt_enroll_handle_ok "$h" || { TT_LIVE_WHY="the handle in relay.env is not a handle"; return 2; }
  out="$(mktemp "${TMPDIR:-/tmp}/tt-authz.XXXXXX")" || { TT_LIVE_WHY="no temporary file"; return 2; }
  code="$(tt_box_call "$base" "$out" "/__authz?handle=$h")"
  case "$code" in
    200)
      if tr -d '[:space:]' < "$out" | grep -q '"superseded":true'; then rm -f "$out"; return 1; fi
      if tr -d '[:space:]' < "$out" | grep -q '"subs":'; then rm -f "$out"; return 0; fi
      rm -f "$out"; TT_LIVE_WHY="an answer it could not read"; return 2 ;;
    401|404) rm -f "$out"; return 1 ;;
    000) rm -f "$out"; TT_LIVE_WHY="no answer from auth.$base"; return 2 ;;
    *) rm -f "$out"; TT_LIVE_WHY="auth.$base answered HTTP $code"; return 2 ;;
  esac
}

tt_registered_say() {
  local base="$1" have="$2" want="$3"
  if [ -z "$want" ] || [ "$want" = "$have" ]; then
    echo "This box is already registered as ${have:-a handle}."
    [ -z "$have" ] || echo "  Open:  https://sh.$base/$have"
    return 0
  fi
  echo "This box is registered as ${have:-another handle}. This command is for $want, so nothing was changed."
  echo "  To move it to $want, run the setup command from the $want tile on your dashboard in a terminal, and answer y when it asks."
  return 0
}

tt_registered_gate() {
  local base="$1" have live=0 want
  unset TT_STALE_CRED TT_MOVE_FROM
  [ -n "${TT_HANDLE:-}${TT_ENROLL:-}" ] || return 0
  [ -z "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ] || return 0
  if [ -n "${TT_HANDLE:-}" ]; then
    want="$(printf '%s' "$TT_HANDLE" | tr '[:upper:]' '[:lower:]')"
    if ! tt_enroll_handle_ok "$want"; then
      echo "termtether: REFUSING this setup command: its TT_HANDLE is not a TermTether handle. Nothing was changed." >&2
      echo "  Copy the command again from your dashboard tile." >&2
      return 11
    fi
    TT_HANDLE="$want"; export TT_HANDLE
  fi
  have="$(tt_box_registration "$base")" || return 0
  have="$(printf '%s' "$have" | tr '[:upper:]' '[:lower:]')"
  if ! tt_box_base_ok "$base"; then
    echo "termtether: REFUSING this setup command: it names a different TermTether service (RELAY_BASE_DOMAIN) than the one this box is registered with. Nothing was sent or changed." >&2
    echo "  Copy the command again from your own dashboard tile." >&2
    return 11
  fi
  tt_registration_live "$base" "$have" || live=$?
  case "$live" in
    0) ;;
    1)
      echo "This box was registered as $have, but that registration is no longer active (revoked, or replaced by another box) — continuing with enrollment${TT_HANDLE:+ for $TT_HANDLE}."
      TT_STALE_CRED=1; export TT_STALE_CRED
      return 0 ;;
    *)
      echo "termtether: could not check whether this box's registration as $have is still active (${TT_LIVE_WHY:-unknown}). Nothing was changed." >&2
      echo "  Check this machine's network, then run the same command again; it was not used, so it still works for 60 minutes." >&2
      return 11 ;;
  esac
  want="${TT_HANDLE:-$have}"
  if [ "$want" = "$have" ]; then tt_registered_say "$base" "$have" "$want"; return 10; fi
  if [ -z "${TT_ENROLL:-}" ]; then tt_registered_say "$base" "$have" "$want"; return 10; fi
  echo "This box is registered as $have. This setup command is for $want: once the command is checked you will be asked whether to move the box. It stays registered as $have unless you answer y."
  TT_MOVE_FROM="$have"; export TT_MOVE_FROM
  return 0
}

verify_release_manifest() {
  local tmp="$1" tier="$2" doc="$1/source.manifest.json" sig="$1/source.manifest.json.sig"
  local refuse="termtether: REFUSING this agent bundle —"
  # SAFETY: Without a signed manifest a downgrade or another tier's build is indistinguishable from an upgrade, so a missing manifest refuses the install.
  if [ ! -s "$doc" ] || [ ! -s "$sig" ]; then
    if [ -n "${TT_ALLOW_UNSIGNED:-}" ]; then
      echo "==> note: no signed release manifest published — proceeding WITHOUT version/tier binding (TT_ALLOW_UNSIGNED set)" >&2; return 0
    fi
    echo "$refuse no signed release manifest (source.manifest.json[.sig]) is published on this channel." >&2
    echo "  Without it the bundle carries no version and no tier, so a downgrade or another tier's build is" >&2
    echo "  indistinguishable from an upgrade. Set TT_ALLOW_UNSIGNED=1 only for a dev/self-host build." >&2
    return 1
  fi
  printf '%s\n' "$SOURCE_SIGNING_PUB" > "$tmp/pub.pem"
  # SAFETY: The manifest is verified against the embedded release key before any field is read.
  openssl dgst -sha256 -verify "$tmp/pub.pem" -signature "$sig" "$doc" >/dev/null 2>&1 \
    || { echo "$refuse the release manifest's SIGNATURE DID NOT VERIFY against the pinned release key." >&2; return 1; }

  local mv mtier mpurpose msha got
  # SAFETY: The signed bytes are read by a reader that cannot disagree with the signer's JSON (_flatjson_str), so a nested or repeated key cannot make this check see a different tier or hash than JSON.parse would.
  if ! { mv="$(_flatjson_str "$doc" version)" && mtier="$(_flatjson_str "$doc" tier)" \
      && mpurpose="$(_flatjson_str "$doc" purpose)" && msha="$(_flatjson_str "$doc" sha256)"; }; then
    echo "$refuse the signed release manifest is not the flat JSON document the release pipeline writes (or lacks version, tier, purpose or sha256)." >&2
    return 1
  fi
  # SAFETY: purpose must be agent-release, so another document signed by the same key (a pin set) cannot be replayed as a release.
  [ "$mpurpose" = "agent-release" ] \
    || { echo "$refuse the signed document is a '$mpurpose', not an agent release." >&2; return 1; }
  # SAFETY: A bundle built for another tier is never installed, and nothing here overrides that.
  [ "$(printf '%s' "$mtier" | tr '[:upper:]' '[:lower:]')" = "$(printf '%s' "$tier" | tr '[:upper:]' '[:lower:]')" ] \
    || { echo "$refuse it is built for tier '$mtier' but this box is on '$tier'. A cross-tier bundle is never installed." >&2; return 1; }
  # SAFETY: The manifest commits to the tarball's hash; without this check a valid manifest could be paired with any tarball.
  got="$(openssl dgst -sha256 -r "$tmp/source.tgz" 2>/dev/null | cut -d' ' -f1)"
  case "$msha" in [0-9a-f][0-9a-f]*) ;; *) echo "$refuse the manifest commits to no usable bundle hash." >&2; return 1 ;; esac
  [ -n "$got" ] && [ "$got" = "$msha" ] \
    || { echo "$refuse source.tgz is NOT the bundle this manifest describes (got ${got:-?}, manifest $msha)." >&2; return 1; }
  local floor="${TT_MIN_VERSION:-}" derived=""
  # SAFETY: With no floor passed, one is derived from box-owned state, so a hand-typed update cannot be served an older validly signed release.
  if [ -z "$floor" ]; then floor="$(_derive_floor "$tier")"; [ -z "$floor" ] || derived=1; fi
  # SAFETY: The downgrade override clears only a derived floor; a floor the unattended updater passed is never overridable from the environment.
  if [ -n "$floor" ] && [ -n "$derived" ] && [ -n "${TT_ALLOW_DOWNGRADE:-}" ]; then
    echo "==> note: the derived update floor ($floor) is ignored — TT_ALLOW_DOWNGRADE is set. Signature, purpose, tier and payload hash are still enforced." >&2
    floor=""
  fi
  if [ -n "$floor" ]; then
    _ver_gt "$mv" "$floor"; local c=$?
    if [ "$c" != 0 ] && [ -n "$derived" ] && [ -n "$mv" ] && [ "$mv" = "$(_installed_version "$tier")" ]; then
      local next=0
      tt_same_version_next "$tier" "$mv" || next=$?
      return "$next"
    fi
    # SAFETY: Strictly newer only: an older validly signed release would re-open bugs that newer builds close.
    if [ "$c" != 0 ]; then
      echo "$refuse version $mv is not NEWER than the ${floor} this box has already accepted (a downgrade)." >&2
      [ -z "$derived" ] || echo "  That floor was derived from this box's own state (release-floor.json / connector/VERSION). To install an older build on purpose, re-run with TT_ALLOW_DOWNGRADE=1." >&2
      return 1
    fi
  fi
  echo "  release manifest verified — $mtier $mv, and source.tgz is the bundle it names."
  return 0
}

fetch_source() {
  local urlbase="$1" dest="$2" tmp; tmp="$(mktemp -d)"
  # SAFETY: HTTPS only, including after redirects, so the download cannot be downgraded to plaintext.
  curl --proto '=https' --tlsv1.2 -fsSL "$urlbase/source.tgz" -o "$tmp/source.tgz" || { echo "termtether: could not download source.tgz" >&2; rm -rf "$tmp"; exit 1; }
  local sig=""; curl --proto '=https' --tlsv1.2 -fsSL "$urlbase/source.tgz.sig" -o "$tmp/source.tgz.sig" 2>/dev/null && sig="$tmp/source.tgz.sig"
  # SAFETY: A missing signature or missing openssl refuses the install unless TT_ALLOW_UNSIGNED explicitly marks a dev or self-host build.
  if [ -n "$sig" ]; then
    if command -v openssl >/dev/null 2>&1; then
      printf '%s\n' "$SOURCE_SIGNING_PUB" > "$tmp/pub.pem"
      if openssl dgst -sha256 -verify "$tmp/pub.pem" -signature "$sig" "$tmp/source.tgz" >/dev/null 2>&1; then
        echo "  signature verified — this is the published termtether release."
      else
        # SAFETY: A tarball whose signature fails is never extracted.
        echo "termtether: SOURCE SIGNATURE VERIFICATION FAILED — refusing to install a possibly-tampered tarball." >&2
        rm -rf "$tmp"; exit 1
      fi
    elif [ -n "${TT_ALLOW_UNSIGNED:-}" ]; then
      echo "==> warning: openssl not found — skipping source.tgz signature check (TT_ALLOW_UNSIGNED set)" >&2
    else
      echo "termtether: openssl not found — cannot verify source.tgz. Install openssl, or set TT_ALLOW_UNSIGNED=1 for a dev/self-host build." >&2; rm -rf "$tmp"; exit 1
    fi
  elif [ -n "${TT_ALLOW_UNSIGNED:-}" ]; then
    echo "==> note: source.tgz is unsigned — proceeding WITHOUT verification (TT_ALLOW_UNSIGNED set)" >&2
  else
    echo "termtether: no source.tgz.sig published — refusing to install unverified source. Set TT_ALLOW_UNSIGNED=1 for a dev/self-host build." >&2; rm -rf "$tmp"; exit 1
  fi
  curl --proto '=https' --tlsv1.2 -fsSL "$urlbase/source.manifest.json" -o "$tmp/source.manifest.json" 2>/dev/null || :
  curl --proto '=https' --tlsv1.2 -fsSL "$urlbase/source.manifest.json.sig" -o "$tmp/source.manifest.json.sig" 2>/dev/null || :
  local vrc=0
  verify_release_manifest "$tmp" "$BASE" || vrc=$?
  if [ "$vrc" = 3 ]; then
    rm -rf "$tmp"
    if [ -n "${TT_UPDATE_RESULT_FILE:-}" ]; then printf 'current\n' > "$TT_UPDATE_RESULT_FILE" 2>/dev/null || :; fi
    exit 0
  fi
  if [ "$vrc" = 4 ]; then
    vrc=0
  fi
  [ "$vrc" = 0 ] || { rm -rf "$tmp"; exit 1; }
  install -d "$dest"
  if [ -e "$dest/.git" ]; then
    echo "==> $dest is a git checkout — extracting over it without replacing (git prunes its own tree)"
    tar xz -C "$dest" -f "$tmp/source.tgz" || { echo "termtether: source extract failed" >&2; rm -rf "$tmp"; exit 1; }
    rm -rf "$tmp"; return 0
  fi
  local stage; stage="$(mktemp -d "$dest.new.XXXXXX")" || { echo "termtether: could not create staging dir beside $dest" >&2; rm -rf "$tmp"; exit 1; }
  # SAFETY: Extracting into a sibling staging directory leaves the previous install intact if the extract fails or is interrupted.
  if ! tar xz -C "$stage" -f "$tmp/source.tgz"; then
    echo "termtether: source extract failed — $dest left unchanged" >&2; rm -rf "$tmp" "${stage:?}"; exit 1
  fi
  rm -rf "$tmp"
  swap_shipped_entries "$stage" "$dest"
}

tt_src_swap_step() {
  [ -n "${TT_SRC_SWAP_STOP_AFTER:-}" ] || return 0
  : "${TT_SRC_SWAP_STEPS:=0}"
  TT_SRC_SWAP_STEPS="$((TT_SRC_SWAP_STEPS + 1))"
  [ "$TT_SRC_SWAP_STEPS" = "${TT_SRC_SWAP_STOP_AFTER}" ] || return 0
  kill -9 "$$"
}

swap_shipped_entries() {
  local stage="$1" dest="$2" path="" entry="" hold=""
  if [ -n "${INSTALL_ROOT:-}" ] && [ "$dest" = "$INSTALL_ROOT/src" ]; then
    hold="$dest.held"
    if [ -L "$hold" ] || { [ -e "$hold" ] && [ ! -d "$hold" ]; }; then
      echo "termtether: refusing to keep the previous source at $hold" >&2
      return 1
    fi
    if [ -d "$hold" ]; then
      tt_src_restore "$dest" || return 1
    fi
    mkdir "$hold" || { echo "termtether: could not keep the previous source beside $dest" >&2; return 1; }
    : > "$hold/.prev.part"
    : > "$hold/.new.part"
    tt_src_swap_step
  fi
  swap_one() {   # <entry>: rename <stage>/<entry> over <dest>/<entry>
    if [ -e "$dest/$1" ]; then
      if [ -n "$hold" ]; then
        if [ -d "$dest/$1" ] || [ -d "$stage/$1" ]; then
          mv "$dest/$1" "$hold/$1"
        else
          ln "$dest/$1" "$hold/$1" || cp -a "$dest/$1" "$hold/$1"
        fi
        printf '%s\n' "$1" >> "$hold/.prev.part"
        tt_src_swap_step
      elif [ -d "$dest/$1" ] || [ -d "$stage/$1" ]; then
        mv "$dest/$1" "$stage/.old.$1"                       # rename away: same fs, no copy
      fi
    fi
    mv -f "$stage/$1" "$dest/$1"                             # rename in (atomic replace for a file)
    if [ -n "$hold" ]; then
      printf '%s\n' "$1" >> "$hold/.new.part"
      tt_src_swap_step
    fi
  }
  for path in "$stage"/*; do
    [ -e "$path" ] || continue
    entry="$(basename "$path")"
    case "$entry" in ''|.|..|install.sh|*[!A-Za-z0-9._-]*) continue ;; esac   # plain top-level names only
    swap_one "$entry"
  done
  [ -e "$stage/install.sh" ] && swap_one install.sh          # the verifier LAST, in one rename
  if [ -n "$hold" ]; then
    mv "$hold/.prev.part" "$hold/.prev"
    tt_src_swap_step
    mv "$hold/.new.part" "$hold/.new"
    tt_src_swap_step
    printf 'ok\n' > "$hold/.complete.part"
    mv "$hold/.complete.part" "$hold/.complete"              # complete last: the lists above are the snapshot
    tt_src_swap_step
  fi
  rm -rf "${stage:?}"                                        # entries not in this release go with the staging dir
}

tt_src_restore() {
  local dest="$1" hold="$1.held" base="" path=""
  [ -n "${1:-}" ] || return 0
  [ -d "$hold" ] && [ ! -L "$hold" ] || return 0
  _tt_src_put_back() {
    [ -e "$hold/$1" ] || [ -L "$hold/$1" ] || return 0
    if [ -e "$dest/$1" ] || [ -L "$dest/$1" ]; then mv "$dest/$1" "$hold/.drop.$1"; fi
    mv "$hold/$1" "$dest/$1"
  }
  if [ ! -f "$hold/.complete" ]; then
    for path in "$hold"/*; do
      [ -e "$path" ] || [ -L "$path" ] || continue
      base="$(basename "$path")"
      case "$base" in *[!A-Za-z0-9._-]*) continue ;; esac
      _tt_src_put_back "$base"
    done
    rm -rf "${hold:?}"
    return 0
  fi
  if [ -f "$hold/.prev" ] && grep -Fxq -- install.sh "$hold/.prev"; then _tt_src_put_back install.sh; fi
  if [ -f "$hold/.prev" ]; then
    while IFS= read -r base; do
      [ -n "$base" ] || continue
      [ "$base" = install.sh ] && continue
      case "$base" in *[!A-Za-z0-9._-]*) continue ;; esac
      _tt_src_put_back "$base"
    done < "$hold/.prev"
  fi
  if [ -f "$hold/.new" ]; then
    while IFS= read -r base; do
      [ -n "$base" ] || continue
      if [ -f "$hold/.prev" ] && grep -Fxq -- "$base" "$hold/.prev"; then continue; fi
      [ -e "$dest/$base" ] || [ -L "$dest/$base" ] || continue
      case "$base" in *[!A-Za-z0-9._-]*) continue ;; esac
      mv "$dest/$base" "$hold/.drop.$base"
    done < "$hold/.new"
  fi
  rm -rf "${hold:?}"
}

tt_src_hold_drop() {
  local hold="${1:-}.held"
  [ -n "${1:-}" ] && [ -d "$hold" ] && [ ! -L "$hold" ] || return 0
  rm -rf "${hold:?}"
}

tt_src_restore_on_fail() {
  local rc="${1:-0}" conn="" srcv="" hold=""
  [ "$rc" != 0 ] || return 0
  [ -n "${INSTALL_ROOT:-}" ] || return 0
  hold="$INSTALL_ROOT/src.held"
  [ -d "$hold" ] && [ ! -L "$hold" ] || return 0
  if [ -f "$hold/.complete" ]; then
    conn="$(tt_ver_file "$INSTALL_ROOT/connector/VERSION")"
    srcv="$(tt_ver_file "$INSTALL_ROOT/src/container/VERSION")"
    if [ -n "$conn" ] && [ "$conn" = "$srcv" ] && [ "$conn" != "${TT_PREV_CONN_VER:-}" ]; then
      tt_src_hold_drop "$INSTALL_ROOT/src" || true
      return 0
    fi
  fi
  tt_src_restore "$INSTALL_ROOT/src" || true
  return 0
}

tt_uninstall_wanted() {
  case "${TT_UNINSTALL:-}" in
    1|true|yes|TRUE|YES) return 0 ;;
    *) return 1 ;;
  esac
}
tt_uninstall_flag() {
  case "${1:-}" in
    1|true|yes|TRUE|YES) return 0 ;;
    *) return 1 ;;
  esac
}
tt_uninstall_product_ok() {
  case "$1" in
    ''|*[!a-z0-9-]*|-*|*-|*--*) return 1 ;;
  esac
  case "$1" in
    termtether|termtether-*) return 0 ;;
    *) return 1 ;;
  esac
}
tt_uninstall_term_unit() {
  if [ "$1" = termtether ]; then printf '%s\n' termtether-term.service
  else printf '%s\n' "$1-term.service"; fi
}
tt_uninstall_proxy_unit() {
  if [ "$1" = termtether ]; then printf '%s\n' termtether-mobilebar.service
  else printf '%s\n' "$1-mobilebar.service"; fi
}
tt_uninstall_say() { printf '%s\n' "$*"; }
tt_uninstall_bus() {
  local uid
  uid="$(id -u)"
  if [ -z "${XDG_RUNTIME_DIR:-}" ]; then
    export XDG_RUNTIME_DIR="/run/user/${uid}"
  fi
  if [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ]; then
    export DBUS_SESSION_BUS_ADDRESS="unix:path=${XDG_RUNTIME_DIR}/bus"
  fi
}
tt_uninstall_confirm() {
  local prod="$1" do_purge="$2" sib="$3" ans=""
  if tt_uninstall_flag "${TT_UNINSTALL_YES:-}"; then
    return 0
  fi
  if ! { exec 3<>/dev/tty; } 2>/dev/null; then
    printf 'termtether: refusing to remove ~/.config/%s with no terminal. Re-run with --yes or TT_UNINSTALL_YES=1.\n' "$prod" >&2
    return 1
  fi
  if [ ! -t 3 ]; then
    exec 3<&- || true
    printf 'termtether: refusing to remove ~/.config/%s with no terminal. Re-run with --yes or TT_UNINSTALL_YES=1.\n' "$prod" >&2
    return 1
  fi
  {
    printf 'termtether: this will remove %s:\n' "$prod"
    printf '  %s (enrollment and keys)\n' "$HOME/.config/$prod"
    printf '  %s\n' "$HOME/.local/share/$prod"
    printf '  %s\n' "$HOME/.local/bin/$prod"
    printf '  %s\n' "$HOME/.local/state/$prod"
    printf '  user units %s, %s, %s\n' "$(tt_uninstall_term_unit "$prod")" "$(tt_uninstall_proxy_unit "$prod")" "${prod}-box-mcp.service"
    if [ "$do_purge" = 1 ] && [ "$sib" = 0 ]; then
      printf '  shared helpers, the PATH line, and this product'\''s Claude hook\n'
    fi
    printf 'remove %s? [y/N] ' "$prod"
  } >&3
  IFS= read -r ans <&3 || ans=""
  exec 3<&- || true
  case "$ans" in
    y|Y|yes|YES) return 0 ;;
  esac
  printf 'termtether: left %s in place\n' "$prod" >&2
  return 1
}
tt_uninstall_sibling() {
  local d base
  for d in "$HOME/.local/share/termtether" "$HOME/.local/share"/termtether-*; do
    [ -d "$d" ] && [ ! -L "$d" ] || continue
    base="$(basename "$d")"
    [ "$base" = "$1" ] && continue
    tt_uninstall_product_ok "$base" || continue
    return 0
  done
  return 1
}
tt_uninstall_guard_home() {
  [ -n "${HOME:-}" ] || { printf 'termtether: HOME is not set\n' >&2; return 1; }
  case "$HOME" in
    /|.) printf 'termtether: refusing HOME=%s\n' "$HOME" >&2; return 1 ;;
  esac
  if [ -L "$HOME" ] || [ -L "$HOME/.local" ] || [ -L "$HOME/.config" ] || [ -L "$HOME/.local/share" ] || [ -L "$HOME/.local/state" ] || [ -L "$HOME/.local/bin" ] || [ -L "$HOME/.config/systemd" ] || [ -L "$HOME/.config/systemd/user" ]; then
    printf 'termtether: refusing to remove through a symlink under %s\n' "$HOME" >&2
    return 1
  fi
}
tt_uninstall_rm_tree() {
  local p="$1" prod="$2"
  case "$p" in
    "$HOME/.local/share/$prod"|"$HOME/.config/$prod"|"$HOME/.local/state/$prod") ;;
    *) printf 'termtether: refusing an unexpected path\n' >&2; return 1 ;;
  esac
  if [ -L "$p" ]; then
    printf 'termtether: refusing to remove a symlink (%s)\n' "$p" >&2
    return 1
  fi
  [ -d "$p" ] || return 0
  rm -rf -- "$p"
}
tt_uninstall_rm_file() {
  local p="$1"
  [ -e "$p" ] || [ -L "$p" ] || return 0
  if [ -d "$p" ] && [ ! -L "$p" ]; then
    printf 'termtether: not removing a directory at %s\n' "$p" >&2
    return 1
  fi
  rm -f -- "$p"
}
tt_uninstall_no_systemd() {
  local run="${TT_SYSTEMD_RUN:-/run/systemd/system}" sc="${TT_SYSTEMCTL:-systemctl}" st=""
  [ -d "$run" ] && return 1
  if command -v "$sc" >/dev/null 2>&1; then
    st="$("$sc" --user is-system-running 2>/dev/null || true)"
  fi
  case "$st" in
    ''|offline) return 0 ;;
  esac
  return 1
}
tt_uninstall_units() {
  local prod="$1" sc="${TT_SYSTEMCTL:-systemctl}" unit dir state extra nosd=0
  dir="$HOME/.config/systemd/user"
  tt_uninstall_bus
  if tt_uninstall_no_systemd; then
    nosd=1
    tt_uninstall_say "systemd is not running here, so no unit can be running. Removing the unit files without systemctl."
  fi
  for unit in "$(tt_uninstall_term_unit "$prod")" "$(tt_uninstall_proxy_unit "$prod")" "${prod}-box-mcp.service"; do
    if [ "$nosd" = 1 ]; then
      :
    elif command -v "$sc" >/dev/null 2>&1; then
      "$sc" --user disable --now "$unit" >/dev/null 2>&1 || true
      state="$("$sc" --user is-active "$unit" 2>/dev/null || true)"
      case "$state" in
        inactive|failed|unknown|not-found) ;;
        *)
          extra=""
          if [ -n "$state" ]; then extra=" (it is ${state})"; fi
          printf 'termtether: could not stop %s%s. Left %s in place. Stop it with: XDG_RUNTIME_DIR=%s DBUS_SESSION_BUS_ADDRESS=%s %s --user disable --now %s\n' \
            "$unit" "$extra" "$dir/$unit" "$XDG_RUNTIME_DIR" "$DBUS_SESSION_BUS_ADDRESS" systemctl "$unit" >&2
          return 1
          ;;
      esac
    elif [ -e "$dir/$unit" ] || [ -L "$dir/$unit" ]; then
      printf 'termtether: could not stop %s (%s is not available). Left %s in place.\n' "$unit" "$sc" "$dir/$unit" >&2
      return 1
    fi
    tt_uninstall_rm_file "$dir/$unit" || return 1
    tt_uninstall_rm_file "$dir/$unit.tcp-disabled" || return 1
  done
  if [ "$nosd" = 0 ] && command -v "$sc" >/dev/null 2>&1; then
    "$sc" --user daemon-reload >/dev/null 2>&1 || true
  fi
}
tt_uninstall_strip_rc() {
  local f tmp
  for f in "$HOME/.bashrc" "$HOME/.zshrc" "$HOME/.profile"; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    tmp="$(mktemp "${TMPDIR:-/tmp}/tt-unrc.XXXXXX")" || return 1
    awk '
      prev && $0 == "export PATH=\"$HOME/.local/bin:$PATH\"" { prev = 0; next }
      prev { print mark }
      $0 == mark { prev = 1; next }
      { prev = 0; print }
      END { if (prev) print mark }
    ' mark='# termtether: put the CLI on PATH' "$f" > "$tmp" && mv "$tmp" "$f"
    tmp="$(mktemp "${TMPDIR:-/tmp}/tt-unrc.XXXXXX")" || return 1
    awk '
      prev && $0 == line { prev = 0; next }
      prev { print mark }
      $0 == mark { prev = 1; next }
      { prev = 0; print }
      END { if (prev) print mark }
    ' mark='# termtether: last exit status for the Workspaces tree' \
      line='[ -r "$HOME/.local/bin/termtether-shell-hook" ] && . "$HOME/.local/bin/termtether-shell-hook"' "$f" > "$tmp" && mv "$tmp" "$f"
  done
  rm -f -- "${XDG_STATE_HOME:-$HOME/.local/state}/termtether/shell-hook-rc"
}
tt_uninstall_unhook() {
  local settings="$HOME/.claude/settings.json" nodebin hook end_new end_old
  [ -f "$settings" ] && [ ! -L "$settings" ] || return 0
  nodebin="${TT_NODE:-}"
  [ -n "$nodebin" ] || nodebin="$(command -v node 2>/dev/null || true)"
  hook="$HOME/.claude/hooks/claude-tmux-title.sh"
  end_new='[ -n "${TMUX:-}" ] && [ -n "${TMUX_PANE:-}" ] && tmux set-option -p -u -t "$TMUX_PANE" @tt_agent >/dev/null 2>&1 || true'
  end_old='tmux set-option -p -u @tt_agent >/dev/null 2>&1 || true'
  if [ -z "$nodebin" ]; then
    tt_uninstall_say "could not edit $settings (node is not installed). Remove the claude-tmux-title.sh SessionStart hook by hand."
    return 0
  fi
  TT_UNHOOK_FILE="$settings" TT_UNHOOK_CMD="$hook" TT_UNHOOK_END="$end_new" TT_UNHOOK_OLD="$end_old" "$nodebin" <<'JS'
const fs = require('fs');
const p = process.env.TT_UNHOOK_FILE;
const hook = process.env.TT_UNHOOK_CMD;
const ends = new Set([process.env.TT_UNHOOK_END, process.env.TT_UNHOOK_OLD]);
let j;
try { j = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { process.exit(0); }
const hooks = j.hooks && typeof j.hooks === 'object' ? j.hooks : {};
function drop(list, pred) {
  if (!Array.isArray(list)) return list;
  return list.filter((entry) => {
    const cmds = ((entry && entry.hooks) || []).map((h) => h && h.command);
    return !cmds.some(pred);
  });
}
const before = JSON.stringify(j);
if (hooks.SessionStart) hooks.SessionStart = drop(hooks.SessionStart, (c) => c === hook);
if (hooks.SessionEnd) hooks.SessionEnd = drop(hooks.SessionEnd, (c) => ends.has(c));
j.hooks = hooks;
if (JSON.stringify(j) === before) process.exit(0);
fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n');
JS
}
tt_uninstall_helpers() {
  local f
  if [ -L "$HOME/.local/bin" ] || [ -L "$HOME/.tmux" ] || [ -L "$HOME/.claude" ] || [ -L "$HOME/.claude/hooks" ]; then
    printf 'termtether: refusing to remove helpers through a symlink\n' >&2
    return 1
  fi
  for f in \
    "$HOME/.local/bin/termtether-attach" \
    "$HOME/.local/bin/termtether-title-watch" \
    "$HOME/.local/bin/termtether-shell-hook" \
    "$HOME/.tmux/termtether-resurrect-save.sh" \
    "$HOME/.tmux/termtether-resurrect-restore.sh" \
    "$HOME/.claude/hooks/claude-tmux-title.sh"
  do
    if [ "${TT_UNINSTALL_HOOK_KEPT:-}" = 1 ] && [ "$f" = "$HOME/.claude/hooks/claude-tmux-title.sh" ]; then
      continue
    fi
    tt_uninstall_rm_file "$f" || return 1
  done
  f="$HOME/.config/systemd/user/tmux.service.d"
  if [ ! -L "$f" ] && [ -f "$f/10-termtether-boot.conf" ] && [ ! -L "$f/10-termtether-boot.conf" ] \
    && case "$(head -n 1 "$f/10-termtether-boot.conf")" in
      '# termtether: name the session the boot unit makes (managed)' \
      | '# termtether: close the extra session the boot unit makes (managed)') true ;;
      *) false ;;
    esac; then
    tt_uninstall_rm_file "$f/10-termtether-boot.conf" || return 1
    rmdir "$f" 2>/dev/null || true
  fi
}
tt_uninstall_durable() {
  case "$1" in
    installed|merged|wrote|upgraded|linked|cloned|applied) return 0 ;;
  esac
  return 1
}
tt_uninstall_shared_key() {
  case "$1" in
    cli-claude|cli-codex) return 0 ;;
  esac
  return 1
}
tt_uninstall_ask() {
  local ans=""
  if ! { exec 3<>/dev/tty; } 2>/dev/null; then
    return 2
  fi
  if [ ! -t 3 ]; then
    exec 3<&- || true
    return 2
  fi
  printf '%s' "$1" >&3
  IFS= read -r ans <&3 || ans=""
  exec 3<&- || true
  case "$ans" in
    y|Y|yes|YES) return 0 ;;
  esac
  return 1
}
tt_uninstall_have_tty() {
  if ! { exec 3<>/dev/tty; } 2>/dev/null; then
    return 1
  fi
  if [ ! -t 3 ]; then
    exec 3<&- || true
    return 1
  fi
  exec 3<&- || true
  return 0
}
tt_uninstall_ledger_doomed() {
  [ "$3" = 1 ] || return 1
  case "$1" in
    "$HOME/.config/$2/outside-changes.tsv") return 0 ;;
  esac
  return 1
}
tt_uninstall_ledger_print() {
  printf 'termtether: outside-changes ledger:\n%s\n' "$1"
}
tt_uninstall_ledger_preserve() {
  local prod="$1" body="$2" dest dir tmp prior line
  dest="$HOME/.local/state/${prod}-outside-changes.kept.tsv"
  case "$dest" in
    "$HOME/.config/$prod"/*|"$HOME/.local/share/$prod"/*|"$HOME/.local/state/$prod"/*) 
      printf 'termtether: refusing to keep the ledger under a directory this uninstall removes\n' >&2
      tt_uninstall_ledger_print "$body"
      return 0
      ;;
  esac
  if [ -L "$dest" ] || [ -L "$HOME/.local" ] || [ -L "$HOME/.local/state" ]; then
    printf 'termtether: refusing to write the kept ledger through a symlink (%s)\n' "$dest" >&2
    tt_uninstall_ledger_print "$body"
    return 0
  fi
  if [ -e "$dest" ] && { [ ! -f "$dest" ] || [ ! -r "$dest" ]; }; then
    printf 'termtether: cannot add to %s (not a readable file). Not overwriting it.\n' "$dest" >&2
    tt_uninstall_ledger_print "$body"
    return 0
  fi
  if [ -f "$dest" ]; then
    prior="$(cat -- "$dest" 2>/dev/null || true)"
    if [ -n "$prior" ]; then
      while IFS= read -r line || [ -n "$line" ]; do
        [ -n "$line" ] || continue
        case $'\n'"$prior"$'\n' in
          *$'\n'"$line"$'\n'*) ;;
          *) prior="${prior}"$'\n'"$line" ;;
        esac
      done <<< "$body"
      body="$prior"
    fi
  fi
  dir="$HOME/.local/state"
  mkdir -p -- "$dir" || { tt_uninstall_ledger_print "$body"; return 0; }
  tmp="$(mktemp "$dir/tt-unled.XXXXXX")" || { tt_uninstall_ledger_print "$body"; return 0; }
  printf '%s\n' "$body" > "$tmp" || { rm -f -- "$tmp"; tt_uninstall_ledger_print "$body"; return 0; }
  mv -f -- "$tmp" "$dest" || { rm -f -- "$tmp"; tt_uninstall_ledger_print "$body"; return 0; }
  chmod 600 -- "$dest" 2>/dev/null || true
  tt_uninstall_say "kept the outside-changes ledger at $dest"
}
tt_uninstall_ledger_rewrite() {
  local file="$1" body="$2" tmp dir
  if [ -z "$body" ]; then
    tt_uninstall_rm_file "$file" || return 1
    return 0
  fi
  if [ -L "$file" ]; then
    printf 'termtether: refusing to rewrite a symlink ledger (%s)\n' "$file" >&2
    tt_uninstall_ledger_print "$body"
    return 0
  fi
  dir="$(dirname -- "$file")"
  tmp="$(mktemp "$dir/tt-unled.XXXXXX")" || { tt_uninstall_ledger_print "$body"; return 0; }
  printf '%s\n' "$body" > "$tmp" || { rm -f -- "$tmp"; tt_uninstall_ledger_print "$body"; return 0; }
  mv -f -- "$tmp" "$file" || { rm -f -- "$tmp"; tt_uninstall_ledger_print "$body"; return 0; }
  chmod 600 -- "$file" 2>/dev/null || true
  tt_uninstall_say "kept the outside-changes ledger at $file"
}
tt_uninstall_undo_npm() {
  local pkg="$1" npm
  case "$pkg" in
    @anthropic-ai/claude-code|@openai/codex) ;;
    *) return 1 ;;
  esac
  if [ -L "$HOME/.local" ] || [ -L "$HOME/.local/bin" ]; then
    printf 'termtether: refusing to uninstall %s through a symlink\n' "$pkg" >&2
    return 1
  fi
  npm="${TT_NPM:-npm}"
  command -v "$npm" >/dev/null 2>&1 || {
    printf 'termtether: %s is not available. Left %s installed.\n' "$npm" "$pkg" >&2
    return 1
  }
  "$npm" uninstall -g --prefix "$HOME/.local" "$pkg"
}
tt_uninstall_undo_hook() {
  local hook="$HOME/.claude/hooks/claude-tmux-title.sh" nodebin
  case "$hook" in
    "$HOME/.claude/hooks/claude-tmux-title.sh") ;;
    *) return 1 ;;
  esac
  if [ -L "$HOME/.claude" ] || [ -L "$HOME/.claude/hooks" ] || [ -L "$hook" ]; then
    printf 'termtether: refusing to undo the Claude hook through a symlink\n' >&2
    return 1
  fi
  if [ -L "$HOME/.claude/settings.json" ]; then
    printf 'termtether: refusing to edit a symlink (%s)\n' "$HOME/.claude/settings.json" >&2
    return 1
  fi
  if [ -f "$HOME/.claude/settings.json" ]; then
    nodebin="${TT_NODE:-}"
    [ -n "$nodebin" ] || nodebin="$(command -v node 2>/dev/null || true)"
    if [ -z "$nodebin" ]; then
      printf 'termtether: node is not installed. Left the Claude hook in %s.\n' "$HOME/.claude/settings.json" >&2
      return 1
    fi
  fi
  tt_uninstall_unhook || return 1
  tt_uninstall_rm_file "$hook"
}
tt_uninstall_sha256() {
  local f="$1" line
  [ -n "$f" ] && [ -f "$f" ] && [ ! -L "$f" ] || return 1
  if command -v sha256sum >/dev/null 2>&1; then
    line="$(sha256sum -- "$f" 2>/dev/null || true)"
  elif command -v shasum >/dev/null 2>&1; then
    line="$(shasum -a 256 -- "$f" 2>/dev/null || true)"
  else
    return 1
  fi
  line="${line%% *}"
  case "$line" in
    *[!0-9a-f]*) return 1 ;;
  esac
  [ "${#line}" -eq 64 ] || return 1
  printf '%s' "$line"
}
tt_uninstall_recorded_sha() {
  local undo="$1" hex
  case "$undo" in
    sha256:*) ;;
    *) return 1 ;;
  esac
  hex="${undo#sha256:}"
  case "$hex" in
    *[!0-9a-f]*) return 1 ;;
  esac
  [ "${#hex}" -eq 64 ] || return 1
  printf '%s' "$hex"
}
tt_uninstall_tmux_matches() {
  local f="$1" undo="$2" want got
  if [ -L "$f" ]; then
    printf 'termtether: refusing to change a symlink (%s)\n' "$f" >&2
    return 1
  fi
  if [ -d "$f" ]; then
    printf 'termtether: not changing a directory at %s\n' "$f" >&2
    return 1
  fi
  if [ ! -e "$f" ]; then
    return 0
  fi
  want="$(tt_uninstall_recorded_sha "$undo" || true)"
  if [ -z "$want" ]; then
    tt_uninstall_say "left $f in place. The ledger has no recorded sha256, so it was not changed."
    return 2
  fi
  got="$(tt_uninstall_sha256 "$f" || true)"
  if [ -z "$got" ]; then
    tt_uninstall_say "left $f in place. It could not be hashed, so it was not changed."
    return 2
  fi
  if [ "$got" != "$want" ]; then
    tt_uninstall_say "left $f in place. It changed since install (recorded sha256 $want, now $got)."
    return 2
  fi
  return 0
}
tt_uninstall_undo_tmux_delete() {
  local f="$HOME/.tmux.conf" rc=0
  case "$f" in
    "$HOME/.tmux.conf") ;;
    *) return 1 ;;
  esac
  if tt_uninstall_tmux_matches "$f" "$1"; then
    rc=0
  else
    rc=$?
  fi
  [ "$rc" -eq 0 ] || return "$rc"
  tt_uninstall_rm_file "$f"
}
tt_uninstall_undo_tmux_restore() {
  local pre="$HOME/.tmux.conf.pre-termtether" dest="$HOME/.tmux.conf" rc=0
  if tt_uninstall_tmux_matches "$dest" "$1"; then
    rc=0
  else
    rc=$?
  fi
  [ "$rc" -eq 0 ] || return "$rc"
  if [ ! -e "$dest" ]; then
    if [ ! -f "$pre" ] || [ -L "$pre" ]; then
      printf 'termtether: %s is not a regular file, so ~/.tmux.conf was not restored\n' "$pre" >&2
      return 1
    fi
    cp -p -- "$pre" "$dest"
    return 0
  fi
  if [ ! -f "$pre" ] || [ -L "$pre" ]; then
    printf 'termtether: %s is not a regular file, so ~/.tmux.conf was not restored\n' "$pre" >&2
    return 1
  fi
  cp -p -- "$pre" "$dest"
}
TT_TMUX_SOURCE_LINE='source-file -q ~/.tmux/termtether.conf  # termtether: its settings and session persistence, after yours (yours win); delete this line to opt out'
tt_uninstall_tmux_drop_lines() {
  local l first=1
  while IFS= read -r l; do
    [ "$l" = "$TT_TMUX_SOURCE_LINE" ] && continue
    if [ "$first" = 1 ]; then printf '%s' "$l"; first=0; else printf '\n%s' "$l"; fi
  done < "$1"
  [ "$l" = "$TT_TMUX_SOURCE_LINE" ] && return 0
  if [ "$first" = 1 ]; then printf '%s' "$l"; else printf '\n%s' "$l"; fi
}
tt_uninstall_file_mode() {
  stat -c %a -- "$1" 2>/dev/null || stat -f %Lp -- "$1" 2>/dev/null
}
tt_uninstall_undo_tmux_unlink() {
  local f="$HOME/.tmux.conf" tmp mode
  if [ -L "$f" ] || [ -d "$f" ]; then
    printf 'termtether: not changing %s (not a regular file)\n' "$f" >&2
    return 1
  fi
  [ -f "$f" ] || return 0
  grep -qxF -e "$TT_TMUX_SOURCE_LINE" -- "$f" || return 0
  tmp="$(mktemp "$f.tt-XXXXXX")" || return 1
  if ! tt_uninstall_tmux_drop_lines "$f" > "$tmp"; then rm -f -- "$tmp"; return 1; fi
  mode="$(tt_uninstall_file_mode "$f" || true)"
  case "$mode" in
    [0-7][0-7][0-7]|[0-7][0-7][0-7][0-7]) chmod "$mode" "$tmp" ;;
    *) chmod 644 "$tmp" ;;
  esac
  mv -f -- "$tmp" "$f"
}
tt_uninstall_tmux_shared() {
  local f
  if [ -f "$HOME/.tmux.conf" ] && grep -q '^[[:space:]]*source-file.*\.tmux/termtether\.conf' "$HOME/.tmux.conf"; then
    return 0
  fi
  for f in "$HOME/.tmux/termtether.conf" "$HOME/.tmux/termtether.linked" "$HOME/.tmux/termtether.override"; do
    [ -f "$f" ] && [ ! -L "$f" ] && rm -f -- "$f"
  done
  return 0
}
tt_uninstall_tmux_rerender() {
  local prod="$1" d base f node platform=linux
  [ -f "$HOME/.tmux/termtether.conf" ] && [ ! -L "$HOME/.tmux/termtether.conf" ] || return 0
  node="${TT_NODE:-}"
  [ -n "$node" ] || node="$(command -v node 2>/dev/null)" || return 0
  [ "${TT_UNINSTALL_UNAME:-$(uname -s 2>/dev/null)}" = Darwin ] && platform=darwin
  for d in "$HOME/.local/share/termtether" "$HOME/.local/share"/termtether-*; do
    [ -d "$d" ] && [ ! -L "$d" ] || continue
    base="$(basename "$d")"
    [ "$base" = "$prod" ] && continue
    tt_uninstall_product_ok "$base" || continue
    f="$d/mobilebar/tmux-shared-conf.mjs"
    if [ ! -f "$f" ] || ! grep -q 'refresh-own' "$f"; then continue; fi
    "$node" "$f" refresh-own "$platform" "$HOME" >/dev/null 2>&1 || true
    return 0
  done
  return 0
}
tt_uninstall_undo_plugin() {
  local name="$1" undo="$2" origin commit got_origin got_commit target base git
  case "$name" in
    tmux-resurrect|tmux-continuum) ;;
    *) return 1 ;;
  esac
  origin="https://github.com/tmux-plugins/$name"
  case "$undo" in
    "origin=${origin} commit="*) ;;
    *)
      tt_uninstall_say "left ~/.tmux/plugins/$name in place. The ledger does not record its origin and commit."
      return 2
      ;;
  esac
  commit="${undo#"origin=${origin} commit="}"
  case "$commit" in
    *[!0-9a-f]*|'') 
      tt_uninstall_say "left ~/.tmux/plugins/$name in place. The recorded commit is not a sha."
      return 2
      ;;
  esac
  [ "${#commit}" -eq 40 ] || {
    tt_uninstall_say "left ~/.tmux/plugins/$name in place. The recorded commit is not a sha."
    return 2
  }
  base="$HOME/.tmux/plugins"
  target="$base/$name"
  case "$target" in
    "$HOME/.tmux/plugins/tmux-resurrect"|"$HOME/.tmux/plugins/tmux-continuum") ;;
    *) return 1 ;;
  esac
  if [ -L "$HOME/.tmux" ] || [ -L "$base" ] || [ -L "$target" ] || [ -L "$target/.git" ]; then
    printf 'termtether: refusing to remove a symlink (%s)\n' "$target" >&2
    return 1
  fi
  if [ ! -d "$target" ]; then
    return 0
  fi
  if [ ! -d "$target/.git" ]; then
    tt_uninstall_say "left $target in place. It is not the checkout TermTether recorded."
    return 2
  fi
  git="${TT_GIT:-git}"
  if ! command -v "$git" >/dev/null 2>&1; then
    tt_uninstall_say "left $target in place. git is not available, so its origin and commit were not checked."
    return 2
  fi
  got_origin="$("$git" -C "$target" remote get-url origin 2>/dev/null || true)"
  got_commit="$("$git" -C "$target" rev-parse HEAD 2>/dev/null || true)"
  if [ "$got_origin" != "$origin" ] || [ "$got_commit" != "$commit" ]; then
    tt_uninstall_say "left $target in place. Its origin or commit does not match the ledger (origin ${got_origin:-none}, commit ${got_commit:-none})."
    return 2
  fi
  rm -rf -- "$target"
}
tt_uninstall_undo_pmset() {
  local os sudo_bin pm
  os="${TT_UNINSTALL_UNAME:-}"
  [ -n "$os" ] || os="$(uname -s)"
  if [ "$os" != Darwin ]; then
    printf 'termtether: not running pmset on %s. Undo by hand: sudo pmset -a sleep 1 disksleep 10\n' "$os" >&2
    return 1
  fi
  sudo_bin="${TT_SUDO:-sudo}"
  pm="${TT_PMSET:-pmset}"
  "$sudo_bin" "$pm" -a sleep 1 disksleep 10
}
tt_uninstall_undo_row() {
  case "$1:$2" in
    cli-claude:installed) tt_uninstall_undo_npm @anthropic-ai/claude-code ;;
    cli-codex:installed) tt_uninstall_undo_npm @openai/codex ;;
    claude-hook:merged) tt_uninstall_undo_hook ;;
    tmux-conf:wrote) tt_uninstall_undo_tmux_delete "$3" && tt_uninstall_tmux_shared ;;
    tmux-conf:upgraded) tt_uninstall_undo_tmux_restore "$3" && tt_uninstall_tmux_shared ;;
    tmux-conf:linked) tt_uninstall_undo_tmux_unlink && tt_uninstall_tmux_shared ;;
    tmux-plugin:tmux-resurrect:cloned) tt_uninstall_undo_plugin tmux-resurrect "$3" ;;
    tmux-plugin:tmux-continuum:cloned) tt_uninstall_undo_plugin tmux-continuum "$3" ;;
    tmux-plugins:cloned)
      tt_uninstall_say "left both tmux plugins in place. The ledger does not record each clone's origin and commit."
      return 2
      ;;
    pmset:applied) tt_uninstall_undo_pmset ;;
    *)
      printf 'termtether: not running an unrecognized outside change (%s %s).\n  %s\n' "$1" "$2" "$3" >&2
      return 1
      ;;
  esac
}
tt_uninstall_ledger_keep_hook() {
  if [ "$1" = claude-hook ]; then
    TT_UNINSTALL_HOOK_KEPT=1
  fi
}
tt_uninstall_one_ledger() {
  local file="$1" prod="$2" drop="$3" sibling="$4"
  local line key state undo rest remain="" keep_any=0 doomed=0 yes=0 undo_outside=0 have_tty=0 ask_rc=0
  local durable_seen=0 shared
  if [ -L "$file" ] || [ ! -f "$file" ]; then
    printf 'termtether: refusing to read a symlink ledger (%s)\n' "$file" >&2
    return 0
  fi
  if tt_uninstall_ledger_doomed "$file" "$prod" "$drop"; then doomed=1; fi
  if [ ! -r "$file" ]; then
    if [ "$doomed" = 1 ]; then
      printf 'termtether: cannot read %s. Left this product in place. Fix its permissions and run uninstall again.\n' "$file" >&2
      return 1
    fi
    tt_uninstall_say "could not read $file. Left it and the changes it lists in place."
    return 0
  fi
  if [ "$sibling" = 1 ]; then
    tt_uninstall_say "left outside changes in $file: another TermTether product is still installed"
    if [ "$doomed" = 1 ]; then
      remain="$(cat -- "$file" 2>/dev/null || true)"
      tt_uninstall_ledger_preserve "$prod" "$remain"
    fi
    return 0
  fi
  tt_uninstall_flag "${TT_UNINSTALL_YES:-}" && yes=1
  tt_uninstall_flag "${TT_UNINSTALL_UNDO_OUTSIDE:-}" && undo_outside=1
  if [ "$yes" = 0 ] && tt_uninstall_have_tty; then have_tty=1; fi
  if [ "$yes" = 0 ] && [ "$have_tty" = 0 ]; then
    tt_uninstall_say "left outside changes in $file (no terminal). Re-run with a terminal, or pass --yes. Shared CLIs also need --undo-outside."
    return 0
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    [ -n "$line" ] || continue
    case "$line" in
      *"	"*) ;;
      *)
        if [ -n "$remain" ]; then remain="${remain}"$'\n'"$line"; else remain="$line"; fi
        continue
        ;;
    esac
    case $'\n'"${TT_UNINSTALL_SEEN:-}"$'\n' in
      *$'\n'"$line"$'\n'*) continue ;;
    esac
    TT_UNINSTALL_SEEN="${TT_UNINSTALL_SEEN:-}"$'\n'"$line"
    key="${line%%$'\t'*}"
    rest="${line#*$'\t'}"
    state="${rest%%$'\t'*}"
    undo="${rest#*$'\t'}"
    if ! tt_uninstall_durable "$state"; then
      if [ -n "$remain" ]; then remain="${remain}"$'\n'"$line"; else remain="$line"; fi
      continue
    fi
    if [ "$durable_seen" = 0 ]; then
      tt_uninstall_say "Changes outside TermTether's own directories, from $file:"
      durable_seen=1
    fi
    shared=0
    tt_uninstall_shared_key "$key" && shared=1
    if [ "$shared" = 1 ] && [ "$undo_outside" = 0 ]; then
      tt_uninstall_say "left $key ($state) in place. It is a shared tool. Pass --undo-outside to remove it."
      tt_uninstall_say "  $undo"
      if [ -n "$remain" ]; then remain="${remain}"$'\n'"$line"; else remain="$line"; fi
      keep_any=1
      tt_uninstall_ledger_keep_hook "$key"
      continue
    fi
    if [ "$yes" = 0 ]; then
      if tt_uninstall_ask "termtether: $key ($state) is outside this install.
  $undo
undo this? [y/N] "; then
        ask_rc=0
      else
        ask_rc=$?
      fi
      if [ "$ask_rc" -ne 0 ]; then
        if [ "$ask_rc" -eq 2 ]; then
          tt_uninstall_say "left $key ($state) in place (no terminal)."
        else
          tt_uninstall_say "left $key ($state) in place."
        fi
        tt_uninstall_say "  $undo"
        if [ -n "$remain" ]; then remain="${remain}"$'\n'"$line"; else remain="$line"; fi
        keep_any=1
        tt_uninstall_ledger_keep_hook "$key"
        continue
      fi
    fi
    if tt_uninstall_undo_row "$key" "$state" "$undo"; then
      ask_rc=0
    else
      ask_rc=$?
    fi
    if [ "$ask_rc" -eq 0 ]; then
      tt_uninstall_say "undid $key ($state)"
      if [ "$key" = pmset ]; then TT_UNINSTALL_PMSET_NOTE=restored; fi
    elif [ "$ask_rc" -eq 2 ]; then
      if [ -n "$remain" ]; then remain="${remain}"$'\n'"$line"; else remain="$line"; fi
      keep_any=1
      tt_uninstall_ledger_keep_hook "$key"
    else
      tt_uninstall_say "could not undo $key ($state). Left that row in the ledger."
      tt_uninstall_say "  $undo"
      if [ -n "$remain" ]; then remain="${remain}"$'\n'"$line"; else remain="$line"; fi
      keep_any=1
      TT_UNINSTALL_OUTSIDE_FAIL=1
      tt_uninstall_ledger_keep_hook "$key"
      if [ "$key" = pmset ]; then TT_UNINSTALL_PMSET_NOTE=kept; fi
    fi
  done < "$file"
  if [ "$keep_any" = 1 ] && [ "$doomed" = 1 ]; then
    tt_uninstall_ledger_preserve "$prod" "$remain"
  elif [ "$keep_any" = 1 ] || [ "$doomed" = 0 ]; then
    tt_uninstall_ledger_rewrite "$file" "$remain" || return 1
  else
    tt_uninstall_rm_file "$file" || return 1
  fi
}
tt_uninstall_outside() {
  local prod="$1" drop="$2" sibling="$3" p shared kept seen=""
  TT_UNINSTALL_OUTSIDE_FAIL=
  TT_UNINSTALL_HOOK_KEPT=
  TT_UNINSTALL_PMSET_NOTE=
  TT_UNINSTALL_SEEN=
  p="$HOME/.config/$prod/outside-changes.tsv"
  shared="$HOME/.config/termtether/outside-changes.tsv"
  kept="$HOME/.local/state/${prod}-outside-changes.kept.tsv"
  if [ -L "$kept" ]; then
    printf 'termtether: refusing to read a symlink ledger (%s)\n' "$kept" >&2
  elif [ -f "$kept" ]; then
    tt_uninstall_one_ledger "$kept" "$prod" "$drop" "$sibling" || return 1
  fi
  if [ -L "$p" ]; then
    printf 'termtether: refusing to read a symlink ledger (%s)\n' "$p" >&2
  elif [ -f "$p" ]; then
    tt_uninstall_one_ledger "$p" "$prod" "$drop" "$sibling" || return 1
    seen="$p"
  fi
  if [ "$shared" != "$p" ]; then
    if [ -L "$shared" ]; then
      printf 'termtether: refusing to read a symlink ledger (%s)\n' "$shared" >&2
    elif [ -f "$shared" ] && [ "$shared" != "$seen" ]; then
      tt_uninstall_one_ledger "$shared" "$prod" "$drop" "$sibling" || return 1
    fi
  fi
}
tt_kept_ledger_restore() {
  local prod="$1" ledger="$2" kept dir tmp="" body line key rest state cur n=0
  tt_uninstall_product_ok "$prod" || return 0
  kept="$HOME/.local/state/${prod}-outside-changes.kept.tsv"
  [ -f "$kept" ] || [ -L "$kept" ] || return 0
  if [ -L "$kept" ] || [ -L "$ledger" ]; then
    printf 'termtether: not restoring the kept outside-changes ledger through a symlink (%s)\n' "$kept" >&2
    return 0
  fi
  if [ ! -r "$kept" ]; then
    printf 'termtether: cannot read %s. Left it in place.\n' "$kept" >&2
    return 0
  fi
  if [ -e "$ledger" ] && [ ! -f "$ledger" ]; then
    printf 'termtether: not restoring the kept outside-changes ledger: %s is not a file\n' "$ledger" >&2
    return 0
  fi
  dir="$(dirname -- "$ledger")"
  if [ -L "$dir" ]; then
    printf 'termtether: not restoring the kept outside-changes ledger into a symlink (%s)\n' "$dir" >&2
    return 0
  fi
  body="$(cat -- "$kept" 2>/dev/null)" || return 0
  mkdir -p -- "$dir" 2>/dev/null || return 0
  tmp="$(mktemp "$dir/.outside-changes.XXXXXX" 2>/dev/null)" || return 0
  if [ -f "$ledger" ]; then
    cat -- "$ledger" > "$tmp" 2>/dev/null || { rm -f -- "$tmp"; return 0; }
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      *"	"*) ;;
      *) continue ;;
    esac
    key="${line%%$'\t'*}"
    rest="${line#*$'\t'}"
    state="${rest%%$'\t'*}"
    [ -n "$key" ] || continue
    tt_uninstall_durable "$state" || continue
    cur="$(TT_LEDGER_KEY="$key" awk -F '\t' '$1 == ENVIRON["TT_LEDGER_KEY"] { print $2; exit }' "$tmp" 2>/dev/null || true)"
    if [ -n "$cur" ] && tt_uninstall_durable "$cur"; then
      continue
    fi
    if [ -n "$cur" ]; then
      if ! TT_LEDGER_KEY="$key" awk -F '\t' '$1 != ENVIRON["TT_LEDGER_KEY"]' "$tmp" > "$tmp.k" 2>/dev/null \
        || ! mv -f -- "$tmp.k" "$tmp"; then
        rm -f -- "$tmp" "$tmp.k"
        return 0
      fi
    fi
    printf '%s\n' "$line" >> "$tmp" || { rm -f -- "$tmp"; return 0; }
    n=$((n + 1))
  done <<< "$body"
  if ! mv -f -- "$tmp" "$ledger"; then
    rm -f -- "$tmp"
    return 0
  fi
  chmod 600 -- "$ledger" 2>/dev/null || true
  rm -f -- "$kept" || true
  if [ "$n" -gt 0 ]; then
    printf '  restored %s outside-change row(s) an earlier uninstall kept, into %s\n' "$n" "$ledger"
  fi
  return 0
}
tt_uninstall() {
  local prod="$1" base="$2" keep=0 purge=0 sibling=0 os bin drop_config=1
  tt_uninstall_product_ok "$prod" || { printf 'termtether: refusing to uninstall %s\n' "$prod" >&2; return 1; }
  tt_uninstall_guard_home || return 1
  tt_uninstall_flag "${TT_UNINSTALL_KEEP_CONFIG:-}" && keep=1
  tt_uninstall_flag "${TT_UNINSTALL_PURGE:-}" && purge=1
  case "$base" in
    ''|*[!A-Za-z0-9.-]*) base=termtether.io ;;
  esac
  if tt_uninstall_sibling "$prod"; then sibling=1; fi
  if [ "$keep" = 1 ] || { [ "$prod" = termtether ] && [ "$sibling" = 1 ]; }; then drop_config=0; fi
  if [ "$drop_config" = 1 ] && { [ -e "$HOME/.config/$prod" ] || [ -L "$HOME/.config/$prod" ]; }; then
    tt_uninstall_confirm "$prod" "$purge" "$sibling" || return 1
  fi
  tt_uninstall_units "$prod" || return 1
  tt_uninstall_outside "$prod" "$drop_config" "$sibling" || return 1
  tt_uninstall_rm_tree "$HOME/.local/share/$prod" "$prod" || return 1
  if [ "$sibling" = 1 ]; then tt_uninstall_tmux_rerender "$prod"; fi
  bin="$HOME/.local/bin/$prod"
  case "$bin" in
    "$HOME/.local/bin/$prod") tt_uninstall_rm_file "$bin" || return 1 ;;
  esac
  if [ "$keep" = 1 ]; then
    tt_uninstall_say "kept $HOME/.config/$prod"
  elif [ "$prod" = termtether ] && [ "$sibling" = 1 ]; then
    tt_uninstall_say "kept $HOME/.config/termtether (another TermTether product still uses the shared terminal files there)"
  else
    tt_uninstall_rm_tree "$HOME/.config/$prod" "$prod" || return 1
  fi
  if [ "$prod" = termtether ] && [ "$sibling" = 1 ]; then
    tt_uninstall_say "kept $HOME/.local/state/termtether (install logs there are shared)"
  else
    tt_uninstall_rm_tree "$HOME/.local/state/$prod" "$prod" || return 1
  fi
  if [ "$purge" = 1 ] && [ "$sibling" = 0 ]; then
    tt_uninstall_helpers || return 1
    tt_uninstall_strip_rc || return 1
    if [ "${TT_UNINSTALL_HOOK_KEPT:-}" = 1 ]; then
      tt_uninstall_say "removed shared helpers and the PATH line. Left the Claude hook (that undo was declined or it failed)."
    else
      tt_uninstall_unhook || return 1
      tt_uninstall_say "removed shared helpers, the PATH line, and this product's Claude hook"
    fi
  elif [ "$purge" = 1 ]; then
    tt_uninstall_say "left shared helpers in place: another TermTether product is still installed"
  else
    tt_uninstall_say "left shared helpers in place. Remove them too with TT_UNINSTALL_PURGE=1 when no other product is installed."
  fi
  os="${TT_UNINSTALL_UNAME:-}"
  [ -n "$os" ] || os="$(uname -s)"
  if [ "$os" = Darwin ]; then
    tt_uninstall_say "macOS LaunchDaemons were not removed (that needs root). In /Library/LaunchDaemons, boot out and delete io.${prod}.mobilebar.plist, io.${prod}.box-mcp.plist, and this user's io.termtether.term plist."
    if [ "${TT_UNINSTALL_PMSET_NOTE:-}" = restored ]; then
      tt_uninstall_say "pmset sleep settings were restored (sudo pmset -a sleep 1 disksleep 10)."
    elif [ "${TT_UNINSTALL_PMSET_NOTE:-}" = kept ]; then
      tt_uninstall_say "pmset was left as the installer set it. The undo is still in the outside-changes ledger."
    else
      tt_uninstall_say "pmset was left as the installer set it (sudo pmset -a sleep 0 disksleep 0)."
    fi
  fi
  tt_uninstall_say "Left in place: linger, if it was enabled (sudo loginctl disable-linger $USER), and any packages the installer added."
  tt_uninstall_say "The device is still on your dashboard. Revoke it there: https://$base/dashboard"
  tt_uninstall_say "removed $prod"
  if [ "${TT_UNINSTALL_OUTSIDE_FAIL:-}" = 1 ]; then
    return 1
  fi
}

if [ "$(uname -s)" = "Darwin" ]; then
  [ "$(id -u)" != 0 ] || { echo "termtether: on macOS run WITHOUT sudo (as your own user) — Homebrew refuses to run as root"; exit 1; }
  MAC_USER="${TT_USER:-$(id -un)}"
  BASE="${RELAY_BASE_DOMAIN:-termtether.io}"
  BROKER_HOST="${TT_BROKER_HOST:-broker.$BASE}"
  echo "termtether installer — installing on macOS for $MAC_USER from $BASE."
  if tt_uninstall_wanted; then tt_uninstall "$(_product_from_base "$BASE")" "$BASE"; exit $?; fi
  tt_registered_gate "$BASE" || { [ $? = 10 ] && exit 0; exit 1; }
  tt_kept_ledger_restore "$(_product_from_base "$BASE")" "$HOME/.config/$(_product_from_base "$BASE")/outside-changes.tsv"
  tt_enroll_prepare "$BASE"

  SRC="${TERMTETHER_SRC:-}"
  if [ -z "$SRC" ]; then
    SRC="$(mktemp -d "${TMPDIR:-/tmp}/termtether-src.XXXXXX")"   # honour the per-user $TMPDIR on macOS
    echo "  downloading the agent from https://$BASE/install/source.tgz …"
    fetch_source "https://$BASE/install" "$SRC"
  fi
  tt_hint() { echo "    $*"; }
  tt_err() { echo "  ✗ $*" >&2; }
  if [ -f "$SRC/container/consent.sh" ]; then
    # shellcheck source=container/consent.sh
    . "$SRC/container/consent.sh"
  else
    tt_consent_pkgs() { [ -n "${TERMTETHER_YES:-}" ]; }   # an older checkout: the flag is the only yes
  fi
  # shellcheck source=container/brew-deps.sh
  if [ -f "$SRC/container/brew-deps.sh" ]; then . "$SRC/container/brew-deps.sh"; else tt_brew_deps() { b="$1"; shift; echo "==> deps: $*"; "$b" install "$@"; }; fi

  if   [ -x /opt/homebrew/bin/brew ]; then BREW=/opt/homebrew/bin/brew          # Apple Silicon
  elif [ -x /usr/local/bin/brew  ]; then BREW=/usr/local/bin/brew               # Intel
  elif command -v brew >/dev/null;  then BREW="$(command -v brew)"
  else BREW=""
  fi
  need=""
  if [ -n "$BREW" ]; then BREW_BIN="$(dirname "$BREW")"; else BREW_BIN=/opt/homebrew/bin; fi
  for c in ttyd tmux node; do [ -x "$BREW_BIN/$c" ] || command -v "$c" >/dev/null 2>&1 || need="$need $c"; done
  mac_node=""; for p in "$BREW_BIN/node" /usr/local/bin/node /usr/bin/node "$(command -v node 2>/dev/null || true)"; do [ -n "$p" ] && [ -x "$p" ] && { mac_node="$p"; break; }; done
  case "$need" in *node*) ;; *) [ "$("$mac_node" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 18 ] || need="$need node" ;; esac
  mac_missing="${need# }"; [ -n "$BREW" ] || mac_missing="Homebrew${need}"
  if [ -n "$mac_missing" ]; then
    echo "==> termtether needs: ${mac_missing} (installed with Homebrew$([ -n "$BREW" ] || printf ', from https://brew.sh'))"
    if ! tt_consent_pkgs "Install these now?"; then
      tt_err "nothing was installed, and termtether cannot install without: ${mac_missing}"
      tt_hint "Re-run with the owner's yes to install them:"
      tt_hint "    curl --proto '=https' --tlsv1.2 -fsSL https://$BASE/install | TERMTETHER_YES=1 bash"
      tt_hint "Or run the installer from a terminal and answer the prompt."
      exit 1
    fi
  fi
  if [ -z "$BREW" ]; then
    echo "==> installing Homebrew (pulls Command Line Tools if missing)"
    brew_commit=09c62fc577ec170172b0a184060f141a2c622dc1      # upstream commit "Defer sudo checks until elevation is needed"
    brew_sha256=5f333bbe53bc490e51e7ccb1df8779b3dd6ee73a1a7379efda216edb08ccb148
    brew_dir="$(mktemp -d "${TMPDIR:-/tmp}/termtether-brew.XXXXXX")" \
      || { echo "termtether: could not create a temp dir for the Homebrew installer" >&2; exit 1; }
    if ! curl --proto '=https' --tlsv1.2 -fsSL "https://raw.githubusercontent.com/Homebrew/install/$brew_commit/install.sh" -o "$brew_dir/install.sh" \
       || [ ! -s "$brew_dir/install.sh" ]; then
      echo "termtether: could not download the Homebrew installer" >&2; rm -rf "$brew_dir"; exit 1
    fi
    brew_got="$({ shasum -a 256 "$brew_dir/install.sh" 2>/dev/null || :; } | awk '{print $1}')"
    [ -n "$brew_got" ] || brew_got="$(openssl dgst -sha256 -r "$brew_dir/install.sh" 2>/dev/null | awk '{print $1}')"
    if [ "$brew_got" != "$brew_sha256" ]; then
      echo "termtether: Homebrew installer SHA256 mismatch (got ${brew_got:-nothing}, want $brew_sha256) — refusing to run it." >&2
      echo "    Install Homebrew yourself from https://brew.sh, then re-run this installer." >&2
      rm -rf "$brew_dir"; exit 1
    fi
    NONINTERACTIVE=1 /bin/bash "$brew_dir/install.sh" || { rm -rf "$brew_dir"; exit 1; }
    rm -rf "$brew_dir"
    if [ -x /opt/homebrew/bin/brew ]; then BREW=/opt/homebrew/bin/brew; else BREW=/usr/local/bin/brew; fi
  fi
  if [ -n "$need" ]; then tt_brew_deps "$BREW" $need || exit 1; else echo "==> deps present (ttyd tmux node)"; fi

  [ -f "$SRC/container/setup-macos.sh" ] || { echo "termtether: source not found at $SRC (set TERMTETHER_SRC)"; exit 1; }
  exec env TT_USER="$MAC_USER" RELAY_BASE_DOMAIN="$BASE" TT_BROKER_HOST="$BROKER_HOST" \
       ${TT_LISTEN_PORT:+TT_LISTEN_PORT="$TT_LISTEN_PORT"} \
       ${TT_CHANNEL:+TT_CHANNEL="$TT_CHANNEL"} ${TT_HANDLE:+TT_HANDLE="$TT_HANDLE"} ${TT_OWNER_HINT:+TT_OWNER_HINT="$TT_OWNER_HINT"} \
       ${TT_ENROLL_MODE:+TT_ENROLL_MODE="$TT_ENROLL_MODE"} \
       ${TT_TMUX_SOCKET:+TT_TMUX_SOCKET="$TT_TMUX_SOCKET"} \
       bash "$SRC/container/setup-macos.sh"
fi

BASE="${RELAY_BASE_DOMAIN:-termtether.io}"
BROKER_HOST="${TT_BROKER_HOST:-broker.$BASE}"
SRC="${TERMTETHER_SRC:-}"
REPO="${TERMTETHER_REPO:-}"   # set only for a git-based (dev/private) install; default fetches the broker tarball
PRODUCT="$(_product_from_base "$BASE")"   # same mapping the release-floor derivation uses
INSTALL_ROOT="$HOME/.local/share/$PRODUCT"
CONFIG_DIR="$HOME/.config/$PRODUCT"
CLI_NAME="$PRODUCT"

if [ "$(id -u)" = 0 ]; then
  local self="$0" _l2=""
  [ -f "$self" ] && { IFS= read -r _l2 && IFS= read -r _l2; } 2>/dev/null < "$self" || _l2=""
  case "$_l2" in '# termtether one-line installer.'*) ;; *) self="" ;; esac
  if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != root ] && [ -n "$self" ] && [ -f "$self" ]; then
    echo "==> you used sudo; re-running as '$SUDO_USER' (termtether installs per-user, sudo'ing internally where needed)"
    if [ -n "${TT_ENROLL:-}" ]; then
      set +x
      printf '%s\n' "$TT_ENROLL" | sudo -u "$SUDO_USER" -H env RELAY_BASE_DOMAIN="$BASE" TT_BROKER_HOST="$BROKER_HOST" \
        ${SRC:+TERMTETHER_SRC="$SRC"} ${REPO:+TERMTETHER_REPO="$REPO"} \
        ${TERMTETHER_YES:+TERMTETHER_YES="$TERMTETHER_YES"} ${SKIP_AGENT_CLIS:+SKIP_AGENT_CLIS="$SKIP_AGENT_CLIS"} \
        ${TT_ALLOWED:+TT_ALLOWED="$TT_ALLOWED"} ${TT_PIN_KEYS:+TT_PIN_KEYS="$TT_PIN_KEYS"} \
        ${TT_ALLOW_UNSIGNED:+TT_ALLOW_UNSIGNED="$TT_ALLOW_UNSIGNED"} ${TT_CHANNEL:+TT_CHANNEL="$TT_CHANNEL"} \
        ${TT_MIN_VERSION:+TT_MIN_VERSION="$TT_MIN_VERSION"} ${TT_ALLOW_DOWNGRADE:+TT_ALLOW_DOWNGRADE="$TT_ALLOW_DOWNGRADE"} \
        ${TT_HANDLE:+TT_HANDLE="$TT_HANDLE"} ${TT_OWNER_HINT:+TT_OWNER_HINT="$TT_OWNER_HINT"} \
        ${TT_TMUX_SOCKET:+TT_TMUX_SOCKET="$TT_TMUX_SOCKET"} \
        ${TT_VERBOSE:+TT_VERBOSE="$TT_VERBOSE"} ${TT_INSTALL_LOG:+TT_INSTALL_LOG="$TT_INSTALL_LOG"} \
        ${NO_COLOR:+NO_COLOR="$NO_COLOR"} ${WSL_DISTRO_NAME:+WSL_DISTRO_NAME="$WSL_DISTRO_NAME"} \
        ${TT_WSL_BOOTSTRAP:+TT_WSL_BOOTSTRAP="$TT_WSL_BOOTSTRAP"} ${TT_PRE_NOTICES:+TT_PRE_NOTICES="$TT_PRE_NOTICES"} \
        ${TT_UNINSTALL:+TT_UNINSTALL="$TT_UNINSTALL"} \
        ${TT_UNINSTALL_KEEP_CONFIG:+TT_UNINSTALL_KEEP_CONFIG="$TT_UNINSTALL_KEEP_CONFIG"} \
        ${TT_UNINSTALL_PURGE:+TT_UNINSTALL_PURGE="$TT_UNINSTALL_PURGE"} \
        ${TT_UNINSTALL_YES:+TT_UNINSTALL_YES="$TT_UNINSTALL_YES"} \
        ${TT_UNINSTALL_UNDO_OUTSIDE:+TT_UNINSTALL_UNDO_OUTSIDE="$TT_UNINSTALL_UNDO_OUTSIDE"} \
        bash -c 'IFS= read -r TT_ENROLL; export TT_ENROLL; exec bash "$1" </dev/tty' _ "$self"
      exit $?
    fi
    exec sudo -u "$SUDO_USER" -H env RELAY_BASE_DOMAIN="$BASE" TT_BROKER_HOST="$BROKER_HOST" \
      ${SRC:+TERMTETHER_SRC="$SRC"} ${REPO:+TERMTETHER_REPO="$REPO"} \
      ${TERMTETHER_YES:+TERMTETHER_YES="$TERMTETHER_YES"} ${SKIP_AGENT_CLIS:+SKIP_AGENT_CLIS="$SKIP_AGENT_CLIS"} \
      ${TT_ALLOWED:+TT_ALLOWED="$TT_ALLOWED"} ${TT_PIN_KEYS:+TT_PIN_KEYS="$TT_PIN_KEYS"} \
      ${TT_ALLOW_UNSIGNED:+TT_ALLOW_UNSIGNED="$TT_ALLOW_UNSIGNED"} ${TT_CHANNEL:+TT_CHANNEL="$TT_CHANNEL"} \
      ${TT_MIN_VERSION:+TT_MIN_VERSION="$TT_MIN_VERSION"} ${TT_ALLOW_DOWNGRADE:+TT_ALLOW_DOWNGRADE="$TT_ALLOW_DOWNGRADE"} \
      ${TT_HANDLE:+TT_HANDLE="$TT_HANDLE"} ${TT_OWNER_HINT:+TT_OWNER_HINT="$TT_OWNER_HINT"} \
      ${TT_TMUX_SOCKET:+TT_TMUX_SOCKET="$TT_TMUX_SOCKET"} \
      ${TT_VERBOSE:+TT_VERBOSE="$TT_VERBOSE"} ${TT_INSTALL_LOG:+TT_INSTALL_LOG="$TT_INSTALL_LOG"} \
      ${NO_COLOR:+NO_COLOR="$NO_COLOR"} ${WSL_DISTRO_NAME:+WSL_DISTRO_NAME="$WSL_DISTRO_NAME"} \
      ${TT_WSL_BOOTSTRAP:+TT_WSL_BOOTSTRAP="$TT_WSL_BOOTSTRAP"} ${TT_PRE_NOTICES:+TT_PRE_NOTICES="$TT_PRE_NOTICES"} \
      ${TT_UNINSTALL:+TT_UNINSTALL="$TT_UNINSTALL"} \
      ${TT_UNINSTALL_KEEP_CONFIG:+TT_UNINSTALL_KEEP_CONFIG="$TT_UNINSTALL_KEEP_CONFIG"} \
      ${TT_UNINSTALL_PURGE:+TT_UNINSTALL_PURGE="$TT_UNINSTALL_PURGE"} \
      ${TT_UNINSTALL_YES:+TT_UNINSTALL_YES="$TT_UNINSTALL_YES"} \
      ${TT_UNINSTALL_UNDO_OUTSIDE:+TT_UNINSTALL_UNDO_OUTSIDE="$TT_UNINSTALL_UNDO_OUTSIDE"} \
      bash "$self"
  fi
  echo "termtether: run this WITHOUT sudo — as the user the agent should run as:" >&2
  echo "    curl --proto '=https' --tlsv1.2 -fsSL https://$BASE/install | bash" >&2
  echo "  It elevates internally only for system packages + boot-linger. If you piped to 'sudo bash', just" >&2
  echo "  drop the sudo. On a root-only box, create a user first (adduser me && usermod -aG sudo me)." >&2
  if [ "$(tt_wsl_detect)" != none ]; then
    echo "  In WSL, make that user the distro's default: add [user] and default=me to /etc/wsl.conf, then in" >&2
    echo "  Windows PowerShell run   wsl --terminate ${WSL_DISTRO_NAME:-<distro>}   (this closes open sessions in this" >&2
    echo "  distro), open the distro again and re-run this command." >&2
  fi
  exit 1
fi

if tt_uninstall_wanted; then tt_uninstall "$PRODUCT" "$BASE"; exit $?; fi
tt_registered_gate "$BASE" || { [ $? = 10 ] && exit 0; exit 1; }
tt_linux_systemd_preflight || exit 1
tt_arch_preflight || exit 1
tt_wsl_preflight "$HOME" "$INSTALL_ROOT" "$CONFIG_DIR" ${SRC:+"$SRC"} || exit 1
echo "termtether installer — installing $PRODUCT for $USER from $BASE."
tt_kept_ledger_restore "$PRODUCT" "$HOME/.config/termtether/outside-changes.tsv"
tt_enroll_prepare "$BASE"

TT_PREV_CONN_VER="$(tt_ver_file "$INSTALL_ROOT/connector/VERSION")"
TT_PREV_SRC_VER="$(tt_ver_file "$INSTALL_ROOT/src/container/VERSION")"
TT_HELPERS_REFRESHED=""

trap 'rc=$?; tt_src_restore_on_fail "$rc"' EXIT

if [ -z "$SRC" ]; then
  SRC="$INSTALL_ROOT/src"
  install -d "$SRC"
  if [ -n "$REPO" ]; then                                  # explicit git source (dev checkout or fork)
    command -v git >/dev/null || { echo "termtether: git needed for a REPO install — install it first."; exit 1; }
    if [ -d "$SRC/.git" ]; then git -C "$SRC" pull -q; else echo "==> cloning $REPO"; git clone -q "$REPO" "$SRC"; fi
  else                                                     # default: the open agent source the broker serves (no auth, no git)
    command -v curl >/dev/null && command -v tar >/dev/null || { echo "termtether: need curl + tar to fetch the source."; exit 1; }
    echo "  downloading the agent from https://$BASE/install/source.tgz …"
    fetch_source "https://$BASE/install" "$SRC"
  fi
fi
[ -f "$SRC/container/setup.sh" ] || { echo "termtether: source not found at $SRC (set TERMTETHER_SRC or TERMTETHER_REPO)"; exit 1; }
# shellcheck source=container/product.sh
if [ -f "$SRC/container/product.sh" ]; then . "$SRC/container/product.sh"; fi
# shellcheck source=container/install-slot.sh
if [ -f "$SRC/container/install-slot.sh" ]; then . "$SRC/container/install-slot.sh"
else echo "termtether: $SRC/container/install-slot.sh is missing — this source tree is too old for this installer." >&2; exit 1
fi
# shellcheck source=container/ui.sh
if [ -f "$SRC/container/ui.sh" ]; then
  . "$SRC/container/ui.sh"
  tt_ui_init "termtether install (product=$PRODUCT base=$BASE)"
  trap 'rc=$?; tt_src_restore_on_fail "$rc"; tt_ui_on_exit "$rc"' EXIT
  tt_log "src=$SRC user=$USER home=$HOME"
  tt_hint "keeping the details in $TT_INSTALL_LOG (TT_VERBOSE=1 to watch them go by)"
  # shellcheck source=container/wsl.sh
  if [ -f "$SRC/container/wsl.sh" ]; then . "$SRC/container/wsl.sh"; tt_wsl_install_notices "$BASE"; fi
else
  echo "termtether: $SRC/container/ui.sh is missing — this source tree has no container/ui.sh." >&2
  exit 1
fi
if ! declare -F tt_harden_config >/dev/null; then
  echo "==> note: $SRC/container/product.sh predates tt_harden_config — file modes will not be re-enforced this run" >&2
  tt_harden_config() { :; }; tt_harden_code_dir() { :; }
fi
# shellcheck source=container/ttyd-socket.sh
if [ -f "$SRC/container/ttyd-socket.sh" ]; then . "$SRC/container/ttyd-socket.sh"; fi
if declare -F tt_user_bus_env >/dev/null; then tt_user_bus_env; fi

install -d "$CONFIG_DIR" "$INSTALL_ROOT"
tt_harden_config "$CONFIG_DIR"
RELAY_ENV="$CONFIG_DIR/relay.env"

# shellcheck source=container/tmux-socket.sh
. "$SRC/container/tmux-socket.sh"
# shellcheck source=notify/termtether-product-dirs.sh
. "$SRC/notify/termtether-product-dirs.sh"
TT_SOCKET_NAME=""
if [ -n "${TT_TMUX_SOCKET:-}" ]; then
  if ! SOCKET_WHY="$(tt_socket_reason "$TT_TMUX_SOCKET")"; then
    tt_err "$SOCKET_WHY"
    tt_hint "TT_TMUX_SOCKET is the NAME of a tmux server (tmux -L <name>). Unset it to share one server"
    tt_hint "with every handle on this box, or pass TT_TMUX_SOCKET=default to go back to sharing."
    exit 1
  fi
  TT_SOCKET_NAME="$(tt_socket_normalise "$TT_TMUX_SOCKET")"
  CONFLICT="$(tt_socket_conflict "$TT_SOCKET_NAME" "$RELAY_ENV" "$HOME/.config")"
  if [ -n "$CONFLICT" ]; then
    tt_err "TT_TMUX_SOCKET=$TT_SOCKET_NAME is already taken by $CONFLICT"
    tt_hint "two products on one socket name share one clients/ registry against two tmux servers, and"
    tt_hint "each sweep then deletes the other's live tabs — pick a different name for this install."
    exit 1
  fi
fi

tt_migrate_keyed_slot "$BASE" "$HOME" "$CONFIG_DIR" "$PRODUCT"
if [ -n "$TT_KEYED_SLOT_MIGRATED" ]; then
  for u in "termtether-mobilebar-${TT_KEYED_SLOT_MIGRATED}.service" "termtether-mobilebar-${PRODUCT}.service"; do
    systemctl --user disable --now "$u" 2>/dev/null || true
    rm -f "$HOME/.config/systemd/user/$u"
  done
  systemctl --user daemon-reload 2>/dev/null || true
  echo "  ✓ old keyed unit retired"
fi

migrate_system_tree() {
  local sys=/etc/termtether f src_base
  [ -f "$sys/relay.env" ] || return 0
  [ "$PRODUCT" = termtether ] || return 0
  src_base="$(tt_env_get "$sys/relay.env" RELAY_BASE_DOMAIN)"
  if [ -n "$src_base" ] && [ "$src_base" != "$BASE" ]; then
    echo "==> skipping /etc/termtether lift: RELAY_BASE_DOMAIN=$src_base != this product's $BASE"
    return 0
  fi
  if [ -f "$RELAY_ENV" ] && grep -q '^TT_CONNECTOR_CRED=' "$RELAY_ENV" 2>/dev/null; then
    return 0
  fi
  echo "==> lifting /etc/termtether -> $CONFIG_DIR (user-scope product tree)"
  for f in relay.env site.env webpush.env notify.env; do
    [ -f "$sys/$f" ] || continue
    if [ "$f" = relay.env ]; then
      cp -a "$sys/$f" "$RELAY_ENV"
      continue
    fi
    [ -e "$CONFIG_DIR/$f" ] && continue
    cp -a "$sys/$f" "$CONFIG_DIR/$f"
  done
  echo "  ✓ creds now at $RELAY_ENV (from /etc/termtether)"
}
migrate_system_tree

if [ "$PRODUCT" != termtether ] && [ -f "$HOME/.config/termtether/auto-update.off" ] && [ ! -f "$CONFIG_DIR/auto-update.off" ]; then
  cp -a "$HOME/.config/termtether/auto-update.off" "$CONFIG_DIR/auto-update.off"
fi

tt_harden_config "$CONFIG_DIR"

LISTEN_PORT=""
[ -f "$RELAY_ENV" ] && LISTEN_PORT="$(tt_env_get "$RELAY_ENV" TT_LISTEN_PORT)"
[ -n "$LISTEN_PORT" ] || LISTEN_PORT="$(tt_pick_listen_port linux "$HOME/.config/systemd/user")"

# shellcheck source=container/node-runtime.sh
. "$SRC/container/node-runtime.sh"
# shellcheck source=container/ttyd-pin.sh
. "$SRC/container/ttyd-pin.sh"
tt_install_on_exit() {
  local rc="$1"
  if declare -F tt_node_path_cleanup >/dev/null; then tt_node_path_cleanup; fi
  tt_src_restore_on_fail "$rc" || true
  tt_ui_on_exit "$rc" || true
  if [ "$rc" != 0 ]; then tt_install_fail_note || true; fi
  return 0
}

tt_install_fail_note() {
  local conn src cli envf handle
  conn="$(tt_ver_file "$INSTALL_ROOT/connector/VERSION")"
  src="$(tt_ver_file "$INSTALL_ROOT/src/container/VERSION")"
  if [ "$conn" = "${TT_PREV_CONN_VER:-}" ] && [ "$src" = "${TT_PREV_SRC_VER:-}" ]; then
    if [ -n "$conn" ]; then
      tt_say "nothing changed; your box is still on $conn"
    elif [ -n "$src" ]; then
      tt_say "nothing changed; your box is still on $src"
    else
      tt_say "nothing changed; nothing is installed yet"
    fi
  else
    tt_say "this install did not finish."
    if [ -n "$conn" ]; then
      tt_say "  $CLI_NAME is installed ($conn)."
    else
      tt_say "  $CLI_NAME is not installed."
    fi
    if [ -n "$src" ] && [ "$src" != "$conn" ]; then
      tt_say "  The source tree is $src."
    fi
    if [ -n "$conn" ] && [ "$conn" = "${TT_UPDATE_TO:-}" ] && ! tt_update_done_at "$INSTALL_ROOT" "$conn"; then
      tt_say "  \`$CLI_NAME update\` finishes it: the phone/tablet interface is not marked done on $conn yet."
    fi
    if [ -z "${TT_HELPERS_REFRESHED:-}" ]; then
      tt_say "  The shared helpers were not refreshed. Fix the error above and re-run this installer."
    fi
  fi
  cli="$HOME/.local/bin/$CLI_NAME"
  [ -x "$cli" ] || return 0
  envf="${RELAY_ENV:-${CONFIG_DIR:-}/relay.env}"
  handle=""
  if [ -n "$envf" ] && [ -f "$envf" ]; then
    handle="$(sed -n '/^TT_HANDLE=/{s/^TT_HANDLE=//;p;q;}' "$envf" 2>/dev/null || true)"
  fi
  if [ -z "$handle" ]; then
    tt_say "  Run:  $CLI_NAME doctor"
    return 0
  fi
  tt_say "  checking its config:"
  TT_DOCTOR_NO_FIX=1 "$cli" doctor >&4 2>&4 || true
  return 0
}
trap 'tt_install_on_exit $?' EXIT

TT_SKIP_TERM=""
TT_MISSING=""
tt_node_find "$TT_NODE_FLOOR" >/dev/null || TT_MISSING="Node.js>=${TT_NODE_FLOOR}"
tt_any_term_enabled() {
  local u
  for u in termtether-term.service "$(tt_term_unit "$PRODUCT" 2>/dev/null || echo termtether-term.service)" \
           "$HOME"/.config/systemd/user/*-term.service; do
    systemctl --user is-enabled "${u##*/}" >/dev/null 2>&1 && return 0
  done
  return 1
}
tt_any_term_enabled || {
  tt_missing_term="$(tt_prereq_missing "$HOME/.local/bin" curl git tmux jq)"
  if tt_ttyd_pin_shipped "$SRC/container/ttyd"; then
    tt_c=""; for tt_w in $tt_missing_term; do [ "$tt_w" = ttyd ] || tt_c="$tt_c $tt_w"; done
    tt_missing_term="${tt_c# }"
  fi
  TT_MISSING="${TT_MISSING}${tt_missing_term:+ $tt_missing_term}"
}
TT_MISSING="${TT_MISSING# }"
if [ -n "$TT_MISSING" ] && ! tt_consent_possible; then
  if [ -n "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ] && tt_node_find "$TT_NODE_FLOOR" >/dev/null; then
    tt_warn "this update installs nothing, and the terminal still needs: ${TT_MISSING}"
    tt_hint "The box keeps running as it is; \`$CLI_NAME doctor\` reports what is missing."
    tt_hint "To install it: TERMTETHER_YES=1 $CLI_NAME update   (or re-run the installer from a terminal)"
    TT_SKIP_TERM=1
  else
    tt_err "nothing was installed: this run has nobody to ask, and termtether needs: ${TT_MISSING}"
    tt_hint "Re-run with the owner's yes to install them:"
    tt_hint "    curl --proto '=https' --tlsv1.2 -fsSL https://$BASE/install | TERMTETHER_YES=1 bash"
    if [ -n "${TERMTETHER_SRC:-}" ]; then tt_hint "    (from this checkout: TERMTETHER_YES=1 TERMTETHER_SRC=$SRC bash $SRC/install.sh)"; fi
    tt_hint "Or run the installer from a terminal and answer its prompts."
    exit 1
  fi
fi
if [ -z "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ] && [ -n "${tt_missing_term:-}" ] && declare -F tt_sudo_usable >/dev/null && tt_consent_possible; then
  tt_admin_need=""
  for tt_c in $tt_missing_term; do [ "$tt_c" = ttyd ] || tt_admin_need="$tt_admin_need $tt_c"; done
  tt_admin_need="${tt_admin_need# }"
  if [ -n "$tt_admin_need" ] && ! tt_sudo_usable; then
    tt_err "the terminal needs system packages that only an administrator can install here: ${tt_admin_need}"
    tt_hint "Why: $(tt_sudo_why)."
    # shellcheck disable=SC2086  # a word list
    tt_hint "Have an administrator run:   $(tt_sudo_admin_pkg_cmd $tt_admin_need)"
    if declare -F tt_ttyd_linger_on >/dev/null && ! tt_ttyd_linger_on; then
      tt_hint "and, for the terminal to outlive your logins:   sudo loginctl enable-linger $(id -un)"
    fi
    if tt_node_find "$TT_NODE_FLOOR" >/dev/null || tt_node_dist_supported; then
      tt_hint "then re-run this installer. Node.js and ttyd need no administrator: termtether can install both without root."
    else
      tt_hint "then re-run this installer. ttyd needs no administrator. Node.js ${TT_NODE_FLOOR}+ does here: termtether cannot install it without root, because ${TT_NODE_DIST_WHY}."
    fi
    exit 1
  fi
fi
tt_node_ensure "$TT_NODE_FLOOR" || exit 1

TT_UPDATE_TO="$(tt_ver_file "$SRC/container/VERSION")"
[ -n "$TT_UPDATE_TO" ] || TT_UPDATE_TO="$(tt_ver_file "$SRC/SERVER_VERSION")"
tt_update_mark "$INSTALL_ROOT" pending "$TT_UPDATE_TO"
tt_update_step pending
tt_step "Installing the $CLI_NAME command"
TT_SKIP_ENROLL=1 TT_PRODUCT="$PRODUCT" TT_CONFIG_DIR="$CONFIG_DIR" TT_INSTALL_ROOT="$INSTALL_ROOT" \
  RELAY_BASE_DOMAIN="$BASE" bash "$SRC/container/install-connector.sh"
tt_update_step cli
tt_src_hold_drop "$INSTALL_ROOT/src"
tt_update_step src-kept

if [ ! -f "$RELAY_ENV" ]; then
  seed_args=( "RELAY_BASE_DOMAIN=$BASE" "TT_BROKER_HOST=$BROKER_HOST" "TT_LISTEN_PORT=$LISTEN_PORT" )
  [ -n "${TT_CHANNEL:-}" ] && seed_args+=( "TT_CHANNEL=$TT_CHANNEL" )
  ( umask 077; tt_relay_seed "$RELAY_ENV" "${seed_args[@]}" )
elif ! grep -q '^TT_LISTEN_PORT=' "$RELAY_ENV" 2>/dev/null; then
  tt_relay_set "$RELAY_ENV" TT_LISTEN_PORT "$LISTEN_PORT"
fi

if [ -n "${TT_TMUX_SOCKET:-}" ]; then
  tt_socket_write "$RELAY_ENV" "$TT_SOCKET_NAME"
  if [ -n "$TT_SOCKET_NAME" ]; then
    tt_ok "this install gets its own tmux server: $TT_SOCKET_NAME"
    tt_hint "its sessions, windows, panes and clients are separate from every other handle's. Not an"
    tt_hint "isolation boundary — same OS account, same files and keys."
  else
    tt_ok "this install shares the box's tmux server (TT_TMUX_SOCKET=default)"
  fi
fi

if ! tt_any_term_enabled && [ -n "$TT_SKIP_TERM" ]; then
  tt_warn "not setting up the terminal: this update installs nothing, and it needs: ${TT_MISSING}."
elif ! tt_any_term_enabled; then
  tt_step "Setting up the terminal (tmux in your browser). First run — this is the slow part."
  TT_PRODUCT="$PRODUCT" RELAY_BASE_DOMAIN="$BASE" bash "$SRC/container/setup.sh"
  TT_HELPERS_REFRESHED=1
else
  tt_step "Refreshing the terminal helpers"
  TT_PRODUCT="$PRODUCT" TT_SRC="$SRC/container" bash "$SRC/container/install-helpers.sh"
  TT_HELPERS_REFRESHED=1
fi
tt_update_step helpers

# SAFETY: The allowlist comes only from the installer's input on the box; the relay can suspend the box but never add a user.
if [ -n "${TT_ALLOWED:-}" ]; then
  SUBS="$(printf '%s' "$TT_ALLOWED" | tr ',' '\n' \
    | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | tr 'A-Z' 'a-z' \
    | grep -v '^$' | sed 's/^github://; s/^/github:/' | paste -sd, -)"
  tt_relay_set "$RELAY_ENV" TT_ALLOWED_SUBS "$SUBS"
  tt_relay_set "$RELAY_ENV" TT_SHARING_LOCKED 1
  tt_ok "session sharing locked to: $SUBS"
  tt_hint "the relay can suspend the box but cannot add users; re-run with TT_ALLOWED=... to change"
fi

tt_session_pin_capture "$RELAY_ENV" "$BASE"

tt_step "Installing the phone/tablet interface"
TT_PRODUCT="$PRODUCT" TT_CONFIG_DIR="$CONFIG_DIR" TT_INSTALL_ROOT="$INSTALL_ROOT" \
  TT_LISTEN_PORT="$LISTEN_PORT" RELAY_BASE_DOMAIN="$BASE" \
  env ${TT_HANDLE:+TT_HANDLE="$TT_HANDLE"} ${TT_OWNER_HINT:+TT_OWNER_HINT="$TT_OWNER_HINT"} bash "$SRC/container/install-mobilebar.sh"
tt_update_step proxy
tt_update_mark "$INSTALL_ROOT" "done" "$TT_UPDATE_TO"
tt_update_step "done"

# SAFETY: Modes are re-enforced on every install, so a permissive umask cannot leave the verified source replaceable by a group member before the next update runs it.
echo "==> enforcing file modes ($CONFIG_DIR 700, secrets 600)"
tt_harden_config "$CONFIG_DIR"
tt_harden_code_dir "$INSTALL_ROOT/src" "$HOME/.cache/$PRODUCT" "$INSTALL_ROOT/bin"

case ":$PATH:" in *":$HOME/.local/bin:"*) ON_PATH=1 ;; *) ON_PATH="" ;; esac

tt_rc_file() {
  tt_rc_shell="${SHELL:-/bin/sh}"
  case "${tt_rc_shell##*/}" in
    zsh)  printf '%s\n' "$HOME/.zshrc" ;;
    bash) printf '%s\n' "$HOME/.bashrc" ;;
    *)    printf '%s\n' "$HOME/.profile" ;;
  esac
}

tt_persist_path() {
  tt_pp_rc="$1"
  tt_pp_line='export PATH="$HOME/.local/bin:$PATH"'
  grep -qF "$tt_pp_line" "$tt_pp_rc" 2>/dev/null && return 1
  printf '\n# termtether: put the CLI on PATH\n%s\n' "$tt_pp_line" >> "$tt_pp_rc" 2>/dev/null || return 1
  return 0
}


RC_FILE=""
RC_WRITTEN=""
case "${TT_NO_RC:-0}" in
  1|true|yes|TRUE|YES) TT_RC_OPTOUT=1 ;;
  *) TT_RC_OPTOUT="" ;;
esac
if [ -z "$ON_PATH" ] && [ -z "$TT_RC_OPTOUT" ]; then
  RC_FILE="$(tt_rc_file)"
  if tt_persist_path "$RC_FILE"; then
    RC_WRITTEN=1
    tt_log "added ~/.local/bin to PATH in $RC_FILE"
  fi
fi

CLI="$HOME/.local/bin/$CLI_NAME"
ENROLLED_HANDLE="$(tt_env_get "$RELAY_ENV" TT_HANDLE)"
if [ -n "$ENROLLED_HANDLE" ] && [ -x "$CLI" ]; then
  tt_step "$CLI_NAME installed — checking its config and owner"
  TT_DOCTOR_STATUS=0
  TT_DOCTOR_NO_FIX=1 "$CLI" doctor >&4 2>&4 || TT_DOCTOR_STATUS=$? || true
  tt_say ""
  if [ -z "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ]; then
    if declare -F tt_owner_line >/dev/null; then
      while IFS= read -r tt_ol; do tt_say "$tt_ol"; done < <(tt_owner_line "$RELAY_ENV" "$CLI_NAME")
    fi
  fi
  if [ "$TT_DOCTOR_STATUS" -eq 0 ]; then
    tt_ok "Done. Open:  https://sh.$BASE/$ENROLLED_HANDLE"
  else
    tt_warn "$CLI_NAME is installed, but doctor exited $TT_DOCTOR_STATUS. This box is not healthy."
    tt_say "  Open:  https://sh.$BASE/$ENROLLED_HANDLE"
    tt_hint "The doctor output is above. Run \`$CLI_NAME doctor\` again after you fix it."
  fi
else
  tt_step "$CLI_NAME installed (as $USER — user services, no root daemon)"
  tt_say ""
  tt_say "  TermTether is installed. To connect this machine:"
  tt_say ""
  tt_say "    1. Open https://$BASE and press \"+ Add a box\""
  tt_say "    2. Run the command on the new tile"
fi

if [ -z "$ON_PATH" ]; then
  tt_say ""
  tt_warn "$HOME/.local/bin is not on your PATH, so '$CLI_NAME' will not be found yet."
  tt_hint "for this shell:   export PATH=\"\$HOME/.local/bin:\$PATH\""
  if [ -n "$RC_WRITTEN" ]; then
    tt_hint "next shell:       already done — added to $RC_FILE"
  elif [ -n "$RC_FILE" ]; then
    tt_hint "next shell:       $RC_FILE already has that line"
  else
    tt_hint "to make it stick: add that line to your ~/.profile (or ~/.zshrc on zsh) and open a new shell"
  fi
fi
}

main "$@"

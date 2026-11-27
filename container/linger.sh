# shellcheck shell=bash

tt_linger_ensure() {
  local me uid lc="${TT_LOGINCTL:-loginctl}" rc=0 out="" first not_booted=0
  me="$(id -un)"; uid="$(id -u)"
  tt_ttyd_linger_on && return 0
  if ! command -v "$lc" >/dev/null 2>&1; then
    tt_err "linger cannot be enabled for $me: this system has no loginctl (systemd-logind), and the terminal needs it."
    tt_hint "The terminal's socket lives in /run/user/$uid, which only systemd-logind keeps. A box without it (a container"
    tt_hint "started without systemd as PID 1, WSL 1) cannot run the terminal. Install on a box or container that boots systemd."
    tt_hint "On Windows that means WSL 2 with systemd: WSL 1 cannot run it (upgrade the distro to WSL 2 yourself, following"
    tt_hint "https://learn.microsoft.com/en-us/windows/wsl/install#upgrade-version-from-wsl-1-to-wsl-2), and in WSL 2 add"
    tt_hint "[boot] and systemd=true to /etc/wsl.conf, then restart the distro (wsl --terminate <distro> in Windows)."
    return 1
  fi
  "$lc" --no-ask-password enable-linger "$me" >/dev/null 2>&1 || true
  if tt_ttyd_linger_on; then echo "==> enabled user lingering for $me (no sudo needed)"; return 0; fi
  if [ "$#" -gt 0 ] && [ "${1##*/}" = sudo ] && declare -F tt_sudo_usable >/dev/null && ! tt_sudo_usable; then
    tt_err "linger is not enabled for $me, and the terminal needs it. The install stops here."
    tt_hint "Without it /run/user/$uid, where the terminal's socket lives, disappears at every logout, and the terminal with it."
    tt_hint "Turning it on needs an administrator, or a login session of $me's own, and $(tt_sudo_why)."
    tt_hint "Fix, either: have an administrator run   sudo loginctl enable-linger $me"
    tt_hint "         or: log in as $me directly (ssh or the console, not su or sudo) and run   loginctl enable-linger"
    tt_hint "then re-run this installer."
    return 1
  fi
  echo "==> enabling user lingering ($* $lc enable-linger $me) so the terminal survives logout and starts at boot"
  out="$("$@" "$lc" enable-linger "$me" 2>&1)" || rc=$?
  tt_ttyd_linger_on && return 0
  first="$(printf '%s\n' "$out" | sed -n '/./{p;q;}')"
  tt_err "linger is not enabled for $me, and the terminal needs it. The install stops here."
  tt_hint "Without it /run/user/$uid, where the terminal's socket lives, disappears at every logout, and the terminal with it."
  if [ "$rc" != 0 ]; then
    tt_hint "\`$* $lc enable-linger $me\` failed (exit $rc)${first:+: $first}"
    case "$out" in
      *"not been booted with systemd"*) not_booted=1 ;;
    esac
    if [ "$not_booted" = 0 ] && [ ! -d "${TT_SYSTEMD_RUN:-/run/systemd/system}" ]; then not_booted=1; fi
    if [ "$not_booted" = 1 ]; then
      tt_hint "systemd is not running as PID 1, so that command cannot work."
      tt_hint "A container has to boot systemd, or use a virtual machine. Alpine and OpenRC are not supported."
      tt_hint "On WSL 2, add [boot] and systemd=true to /etc/wsl.conf, then restart the distro (wsl --terminate <distro> in Windows)."
    else
      tt_hint "Fix: have someone who can sudo on this box run   sudo loginctl enable-linger $me   then re-run this installer."
    fi
  else
    tt_hint "\`$* $lc enable-linger $me\` exited 0, but linger still reads off ($lc show-user $me -p Linger)."
    tt_hint "Is systemd-logind running? Check: systemctl status systemd-logind   then re-run this installer."
  fi
  return 1
}

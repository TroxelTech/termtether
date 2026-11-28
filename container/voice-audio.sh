# shellcheck shell=bash

TT_VOICE_CMDS="pactl paplay parec arecord"

tt_voice_alsa_pulse() {
  local d
  # shellcheck disable=SC2086  # the default is a glob list on purpose
  for d in ${TT_VOICE_ALSA_DIRS:-/usr/lib/*/alsa-lib /usr/lib64/alsa-lib /usr/lib/alsa-lib}; do
    [ -e "$d/libasound_module_pcm_pulse.so" ] && return 0
  done
  return 1
}

tt_voice_missing() {
  local c out=""
  for c in $TT_VOICE_CMDS; do command -v "$c" >/dev/null 2>&1 || out="$out $c"; done
  tt_voice_alsa_pulse || out="$out alsa-pulse-plugin"
  command -v pulseaudio >/dev/null 2>&1 || command -v pipewire-pulse >/dev/null 2>&1 || out="$out audio-server"
  printf '%s' "${out# }"
}

tt_voice_has_pipewire_pulse() { dpkg-query -W -f='${Status}' pipewire-pulse 2>/dev/null | grep -q 'install ok installed'; }

tt_voice_apt_pkgs() {
  if [ "${1:-0}" = 1 ]; then printf '%s' 'pulseaudio-utils alsa-utils libasound2-plugins'
  else printf '%s' 'pulseaudio pulseaudio-utils alsa-utils libasound2-plugins'; fi
}

tt_voice_autostart_off() {
  sudo systemctl --global disable pulseaudio.service pulseaudio.socket >/dev/null 2>&1 \
    || tt_warn "could not turn off the pulseaudio package's per-login autostart: sudo systemctl --global disable pulseaudio.service pulseaudio.socket"
  systemctl --user disable --now pulseaudio.service pulseaudio.socket >/dev/null 2>&1 || true
}

tt_voice_socket_unit() {
  if command -v pipewire-pulse >/dev/null 2>&1; then printf '%s' pipewire-pulse.socket; else printf '%s' pulseaudio.socket; fi
}

tt_voice_socket_on() {
  local unit
  unit="$(tt_voice_socket_unit)"
  if ! systemctl --user is-enabled --quiet "$unit" 2>/dev/null; then
    systemctl --user enable "$unit" >/dev/null 2>&1 || {
      tt_warn "Claude's /voice tap needs the audio server to start on demand; this did not take: systemctl --user enable --now $unit"
      return 0
    }
  fi
  systemctl --user start "$unit" >/dev/null 2>&1 \
    || tt_warn "could not start the audio server's socket — /voice tap may not find a mic until: systemctl --user start $unit"
  return 0
}

tt_voice_off() { case "$(printf '%s' "${TT_VOICE:-}" | tr '[:upper:]' '[:lower:]')" in 0|off|false|no) return 0 ;; esac; return 1; }

tt_voice_audio_setup() {
  tt_voice_off && return 0
  [ "$(uname -s)" = Linux ] || return 0
  local miss pw=0 had_pa=0 pkgs
  miss="$(tt_voice_missing)"
  if [ -z "$miss" ]; then tt_voice_socket_on; tt_ok "voice audio: ready"; return 0; fi
  if [ -n "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ] && [ -z "${TERMTETHER_YES:-}" ]; then
    tt_hint "voice (🎙) is off on this box until its audio packages are installed — \`${CLI_NAME:-termtether} doctor\` says which."
    return 0
  fi
  if ! command -v apt-get >/dev/null 2>&1; then
    tt_warn "voice (🎙) needs: ${miss}"
    tt_hint "install PulseAudio (pactl, paplay, parec), arecord and ALSA's PulseAudio plugin with your package manager."
    return 0
  fi
  tt_voice_has_pipewire_pulse && pw=1
  command -v pulseaudio >/dev/null 2>&1 && had_pa=1
  pkgs="$(tt_voice_apt_pkgs "$pw")"
  if declare -F tt_sudo_usable >/dev/null && tt_consent_possible && ! tt_sudo_usable; then
    tt_hint "voice (🎙) stays off: it needs audio packages, and $(tt_sudo_why). Optional: the terminal does not need them."
    tt_hint "An administrator can add them:   sudo apt-get install -y ${pkgs}"
    return 0
  fi
  tt_step "voice (audio pass through to the agent) needs these audio packages (installed with apt-get, using sudo):"
  tt_say "      $pkgs"
  [ "$pw" = 0 ] || tt_hint "PipeWire's PulseAudio server is already here, so the pulseaudio daemon is not added."
  if ! tt_consent_pkgs_default_yes "Install them now?"; then
    tt_hint "voice stays off until they are installed. Optional: the terminal does not need them."
    return 0
  fi
  tt_pkg_installing
  tt_pkg_sudo_prime || { tt_hint "voice stays off until they are installed:   sudo apt-get install -y ${pkgs}"; return 0; }
  tt_pkg_apt_argv
  tt_pkg_wait_lock
  # shellcheck disable=SC2086  # pkgs is a word list
  if ! tt_pkg_run "apt-get install (voice audio)" "${TT_PKG_APT[@]}" install $pkgs; then
    tt_warn "the voice audio packages did not install — voice stays off (see the log)."
    return 0
  fi
  case " $pkgs " in *" pulseaudio "*) [ "$had_pa" = 1 ] || tt_voice_autostart_off ;; esac
  tt_voice_socket_on
  tt_ok "voice audio: installed"
  return 0
}

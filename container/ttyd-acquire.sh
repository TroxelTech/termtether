# shellcheck shell=bash disable=SC2034  # TTYD_ACQ and TTYD_ACQ_HOW are read by the caller

tt_ttyd_grade() {
  local b="$1" v
  if [ -z "$b" ] || [ ! -x "$b" ]; then echo absent; return 0; fi
  v="$(tt_ttyd_version "$b" 2>/dev/null)" || v=""
  if [ -z "$v" ] || ! tt_version_ge "$v" "$TT_TTYD_SOCKET_MIN"; then echo broken; return 0; fi
  if ! tt_ttyd_socket_probe "$b"; then echo broken; return 0; fi
  if tt_ttyd_ok "$b"; then echo supported; else echo below-floor; fi
}

tt_ttyd_pick() {
  local c g seen=" " below=""
  TTYD_BIN=""; TTYD_ACQ=none
  while IFS= read -r c; do
    [ -n "$c" ] || continue
    case "$seen" in *" $c "*) continue ;; esac
    seen="$seen$c "
    g="$(tt_ttyd_grade "$c")"
    echo "    ttyd candidate $c: $g$( [ "$g" = absent ] || printf ' (%s)' "$(tt_ttyd_version "$c" 2>/dev/null || echo '?')")"
    case "$g" in
      supported) TTYD_BIN="$c"; TTYD_ACQ=supported; return 0 ;;
      below-floor) [ -n "$below" ] || below="$c" ;;
    esac
  done <<EOF
$(tt_acq_candidates)
EOF
  if [ -n "$below" ]; then TTYD_BIN="$below"; TTYD_ACQ="below-floor"; fi
  return 1
}

tt_ttyd_acquire() {
  local offer have
  TTYD_ACQ_HOW=""
  echo "==> ttyd (need >= ${TT_TTYD_FLOOR}, serving a Unix socket)"
  if tt_ttyd_pick; then
    TTYD_ACQ_HOW=found
    echo "    ttyd: $(tt_ttyd_version "$TTYD_BIN") already on this box [$TTYD_BIN]"
    return 0
  fi
  if tt_acq_pkg && tt_ttyd_pick; then
    TTYD_ACQ_HOW=package
    tt_ok "ttyd $(tt_ttyd_version "$TTYD_BIN") from the package manager [$TTYD_BIN]"
    return 0
  fi
  if [ -n "$TTYD_BIN" ]; then have="ttyd $(tt_ttyd_version "$TTYD_BIN" 2>/dev/null || echo '?') [$TTYD_BIN] is below the ${TT_TTYD_FLOOR} floor"
  else have="this box has no ttyd at or above ${TT_TTYD_FLOOR} that can serve the terminal's Unix socket"; fi
  if offer="$(tt_acq_offer)"; then
    tt_step "$have."
    tt_say "      $offer"
    if tt_consent_fetch "Fetch it now?"; then
      if tt_acq_fetch && tt_ttyd_pick; then
        TTYD_ACQ_HOW=fetched
        tt_ok "ttyd $(tt_ttyd_version "$TTYD_BIN") fetched and verified [$TTYD_BIN]"
        return 0
      fi
      tt_warn "the fetch did not produce a working ttyd (see the log: ${TT_INSTALL_LOG:-})."
      tt_ttyd_pick || true
    else
      echo "    ttyd: not fetched (no consent)"
    fi
  else
    tt_step "$have."
  fi
  if [ "$TTYD_ACQ" = below-floor ]; then
    TTYD_ACQ_HOW=kept
    tt_warn "using ttyd $(tt_ttyd_version "$TTYD_BIN") [$TTYD_BIN]: it serves the terminal's socket, but it is below the ${TT_TTYD_FLOOR} floor — a version this project has not run."
    tt_acq_manual
    if tt_acq_offer >/dev/null; then
      tt_hint "Or let termtether fetch a supported one: re-run ${TT_ACQ_RERUN:-the installer} and answer y (or set TERMTETHER_YES=1)."
    fi
    return 0
  fi
  TTYD_BIN=""; TTYD_ACQ=none
  return 1
}

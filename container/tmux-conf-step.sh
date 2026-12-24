# shellcheck shell=bash
tt_tmux_conf_step() {
  local platform="$1" home="$2" ledger="$3" node="$4" mb="$5" problem did err errf
  problem="$(tt_conf_home_problem "$home")"
  if [ -n "$problem" ]; then
    echo "==> NOT writing ~/.tmux.conf: ${problem}."
    echo "    tmux would run a broken or hijacked command from it. tmux keeps its own defaults (no session persistence)."
    tt_outside_tmux_note "$ledger" refused "$home/.tmux.conf"
    return 0
  fi
  if [ -f "$home/.tmux.conf" ] && ! grep -q '^# termtether-tmux-conf [0-9]' "$home/.tmux.conf" \
    && { [ "$(tt_outside_state "$ledger" tmux-conf)" = linked ] || [ -f "$home/.tmux/termtether.linked" ]; } \
    && ! grep -q '^[[:space:]]*source-file.*\.tmux/termtether\.conf' "$home/.tmux.conf"; then
    echo "==> keeping ~/.tmux.conf without termtether's source-file line (you removed it)"
    return 0
  fi
  errf="$(mktemp)" || errf=/dev/null
  if ! did="$("$node" "$mb/tmux-conf-install.mjs" "$platform" "$home" 2>"$errf")"; then
    err="$(cat "$errf" 2>/dev/null || true)"
    [ "$errf" = /dev/null ] || rm -f "$errf"
    tt_warn "could not write the tmux config: ${err:-no reason given}. tmux runs without session persistence."
    return 0
  fi
  [ "$errf" = /dev/null ] || rm -f "$errf"
  case "$did" in
    wrote) echo "==> wrote ~/.tmux.conf: it loads termtether's ~/.tmux/termtether.conf" ;;
    upgraded) echo "==> moved the stock ~/.tmux.conf to v4: it now loads ~/.tmux/termtether.conf (any line you added is kept, above it; the old file is ~/.tmux.conf.pre-termtether, or ~/.tmux.conf.pre-termtether-4 (-4.1, … if that is taken) when that held an earlier one)" ;;
    linked) echo "==> linked your ~/.tmux.conf to termtether's: a line at its bottom loads ~/.tmux/termtether.conf, which leaves out every option your file sets (yours still win)" ;;
    kept-linked) echo "==> keeping ~/.tmux.conf (it already loads ~/.tmux/termtether.conf, which is refreshed)" ;;
    *) did=kept; echo "==> keeping ~/.tmux.conf (it already loads ~/.tmux/termtether.conf, which is refreshed)" ;;
  esac
  tt_outside_tmux_note "$ledger" "$did" "$home/.tmux.conf"
}

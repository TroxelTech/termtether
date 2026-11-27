#!/usr/bin/env bash
set -euo pipefail

SRC="${TT_SRC:-$(cd "$(dirname "$0")" && pwd)}"
# shellcheck source=ui.sh
. "$SRC/ui.sh"
tt_ui_init "termtether helper scripts"
trap 'tt_ui_on_exit $?' EXIT
# shellcheck source=helper-version.sh
. "$SRC/helper-version.sh"
BIN_DIR="${TT_BIN_DIR:-$HOME/.local/bin}"
TMUX_DIR="${TT_TMUX_DIR:-$HOME/.tmux}"
HOOK_DIR="${TT_CLAUDE_HOOK_DIR:-$HOME/.claude/hooks}"

install -d "$BIN_DIR" "$TMUX_DIR"

VER="$(tt_src_version "$SRC")"

tt_install_helper 0755 "$SRC/termtether-attach.sh" "$BIN_DIR/termtether-attach" "$VER"
tt_install_helper 0755 "$SRC/termtether-title-watch.sh" "$BIN_DIR/termtether-title-watch" "$VER"
tt_install_helper 0644 "$SRC/termtether-shell-hook.sh" "$BIN_DIR/termtether-shell-hook" "$VER"
tt_install_helper 0755 "$SRC/termtether-resurrect-save.sh" "$TMUX_DIR/termtether-resurrect-save.sh" "$VER"
tt_install_helper 0755 "$SRC/termtether-resurrect-restore.sh" "$TMUX_DIR/termtether-resurrect-restore.sh" "$VER"
if [ "${TT_INSTALL_CLAUDE_HOOK:-}" = 1 ] || [ -e "$HOOK_DIR/claude-tmux-title.sh" ]; then
  install -d "$HOOK_DIR"
  tt_install_helper 0755 "$SRC/claude-tmux-title.sh" "$HOOK_DIR/claude-tmux-title.sh" "$VER"
fi

rm -f "${TMPDIR:-/tmp}/termtether-attach-$(id -u).lock" 2>/dev/null || true

tt_helper_kept_report
echo "==> helper scripts refreshed ($BIN_DIR, $TMUX_DIR, $HOOK_DIR)"

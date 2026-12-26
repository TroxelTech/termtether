#!/usr/bin/env bash
set -euo pipefail

if [ "$(id -u)" = 0 ]; then
  echo "termtether: run this as the user the agent should run as — NOT root." >&2
  echo "  It will 'sudo' only for package install + boot-linger. On a root-only box, create a user" >&2
  echo "  first (e.g. 'adduser me && usermod -aG sudo me', then 'su - me') and re-run." >&2
  exit 1
fi

NODE_MAJOR="${NODE_MAJOR:-22}"

BIN_DIR="$HOME/.local/bin"
UNIT_DIR="$HOME/.config/systemd/user"
CONFIG_DIR="$HOME/.config/termtether"
SRC="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=product.sh
. "$SRC/product.sh"
# shellcheck source=ui.sh
. "$SRC/ui.sh"
# shellcheck source=ttyd-socket.sh
. "$SRC/ttyd-socket.sh"
# shellcheck source=linger.sh
. "$SRC/linger.sh"
# shellcheck source=pkg-run.sh
. "$SRC/pkg-run.sh"
# shellcheck source=consent.sh
. "$SRC/consent.sh"
# shellcheck source=outside-changes.sh
. "$SRC/outside-changes.sh"
# shellcheck source=sudo-probe.sh
. "$SRC/sudo-probe.sh"
# shellcheck source=node-dist.sh
. "$SRC/node-dist.sh"
# shellcheck source=ttyd-acquire.sh
. "$SRC/ttyd-acquire.sh"
# shellcheck source=ttyd-pin.sh
. "$SRC/ttyd-pin.sh"
# shellcheck source=voice-audio.sh
. "$SRC/voice-audio.sh"
# shellcheck source=wsl.sh
. "$SRC/wsl.sh"
tt_linux_systemd_preflight || exit 1
tt_wsl_preflight "$HOME" "$BIN_DIR" "$CONFIG_DIR" "$SRC" || exit 1
tt_ui_init "termtether base runtime"
trap 'tt_ui_on_exit $?' EXIT
install -d "$BIN_DIR" "$UNIT_DIR" "$CONFIG_DIR"
tt_harden_config "$CONFIG_DIR"   # the shared prod dir was created here with NO chmod — 755 on every umask-002 box

PRODUCT="${TT_PRODUCT:-$(tt_product_from_base "${RELAY_BASE_DOMAIN:-termtether.io}")}"
TERM_UNIT_NAME="$(tt_term_unit "$PRODUCT")"
TTYD_SOCK="$(tt_ttyd_socket_linux "" "$PRODUCT")"
if ! TTYD_SOCK_WHY="$(tt_ttyd_socket_reason "$TTYD_SOCK")"; then
  tt_err "$TTYD_SOCK_WHY"
  exit 1
fi

if [ -e /etc/systemd/system/termtether-term.service ]; then
  tt_err "a SYSTEM install already exists (/etc/systemd/system/termtether-term.service)."
  tt_hint "This installer now uses per-user services. Remove the old system units + the"
  tt_hint "/etc/sudoers.d/90-* grant first, or install on a fresh box."
  exit 1
fi

node_major() { command -v node >/dev/null && node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

have_all() { for c in "$@"; do command -v "$c" >/dev/null 2>&1 || return 1; done; return 0; }
confirm_pkgs() {   # $1 = manager label, rest = package list
  local mgr="$1"; shift
  tt_step "termtether needs these system packages (installed with ${mgr}, using sudo):"
  tt_say "      $*"
  tt_hint "already-installed packages are skipped by the package manager."
  tt_consent_pkgs "Install these now?" && return 0
  local miss
  miss="$(setup_missing)"
  if [ -n "$miss" ]; then
    tt_err "nothing was installed, and the terminal cannot be set up without: ${miss}"
    tt_hint "Re-run the setup command from your dashboard, or:"
    tt_hint "    curl --proto '=https' --tlsv1.2 -fsSL https://${RELAY_BASE_DOMAIN:-termtether.io}/install | TERMTETHER_YES=1 bash"
    tt_hint "Or run that installer from a terminal and answer y."
    exit 1
  fi
  if [ -n "$(tt_prereq_missing "$BIN_DIR")" ]; then
    tt_hint "no packages installed. Optional extras (ripgrep, htop, shellcheck) are skipped."
  else
    tt_hint "no packages installed — what the terminal needs is already here."
  fi
  return 1
}
pkgs_without_sudo() {
  local c miss=""
  for c in $NEED_CMDS; do command -v "$c" >/dev/null 2>&1 || miss="$miss $c"; done
  miss="${miss# }"
  if [ -n "$miss" ]; then
    tt_err "the terminal needs system packages that only an administrator can install here: ${miss}"
    tt_hint "Why: $(tt_sudo_why)."
    tt_hint "Have an administrator run:   $(tt_sudo_admin_pkg_cmd $miss)"
    tt_ttyd_linger_on || tt_hint "and, for the terminal to outlive your logins:   sudo loginctl enable-linger $(id -un)"
    if ! declare -F tt_node_dist_supported >/dev/null || tt_node_dist_supported; then
      tt_hint "then re-run this installer. Node.js and ttyd need no administrator: termtether can install both without root."
    else
      tt_hint "then re-run this installer. ttyd needs no administrator. Node.js may: termtether cannot install it without root here, because ${TT_NODE_DIST_WHY}."
    fi
    exit 1
  fi
  tt_warn "not installing system packages: $(tt_sudo_why)."
  tt_hint "The terminal has what it needs (${NEED_CMDS}). Optional extras (ripgrep, htop, shellcheck) are skipped."
}
setup_missing() {
  local m c kept=""
  m="$(tt_prereq_missing "$BIN_DIR" $NEED_CMDS)"
  for c in $m; do
    [ "$c" = ttyd ] || kept="$kept $c"
  done
  m="${kept# }"
  [ "$(node_major)" -ge 18 ] || m="Node.js>=18${m:+ $m}"
  printf '%s' "$m"
}

say_installing() {
  tt_pkg_installing
}

tmux_kept() {
  local v
  v="$(tt_tmux_version "$BIN_DIR/tmux")" || return 1
  [[ "$v" =~ ^[0-9]+\.[0-9]+[a-z]?$ ]] || return 1
  tt_version_ge "$v" "$TT_TMUX_FLOOR" || return 1
  printf '%s' "$BIN_DIR/tmux"
}
tmux_resolve() {
  local p
  tmux_kept && return 0
  for p in /opt/homebrew/bin/tmux /home/linuxbrew/.linuxbrew/bin/tmux /usr/local/bin/tmux /snap/bin/tmux /usr/bin/tmux; do
    [ -x "$p" ] && { printf '%s' "$p"; return 0; }
  done
  p="$(command -v tmux)" || return 1
  [ "$p" != "$BIN_DIR/tmux" ] || return 1   # an unkeepable built binary is not reached through PATH either
  printf '%s' "$p"
}

NEED_CMDS="curl git tmux jq"

pkg_install() {
  local label="$1"; shift
  # shellcheck disable=SC2086  # PKGS is a word list
  tt_pkg_run "$label" "$@" $PKGS || exit 1
}
pkgs_install() {
  if declare -F tt_sudo_usable >/dev/null && tt_consent_possible && ! tt_sudo_usable; then pkgs_without_sudo; return 0; fi
  if command -v apt-get >/dev/null; then
    PKGS="curl ca-certificates git tmux jq htop ripgrep less locales shellcheck"
    confirm_pkgs "apt-get" $PKGS || return 0
    say_installing
    tt_pkg_sudo_prime || { pkgs_without_sudo; return 0; }
    tt_pkg_apt_argv
    tt_pkg_run "apt-get update" "${TT_PKG_APT[@]}" update || exit 1
    pkg_install "apt-get install" "${TT_PKG_APT[@]}" install
    sudo locale-gen en_US.UTF-8 || tt_warn "locale-gen en_US.UTF-8 failed — continuing (see the log)."
  elif command -v dnf >/dev/null; then
    PKGS="git curl tmux jq htop less which ca-certificates tar gzip"
    confirm_pkgs "dnf" $PKGS || return 0
    say_installing
    tt_pkg_sudo_prime || { pkgs_without_sudo; return 0; }
    tt_pkg_run "dnf install" sudo dnf install -y --setopt=strict=0 $PKGS || exit 1
  elif command -v pacman >/dev/null; then
    PKGS="git curl tmux nodejs npm jq htop less ca-certificates"
    confirm_pkgs "pacman" $PKGS || return 0
    say_installing
    tt_pkg_sudo_prime || { pkgs_without_sudo; return 0; }
    tt_pkg_run -q "pacman keyring" sudo pacman -Sy --noconfirm --needed archlinux-keyring || tt_warn "archlinux-keyring refresh failed — continuing (see the log)."
    PKG_FAILED=""
    for p in $PKGS; do tt_pkg_run -q "pacman install $p" sudo pacman -S --noconfirm --needed "$p" || PKG_FAILED="$PKG_FAILED $p"; done
    [ -z "$PKG_FAILED" ] || { tt_err "required packages missing:$PKG_FAILED"; tt_hint "see the log: $TT_INSTALL_LOG"; exit 1; }
  elif command -v apk >/dev/null; then
    PKGS="bash git curl tmux nodejs npm jq htop less ca-certificates tar"
    confirm_pkgs "apk" $PKGS || return 0
    say_installing
    tt_pkg_sudo_prime || { pkgs_without_sudo; return 0; }
    pkg_install "apk add" sudo apk add --no-cache
  elif command -v zypper >/dev/null; then
    PKGS="git curl tmux jq htop less ca-certificates tar gzip nodejs npm"
    confirm_pkgs "zypper" $PKGS || return 0
    say_installing
    tt_pkg_sudo_prime || { pkgs_without_sudo; return 0; }
    pkg_install "zypper install" sudo zypper --non-interactive install -y
  else
    echo "termtether: unsupported distro (need apt/dnf/pacman/apk/zypper). Install tmux+node yourself." >&2; exit 1
  fi
}
if have_all $NEED_CMDS && [ "$(node_major)" -ge 18 ]; then
  tt_ok "system packages already present — nothing to install."
else
  pkgs_install
fi

tt_acq_candidates() { printf '%s\n' "$BIN_DIR/ttyd"; command -v ttyd 2>/dev/null || true; }
echo "==> ttyd (termtether's pinned ${TTYD_PIN_VERSION}, serving a Unix socket)"
TTYD_BIN=""
TTYD_PIN_RC=0
tt_ttyd_pin_ensure "$BIN_DIR" "$SRC/ttyd" || TTYD_PIN_RC=$?
if [ "$TTYD_PIN_RC" = 0 ] && [ "$(tt_ttyd_grade "$BIN_DIR/ttyd")" = supported ]; then
  TTYD_BIN="$BIN_DIR/ttyd"
  tt_ok "ttyd $(tt_ttyd_version "$TTYD_BIN"): termtether's pinned build [$TTYD_BIN]"
else
  case "$TTYD_PIN_RC" in
    0) tt_warn "the pinned ttyd [$BIN_DIR/ttyd] cannot serve the terminal's Unix socket on this box." ;;
    1) tt_warn "this release has no usable pinned ttyd ${TTYD_PIN_VERSION} for $(uname -m); looking for one on this box." ;;
    2) tt_say "  ttyd: termtether has no pinned build for $(uname -m); looking for one on this box." ;;
  esac
  if tt_ttyd_pick || [ "$TTYD_ACQ" = below-floor ]; then
    [ "$TTYD_ACQ" = supported ] || tt_warn "using ttyd $(tt_ttyd_version "$TTYD_BIN") [$TTYD_BIN]: it serves the terminal's socket, but it is below the ${TT_TTYD_FLOOR} floor — a version this project has not run."
    tt_ok "ttyd $(tt_ttyd_version "$TTYD_BIN") [$TTYD_BIN]"
  else
    tt_err "no ttyd on this box can serve the terminal (need >= ${TT_TTYD_SOCKET_MIN} with Unix-socket support; ${TT_TTYD_FLOOR} or newer is supported)."
    if [ "$TTYD_PIN_RC" = 2 ]; then
      tt_hint "There is no pinned build for $(uname -m). Install ttyd >= ${TT_TTYD_FLOOR} (a release from https://github.com/tsl0922/ttyd/releases) and re-run."
    else
      tt_hint "Install termtether from its release (curl … /install), which carries the pinned ttyd ${TTYD_PIN_VERSION}, or install ttyd >= ${TT_TTYD_FLOOR} and re-run."
    fi
    exit 1
  fi
fi

echo "==> tmux"
TMUX_BIN="$(tmux_resolve || true)"
if [ -z "$TMUX_BIN" ]; then
  tt_warn "no tmux found — the terminal cannot start without one."
  tt_hint "Install your distro's tmux package (or brew install tmux) and re-run."
elif tt_tmux_ok "$TMUX_BIN"; then
  echo "    tmux: $(tt_tmux_version "$TMUX_BIN") [$TMUX_BIN]"
else
  tt_hint "tmux $(tt_tmux_version "$TMUX_BIN" 2>/dev/null || echo '?') [$TMUX_BIN] predates a crash fix in ${TT_TMUX_FLOOR}. Settings -> Updates explains; brew install tmux is the simple fix."
fi

if tt_ttyd_pin_current "$TTYD_BIN"; then TTYD_SOURCE=pinned; else TTYD_SOURCE=host; fi
printf '{"tmux":{"path":"%s","version":"%s","floor":"%s"},"ttyd":{"path":"%s","version":"%s","source":"%s","floor":"%s","pin":"%s"}}\n' \
  "$TMUX_BIN" "$(tt_tmux_version "$TMUX_BIN" 2>/dev/null || echo unknown)" "$TT_TMUX_FLOOR" \
  "$TTYD_BIN" "$(tt_ttyd_version "$TTYD_BIN" 2>/dev/null || echo unknown)" "$TTYD_SOURCE" \
  "$TT_TTYD_FLOOR" "$TTYD_PIN_VERSION" > "$CONFIG_DIR/deps.json"
tt_harden_config "$CONFIG_DIR"

# shellcheck source=node-runtime.sh
. "$SRC/node-runtime.sh"
tt_setup_on_exit() { tt_node_path_cleanup; tt_ui_on_exit "$1"; }
trap 'tt_setup_on_exit $?' EXIT
echo "==> Node.js (want ${NODE_MAJOR}, need >= ${TT_NODE_FLOOR})"
tt_node_ensure "$NODE_MAJOR" || exit 1
echo "    node $(node --version), npm $(npm --version 2>&1), ttyd $(tt_ttyd_version "$TTYD_BIN" 2>/dev/null || echo unknown) [$TTYD_BIN]"

TT_OUTSIDE_LEDGER="$CONFIG_DIR/outside-changes.tsv"
if [ -z "$(tt_outside_block)" ]; then tt_outside_preview linux; fi
tt_outside_agent_clis "$TT_OUTSIDE_LEDGER"

echo "==> tmux config + session persistence (resurrect + continuum) for $USER"
install -d "$HOME/.tmux/plugins" "$HOME/.local/share/tmux/resurrect"
if command -v git >/dev/null; then
  TT_PLUGIN_NEW=""
  TT_PLUGIN_FAIL=""
  for repo in tmux-resurrect tmux-continuum; do
    dest="$HOME/.tmux/plugins/$repo"
    if [ -d "$dest/.git" ]; then
      tt_clone_pinned "https://github.com/tmux-plugins/$repo" "$dest" "$(tt_tmux_plugin_pin "$repo")" \
        || TT_PLUGIN_FAIL="$TT_PLUGIN_FAIL $repo"
    elif tt_clone_pinned "https://github.com/tmux-plugins/$repo" "$dest" "$(tt_tmux_plugin_pin "$repo")"; then
      plugin_origin="$(git -C "$dest" remote get-url origin 2>/dev/null || true)"
      plugin_commit="$(git -C "$dest" rev-parse HEAD 2>/dev/null || true)"
      tt_outside_plugin_cloned "$TT_OUTSIDE_LEDGER" "$repo" "$plugin_origin" "$plugin_commit"
      TT_PLUGIN_NEW="$TT_PLUGIN_NEW $repo"
    else
      echo "    $repo: skipped (pinned clone failed)"
      TT_PLUGIN_FAIL="$TT_PLUGIN_FAIL $repo"
    fi
  done
  tt_outside_plugins_note "$TT_OUTSIDE_LEDGER" "$TT_PLUGIN_NEW" "$TT_PLUGIN_FAIL"
else
  echo "    skipped: git unavailable (session persistence plugins not installed)"
  tt_outside_plugins_nogit "$TT_OUTSIDE_LEDGER"
fi

tt_outside_hook_decide "$HOME" "$TT_OUTSIDE_LEDGER"
if [ "$TT_OUTSIDE_HOOK_MODE" = skip ]; then
  export TT_INSTALL_CLAUDE_HOOK=0
else
  export TT_INSTALL_CLAUDE_HOOK=1
fi

if [ "$TT_OUTSIDE_HOOK_MODE" != skip ]; then
echo "==> Claude title sync (tmux window name <-> conversation) + SessionStart hook"

SETTINGS="$HOME/.claude/settings.json"
install -d "$HOME/.claude"
[ -f "$SETTINGS" ] || echo '{}' > "$SETTINGS"
tmp="$(mktemp)"
jq --arg cmd "$HOME/.claude/hooks/claude-tmux-title.sh" \
  --arg clear '[ -n "${TMUX:-}" ] && [ -n "${TMUX_PANE:-}" ] && tmux set-option -p -u -t "$TMUX_PANE" @tt_agent >/dev/null 2>&1 || true' \
  --arg oldclear 'tmux set-option -p -u @tt_agent >/dev/null 2>&1 || true' '
  .hooks = (.hooks // {}) |
  .hooks.SessionStart = (.hooks.SessionStart // []) |
  (.hooks.SessionStart | any(.hooks[]?.command == $cmd)) as $present |
  if $present then . else .hooks.SessionStart += [{"hooks":[{"type":"command","command":$cmd}]}] end |
  .hooks.SessionEnd = [
    (.hooks.SessionEnd // [])[]
    | select([.hooks[]?.command] | index($oldclear) | not)
  ] |
  (.hooks.SessionEnd | any(.hooks[]?.command == $clear)) as $cend |
  if $cend then . else .hooks.SessionEnd += [{"hooks":[{"type":"command","command":$clear}]}] end
' "$SETTINGS" > "$tmp" && mv "$tmp" "$SETTINGS"
if [ "$TT_OUTSIDE_HOOK_MODE" = merge ]; then
  tt_outside_record "$TT_OUTSIDE_LEDGER" claude-hook merged \
    "remove the SessionStart command $HOME/.claude/hooks/claude-tmux-title.sh from ~/.claude/settings.json, and delete $HOME/.claude/hooks/claude-tmux-title.sh"
  tt_notice note "Added a SessionStart hook to ~/.claude/settings.json." \
    "Undo: remove that hook, and delete ~/.claude/hooks/claude-tmux-title.sh"
fi
fi

. "$SRC/tmux-conf-safety.sh"
# shellcheck source=tmux-conf-step.sh
. "$SRC/tmux-conf-step.sh"
tt_tmux_conf_step linux "$HOME" "$TT_OUTSIDE_LEDGER" "${NODE_BIN:-node}" "$SRC/mobilebar"


echo "==> user systemd unit: ttyd serving tmux on $TTYD_SOCK (no TCP port)"
TERM_UNIT="$UNIT_DIR/$TERM_UNIT_NAME"
tt_linux_term_unit "$TTYD_BIN" "$TTYD_SOCK" "$PRODUCT" > "$TERM_UNIT.new"
if cmp -s "$TERM_UNIT.new" "$TERM_UNIT"; then TERM_UNIT_CHANGED=""; else TERM_UNIT_CHANGED=1; fi
mv -f "$TERM_UNIT.new" "$TERM_UNIT"

tt_linger_ensure sudo || exit 1
tt_user_manager_ready || exit 1
TERM_WAS_ACTIVE=""
systemctl --user is-active --quiet "$TERM_UNIT_NAME" 2>/dev/null && TERM_WAS_ACTIVE=1
systemctl --user daemon-reload
systemctl --user enable --now "$TERM_UNIT_NAME"
if [ -n "$TERM_UNIT_CHANGED" ] && [ -n "$TERM_WAS_ACTIVE" ]; then
  echo "==> restarting the terminal onto the new unit ($TTYD_BIN)"
  systemctl --user restart "$TERM_UNIT_NAME" || true
fi
tt_harden_config "$CONFIG_DIR"

if tt_ttyd_socket_answers "$TTYD_SOCK" 100; then
  tt_ok "terminal is up (user service $TERM_UNIT_NAME, listening on $TTYD_SOCK)"
else
  tt_notice action "the terminal is not answering on $TTYD_SOCK yet." \
    "systemctl --user status ${TERM_UNIT_NAME%.service}; journalctl --user -u ${TERM_UNIT_NAME%.service}"
fi

TT_PRODUCT="$PRODUCT" TT_SRC="$SRC" TT_BIN_DIR="$BIN_DIR" bash "$SRC/install-helpers.sh"

tt_voice_audio_setup || true

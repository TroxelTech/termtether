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
    tt_hint "no packages installed. Optional extras (build tools, python3, ripgrep, htop, shellcheck) are skipped."
    tt_hint "ttyd was not installed from the package manager. The pinned fetch is next, and it needs no root."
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
  tt_hint "The terminal has what it needs (${NEED_CMDS}). Optional extras (build tools, python3, ripgrep, htop, shellcheck) are skipped."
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
  tt_say ""
  tt_say "  installing — this can take a few minutes, nothing to do but wait…"
  tt_hint "package output goes to the log; a progress line appears here every ${TT_PKG_HEARTBEAT:-10}s."
  tt_ttyd_pkg_pending "${TTYD_PKG_BEFORE:-yes}"
}

sha256_of() {
  if   command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  elif command -v shasum    >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  else return 1; fi
}

TTYD_PIN_VERSION=1.7.7

ttyd_pin_sha() {
  case "${1:-$(uname -m)}" in
    x86_64)  echo 8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55 ;;
    aarch64) echo b38acadd89d1d396a0f5649aa52c539edbad07f4bc7348b27b4f4b7219dd4165 ;;
    *) return 1 ;;
  esac
}

install_ttyd_static() {
  local v="$TTYD_PIN_VERSION" arch sha tmp got; arch="$(uname -m)"
  sha="$(ttyd_pin_sha "$arch")" || {
    echo "    ttyd: no pinned hash for arch '$arch' — install ttyd via your package manager and re-run." >&2; return 1; }
  echo "    ttyd: host package is $(tt_ttyd_version 2>/dev/null || echo 'absent'), floor is ${TT_TTYD_FLOOR} — fetching static ${arch} binary v${v} -> $BIN_DIR/ttyd"
  tmp="$(mktemp)"
  curl --proto '=https' --tlsv1.2 -fsSL "https://github.com/tsl0922/ttyd/releases/download/${v}/ttyd.${arch}" -o "$tmp" || { echo "termtether: ttyd download failed" >&2; rm -f "$tmp"; return 1; }
  got="$(sha256_of "$tmp")" || { echo "termtether: no sha256 tool available to verify ttyd — refusing an unverified binary." >&2; rm -f "$tmp"; return 1; }
  if [ "$got" != "$sha" ]; then echo "termtether: ttyd SHA256 mismatch (got $got, want $sha) — refusing a possibly-tampered binary." >&2; rm -f "$tmp"; return 1; fi
  install -m 0755 "$tmp" "$BIN_DIR/ttyd" || { rm -f "$tmp"; return 1; }
  rm -f "$tmp"
  tt_ttyd_ok "$BIN_DIR/ttyd" || {
    echo "termtether: fetched ttyd reports $(tt_ttyd_version "$BIN_DIR/ttyd" 2>/dev/null || echo '?'), below the ${TT_TTYD_FLOOR} floor" >&2
    return 1
  }
  echo "    ttyd: SHA256 verified ✓ ($(tt_ttyd_version "$BIN_DIR/ttyd"))"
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

TTYD_PKG_BEFORE="$(tt_ttyd_pkg_before)"
TTYD_PKG_CARRIED=""; if tt_ttyd_pkg_mark_has package_pending_by; then TTYD_PKG_CARRIED=1; fi
tt_setup_early_exit() { tt_ttyd_pkg_exit "${TTYD_PKG_BEFORE:-yes}" "${TTYD_PKG_CARRIED:-}" >/dev/null 2>&1 || true; tt_ui_on_exit "$1"; }
trap 'tt_setup_early_exit $?' EXIT

NEED_CMDS="curl git tmux jq"
OPTIONAL_PKGS="ttyd"

required_pkgs() { local p out=""; for p in "$@"; do case " $OPTIONAL_PKGS " in *" $p "*) ;; *) out="$out $p" ;; esac; done; printf '%s' "${out# }"; }
optional_in() { local p out=""; for p in "$@"; do case " $OPTIONAL_PKGS " in *" $p "*) out="$out $p" ;; esac; done; printf '%s' "${out# }"; }

pkg_install() {
  local label="$1"; shift
  local req opt
  # shellcheck disable=SC2086  # PKGS is a word list
  tt_pkg_run -q "$label" "$@" $PKGS && return 0
  # shellcheck disable=SC2086
  req="$(required_pkgs $PKGS)"; opt="$(optional_in $PKGS)"
  if [ -n "${TT_PKG_TIMED_OUT:-}" ] || [ -z "$opt" ]; then tt_pkg_report "$label"; exit 1; fi
  tt_warn "$label failed (exit ${TT_PKG_RC}) — retrying without ${opt}; ttyd is sorted out below."
  [ -z "${PKG_BEFORE_RETRY:-}" ] || "$PKG_BEFORE_RETRY"
  # shellcheck disable=SC2086
  tt_pkg_run "$label (without ${opt})" "$@" $req || exit 1
}
pkgs_install() {
  if declare -F tt_sudo_usable >/dev/null && tt_consent_possible && ! tt_sudo_usable; then pkgs_without_sudo; return 0; fi
  if command -v apt-get >/dev/null; then
    PKGS="curl ca-certificates git tmux build-essential python3 python3-dev pkg-config jq htop ripgrep less locales shellcheck ttyd"
    confirm_pkgs "apt-get" $PKGS || return 0
    say_installing
    tt_pkg_sudo_prime || { pkgs_without_sudo; return 0; }
    tt_pkg_apt_argv
    tt_pkg_wait_lock
    tt_pkg_run "apt-get update" "${TT_PKG_APT[@]}" update || exit 1
    PKG_BEFORE_RETRY=tt_pkg_wait_lock pkg_install "apt-get install" "${TT_PKG_APT[@]}" install
    sudo locale-gen en_US.UTF-8 || tt_warn "locale-gen en_US.UTF-8 failed — continuing (see the log)."
  elif command -v dnf >/dev/null; then
    PKGS="git curl tmux gcc gcc-c++ make python3 pkgconf-pkg-config jq htop less which ca-certificates tar gzip ttyd"
    confirm_pkgs "dnf" $PKGS || return 0
    say_installing
    tt_pkg_sudo_prime || { pkgs_without_sudo; return 0; }
    tt_pkg_run "dnf install" sudo dnf install -y --setopt=strict=0 $PKGS || exit 1
  elif command -v pacman >/dev/null; then
    PKGS="git curl tmux nodejs npm base-devel python jq htop less ca-certificates ttyd"
    confirm_pkgs "pacman" $PKGS || return 0
    say_installing
    tt_pkg_sudo_prime || { pkgs_without_sudo; return 0; }
    tt_pkg_run -q "pacman keyring" sudo pacman -Sy --noconfirm --needed archlinux-keyring || tt_warn "archlinux-keyring refresh failed — continuing (see the log)."
    PKG_FAILED=""
    for p in $PKGS; do tt_pkg_run -q "pacman install $p" sudo pacman -S --noconfirm --needed "$p" || PKG_FAILED="$PKG_FAILED $p"; done
    # shellcheck disable=SC2086
    PKG_REQ_FAILED="$(required_pkgs $PKG_FAILED)"
    [ -z "$PKG_FAILED" ] || { tt_warn "pacman could not install:$PKG_FAILED"; tt_hint "see the log: $TT_INSTALL_LOG"; }
    [ -z "$PKG_REQ_FAILED" ] || { tt_err "required packages missing: $PKG_REQ_FAILED"; exit 1; }
  elif command -v apk >/dev/null; then
    PKGS="bash git curl tmux nodejs npm build-base python3 jq htop less ca-certificates tar ttyd"
    confirm_pkgs "apk" $PKGS || return 0
    say_installing
    tt_pkg_sudo_prime || { pkgs_without_sudo; return 0; }
    pkg_install "apk add" sudo apk add --no-cache
  elif command -v zypper >/dev/null; then
    PKGS="git curl tmux gcc gcc-c++ make python3 jq htop less ca-certificates tar gzip ttyd nodejs npm"
    confirm_pkgs "zypper" $PKGS || return 0
    say_installing
    tt_pkg_sudo_prime || { pkgs_without_sudo; return 0; }
    pkg_install "zypper install" sudo zypper --non-interactive install -y
  else
    echo "termtether: unsupported distro (need apt/dnf/pacman/apk/zypper). Install ttyd+tmux+node yourself." >&2; exit 1
  fi
}
if have_all $NEED_CMDS && { tt_ttyd_ok "$BIN_DIR/ttyd" || tt_ttyd_ok; } && [ "$(node_major)" -ge 18 ]; then
  tt_ok "system packages already present — nothing to install."
else
  TTYD_PKG_TRIED=1   # ttyd is on every list below: that was step 2 for it, and ttyd-acquire.sh need not ask again
  pkgs_install
  tt_ttyd_pkg_settle "$TTYD_PKG_BEFORE" || true   # recorded at once as termtether's
fi

ttyd_pkg_install() {
  local mgr argv=()
  for mgr in apt-get dnf pacman apk zypper ""; do [ -n "$mgr" ] && command -v "$mgr" >/dev/null && break; done
  case "$mgr" in
    apt-get) ;;   # its argv needs the sudo prime first: tt_pkg_apt_argv, below
    dnf)     argv=(sudo dnf install -y) ;;
    pacman)  argv=(sudo pacman -S --noconfirm --needed) ;;
    apk)     argv=(sudo apk add --no-cache) ;;
    zypper)  argv=(sudo zypper --non-interactive install -y) ;;
    *) return 1 ;;
  esac
  if declare -F tt_sudo_usable >/dev/null && tt_consent_possible && ! tt_sudo_usable; then
    tt_say "  ttyd: not from ${mgr}: $(tt_sudo_why). termtether's own pinned, verified ttyd is next."
    return 1
  fi
  tt_step "termtether would install or upgrade ttyd with ${mgr} (using sudo):"
  tt_say "      ttyd"
  tt_consent_pkgs "Install it now?" || { echo "    ttyd: package install declined"; return 1; }
  say_installing
  tt_pkg_sudo_prime || return 1
  if [ "$mgr" = apt-get ]; then tt_pkg_apt_argv; tt_pkg_wait_lock; argv=("${TT_PKG_APT[@]}" install); fi
  tt_pkg_run "$mgr install ttyd" "${argv[@]}" ttyd
}
tt_acq_candidates() { printf '%s\n' "$BIN_DIR/ttyd"; command -v ttyd 2>/dev/null || true; }
tt_acq_pkg() {
  [ -z "${TTYD_PKG_TRIED:-}" ] || return 1
  TTYD_PKG_TRIED=1
  local rc=0; ttyd_pkg_install || rc=$?
  tt_ttyd_pkg_settle "$TTYD_PKG_BEFORE" || true   # recorded at once, as after the package list
  return "$rc"
}
tt_acq_offer() {
  local arch; arch="$(uname -m)"
  ttyd_pin_sha "$arch" >/dev/null || return 1
  printf '%s' "termtether can fetch ttyd ${TTYD_PIN_VERSION} for ${arch} — the upstream release from github.com/tsl0922/ttyd, checked against the SHA256 pinned in this installer — into $BIN_DIR/ttyd, for its own terminal only."
}
tt_acq_fetch() { install_ttyd_static; }
tt_acq_manual() {
  tt_hint "Upgrade: your package manager, if it has ttyd >= ${TT_TTYD_FLOOR}; or a release from https://github.com/tsl0922/ttyd/releases."
}
# shellcheck disable=SC2034  # read by tt_ttyd_acquire (ttyd-acquire.sh)
TT_ACQ_RERUN="bash $SRC/setup.sh"
TTYD_ACQ_OK=1
tt_ttyd_acquire || TTYD_ACQ_OK=""
tt_ttyd_pkg_unit_install "$TTYD_PKG_BEFORE" sudo || true
if [ -z "$TTYD_ACQ_OK" ]; then
  tt_err "no ttyd on this box can serve the terminal (need >= ${TT_TTYD_SOCKET_MIN} with Unix-socket support; ${TT_TTYD_FLOOR} or newer is supported)."
  tt_acq_manual
  if tt_acq_offer >/dev/null; then
    tt_hint "Or let termtether fetch the pinned, verified ${TTYD_PIN_VERSION}: re-run and answer y, or run it with TERMTETHER_YES=1."
  else
    tt_hint "There is no pinned build for $(uname -m), so termtether cannot fetch one here."
  fi
  exit 1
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

if [ "$TTYD_BIN" = "$BIN_DIR/ttyd" ]; then TTYD_SOURCE=fallback; else TTYD_SOURCE=host; fi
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

write_stock_tmux() {
install -m 0644 /dev/stdin "$HOME/.tmux.conf" <<'TMUX'
# termtether-tmux-conf 3
set -g mouse on
# right-click in the web terminal is the client's own menu: button 2 never reaches tmux, so
# tmux's default MouseDown3Pane menu is only seen from a local/ssh client. Shift+right-click = browser's.
set -g history-limit 100000
set -g status-style bg=colour234,fg=colour252
# Give window names room. tmux otherwise shrinks #W to an ellipsis once more than a handful of
# windows compete with status-left/right (the unreadably-short names on a busy box).
set -g status-left-length 40
set -g status-right-length 24
set -g status-right '#[fg=colour245]%H:%M'
setw -g window-status-format ' #I:#W '
setw -g window-status-current-format ' #I:#W* '
setw -g window-status-current-style 'fg=yellow,bold'
setw -g aggressive-resize on

# forward copies/yanks to the host clipboard via OSC 52 (browser terminal relays it)
set -g set-clipboard on
set -as terminal-features ',*:clipboard'
# OSC 8 hyperlinks: Claude Code's links are a label with the URL in the escape. tmux drops
# the escape unless the attached client's terminal has the hyperlinks feature; ttyd's is xterm-256color.
set -as terminal-features ',xterm*:hyperlinks'

# middle-click: don't paste tmux's buffer (the browser already pastes the primary selection once)
unbind -n MouseDown2Pane
bind -n MouseDown2Pane select-pane -t = \; if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" "send-keys -M"

# --- session persistence: survive reboot/power loss (resurrect + continuum) ---
# Per tmux SERVER. This file is read by EVERY tmux server on the box, so the dir has to be
# computed by the server that loads it rather than baked in here: -F expands the format, #{socket_path}
# is server-level, and the DEFAULT server keeps the legacy path so an existing box's saves stay put.
set -gF @resurrect-dir '#{?#{==:#{s|.*/||:socket_path},default},__HOME__/.local/share/tmux/resurrect,__HOME__/.local/share/tmux/resurrect/by-socket/#{s|.*/||:socket_path}}'
set -g @resurrect-capture-pane-contents 'on'
set -g @continuum-restore 'on'
set -g @continuum-save-interval '15'
set -g @resurrect-hook-post-save-all '__HOME__/.tmux/termtether-resurrect-save.sh'
set -g @resurrect-hook-post-restore-all '__HOME__/.tmux/termtether-resurrect-restore.sh'
run-shell "'__HOME__/.tmux/plugins/tmux-resurrect/resurrect.tmux'"
run-shell "'__HOME__/.tmux/plugins/tmux-continuum/continuum.tmux'"
TMUX
local home_repl
home_repl="$(printf '%s' "$HOME" | sed 's/&/\\&/g')"
sed -i "s#__HOME__#${home_repl}#g" "$HOME/.tmux.conf"
}
. "$SRC/tmux-conf-safety.sh"
TMUX_HOME_PROBLEM="$(tt_conf_home_problem "$HOME")"
TMUX_CONF_DID=kept
if [ -n "$TMUX_HOME_PROBLEM" ]; then
  echo "==> NOT writing ~/.tmux.conf: ${TMUX_HOME_PROBLEM}."
  echo "    tmux would run a broken or hijacked command from it. tmux keeps its own defaults (no session persistence)."
  TMUX_CONF_DID=refused
elif [ -f "$HOME/.tmux.conf" ]; then
  if grep -q '^# termtether-tmux-conf 3$' "$HOME/.tmux.conf"; then
    echo "==> keeping existing ~/.tmux.conf (stock v3)"
  elif grep -q '^# termtether-tmux-conf ' "$HOME/.tmux.conf" \
    || { grep -q "setw -g window-status-current-style 'fg=yellow,bold'" "$HOME/.tmux.conf" \
         && grep -q '%H:%M %d-%b' "$HOME/.tmux.conf" \
         && ! grep -q 'window-status-format' "$HOME/.tmux.conf"; }; then
    echo "==> upgrading stock ~/.tmux.conf to v3 (per-server resurrect dir)"
    [ -f "$HOME/.tmux.conf.pre-termtether" ] || cp -a "$HOME/.tmux.conf" "$HOME/.tmux.conf.pre-termtether"
    notify_tail="$(awk '/# --- termtether notifications ---/,/# --- end termtether ---/' "$HOME/.tmux.conf" || true)"
    write_stock_tmux
    [ -n "$notify_tail" ] && printf '\n%s\n' "$notify_tail" >> "$HOME/.tmux.conf"
    TMUX_CONF_DID=upgraded
  else
    echo "==> keeping existing ~/.tmux.conf (customized; backup would be ~/.tmux.conf.pre-termtether)"
    [ -f "$HOME/.tmux.conf.pre-termtether" ] || cp -a "$HOME/.tmux.conf" "$HOME/.tmux.conf.pre-termtether"
    TMUX_CONF_DID="kept-custom"
  fi
else
  write_stock_tmux
  TMUX_CONF_DID=wrote
fi
tt_outside_tmux_note "$TT_OUTSIDE_LEDGER" "$TMUX_CONF_DID" "$HOME/.tmux.conf"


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

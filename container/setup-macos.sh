#!/usr/bin/env bash
set -euo pipefail

[ "$(uname -s)" = "Darwin" ] || { echo "setup-macos.sh: macOS only (use setup.sh on Linux)"; exit 1; }
[ "$(id -u)" != 0 ] || { echo "setup-macos.sh: do NOT run as root — run as the target user (Homebrew refuses root; sudo is used per-step)"; exit 1; }

TT_USER="${TT_USER:-$(id -un)}"
BASE="${RELAY_BASE_DOMAIN:-termtether.io}"

# shellcheck source=product.sh
. "$(cd "$(dirname "$0")" && pwd)/product.sh"
# shellcheck source=install-slot.sh
. "$(cd "$(dirname "$0")" && pwd)/install-slot.sh"
# shellcheck source=ui.sh
. "$(cd "$(dirname "$0")" && pwd)/ui.sh"
# shellcheck source=../notify/termtether-product-dirs.sh
. "$(cd "$(dirname "$0")" && pwd)/../notify/termtether-product-dirs.sh"
# shellcheck source=ttyd-socket.sh
. "$(cd "$(dirname "$0")" && pwd)/ttyd-socket.sh"
# shellcheck source=consent.sh
. "$(cd "$(dirname "$0")" && pwd)/consent.sh"
# shellcheck source=outside-changes.sh
. "$(cd "$(dirname "$0")" && pwd)/outside-changes.sh"
# shellcheck source=ttyd-acquire.sh
. "$(cd "$(dirname "$0")" && pwd)/ttyd-acquire.sh"
tt_ui_init "termtether install (macOS)"
trap 'tt_ui_on_exit $?' EXIT
if ! declare -F tt_harden_config >/dev/null; then
  echo "==> note: $(cd "$(dirname "$0")" && pwd)/product.sh predates tt_harden_config — file modes will not be re-enforced this run" >&2
  tt_harden_config() { :; }; tt_harden_code_dir() { :; }
fi

if [ -n "${TT_PRODUCT:-}" ] && [ "$TT_PRODUCT" != "$(tt_product_from_base "$BASE")" ]; then
  echo "setup-macos.sh: TT_PRODUCT=$TT_PRODUCT does not match RELAY_BASE_DOMAIN=$BASE (that base is $(tt_product_from_base "$BASE")) — set both for the same product" >&2
  exit 1
fi
PRODUCT="${TT_PRODUCT:-$(tt_product_from_base "$BASE")}"
CLI_NAME="$PRODUCT"
MB_LABEL="$(tt_mac_label "$PRODUCT")"
BROKER_HOST="${TT_BROKER_HOST:-broker.$BASE}"

TT_HOME="$(dscl . -read "/Users/$TT_USER" NFSHomeDirectory 2>/dev/null | sed -n 's/^NFSHomeDirectory: //p' | head -1)"
[ -n "$TT_HOME" ] && [ -d "$TT_HOME" ] || TT_HOME="/Users/$TT_USER"
case "$TT_HOME$TT_USER" in *[\&\<\>\"\']*)
  echo "setup-macos.sh: home path or user name '$TT_HOME' ($TT_USER) contains an XML metacharacter (& < > \" ') — cannot be written into a LaunchDaemon plist" >&2
  exit 1 ;;
esac
TTYD_SOCK="$(tt_ttyd_socket_mac "$TT_HOME")"
TTYD_RUN_DIR="${TTYD_SOCK%/*}"
if ! TTYD_SOCK_WHY="$(tt_ttyd_socket_reason "$TTYD_SOCK")"; then
  echo "setup-macos.sh: $TTYD_SOCK_WHY (the terminal listens only on a Unix socket)" >&2
  exit 1
fi

if [ -x /opt/homebrew/bin/brew ]; then BREW_PREFIX=/opt/homebrew        # Apple Silicon
elif [ -x /usr/local/bin/brew ]; then BREW_PREFIX=/usr/local            # Intel
else echo "setup-macos.sh: Homebrew not found — install it first (https://brew.sh)"; exit 1; fi
export PATH="$BREW_PREFIX/bin:$PATH"

find_bin() { for p in "$BREW_PREFIX/bin/$1" "/usr/local/bin/$1" "/usr/bin/$1" "$(command -v "$1" 2>/dev/null || true)"; do [ -n "$p" ] && [ -x "$p" ] && { echo "$p"; return 0; }; done; return 1; }
NODE_BIN="$(find_bin node || true)"
TMUX_BIN="$(find_bin tmux || true)"
for pair in "node:$NODE_BIN" "tmux:$TMUX_BIN"; do
  n="${pair%%:*}"; v="${pair#*:}"
  [ -n "$v" ] || { echo "setup-macos.sh: $n not found — run: brew install $n"; exit 1; }
done
NODE_MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
[ "$NODE_MAJOR" -ge 18 ] || { echo "setup-macos.sh: Node >= 18 required (got $("$NODE_BIN" --version 2>&1))"; exit 1; }

if ! tt_tmux_ok "$TMUX_BIN"; then
  tt_hint "tmux $(tt_tmux_version "$TMUX_BIN" 2>/dev/null || echo '?') [$TMUX_BIN] predates a crash fix in ${TT_TMUX_FLOOR}. Settings -> Updates explains; brew upgrade tmux fixes it."
fi

tt_acq_candidates() {
  local p
  for p in "$BREW_PREFIX/bin/ttyd" /usr/local/bin/ttyd /opt/local/bin/ttyd /usr/bin/ttyd "$(command -v ttyd 2>/dev/null || true)"; do
    [ -n "$p" ] && printf '%s\n' "$p"
  done
  return 0
}
tt_acq_pkg() {
  local verb=upgrade
  "$BREW_PREFIX/bin/brew" list --formula ttyd >/dev/null 2>&1 || verb=install
  tt_step "termtether would $verb ttyd with Homebrew:"
  tt_say "      brew $verb ttyd"
  tt_consent_pkgs "Run it now?" || { echo "    ttyd: brew $verb declined"; return 1; }
  "$BREW_PREFIX/bin/brew" "$verb" ttyd || { tt_warn "brew $verb ttyd failed (see the log: $TT_INSTALL_LOG)."; return 1; }
}
tt_acq_manual() {
  tt_hint "Upgrade: brew update && brew upgrade ttyd"
  tt_hint "Or install ttyd >= ${TT_TTYD_FLOOR} another way (MacPorts: sudo port install ttyd; or build it from https://github.com/tsl0922/ttyd), then re-run this installer."
}
if ! tt_ttyd_acquire; then
  tt_err "no ttyd on this Mac can serve the terminal (need >= ${TT_TTYD_SOCKET_MIN} with Unix-socket support; ${TT_TTYD_FLOOR} or newer is supported)."
  tt_acq_manual
  exit 1
fi

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"           # .../container
INSTALL_ROOT="$TT_HOME/.local/share/$PRODUCT"
CONN_DIR="$INSTALL_ROOT/connector"
BAR_DIR="$INSTALL_ROOT/mobilebar"
BIN_DIR="$TT_HOME/.local/bin"
CONFIG_DIR="$TT_HOME/.config/$PRODUCT"
RELAY_ENV="$CONFIG_DIR/relay.env"
LISTEN_PORT="${TT_LISTEN_PORT:-4020}"
LOG_DIR="$TT_HOME/Library/Logs/termtether"
LD_DIR="/Library/LaunchDaemons"
PLIST_PATH="$BREW_PREFIX/bin:/usr/bin:/bin:/usr/sbin:/sbin"

# shellcheck source=tmux-socket.sh
. "$(cd "$(dirname "$0")" && pwd)/tmux-socket.sh"
TT_SOCKET_NAME=""
if [ -n "${TT_TMUX_SOCKET:-}" ]; then
  if ! SOCKET_WHY="$(tt_socket_reason "$TT_TMUX_SOCKET")"; then
    tt_err "$SOCKET_WHY"
    tt_hint "TT_TMUX_SOCKET is the NAME of a tmux server (tmux -L <name>). Unset it to share one server"
    tt_hint "with every handle on this box, or pass TT_TMUX_SOCKET=default to go back to sharing."
    exit 1
  fi
  TT_SOCKET_NAME="$(tt_socket_normalise "$TT_TMUX_SOCKET")"
  SOCKET_CONFLICT="$(tt_socket_conflict "$TT_SOCKET_NAME" "$RELAY_ENV" "$TT_HOME/.config")"
  if [ -n "$SOCKET_CONFLICT" ]; then
    tt_err "TT_TMUX_SOCKET=$TT_SOCKET_NAME is already taken by $SOCKET_CONFLICT"
    tt_hint "two products on one socket name share one clients/ registry against two tmux servers, and"
    tt_hint "each sweep then deletes the other's live tabs — pick a different name for this install."
    exit 1
  fi
fi

tt_step "Setting up termtether for $TT_USER — this takes a few minutes."
tt_hint "keeping the details in $TT_INSTALL_LOG (TT_VERBOSE=1 to watch them go by)"
echo "node=$NODE_BIN ttyd=$TTYD_BIN tmux=$TMUX_BIN brew=$BREW_PREFIX base=$BASE home=$TT_HOME"

sudo -v

enroll_prompt() {   # $1=relay.env
  local relay="$1" cli="$BIN_DIR/$CLI_NAME" h="${TT_HANDLE:-}"
  local reenroll=""
  if [ -n "${TT_STALE_CRED:-}" ] || { [ -n "${TT_MOVE_FROM:-}" ] && [ "${TT_ENROLL_MODE:-}" = session ]; }; then reenroll=1; fi
  if [ -z "$reenroll" ] && grep -q '^TT_CONNECTOR_CRED=' "$relay" 2>/dev/null; then tt_ok "already enrolled — skipping login"; return 0; fi
  if [ "${TT_ENROLL_MODE:-}" = session ]; then
    if ! { exec 3<>/dev/tty; } 2>/dev/null; then
      tt_say "  No interactive terminal — enroll with:  $CLI_NAME enroll --session"; return 0
    fi
    "$cli" enroll --session <&3 >&4 2>&4
    if [ "$(tt_env_get "$relay" TT_HANDLE)" = "$h" ]; then tt_ok "open:  https://sh.$BASE/$h"; fi
    exec 3<&- 3>&-
    return 0
  fi
  if ! { exec 3<>/dev/tty; } 2>/dev/null; then
    tt_say "  No interactive terminal. On https://$BASE/dashboard press \"+ Add a box\" and run the command on the new tile."; return 0
  fi
  tt_github_leadin
  if [ -z "$h" ]; then tt_say ""; printf '  Enroll %s now — enter your handle (leave blank to skip): ' "$CLI_NAME" >&3; IFS= read -r h <&3 || h=""; fi
  _ohint=""
  if [ -n "$h" ] && { if tt_owner_hint_show "$h"; then IFS= read -r _ohint <&3 || _ohint=""; fi; tt_owner_hint_take "$_ohint"; }; then
    "$cli" login "$h" ${TT_OWNER_ARG:+--owner "$TT_OWNER_ARG"} <&3 >&4 2>&4
    tt_ok "open:  https://sh.$BASE/$h"
  else tt_say "  Skipped. On https://$BASE/dashboard press \"+ Add a box\" and run the command on the new tile."; fi
  exec 3<&- 3>&-
}

echo "==> install root $INSTALL_ROOT (user-owned; no sudo) — base=$BASE product=$PRODUCT proxy :$LISTEN_PORT"
install -d "$CONN_DIR" "$BAR_DIR" "$BIN_DIR" "$LOG_DIR" "$CONFIG_DIR"
tt_harden_config "$CONFIG_DIR"
chmod 700 "$LOG_DIR"   # proxy/ttyd stdout: session titles, handles, errors — the owner's business only

tt_migrate_keyed_slot "$BASE" "$TT_HOME" "$CONFIG_DIR" "$PRODUCT"

if [ "$PRODUCT" != termtether ] && [ -f "$TT_HOME/.config/termtether/auto-update.off" ] && [ ! -f "$CONFIG_DIR/auto-update.off" ]; then
  cp -a "$TT_HOME/.config/termtether/auto-update.off" "$CONFIG_DIR/auto-update.off"
fi

tt_harden_config "$CONFIG_DIR"


echo "==> deploying agent code"
TT_INSTALL_ROOT="$INSTALL_ROOT" tt_vendor_require "$SRC_DIR/mobilebar" || exit 1
install -m 0644 "$SRC_DIR/termtether.mjs"   "$CONN_DIR/termtether.mjs"
install -m 0644 "$SRC_DIR/channel.mjs"      "$CONN_DIR/channel.mjs"
install -m 0644 "$SRC_DIR/channel-src.mjs"  "$CONN_DIR/channel-src.mjs"
install -m 0644 "$SRC_DIR/product.mjs"      "$CONN_DIR/product.mjs"
install -m 0644 "$SRC_DIR/helper-drift.mjs" "$CONN_DIR/helper-drift.mjs"
install -m 0644 "$SRC_DIR/term-daemon.mjs" "$CONN_DIR/term-daemon.mjs"
install -m 0644 "$SRC_DIR/term-tcp-units.mjs" "$CONN_DIR/term-tcp-units.mjs"
install -m 0644 "$SRC_DIR/relay-reconcile.mjs" "$CONN_DIR/relay-reconcile.mjs"
install -m 0644 "$SRC_DIR/plist-drift.mjs" "$CONN_DIR/plist-drift.mjs"
install -m 0644 "$SRC_DIR/config-delivery.mjs" "$CONN_DIR/config-delivery.mjs"
install -m 0644 "$SRC_DIR/tmux-topology.mjs" "$CONN_DIR/tmux-topology.mjs"
install -m 0644 "$SRC_DIR/restore-outcome.mjs" "$CONN_DIR/restore-outcome.mjs"
install -m 0644 "$SRC_DIR/hostexec.mjs"     "$CONN_DIR/hostexec.mjs"
install -m 0644 "$SRC_DIR/private-tmp.mjs"  "$CONN_DIR/private-tmp.mjs"
install -m 0644 "$SRC_DIR/unattended-env.mjs" "$CONN_DIR/unattended-env.mjs"
install -m 0644 "$SRC_DIR/node-shim.mjs"    "$CONN_DIR/node-shim.mjs"
install -m 0644 "$SRC_DIR/superseded-line.mjs" "$CONN_DIR/superseded-line.mjs"
install -m 0644 "$SRC_DIR/update-current-sync.mjs" "$CONN_DIR/update-current-sync.mjs"
install -m 0644 "$SRC_DIR/box-mcp.mjs" "$CONN_DIR/box-mcp.mjs"
install -m 0644 "$SRC_DIR/box-mcp-path.mjs" "$CONN_DIR/box-mcp-path.mjs"
install -m 0644 "$SRC_DIR/box-mcp-bind.mjs" "$CONN_DIR/box-mcp-bind.mjs"
install -m 0644 "$SRC_DIR/box-mcp-scopes.mjs" "$CONN_DIR/box-mcp-scopes.mjs"
install -m 0644 "$SRC_DIR/box-mcp-frame.mjs" "$CONN_DIR/box-mcp-frame.mjs"
install -m 0644 "$SRC_DIR/box-mcp-proxy.mjs" "$CONN_DIR/box-mcp-proxy.mjs"
install -m 0644 "$SRC_DIR/box-mcp-listener.mjs" "$CONN_DIR/box-mcp-listener.mjs"
install -m 0644 "$SRC_DIR/box-mcp-identity.mjs" "$CONN_DIR/box-mcp-identity.mjs"
install -m 0644 "$SRC_DIR/box-mcp-serve.mjs" "$CONN_DIR/box-mcp-serve.mjs"
install -m 0644 "$SRC_DIR/box-mcp-audit.mjs" "$CONN_DIR/box-mcp-audit.mjs"
install -m 0644 "$SRC_DIR/box-mcp-tools.mjs" "$CONN_DIR/box-mcp-tools.mjs"
install -m 0644 "$SRC_DIR/box-mcp-proctree.mjs" "$CONN_DIR/box-mcp-proctree.mjs"
install -m 0644 "$SRC_DIR/box-mcp-agent-events.mjs" "$CONN_DIR/box-mcp-agent-events.mjs"
install -m 0644 "$SRC_DIR/box-mcp-fleet.mjs" "$CONN_DIR/box-mcp-fleet.mjs"
install -m 0644 "$SRC_DIR/atomic-write.mjs" "$CONN_DIR/atomic-write.mjs"
install -m 0644 "$SRC_DIR/body-reader.mjs" "$CONN_DIR/body-reader.mjs"
install -m 0644 "$SRC_DIR/envfile.mjs" "$CONN_DIR/envfile.mjs"
install -m 0644 "$SRC_DIR/box-mcp-fleet-bg.mjs" "$CONN_DIR/box-mcp-fleet-bg.mjs"
install -m 0644 "$SRC_DIR/box-mcp-fleet-cli.mjs" "$CONN_DIR/box-mcp-fleet-cli.mjs"
install -m 0644 "$SRC_DIR/box-mcp-cancel.mjs" "$CONN_DIR/box-mcp-cancel.mjs"
install -m 0644 "$SRC_DIR/box-mcp-owner-tools.mjs" "$CONN_DIR/box-mcp-owner-tools.mjs"
install -m 0644 "$SRC_DIR/box-mcp-snippets-forwards.mjs" "$CONN_DIR/box-mcp-snippets-forwards.mjs"
install -m 0644 "$SRC_DIR/box-mcp-tmux-tools.mjs" "$CONN_DIR/box-mcp-tmux-tools.mjs"
install -m 0644 "$SRC_DIR/box-mcp-people.mjs" "$CONN_DIR/box-mcp-people.mjs"
install -m 0644 "$SRC_DIR/box-mcp-channels.mjs" "$CONN_DIR/box-mcp-channels.mjs"
install -m 0644 "$SRC_DIR/box-mcp-chat.mjs" "$CONN_DIR/box-mcp-chat.mjs"
install -m 0644 "$SRC_DIR/box-mcp-unit.mjs" "$CONN_DIR/box-mcp-unit.mjs"
install -m 0644 "$SRC_DIR/box-mcp-install.mjs" "$CONN_DIR/box-mcp-install.mjs"
install -m 0644 "$SRC_DIR/box-mcp-launchd.mjs" "$CONN_DIR/box-mcp-launchd.mjs"
install -m 0644 "$SRC_DIR/box-mcp-register.mjs" "$CONN_DIR/box-mcp-register.mjs"
install -m 0644 "$SRC_DIR/node-shim.sh"     "$CONN_DIR/node-shim.sh"
NODE_SHIM="$(tt_node_shim_install "$INSTALL_ROOT" "$NODE_BIN" "$SRC_DIR/node-shim.sh")"
[ -f "$SRC_DIR/VERSION" ] && install -m 0644 "$SRC_DIR/VERSION" "$CONN_DIR/VERSION" || true
cp -a "$SRC_DIR/mobilebar/." "$BAR_DIR/"
tt_prune_stale "$BAR_DIR" "$SRC_DIR/mobilebar"
[ -f "$SRC_DIR/VERSION" ] && install -m 0644 "$SRC_DIR/VERSION" "$BAR_DIR/VERSION" || true   # VERSION beside the proxy (proxy reads co-located first)
[ -f "$SRC_DIR/../install/source-signing.pub" ] && install -m 0644 "$SRC_DIR/../install/source-signing.pub" "$BAR_DIR/source-signing.pub" || true
rm -f "$CONN_DIR/connector.mjs"   # remove a stale connector from a pre-Phase-5 install (user-owned now)

echo "==> proxy deps (vendored in this release; no npm)"
TT_INSTALL_ROOT="$INSTALL_ROOT" tt_vendor_install "$SRC_DIR/mobilebar" "$BAR_DIR" || exit 1
tt_ndc_install "$BAR_DIR" "$NODE_BIN"

echo "==> Web Push VAPID ($CONFIG_DIR/webpush.env)"
TT_PRODUCT="$PRODUCT" TT_CONFIG_DIR="$CONFIG_DIR" TT_INSTALL_ROOT="$INSTALL_ROOT" \
  RELAY_BASE_DOMAIN="$BASE" TT_SKIP_RESTART=1 \
  bash "$SRC_DIR/generate-secrets.sh" "$BAR_DIR" \
  || tt_warn "VAPID not generated — Settings will say Push not configured"

echo "==> $CLI_NAME CLI -> $BIN_DIR/$CLI_NAME"
cat > "$BIN_DIR/$CLI_NAME" <<CLI
#!/bin/sh
export TT_CONFIG_DIR="$CONFIG_DIR"
export TT_INSTALL_ROOT="$INSTALL_ROOT"
export RELAY_BASE_DOMAIN="$BASE"
exec "$NODE_SHIM" "$CONN_DIR/termtether.mjs" "\$@"
CLI
chmod 0755 "$BIN_DIR/$CLI_NAME"
ZPROFILE="$TT_HOME/.zprofile"
PATHLINE='export PATH="$HOME/.local/bin:$PATH"'
case "${TT_NO_RC:-0}" in
  1|true|yes|TRUE|YES) TT_RC_OPTOUT=1 ;;
  *) TT_RC_OPTOUT="" ;;
esac
if [ -n "$TT_RC_OPTOUT" ]; then
  tt_log "TT_NO_RC set — not touching $ZPROFILE"
else
  grep -qF "$PATHLINE" "$ZPROFILE" 2>/dev/null || printf '\n# termtether: put the CLI on PATH\n%s\n' "$PATHLINE" >> "$ZPROFILE"
fi

TT_PRODUCT="$PRODUCT" TT_BIN_DIR="$BIN_DIR" TMUX_BIN="$TMUX_BIN" TT_CONN_DIR="$CONN_DIR" bash "$SRC_DIR/install-helpers-macos.sh"

TT_OUTSIDE_LEDGER="$CONFIG_DIR/outside-changes.tsv"
if [ -z "$(tt_outside_block)" ]; then tt_outside_preview mac; fi
echo "==> tmux defaults + session persistence for $TT_USER"
install -d "$TT_HOME/.tmux/plugins" "$TT_HOME/.local/share/tmux/resurrect"
TT_PLUGIN_NEW=""
TT_PLUGIN_FAIL=""
for repo in tmux-resurrect tmux-continuum; do
  dest="$TT_HOME/.tmux/plugins/$repo"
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
. "$SRC_DIR/tmux-conf-safety.sh"
# shellcheck source=tmux-conf-step.sh
. "$SRC_DIR/tmux-conf-step.sh"
tt_tmux_conf_step darwin "$TT_HOME" "$TT_OUTSIDE_LEDGER" "$NODE_BIN" "$SRC_DIR/mobilebar"

echo "==> relay config $RELAY_ENV (product $PRODUCT — identity is per-product in $CONFIG_DIR)"
if [ ! -f "$RELAY_ENV" ]; then
  [ -n "${TT_LISTEN_PORT:-}" ] || LISTEN_PORT="$(tt_pick_listen_port macos "$LD_DIR")"
  seed_args=( "RELAY_BASE_DOMAIN=$BASE" "TT_BROKER_HOST=$BROKER_HOST" "TT_LISTEN_PORT=$LISTEN_PORT" )
  [ -n "${TT_CHANNEL:-}" ] && seed_args+=( "TT_CHANNEL=$TT_CHANNEL" )
  ( umask 077; tt_relay_seed "$RELAY_ENV" "${seed_args[@]}" )
elif ! grep -q '^TT_LISTEN_PORT=' "$RELAY_ENV" 2>/dev/null; then
  tt_relay_set "$RELAY_ENV" TT_LISTEN_PORT "$LISTEN_PORT"
fi
LISTEN_PORT="$(tt_env_get "$RELAY_ENV" TT_LISTEN_PORT)"; LISTEN_PORT="${LISTEN_PORT:-${TT_LISTEN_PORT:-4020}}"
chmod 600 "$RELAY_ENV"

if ! grep -q '^TT_BROKER_HOST=' "$RELAY_ENV" 2>/dev/null; then
  tt_relay_set "$RELAY_ENV" TT_BROKER_HOST "$BROKER_HOST"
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


tt_lockdown_and_pin() {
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
}
tt_lockdown_and_pin
chmod 600 "$RELAY_ENV"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

write_daemon() {  # $1=label  $2=plist-body-file
  local label="$1" body="$2"
  sudo install -o root -g wheel -m 0644 "$body" "$LD_DIR/$label.plist"
  sudo launchctl bootout "system/$label" 2>/dev/null || true
  sudo launchctl bootstrap system "$LD_DIR/$label.plist"
  sudo launchctl enable "system/$label"
}


TTYD_LAUNCH_XML="$(tt_ttyd_launcher | tt_xml_escape)"
cat > "$TMP/term.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>io.termtether.term</string>
  <key>UserName</key><string>$TT_USER</string>
  <key>ProgramArguments</key><array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>$TTYD_LAUNCH_XML</string>
    <string>$TTYD_BIN</string>
    <string>--interface</string><string>$TTYD_SOCK</string>
    <string>--writable</string>
    <string>--client-option</string><string>fontSize=14</string>
    <string>--client-option</string><string>titleFixed=termtether</string>
    <string>--client-option</string><string>fontFamily=JetBrainsMono Nerd, monospace</string>
    <string>--client-option</string><string>rendererType=canvas</string>
    <string>--client-option</string><string>disableLeaveAlert=true</string>
    <string>--url-arg</string>
    <string>$BIN_DIR/tt-attach</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>HOME</key><string>$TT_HOME</string>
    <key>TERM</key><string>xterm-256color</string>
    <key>LANG</key><string>en_US.UTF-8</string>
    <key>PATH</key><string>$PLIST_PATH</string>
  </dict>
  <key>WorkingDirectory</key><string>$TT_HOME</string>
  <key>Umask</key><integer>63</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG_DIR/term.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/term.log</string>
</dict></plist>
PLIST


tt_node_sigusr1=""
if "$NODE_BIN" --disable-sigusr1 -e 'process.exit(0)' >/dev/null 2>&1; then
  tt_node_sigusr1=--disable-sigusr1
fi
cat > "$TMP/mobilebar.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$MB_LABEL</string>
  <key>UserName</key><string>$TT_USER</string>
  <key>ProgramArguments</key><array>
    <string>$NODE_SHIM</string>${tt_node_sigusr1:+
    <string>--disable-sigusr1</string>}
    <string>$BAR_DIR/proxy.mjs</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>HOME</key><string>$TT_HOME</string>
    <key>LISTEN_PORT</key><string>$LISTEN_PORT</string>
    <key>TTYD_SOCKET</key><string>$TTYD_SOCK</string>
    <key>PATH</key><string>$PLIST_PATH</string>
    <!-- Phase 5: the proxy runs the broker-less WebRTC signaling client itself, so it needs the box's
         handle/credential/owner/OIDC config. launchd has no EnvironmentFile; point the proxy's cfg() at
         relay.env directly (proxy.mjs reads TT_RELAY_ENV), same config the retired connector used to source. -->
    <key>TT_RELAY_ENV</key><string>$RELAY_ENV</string>
    <!-- the operator's override file. Linux delivers it with one line in the systemd
         unit (EnvironmentFile=-$CONFIG_DIR/site.env); launchd has no such directive, so the proxy
         self-loads it the way it already self-loads relay.env. ABSOLUTE, and separate from
         TT_CONFIG_DIR, because TT_HOME set INSIDE site.env may move the very tree it lives under —
         a path derived from that tree could not be used to find the file that sets it. -->
    <key>TT_SITE_ENV</key><string>$CONFIG_DIR/site.env</string>
    <key>TT_CONFIG_DIR</key><string>$CONFIG_DIR</string>
    <key>TT_CLI</key><string>$BIN_DIR/$CLI_NAME</string>
    <key>TT_INSTALL_ROOT</key><string>$INSTALL_ROOT</string>
  </dict>
  <key>WorkingDirectory</key><string>$BAR_DIR</string>
  <key>ProcessType</key><string>Interactive</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG_DIR/mobilebar-$PRODUCT.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/mobilebar-$PRODUCT.log</string>
</dict></plist>
PLIST

if [ -f "$LD_DIR/io.termtether.connector.plist" ]; then
  echo "==> removing retired io.termtether.connector daemon"
  sudo launchctl bootout system/io.termtether.connector 2>/dev/null || sudo launchctl unload "$LD_DIR/io.termtether.connector.plist" 2>/dev/null || true
  sudo rm -f "$LD_DIR/io.termtether.connector.plist"
fi

plist_user() {  # UserName of a LaunchDaemon plist ('' when unreadable/absent)
  if [ -x /usr/libexec/PlistBuddy ]; then
    local u
    if u="$(/usr/libexec/PlistBuddy -c 'Print :UserName' "$1" 2>/dev/null)"; then printf '%s\n' "$u"; return 0; fi
  fi
  { tr -s '[:space:]' ' ' < "$1"; } 2>/dev/null | sed -n 's#.*<key>UserName</key> *<string>\([^<]*\)</string>.*#\1#p' | head -1
}
plist_args() {
  local n i=0 v
  command -v plutil >/dev/null 2>&1 || return 1
  n="$(plutil -extract ProgramArguments raw -o - "$1" 2>/dev/null)" || return 1
  case "$n" in ''|*[!0-9]*) return 1 ;; esac
  while [ "$i" -lt "$n" ]; do
    v="$(plutil -extract "ProgramArguments.$i" raw -o - "$1" 2>/dev/null)" || return 1
    printf '%s\n' "$v"
    i=$((i + 1))
  done
}
plist_arg_after() {
  local args
  args="$(plist_args "$1")" || return 1
  printf '%s\n' "$args" | awk -v f="$2" 'p { print; exit } $0 == f { p = 1 }'
}
term_plist_port() {  # the legacy `--port N` a term daemon listens on ('' when it has none / cannot be read)
  local v
  if v="$(plist_arg_after "$1" --port)"; then
    case "$v" in ''|*[!0-9]*) ;; *) printf '%s\n' "$v" ;; esac
    return 0
  fi
  { tr -s '[:space:]' ' ' < "$1"; } 2>/dev/null | grep -oE '<string>--port</string> *<string>[0-9]+' | grep -oE '[0-9]+$' | head -1 || true
}
term_plist_socket() {  # the `--interface <path>.sock` a term daemon serves ('' when none / unreadable)
  local v
  if v="$(plist_arg_after "$1" --interface)"; then
    case "$v" in *.sock) printf '%s\n' "$v" ;; esac
    return 0
  fi
  { tr -s '[:space:]' ' ' < "$1"; } 2>/dev/null | grep -oE '<string>--interface</string> *<string>[^<]*\.sock</string>' \
    | sed -e 's#.*<string>\([^<]*\)</string>$#\1#' | head -1 || true
}
term_daemon_plan() {
  local owner="$1" user="$2" sock="$3" label file
  if [ -z "${LD_DIR:-}" ] || [ ! -d "$LD_DIR" ] || [ ! -r "$LD_DIR" ]; then
    echo "term_daemon_plan: LD_DIR missing or unreadable: ${LD_DIR-unset}" >&2
    return 1
  fi
  if [ -f "$LD_DIR/io.termtether.term.plist" ] && [ -z "$owner" ]; then
    printf '%s\t%s\t%s\n' 'io.termtether.term' refuse ''; return 0
  fi
  label="io.termtether.term-$user"
  if [ "$owner" = "$user" ] || { [ -z "$owner" ] && [ ! -f "$LD_DIR/$label.plist" ]; }; then
    label='io.termtether.term'
  fi
  file="$LD_DIR/$label.plist"
  if [ ! -f "$file" ]; then printf '%s\t%s\t%s\n' "$label" create ''; return 0; fi
  if [ "$(term_plist_socket "$file")" = "$sock" ]; then printf '%s\t%s\t%s\n' "$label" reuse ''; return 0; fi
  printf '%s\t%s\t%s\n' "$label" migrate "$(term_plist_port "$file")"
}

TERM_OWNER=''
[ -f "$LD_DIR/io.termtether.term.plist" ] && TERM_OWNER="$(plist_user "$LD_DIR/io.termtether.term.plist")"
TERM_PLAN="$(term_daemon_plan "$TERM_OWNER" "$TT_USER" "$TTYD_SOCK")" || {
  tt_err "could not plan the ttyd daemon: $LD_DIR is missing or unreadable — refusing to guess."
  exit 1
}
IFS=$'\t' read -r TERM_LABEL TERM_ACTION TERM_LEGACY_PORT <<<"$TERM_PLAN"
unset TERM_PLAN
if [ "$TERM_ACTION" = refuse ]; then
  tt_err "$LD_DIR/io.termtether.term.plist exists but its UserName could not be read."
  tt_hint "Overwriting it would replace whoever currently owns that ttyd. Refusing."
  tt_hint "Fix: remove or repair that plist, then re-run this installer."
  exit 1
fi
sed -i.bak -e "s#<string>io.termtether.term</string>#<string>$TERM_LABEL</string>#" "$TMP/term.plist" \
  && rm -f "$TMP/term.plist.bak"

if ! TTYD_SOCK_WHY="$(tt_ttyd_run_dir_ensure "$TTYD_RUN_DIR" 2>&1)"; then
  tt_err "cannot prepare the terminal's socket directory: $TTYD_SOCK_WHY"
  exit 1
fi

TTYD_LEGACY=""
[ "$TERM_ACTION" = migrate ] && TTYD_LEGACY=1
term_tcp_off() {  # take this user's old TCP daemon down (bootout + remove), so no port is left listening
  [ -n "$TTYD_LEGACY" ] || return 0
  sudo launchctl bootout "system/$TERM_LABEL" 2>/dev/null || true
  sudo rm -f "$LD_DIR/$TERM_LABEL.plist"
  tt_warn "stopped and removed the old $TERM_LABEL (ttyd on TCP 127.0.0.1:${TERM_LEGACY_PORT:-?}) — no terminal port is left open."
}
term_no_terminal() {  # <why> — there is nothing to fall back to: stop, loudly
  tt_err "$1"
  tt_hint "The terminal listens only on a Unix socket; it is never put back on a TCP port."
  tt_hint "Logs: $LOG_DIR/term.log. Fix the cause, then run \`$CLI_NAME repair\`."
  exit 1
}
case "$TERM_ACTION" in
  reuse)
    echo "==> ttyd/term ($TERM_LABEL) already serves $TTYD_SOCK as $TT_USER — reusing, not re-registering" ;;
  create|migrate)
    if [ -n "$TERM_OWNER" ] && [ "$TERM_OWNER" != "$TT_USER" ]; then
      tt_warn "io.termtether.term runs as '$TERM_OWNER', not '$TT_USER' — NOT reusing it (it would give"
      tt_hint "$TT_USER a shell as $TERM_OWNER). $TT_USER gets $TERM_LABEL on its own socket instead."
    fi
    if ! tt_ttyd_socket_probe "$TTYD_BIN"; then
      term_tcp_off
      term_no_terminal "$TTYD_BIN cannot serve a Unix socket (try: brew reinstall ttyd)"
    fi
    if [ -n "$TTYD_LEGACY" ]; then
      TTYD_BLOCKERS="$(tt_ttyd_socket_blockers "$TT_HOME" "$INSTALL_ROOT" "$LD_DIR"/io.termtether*.mobilebar.plist)"
      if [ -n "$TTYD_BLOCKERS" ]; then
        tt_warn "another TermTether product on this account can only reach the terminal over TCP, which is going away:"
        tt_hint "$(printf '%s' "$TTYD_BLOCKERS" | tr '\n' ' ')— its terminal is unavailable until it is updated and repaired."
      fi
      echo "==> moving $TERM_LABEL from TCP :$TERM_LEGACY_PORT to $TTYD_SOCK"
    else
      echo "==> installing LaunchDaemon $TERM_LABEL (ttyd on $TTYD_SOCK)"
    fi
    write_daemon "$TERM_LABEL" "$TMP/term.plist"
    if tt_ttyd_socket_answers "$TTYD_SOCK" 100; then
      tt_ok "the terminal listens on a private socket ($TTYD_SOCK) — no TCP port"
    else
      term_no_terminal "ttyd did not come up on $TTYD_SOCK — the terminal is DOWN (it is NOT put back on TCP)."
    fi ;;
esac

if grep -q '^TT_TTYD_PORT=' "$RELAY_ENV" 2>/dev/null; then
  tt_relay_unset "$RELAY_ENV" TT_TTYD_PORT
fi
TTYD_DESC="ttyd $TTYD_SOCK"
echo "==> installing per-base LaunchDaemon $MB_LABEL (proxy :$LISTEN_PORT -> $TTYD_DESC)"
write_daemon "$MB_LABEL" "$TMP/mobilebar.plist"

tt_outside_pmset "$TT_OUTSIDE_LEDGER"

if tt_http_ready "http://127.0.0.1:$LISTEN_PORT/__termtether/health"; then
  tt_ok "phone/tablet interface is up (proxy :$LISTEN_PORT → $TTYD_DESC)"
else
  tt_notice action "the proxy is not answering on :$LISTEN_PORT yet." \
    "tail -f $LOG_DIR/mobilebar-$PRODUCT.log $LOG_DIR/term.log"
fi

tt_box_mcp_rc=0
"$BIN_DIR/$CLI_NAME" box-mcp install || tt_box_mcp_rc=$?
case "$tt_box_mcp_rc" in
  0) tt_ok "box MCP is on (LaunchAgent). Add it to your agent CLIs: $CLI_NAME box-mcp register" ;;
  3) tt_hint "box MCP is off (switch in $CONFIG_DIR). Turn it on: $CLI_NAME box-mcp enable" ;;
  *) tt_notice note "box MCP is NOT running: not enabled on this run (see the install log); everything else is unaffected." \
       "$CLI_NAME box-mcp status" ;;
esac

tt_step "$CLI_NAME installed (launchd, headless-capable) — base=$BASE, proxy :$LISTEN_PORT"
tt_hint "service logs: $LOG_DIR/{term,mobilebar-$PRODUCT}.log"

tt_tmux_sha_before=""
if [ -f "$TT_HOME/.tmux.conf" ] && [ ! -L "$TT_HOME/.tmux.conf" ]; then
  tt_tmux_sha_before="$(tt_outside_sha256 "$TT_HOME/.tmux.conf" || true)"
fi
if [ -f "$SRC_DIR/../notify/install-hooks.sh" ]; then
  echo "==> Installing notification hooks (user-scope)"
  bash "$SRC_DIR/../notify/install-hooks.sh" \
    || tt_warn "install-hooks failed — Web Push still works via $CONFIG_DIR/webpush.env"
fi
tt_outside_tmux_after_hooks "$TT_OUTSIDE_LEDGER" "$tt_tmux_sha_before" "$TT_HOME/.tmux.conf"

enroll_prompt "$RELAY_ENV"


if grep -q '^TT_CONNECTOR_CRED=' "$RELAY_ENV" 2>/dev/null && [ -x "$BIN_DIR/$CLI_NAME" ]; then
  tt_step "$CLI_NAME installed — checking its config and owner"
  TT_DOCTOR_STATUS=0
  TT_DOCTOR_NO_FIX=1 "$BIN_DIR/$CLI_NAME" doctor >&4 2>&4 || TT_DOCTOR_STATUS=$? || true
  if [ -z "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ] && declare -F tt_owner_line >/dev/null; then
    tt_say ""
    while IFS= read -r tt_ol; do tt_say "$tt_ol"; done < <(tt_owner_line "$RELAY_ENV" "$CLI_NAME")
  fi
  if [ "$TT_DOCTOR_STATUS" -ne 0 ]; then
    tt_warn "$CLI_NAME is installed, but doctor exited $TT_DOCTOR_STATUS. This Mac is not healthy."
    tt_hint "The doctor output is above. Run \`$CLI_NAME doctor\` again after you fix it."
  fi
fi

echo "==> enforcing file modes ($CONFIG_DIR 700, secrets 600)"
tt_harden_config "$CONFIG_DIR"
tt_harden_code_dir "$TT_HOME/.cache/$PRODUCT" "$INSTALL_ROOT/bin"

case ":$PATH:" in *":$TT_HOME/.local/bin:"*) ON_PATH=1 ;; *) ON_PATH="" ;; esac
if [ -z "$ON_PATH" ]; then
  tt_say ""
  tt_warn "$TT_HOME/.local/bin is not on your PATH, so '$CLI_NAME' will not be found yet."
  tt_hint "for this shell:   export PATH=\"\$HOME/.local/bin:\$PATH\""
  if [ -n "$TT_RC_OPTOUT" ]; then
    tt_hint "TT_NO_RC was set, so ~/.zprofile was left alone — add that line yourself to make it stick"
  else
    tt_hint "a new login shell will pick it up from ~/.zprofile (already updated)"
  fi
fi

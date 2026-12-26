#!/usr/bin/env bash
set -euo pipefail

[ "$(id -u)" = 0 ] && { echo "install-connector.sh: run as your user, not root." >&2; exit 1; }

SRC="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=product.sh
. "$SRC/product.sh"
# shellcheck source=ui.sh
. "$SRC/ui.sh"
# shellcheck source=../notify/termtether-product-dirs.sh
. "$SRC/../notify/termtether-product-dirs.sh"
tt_ui_init "termtether CLI"
trap 'tt_ui_on_exit $?' EXIT
BASE="${RELAY_BASE_DOMAIN:-termtether.io}"
PRODUCT="${TT_PRODUCT:-$(tt_product_from_base "$BASE")}"
INSTALL_ROOT="${TT_INSTALL_ROOT:-$HOME/.local/share/$PRODUCT}"
CONFIG_DIR="${TT_CONFIG_DIR:-$HOME/.config/$PRODUCT}"
DEST="$INSTALL_ROOT/connector"
BIN_DIR="$HOME/.local/bin"
UNIT_DIR="$HOME/.config/systemd/user"
CLI_NAME="$PRODUCT"
NODE_BIN="${NODE_BIN:-$(command -v node)}"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"

if ! tt_ndc_gate "$NODE_BIN"; then
  tt_err "this release's WebRTC library (node-datachannel $TT_NDC_VERSION) has no build for ${TT_NDC_GATE_PLATFORM}. Nothing was installed."
  tt_hint "Browsers reach a TermTether box only over WebRTC, so this release would leave the box unreachable."
  if [ -n "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ]; then
    tt_hint "The update stopped. The box stays on $(cat "$DEST/VERSION" 2>/dev/null || echo 'the version it has') and keeps working."
  fi
  tt_hint "Supported: Linux on x86_64 or 64-bit ARM (glibc or musl), and macOS. On a Raspberry Pi, use a 64-bit OS."
  exit 1
fi
tt_ndc_preflight "$INSTALL_ROOT" "$NODE_BIN" || exit 1

echo "==> Installing $CLI_NAME CLI to ${DEST}"
install -d "$DEST" "$BIN_DIR" "$UNIT_DIR" "$CONFIG_DIR"
install -m 0644 "$SRC/termtether.mjs" "$DEST/termtether.mjs"
install -m 0644 "$SRC/channel.mjs" "$DEST/channel.mjs"
install -m 0644 "$SRC/channel-src.mjs" "$DEST/channel-src.mjs"
install -m 0644 "$SRC/product.mjs" "$DEST/product.mjs"
install -m 0644 "$SRC/helper-drift.mjs" "$DEST/helper-drift.mjs"
install -m 0644 "$SRC/term-daemon.mjs" "$DEST/term-daemon.mjs"
install -m 0644 "$SRC/term-tcp-units.mjs" "$DEST/term-tcp-units.mjs"
install -m 0644 "$SRC/relay-reconcile.mjs" "$DEST/relay-reconcile.mjs"
install -m 0644 "$SRC/plist-drift.mjs" "$DEST/plist-drift.mjs"
install -m 0644 "$SRC/config-delivery.mjs" "$DEST/config-delivery.mjs"
install -m 0644 "$SRC/tmux-topology.mjs" "$DEST/tmux-topology.mjs"
install -m 0644 "$SRC/restore-outcome.mjs" "$DEST/restore-outcome.mjs"
install -m 0644 "$SRC/hostexec.mjs" "$DEST/hostexec.mjs"
install -m 0644 "$SRC/private-tmp.mjs" "$DEST/private-tmp.mjs"
install -m 0644 "$SRC/unattended-env.mjs" "$DEST/unattended-env.mjs"
install -m 0644 "$SRC/node-shim.mjs" "$DEST/node-shim.mjs"
install -m 0644 "$SRC/superseded-line.mjs" "$DEST/superseded-line.mjs"
install -m 0644 "$SRC/update-current-sync.mjs" "$DEST/update-current-sync.mjs"
install -m 0644 "$SRC/box-mcp.mjs" "$DEST/box-mcp.mjs"
install -m 0644 "$SRC/box-mcp-path.mjs" "$DEST/box-mcp-path.mjs"
install -m 0644 "$SRC/box-mcp-bind.mjs" "$DEST/box-mcp-bind.mjs"
install -m 0644 "$SRC/box-mcp-scopes.mjs" "$DEST/box-mcp-scopes.mjs"
install -m 0644 "$SRC/box-mcp-frame.mjs" "$DEST/box-mcp-frame.mjs"
install -m 0644 "$SRC/box-mcp-proxy.mjs" "$DEST/box-mcp-proxy.mjs"
install -m 0644 "$SRC/box-mcp-listener.mjs" "$DEST/box-mcp-listener.mjs"
install -m 0644 "$SRC/box-mcp-identity.mjs" "$DEST/box-mcp-identity.mjs"
install -m 0644 "$SRC/box-mcp-serve.mjs" "$DEST/box-mcp-serve.mjs"
install -m 0644 "$SRC/box-mcp-audit.mjs" "$DEST/box-mcp-audit.mjs"
install -m 0644 "$SRC/box-mcp-tools.mjs" "$DEST/box-mcp-tools.mjs"
install -m 0644 "$SRC/box-mcp-proctree.mjs" "$DEST/box-mcp-proctree.mjs"
install -m 0644 "$SRC/box-mcp-agent-events.mjs" "$DEST/box-mcp-agent-events.mjs"
install -m 0644 "$SRC/box-mcp-fleet.mjs" "$DEST/box-mcp-fleet.mjs"
install -m 0644 "$SRC/atomic-write.mjs" "$DEST/atomic-write.mjs"
install -m 0644 "$SRC/body-reader.mjs" "$DEST/body-reader.mjs"
install -m 0644 "$SRC/envfile.mjs" "$DEST/envfile.mjs"
install -m 0644 "$SRC/box-mcp-fleet-bg.mjs" "$DEST/box-mcp-fleet-bg.mjs"
install -m 0644 "$SRC/box-mcp-fleet-cli.mjs" "$DEST/box-mcp-fleet-cli.mjs"
install -m 0644 "$SRC/box-mcp-cancel.mjs" "$DEST/box-mcp-cancel.mjs"
install -m 0644 "$SRC/box-mcp-owner-tools.mjs" "$DEST/box-mcp-owner-tools.mjs"
install -m 0644 "$SRC/box-mcp-snippets-forwards.mjs" "$DEST/box-mcp-snippets-forwards.mjs"
install -m 0644 "$SRC/box-mcp-tmux-tools.mjs" "$DEST/box-mcp-tmux-tools.mjs"
install -m 0644 "$SRC/box-mcp-people.mjs" "$DEST/box-mcp-people.mjs"
install -m 0644 "$SRC/box-mcp-channels.mjs" "$DEST/box-mcp-channels.mjs"
install -m 0644 "$SRC/box-mcp-chat.mjs" "$DEST/box-mcp-chat.mjs"
install -m 0644 "$SRC/box-mcp-unit.mjs" "$DEST/box-mcp-unit.mjs"
install -m 0644 "$SRC/box-mcp-install.mjs" "$DEST/box-mcp-install.mjs"
install -m 0644 "$SRC/box-mcp-launchd.mjs" "$DEST/box-mcp-launchd.mjs"
install -m 0644 "$SRC/box-mcp-register.mjs" "$DEST/box-mcp-register.mjs"
PEERCRED_MSG="$("$NODE_BIN" "$SRC/peercred-install.mjs" "$SRC" "$DEST")" || PEERCRED_MSG="ERROR: box-mcp-peercred was not installed (peercred-install.mjs failed); the box MCP needs it to attest socket callers to their panes"
[ -z "$PEERCRED_MSG" ] || tt_warn "$PEERCRED_MSG"
install -m 0644 "$SRC/node-shim.sh" "$DEST/node-shim.sh"
NODE_SHIM="$(tt_node_shim_install "$INSTALL_ROOT" "$NODE_BIN" "$SRC/node-shim.sh")"
for v in "$SRC/VERSION" "$SRC/../SERVER_VERSION"; do
  [ -f "$v" ] && install -m 0644 "$v" "$DEST/VERSION" && break
done

cat > "$BIN_DIR/$CLI_NAME" <<CLI
#!/bin/sh
export TT_CONFIG_DIR="${CONFIG_DIR}"
export TT_INSTALL_ROOT="${INSTALL_ROOT}"
export RELAY_BASE_DOMAIN="${BASE}"
exec "${NODE_SHIM}" "${DEST}/termtether.mjs" "\$@"
CLI
chmod 0755 "$BIN_DIR/$CLI_NAME"

echo "==> Retiring the old relay connector + cert-renew units (Phase 5: broker + passthrough certs retired)"
for unit in termtether-connector.service termtether-cert-renew.timer termtether-cert-renew.service; do
  systemctl --user disable --now "$unit" >/dev/null 2>&1 || true
  rm -f "$UNIT_DIR/$unit"
done
rm -f "$DEST/connector.mjs" 2>/dev/null || true
systemctl --user daemon-reload || true
echo "==> connector + cert-renew retired; box reaches browsers via broker-less WebRTC signaling"

enroll_prompt() {
  local relay="$1" cli="$BIN_DIR/$CLI_NAME" h="${TT_HANDLE:-}" base
  base="${RELAY_BASE_DOMAIN:-$(tt_env_get "$relay" RELAY_BASE_DOMAIN)}"
  [ -n "$base" ] || base=termtether.io
  grep -q '^TT_CONNECTOR_CRED=' "$relay" 2>/dev/null && { tt_ok "already enrolled — skipping login"; return 0; }
  if ! { exec 3<>/dev/tty; } 2>/dev/null; then
    tt_say "  No interactive terminal. On https://$base/dashboard press \"+ Add a box\" and run the command on the new tile."; return 0
  fi
  tt_github_leadin
  if [ -z "$h" ]; then tt_say ""; printf '  Enroll this box now — enter your handle (leave blank to skip): ' >&3; IFS= read -r h <&3 || h=""; fi
  _ohint=""
  if [ -n "$h" ] && { if tt_owner_hint_show "$h"; then IFS= read -r _ohint <&3 || _ohint=""; fi; tt_owner_hint_take "$_ohint"; }; then
    "$cli" login "$h" ${TT_OWNER_ARG:+--owner "$TT_OWNER_ARG"} <&3 >&4 2>&4
    tt_ok "open:  https://sh.$base/$h"
  else tt_say "  Skipped. On https://$base/dashboard press \"+ Add a box\" and run the command on the new tile."; fi
  exec 3<&- 3>&-
}
if [ -z "${TT_SKIP_ENROLL:-}" ]; then
  enroll_prompt "$CONFIG_DIR/relay.env"
fi

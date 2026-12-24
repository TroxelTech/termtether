#!/usr/bin/env bash
set -euo pipefail

[ "$(id -u)" = 0 ] && { echo "install-mobilebar.sh: run as your user, not root." >&2; exit 1; }

SRC="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=product.sh
. "$SRC/product.sh"
# shellcheck source=ui.sh
. "$SRC/ui.sh"
# shellcheck source=ttyd-socket.sh
. "$SRC/ttyd-socket.sh"
# shellcheck source=ttyd-pin.sh
. "$SRC/ttyd-pin.sh"
# shellcheck source=term-post-move.sh
. "$SRC/term-post-move.sh"
# shellcheck source=../notify/termtether-product-dirs.sh
. "$SRC/../notify/termtether-product-dirs.sh"
tt_ui_init "termtether phone/tablet interface"
trap 'tt_ui_on_exit $?' EXIT
BASE="${RELAY_BASE_DOMAIN:-termtether.io}"
PRODUCT="${TT_PRODUCT:-$(tt_product_from_base "$BASE")}"
INSTALL_ROOT="${TT_INSTALL_ROOT:-$HOME/.local/share/$PRODUCT}"
CONFIG_DIR="${TT_CONFIG_DIR:-$HOME/.config/$PRODUCT}"
CLI_NAME="$PRODUCT"
CLI_PATH="$HOME/.local/bin/$CLI_NAME"
PROXY_UNIT="$(tt_proxy_unit "$PRODUCT")"

LISTEN_PORT="${TT_LISTEN_PORT:-4020}"

SRC_DIR="$(cd "$(dirname "$0")/mobilebar" && pwd)"
DEST="$INSTALL_ROOT/mobilebar"
UNIT_DIR="$HOME/.config/systemd/user"
NODE_BIN="${NODE_BIN:-$(command -v node)}"
tt_user_bus_env

TT_INSTALL_ROOT="$INSTALL_ROOT" tt_vendor_require "$SRC_DIR" || exit 1
tt_proxy_journal_begin "$INSTALL_ROOT" "$SRC"
echo "==> Deploying mobilebar assets to $DEST  (product: $PRODUCT)"
install -d "$DEST" "$UNIT_DIR" "$CONFIG_DIR"
NODE_SHIM="$(tt_node_shim_install "$INSTALL_ROOT" "$NODE_BIN")"
cp -a "$SRC_DIR"/. "$DEST"/
tt_prune_stale "$DEST" "$SRC_DIR"
for v in "$SRC_DIR/../VERSION" "$SRC_DIR/../../SERVER_VERSION" "$SRC_DIR/../SERVER_VERSION"; do
  [ -f "$v" ] && install -m 0644 "$v" "$DEST/VERSION" && break
done
[ -f "$SRC_DIR/../product.mjs" ] && install -m 0644 "$SRC_DIR/../product.mjs" "$DEST/product.mjs" || true
[ -f "$SRC_DIR/../../install/source-signing.pub" ] \
  && install -m 0644 "$SRC_DIR/../../install/source-signing.pub" "$DEST/source-signing.pub" \
  || echo "WARN: install/source-signing.pub missing — this box will refuse every signed pin set"

echo "==> Installing proxy deps in $DEST (vendored in this release; no npm)"
TT_INSTALL_ROOT="$INSTALL_ROOT" tt_vendor_install "$SRC_DIR" "$DEST" || exit 1
tt_ndc_install "$DEST" "$NODE_BIN" || { tt_err "the proxy was not restarted. Run \`$CLI_NAME update\` to finish."; exit 1; }

if [ ! -f "$CONFIG_DIR/webpush.env" ]; then
  echo "==> Generating VAPID + PUSH_TOKEN ($CONFIG_DIR/webpush.env)"
  TT_PRODUCT="$PRODUCT" TT_CONFIG_DIR="$CONFIG_DIR" TT_INSTALL_ROOT="$INSTALL_ROOT" \
    RELAY_BASE_DOMAIN="$BASE" TT_SKIP_RESTART=1 \
    bash "$SRC/generate-secrets.sh" "$DEST" \
    || echo "WARN: generate-secrets failed — Web Push stays off until webpush.env exists"
else
  echo "==> Web Push secrets already at $CONFIG_DIR/webpush.env"
fi
tt_harden_config "$CONFIG_DIR"

REQUIRES="$(tt_term_unit "$PRODUCT")"
write_proxy_unit() {
  local env desc tt_node_sigusr1=""
  case "$1" in
    socket:*) env="TTYD_SOCKET=${1#socket:}"; desc="ttyd ${1#socket:}" ;;
    *) tt_err "internal: the terminal upstream is not a socket ($1) — refusing to point the proxy at it"; return 1 ;;
  esac
  if "$NODE_BIN" --disable-sigusr1 -e 'process.exit(0)' >/dev/null 2>&1; then
    tt_node_sigusr1=--disable-sigusr1
  fi
  cat > "$UNIT_DIR/$PROXY_UNIT.new" <<UNIT || return 1
[Unit]
Description=termtether mobilebar proxy [$PRODUCT] (:$LISTEN_PORT -> $desc, injects tmux touch bar)
After=$REQUIRES
Requires=$REQUIRES

[Service]
Type=simple
Environment=LISTEN_PORT=$LISTEN_PORT
# Where the terminal is: always its Unix socket. Never a TCP port.
Environment=$env
# Per-product tree. Identity lives in TT_CONFIG_DIR (prod and dev do NOT share a box key).
Environment=TT_CONFIG_DIR=$CONFIG_DIR
Environment=TT_RELAY_ENV=$CONFIG_DIR/relay.env
Environment=TT_CLI=$CLI_PATH
Environment=TT_INSTALL_ROOT=$INSTALL_ROOT
# ORDER IS LOAD-BEARING. systemd applies EnvironmentFile= entries in the order listed and
# the LAST one wins, so site.env is listed LAST: the operator's own override file beats the generated
# relay.env. It used to be the other way round, by accident of this line order rather than by
# decision, which meant editing TT_ALLOWED_SUBS in site.env on a box installed with TT_ALLOWED= had
# no effect and said nothing. container/mobilebar/config.mjs states the same order explicitly and a
# test asserts the two agree - do not reorder these without changing both.
EnvironmentFile=-$CONFIG_DIR/relay.env
EnvironmentFile=-$CONFIG_DIR/webpush.env
EnvironmentFile=-$CONFIG_DIR/site.env
ExecStart=${NODE_SHIM}${tt_node_sigusr1:+ $tt_node_sigusr1} ${DEST}/proxy.mjs
Restart=always
RestartSec=2
# The box's own processes answer the owner's keys and taps: twice the default CPU weight among the owner's own
# user units (systemd does not delegate the io controller to the user manager, so IOWeight applies only where an
# admin delegates it). A weight, never a priority: no Nice below 0, no real-time class, nothing that needs root.
# tmux gets the same (tmux-env.mjs).
CPUWeight=200
IOWeight=200

[Install]
WantedBy=default.target
UNIT
  mv -f "$UNIT_DIR/$PROXY_UNIT.new" "$UNIT_DIR/$PROXY_UNIT"
}

USER_MANAGER_UP=1
tt_user_manager_ready || USER_MANAGER_UP=""
TTYD_MIGRATE_RC=0
# shellcheck disable=SC2034  # read by tt_linux_term_migrate and tt_ttyd_pin_adopt
TT_TTYD_PIN_BIN=""
TT_TTYD_PIN_RC=0
tt_ttyd_pin_ensure "$HOME/.local/bin" "$SRC/ttyd" || TT_TTYD_PIN_RC=$?
# shellcheck disable=SC2034  # TT_TTYD_PIN_BIN is read by tt_linux_term_migrate and tt_ttyd_pin_adopt
case "$TT_TTYD_PIN_RC" in
  0) TT_TTYD_PIN_BIN="$HOME/.local/bin/ttyd" ;;
  1) tt_warn "this release has no usable pinned ttyd ${TTYD_PIN_VERSION} for $(uname -m); the terminal keeps the ttyd it has." ;;
esac
# shellcheck disable=SC2034  # read by tt_linux_term_migrate (ttyd-socket.sh)
TT_TERM_PROXY_WRITE=write_proxy_unit TT_TERM_PROXY_UNIT="$PROXY_UNIT"
tt_linux_term_migrate "$UNIT_DIR" "$HOME" "$INSTALL_ROOT" "$PRODUCT" || TTYD_MIGRATE_RC=$?
if [ "$TTYD_MIGRATE_RC" = 0 ]; then tt_ttyd_pin_adopt "$UNIT_DIR" "$HOME" "$PRODUCT" "$INSTALL_ROOT" || TTYD_MIGRATE_RC=1; fi
case "$TT_TTYD_UPSTREAM" in
  socket:*) UPSTREAM_DESC="ttyd ${TT_TTYD_UPSTREAM#socket:}" ;;
  *) tt_err "internal: the terminal upstream is not a socket ($TT_TTYD_UPSTREAM) — refusing to point the proxy at it"; exit 1 ;;
esac
if tt_term_proxy_keep "$UNIT_DIR" "$REQUIRES" "$PROXY_UNIT" "$TTYD_MIGRATE_RC"; then
  exit 1
fi

echo "==> Installing $PROXY_UNIT (:$LISTEN_PORT -> $UPSTREAM_DESC)"
write_proxy_unit "$TT_TTYD_UPSTREAM" || exit 1

if [ -z "$USER_MANAGER_UP" ]; then
  tt_err "$PROXY_UNIT is written but not started: systemd's user manager is not running (see above)."
  exit 1
fi
systemctl --user daemon-reload
tt_proxy_enable "$PROXY_UNIT" || exit 1
systemctl --user restart "$PROXY_UNIT" || tt_warn "$PROXY_UNIT did not start — check: journalctl --user -u ${PROXY_UNIT%.service} -u ${REQUIRES%.service}"
tt_term_orphan_socket "$UNIT_DIR" "$REQUIRES" "$HOME"

if tt_http_ready "http://127.0.0.1:$LISTEN_PORT/__termtether/health"; then
  tt_ok "phone/tablet interface is up (proxy :$LISTEN_PORT → $UPSTREAM_DESC)"
else
  tt_notice action "the proxy is not answering on :$LISTEN_PORT yet." \
    "journalctl --user -u ${PROXY_UNIT%.service} -u ${REQUIRES%.service}"
fi
if [ "$TTYD_MIGRATE_RC" = 1 ]; then
  tt_err "the terminal ($REQUIRES) is not answering — see the lines above."
  tt_notice action "the terminal ($REQUIRES) is not answering." \
    "journalctl --user -u ${REQUIRES%.service}   (then \`$CLI_NAME doctor\`)"
fi

# shellcheck source=outside-changes.sh
. "$SRC/outside-changes.sh"
TT_OUTSIDE_LEDGER="${TT_OUTSIDE_LEDGER:-$HOME/.config/termtether/outside-changes.tsv}"
tt_tmux_sha_before=""
if [ -f "$HOME/.tmux.conf" ] && [ ! -L "$HOME/.tmux.conf" ]; then
  tt_tmux_sha_before="$(tt_outside_sha256 "$HOME/.tmux.conf" || true)"
fi
if [ -f "$SRC/../notify/install-hooks.sh" ]; then
  echo "==> Installing notification hooks (user-scope)"
  bash "$SRC/../notify/install-hooks.sh" \
    || echo "WARN: install-hooks failed — Web Push still works via $CONFIG_DIR/webpush.env"
fi
tt_outside_tmux_after_hooks "$TT_OUTSIDE_LEDGER" "$tt_tmux_sha_before" "$HOME/.tmux.conf"

tt_box_mcp_rc=0
"$CLI_PATH" box-mcp install || tt_box_mcp_rc=$?
case "$tt_box_mcp_rc" in
  0) tt_ok "box MCP is on (user unit). Add it to your agent CLIs: $CLI_NAME box-mcp register" ;;
  3) tt_hint "box MCP is off (switch in $CONFIG_DIR). Turn it on: $CLI_NAME box-mcp enable" ;;
  *) tt_notice note "box MCP not enabled on this run (see the install log); everything else is unaffected." \
       "$CLI_NAME box-mcp status" ;;
esac
tt_proxy_journal_end "$INSTALL_ROOT"

cli="$CLI_PATH"; h="${TT_HANDLE:-}"
if [ -z "$h" ] && [ -f "$CONFIG_DIR/relay.env" ]; then
  h="$(tt_env_get "$CONFIG_DIR/relay.env" TT_HANDLE)"
fi
tt_reenroll=""
if [ -n "${TT_STALE_CRED:-}" ] || { [ -n "${TT_MOVE_FROM:-}" ] && [ "${TT_ENROLL_MODE:-}" = session ]; }; then tt_reenroll=1; fi
if [ -z "$tt_reenroll" ] && grep -q '^TT_CONNECTOR_CRED=' "$CONFIG_DIR/relay.env" 2>/dev/null; then
  tt_ok "$CLI_NAME is already enrolled — skipping login"
elif [ "${TT_ENROLL_MODE:-}" = session ]; then
  if ! { exec 3<>/dev/tty; } 2>/dev/null; then
    tt_say "  Enroll it:  $CLI_NAME enroll --session"
  else
    "$cli" enroll --session <&3 >&4 2>&4
    base="${RELAY_BASE_DOMAIN:-$(tt_env_get "$CONFIG_DIR/relay.env" RELAY_BASE_DOMAIN)}"
    if [ "$(tt_env_get "$CONFIG_DIR/relay.env" TT_HANDLE)" = "$h" ] \
       && grep -q '^TT_CONNECTOR_CRED=' "$CONFIG_DIR/relay.env" 2>/dev/null; then
      tt_ok "open:  https://sh.${base:-termtether.io}/$h"
    fi
    exec 3<&- 3>&-
  fi
elif [ -z "$h" ]; then
  tt_log "no handle supplied: not enrolling (install.sh points at the dashboard)"
elif ! { exec 3<>/dev/tty; } 2>/dev/null; then
  tt_say "  Enroll it:  $CLI_NAME login $h$(tt_owner_hint_suffix)"
else
  _ohint=""; if tt_owner_hint_show "$h"; then IFS= read -r _ohint <&3 || _ohint=""; fi
  if tt_owner_hint_take "$_ohint"; then
    tt_github_leadin
    "$cli" login "$h" ${TT_OWNER_ARG:+--owner "$TT_OWNER_ARG"} <&3 >&4 2>&4
    base="${RELAY_BASE_DOMAIN:-$(tt_env_get "$CONFIG_DIR/relay.env" RELAY_BASE_DOMAIN)}"
    tt_ok "open:  https://sh.${base:-termtether.io}/$h"
  else tt_say "  Skipped. Enroll later:  $CLI_NAME login $h$(tt_owner_hint_suffix)"; fi
  exec 3<&- 3>&-
fi

tt_harden_config "$CONFIG_DIR"

if [ "${TT_ENROLL_MODE:-}" != session ] && [ -n "$h" ] && ! grep -q '^TT_CONNECTOR_CRED=' "$CONFIG_DIR/relay.env" 2>/dev/null; then
  tt_notice action "$CONFIG_DIR/relay.env has no device cred — this box will deny every session." \
    "$CLI_NAME login $h   (an old system install: copy /etc/termtether/relay.env into $CONFIG_DIR/ and restart)"
fi

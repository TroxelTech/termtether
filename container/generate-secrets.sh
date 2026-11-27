#!/usr/bin/env bash
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=product.sh
. "$SRC/product.sh"
BASE="${RELAY_BASE_DOMAIN:-termtether.io}"
PRODUCT="${TT_PRODUCT:-$(tt_product_from_base "$BASE")}"
CONFIG_DIR="${TT_CONFIG_DIR:-$HOME/.config/$PRODUCT}"
INSTALL_ROOT="${TT_INSTALL_ROOT:-$HOME/.local/share/$PRODUCT}"
PROXY_UNIT="$(tt_proxy_unit "$PRODUCT")"

MB="${1:-$INSTALL_ROOT/mobilebar}"     # dir containing node_modules/web-push
OUT="$CONFIG_DIR/webpush.env"
SUBJECT="${VAPID_SUBJECT:-mailto:admin@${BASE}}"

if [ -f "$OUT" ] && [ "${TT_FORCE:-}" != "1" ]; then
  echo "Already present: $OUT (skip; TT_FORCE=1 to regenerate and invalidate existing subscriptions)"
  exit 0
fi
if [ ! -d "$MB/node_modules/web-push" ]; then
  echo "ERROR: web-push not found in $MB/node_modules — run install-mobilebar.sh first," >&2
  echo "or pass the mobilebar source dir as arg 1." >&2
  exit 1
fi

read -r PUB PRIV < <(cd "$MB" && node -e 'const w=require("web-push");const k=w.generateVAPIDKeys();console.log(k.publicKey+" "+k.privateKey)')
TOKEN=$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')

install -d "$CONFIG_DIR"
TMP="$(mktemp "$OUT.XXXXXX")"
trap 'rm -f "$TMP"' EXIT
( umask 077; cat > "$TMP" <<EOF
VAPID_PUBLIC=$PUB
VAPID_PRIVATE=$PRIV
VAPID_SUBJECT=$SUBJECT
PUSH_TOKEN=$TOKEN
EOF
)
chmod 600 "$TMP"
mv -f "$TMP" "$OUT"
echo "Wrote $OUT (VAPID keypair + PUSH_TOKEN) for $PRODUCT."
if [ "${TT_SKIP_RESTART:-}" = 1 ]; then
  echo "Restart the proxy to load it:  systemctl --user restart ${PROXY_UNIT}"
else
  systemctl --user restart "$PROXY_UNIT" >/dev/null 2>&1 || \
    echo "Restart the proxy to load it:  systemctl --user restart ${PROXY_UNIT}"
fi

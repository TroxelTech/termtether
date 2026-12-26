#!/usr/bin/env bash
set -euo pipefail

TT_PAYLOAD=(container notify install.sh install/source-signing.pub LICENSE THIRD_PARTY_NOTICES.md)
TT_RELEASE_ASSETS=(install.sh install.ps1)
if [ "${1:-}" = --print-payload ]; then
  printf '%s\n' "${TT_PAYLOAD[@]}"
  exit 0
fi
if [ "${1:-}" = --print-release-inputs ]; then
  printf '%s\n' "${TT_PAYLOAD[@]}"
  for a in "${TT_RELEASE_ASSETS[@]}"; do
    case " ${TT_PAYLOAD[*]} " in *" $a "*) ;; *) printf '%s\n' "$a" ;; esac
  done
  exit 0
fi
cd "$(git rev-parse --show-toplevel)"

OUT="${1:-source.tgz}"
# shellcheck source=version.sh
. "$(git rev-parse --show-toplevel)/scripts/version.sh"
VER="$(server_version_name)"
git diff --quiet -- container || VER="$VER-dirty"

TT_TEST_ONLY=(
  --exclude='*.test.mjs'
  --exclude='container/cli-box-kit.mjs'
  --exclude='container/mobilebar/*/*/*-test-kit.mjs'
  --exclude='container/mobilebar/box-src.mjs'
  --exclude='container/mobilebar/budget-deltas'
  --exclude='container/mobilebar/bundle-budget.*.fold-*.tmp'
  --exclude='container/mobilebar/bundle-budget.json'
  --exclude='container/mobilebar/bundle-budget.md'
  --exclude='container/mobilebar/bundle-budget.mjs'
  --exclude='container/mobilebar/bundle-measure.mjs'
  --exclude='container/mobilebar/chat-engine-test-kit.mjs'
  --exclude='container/mobilebar/collab-test-kit.mjs'
  --exclude='container/mobilebar/handle.mjs'
  --exclude='container/mobilebar/instance.mjs'
  --exclude='container/mobilebar/keep-trying.mjs'
  --exclude='container/mobilebar/last-screen.mjs'
  --exclude='container/mobilebar/layout-tiers.mjs'
  --exclude='container/mobilebar/notif.mjs'
  --exclude='container/mobilebar/prefs.mjs'
  --exclude='container/mobilebar/quality-switch.mjs'
  --exclude='container/mobilebar/reconnect-schedule.mjs'
  --exclude='container/mobilebar/retry-offer-page.mjs'
  --exclude='container/mobilebar/shell-fakedom.mjs'
  --exclude='container/mobilebar/src-scan.mjs'
  --exclude='container/mobilebar/src-slices.mjs'
  --exclude='container/mobilebar/tunnel-page.mjs'
  --exclude='container/mobilebar/ui-src.mjs'
  --exclude='container/proxy-box-kit.mjs'
  --exclude='container/pty-harness.mjs'
  --exclude='container/scratch-env.mjs'
  --exclude='container/scratch-home.mjs'
  --exclude='container/test-kit.mjs'
  --exclude='container/tmux-conf-edit-test-kit.mjs'
  --exclude='container/tmux-sockets.mjs'
)
TT_DEV_ONLY=(--exclude='container/install-docker.sh')
TT_BUILD_ONLY=(
  --exclude='container/mobilebar/term-client.mjs'
  --exclude='container/mobilebar/term-proto.mjs'
  --exclude='container/mobilebar/toolbar-minify.mjs'
)
if [ "${TT_TOOLBAR_MIN:-}" = 1 ] && [ -n "${TT_TOOLBAR_MIN_FROM:-}" ]; then
  echo "error: set TT_TOOLBAR_MIN=1 (compile here) or TT_TOOLBAR_MIN_FROM=<dir> (adopt a pair), not both" >&2
  exit 2
fi
TT_PREBUILT=(--exclude='container/mobilebar/*.min.js' --exclude='container/mobilebar/toolbar.min.json')
{ [ "${TT_TOOLBAR_MIN:-}" = 1 ] || [ -n "${TT_TOOLBAR_MIN_FROM:-}" ]; } && TT_PREBUILT=()
if [ "${TT_PEERCRED:-}" = 1 ] && [ -n "${TT_PEERCRED_FROM:-}" ]; then
  echo "error: set TT_PEERCRED=1 (compile here) or TT_PEERCRED_FROM=<dir> (adopt), not both" >&2
  exit 2
fi
TT_PEERCRED_OUT=(--exclude='container/peercred')
{ [ "${TT_PEERCRED:-}" = 1 ] || [ -n "${TT_PEERCRED_FROM:-}" ]; } && TT_PEERCRED_OUT=()
if [ "${TT_TTYD:-}" = 1 ] && [ -n "${TT_TTYD_FROM:-}" ]; then
  echo "error: set TT_TTYD=1 (build here) or TT_TTYD_FROM=<dir> (adopt), not both" >&2
  exit 2
fi
TT_TTYD_OUT=(--exclude='container/ttyd')
{ [ "${TT_TTYD:-}" = 1 ] || [ -n "${TT_TTYD_FROM:-}" ]; } && TT_TTYD_OUT=()
TT_EXCLUDE=(--exclude='container/mobilebar/node_modules' --exclude='.git' "${TT_TEST_ONLY[@]}" "${TT_DEV_ONLY[@]}" "${TT_BUILD_ONLY[@]}" "${TT_PREBUILT[@]}" "${TT_PEERCRED_OUT[@]}" "${TT_TTYD_OUT[@]}")

SRC=.
VEND="$(mktemp -d)"
trap 'rm -rf "$VEND"' EXIT
if [ -n "${TT_BUILD_KEEP_TREE:-}" ]; then
  SRC="$(mktemp -d)"
  trap 'rm -rf "$VEND" "$SRC"' EXIT
  tar -cf - "${TT_EXCLUDE[@]}" --exclude='container/VERSION' "${TT_PAYLOAD[@]}" | tar -xpf - -C "$SRC"
fi
printf '%s\n' "$VER" > "$SRC/container/VERSION"
if [ -n "${TT_TOOLBAR_MIN_FROM:-}" ]; then
  node scripts/build-toolbar-min.mjs --from "$TT_TOOLBAR_MIN_FROM" "$SRC/container/mobilebar"
elif [ "${TT_TOOLBAR_MIN:-}" = 1 ]; then
  node scripts/build-toolbar-min.mjs "$SRC/container/mobilebar"
fi

if [ -n "${TT_PEERCRED_FROM:-}" ]; then
  node scripts/build-peercred.mjs --from "$TT_PEERCRED_FROM" "$SRC/container"
elif [ "${TT_PEERCRED:-}" = 1 ]; then
  PEERCRED_BUILD="$VEND/peercred"
  node scripts/build-peercred.mjs "$PEERCRED_BUILD"
  node scripts/build-peercred.mjs --from "$PEERCRED_BUILD" "$SRC/container"
fi

if [ -n "${TT_TTYD_FROM:-}" ]; then
  node scripts/build-ttyd.mjs --from "$TT_TTYD_FROM" "$SRC/container"
elif [ "${TT_TTYD:-}" = 1 ]; then
  node scripts/build-ttyd.mjs --fetch "$VEND/ttyd-src"
  node scripts/build-ttyd.mjs --sources "$VEND/ttyd-src" "$VEND/ttyd"
  node scripts/build-ttyd.mjs --from "$VEND/ttyd" "$SRC/container"
fi

mkdir -p "$VEND/container/mobilebar"
cp container/mobilebar/package.json container/mobilebar/package-lock.json "$VEND/container/mobilebar/"
bash scripts/vendor-node-modules.sh "$VEND/container/mobilebar" >&2

STAGE="$VEND/stage"
mkdir -p "$STAGE"
tar -cf - -C "$SRC" "${TT_EXCLUDE[@]}" "${TT_PAYLOAD[@]}" | tar -xpf - -C "$STAGE"
mv "$VEND/container/mobilebar/node_modules" "$STAGE/container/mobilebar/node_modules"
SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-$(git log -1 --format=%ct)}"
TAR=tar
command -v gtar >/dev/null 2>&1 && TAR=gtar
if "$TAR" --version 2>/dev/null | grep -q 'GNU tar'; then
  "$TAR" --create --format=gnu --sort=name --mtime="@${SOURCE_DATE_EPOCH}" \
    --owner=0 --group=0 --numeric-owner --mode='u+rwX,go+rX,go-w' \
    -C "$STAGE" "${TT_PAYLOAD[@]}" | gzip -n > "$OUT"
else
  echo "warning: $TAR is not GNU tar — $OUT is NOT reproducible (install GNU tar as gtar to fix)" >&2
  tar cf - -C "$STAGE" "${TT_PAYLOAD[@]}" | gzip > "$OUT"
fi
echo "built $OUT  version=$VER"
echo "deploy: scp $OUT root@<broker>:/opt/termtether/source.tgz && scp container/VERSION root@<broker>:/opt/termtether/VERSION"

#!/usr/bin/env bash
set -euo pipefail

TT_PAYLOAD=(container notify install.sh install/source-signing.pub LICENSE THIRD_PARTY_NOTICES.md)
if [ "${1:-}" = --print-payload ]; then
  printf '%s\n' "${TT_PAYLOAD[@]}"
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
  --exclude='container/mobilebar/box-src.mjs'
  --exclude='container/mobilebar/bundle-budget.json'
  --exclude='container/mobilebar/bundle-budget.md'
  --exclude='container/mobilebar/bundle-budget.mjs'
  --exclude='container/mobilebar/collab-test-kit.mjs'
  --exclude='container/mobilebar/handle.mjs'
  --exclude='container/mobilebar/instance.mjs'
  --exclude='container/mobilebar/layout-tiers.mjs'
  --exclude='container/mobilebar/notif.mjs'
  --exclude='container/mobilebar/prefs.mjs'
  --exclude='container/mobilebar/quality-switch.mjs'
  --exclude='container/mobilebar/reconnect-schedule.mjs'
  --exclude='container/mobilebar/shell-fakedom.mjs'
  --exclude='container/mobilebar/src-scan.mjs'
  --exclude='container/mobilebar/src-slices.mjs'
  --exclude='container/mobilebar/ui-src.mjs'
  --exclude='container/pty-harness.mjs'
  --exclude='container/test-kit.mjs'
  --exclude='container/tmux-sockets.mjs'
)
TT_DEV_ONLY=(--exclude='container/install-docker.sh')
TT_BUILD_ONLY=(--exclude='container/mobilebar/toolbar-minify.mjs')
if [ "${TT_TOOLBAR_MIN:-}" = 1 ] && [ -n "${TT_TOOLBAR_MIN_FROM:-}" ]; then
  echo "error: set TT_TOOLBAR_MIN=1 (compile here) or TT_TOOLBAR_MIN_FROM=<dir> (adopt a pair), not both" >&2
  exit 2
fi
TT_PREBUILT=(--exclude='container/mobilebar/*.min.js' --exclude='container/mobilebar/toolbar.min.json')
{ [ "${TT_TOOLBAR_MIN:-}" = 1 ] || [ -n "${TT_TOOLBAR_MIN_FROM:-}" ]; } && TT_PREBUILT=()
TT_EXCLUDE=(--exclude='container/mobilebar/node_modules' --exclude='.git' "${TT_TEST_ONLY[@]}" "${TT_DEV_ONLY[@]}" "${TT_BUILD_ONLY[@]}" "${TT_PREBUILT[@]}")

SRC=.
if [ -n "${TT_BUILD_KEEP_TREE:-}" ]; then
  SRC="$(mktemp -d)"
  trap 'rm -rf "$SRC"' EXIT
  tar -cf - "${TT_EXCLUDE[@]}" --exclude='container/VERSION' "${TT_PAYLOAD[@]}" | tar -xpf - -C "$SRC"
fi
printf '%s\n' "$VER" > "$SRC/container/VERSION"
if [ -n "${TT_TOOLBAR_MIN_FROM:-}" ]; then
  node scripts/build-toolbar-min.mjs --from "$TT_TOOLBAR_MIN_FROM" "$SRC/container/mobilebar"
elif [ "${TT_TOOLBAR_MIN:-}" = 1 ]; then
  node scripts/build-toolbar-min.mjs "$SRC/container/mobilebar"
fi

SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-$(git log -1 --format=%ct)}"
TAR=tar
command -v gtar >/dev/null 2>&1 && TAR=gtar
if "$TAR" --version 2>/dev/null | grep -q 'GNU tar'; then
  "$TAR" --create --format=gnu --sort=name --mtime="@${SOURCE_DATE_EPOCH}" \
    --owner=0 --group=0 --numeric-owner --mode='u+rwX,go+rX,go-w' \
    -C "$SRC" "${TT_EXCLUDE[@]}" "${TT_PAYLOAD[@]}" | gzip -n > "$OUT"
else
  echo "warning: $TAR is not GNU tar — $OUT is NOT reproducible (install GNU tar as gtar to fix)" >&2
  tar cf - -C "$SRC" "${TT_EXCLUDE[@]}" "${TT_PAYLOAD[@]}" | gzip > "$OUT"
fi
echo "built $OUT  version=$VER"
echo "deploy: scp $OUT root@<broker>:/opt/termtether/source.tgz && scp container/VERSION root@<broker>:/opt/termtether/VERSION"

#!/bin/sh
set -eu
target="$1"
mkdir -p /work /out
tar -xzf "/src/ttyd-${TTYD_VERSION}.tar.gz" -C /work
cd "/work/ttyd-${TTYD_VERSION}"
patch -p1 --no-backup-if-mismatch < "/src/ttyd-${TTYD_VERSION}-pause.patch"
PATH="/src/shim:$PATH" BUILD_TARGET="$target" bash ./scripts/cross-build.sh
cp build/ttyd /out/ttyd

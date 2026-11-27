#!/usr/bin/env bash
set -euo pipefail

DEV_USER="${DEV_USER:-dev}"

DOCKER_INSTALL_COMMIT=2b32480025b223ebfddae9a3a8bef09027680f53   # upstream commit "install: Deprecate Debian 11 Bullseye"
DOCKER_INSTALL_SHA256=fefa50ccd50efb42f438b506fc3a88574118f314aaf2a7cd5b6e1ffb1bffcf26

if command -v docker >/dev/null 2>&1; then
  echo "==> docker already installed ($(docker --version))"
else
  echo "==> Installing Docker via the official convenience script (docker-install@${DOCKER_INSTALL_COMMIT:0:12})"
  dl="$(mktemp -d)"
  trap 'rm -rf "$dl"' EXIT
  curl --proto '=https' --tlsv1.2 -fsSL -o "$dl/install.sh" \
    "https://raw.githubusercontent.com/docker/docker-install/${DOCKER_INSTALL_COMMIT}/install.sh"
  got="$(sha256sum "$dl/install.sh" | cut -d' ' -f1)"
  if [ "$got" != "$DOCKER_INSTALL_SHA256" ]; then
    echo "docker install script SHA256 mismatch (got ${got:-nothing}, want ${DOCKER_INSTALL_SHA256}) — refusing to run it" >&2
    exit 1
  fi
  LOAD_SCRIPT_COMMIT_SHA="$DOCKER_INSTALL_COMMIT" sh "$dl/install.sh"
fi

echo "==> Adding '$DEV_USER' to the docker group (rootless docker CLI for the session user)"
usermod -aG docker "$DEV_USER"

echo "==> Enabling + starting docker"
systemctl enable --now docker

echo "==> Verify"
systemctl is-active docker containerd
docker info 2>/dev/null | grep -iE "Server Version|Storage Driver|Cgroup Version"
echo "Note: an existing '$DEV_USER' shell must be re-opened (or 'newgrp docker') to pick up the group."

# shellcheck shell=bash
# shellcheck source=pkg-run.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/pkg-run.sh"
# shellcheck source=consent.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/consent.sh"
# shellcheck source=sudo-probe.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/sudo-probe.sh"
# shellcheck source=node-dist.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/node-dist.sh"

TT_NODE_FLOOR=18
NODE_MAJOR="${NODE_MAJOR:-22}"

tt_node_major() {
  local m
  m="$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null)" || m=""
  case "$m" in ''|*[!0-9]*) echo 0 ;; *) echo "$m" ;; esac
}

tt_node_user_nodes() {
  local d
  for d in "$(tt_node_user_root)"/node-v*/bin/node; do if [ -x "$d" ]; then printf '%s\n' "$d"; fi; done | sort -rV
  printf '%s\n' "$HOME/.local/bin/node" "$HOME/.volta/bin/node" \
    "${FNM_DIR:-$HOME/.local/share/fnm}/aliases/default/bin/node" "$HOME/.fnm/aliases/default/bin/node"
  for d in "${NVM_DIR:-$HOME/.nvm}"/versions/node/v*/bin/node; do if [ -x "$d" ]; then printf '%s\n' "$d"; fi; done | sort -rV
  return 0
}

tt_node_find() {
  local want="$1" p
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    [ -z "${TT_NODE_PATH_DIR:-}" ] || [ "$p" != "$TT_NODE_PATH_DIR/node" ] || continue
    [ -f "$p" ] && [ -x "$p" ] || continue
    [ "$(tt_node_major "$p")" -ge "$want" ] && { printf '%s' "$p"; return 0; }
  done <<EOF
$(type -ap node 2>/dev/null)
$(tt_node_user_nodes)
EOF
  return 1
}

TT_NODESOURCE_DEB_FPR=6F71F525282841EEDAF851B42F59B5F99B1BE0B4   # NSolid <nsolid-gpg@nodesource.com>
TT_NODESOURCE_RPM_FPR=242B813831AF09562B6C46F76B88DA4E3AF28A14   # Nodesource Operations <operations@nodesource.com>
TT_NODESOURCE_KEYS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/nodesource"

tt_nodesource_put() {
  local mode="$1" dest="$2" tmp rc=0
  tmp="$(mktemp)" || return 1
  cat > "$tmp"
  sudo install -D -m "$mode" "$tmp" "$dest" || rc=$?
  rm -f "$tmp"
  return "$rc"
}

tt_nodesource_apt() {
  local key="$TT_NODESOURCE_KEYS/nodesource-deb.asc" arch
  [ -s "$key" ] || { echo "    nodesource: the vendored key $key is missing" >&2; return 1; }
  arch="$(dpkg --print-architecture 2>/dev/null)" || arch=""
  case "$arch" in amd64|arm64) ;; *) echo "    nodesource: no packages for architecture '${arch:-unknown}'" >&2; return 1 ;; esac
  sudo rm -f /etc/apt/sources.list.d/nodesource.list /etc/apt/sources.list.d/nodesource.sources /usr/share/keyrings/nodesource.gpg || return 1
  sudo install -D -m 0644 "$key" /etc/apt/keyrings/nodesource.asc || return 1
  printf 'Types: deb\nURIs: https://deb.nodesource.com/node_%s.x\nSuites: nodistro\nComponents: main\nArchitectures: %s\nSigned-By: /etc/apt/keyrings/nodesource.asc\n' \
    "$NODE_MAJOR" "$arch" | tt_nodesource_put 0644 /etc/apt/sources.list.d/nodesource.sources || return 1
  printf 'Package: nodejs\nPin: origin deb.nodesource.com\nPin-Priority: 600\n' \
    | tt_nodesource_put 0644 /etc/apt/preferences.d/nodejs || return 1
  tt_pkg_wait_lock && tt_pkg_run "NodeSource repo: apt-get update (key $TT_NODESOURCE_DEB_FPR)" "${TT_PKG_APT[@]}" update
}

tt_nodesource_dnf() {
  local key="$TT_NODESOURCE_KEYS/nodesource-rpm.asc" arch
  [ -s "$key" ] || { echo "    nodesource: the vendored key $key is missing" >&2; return 1; }
  arch="$(uname -m)"
  case "$arch" in x86_64|aarch64) ;; *) echo "    nodesource: no packages for architecture '$arch'" >&2; return 1 ;; esac
  sudo rm -f /etc/yum.repos.d/nodesource-nodejs.repo /etc/yum.repos.d/nodesource-nsolid.repo || return 1
  sudo install -D -m 0644 "$key" /etc/pki/rpm-gpg/RPM-GPG-KEY-nodesource || return 1
  printf '[nodesource-nodejs]\nname=Node.js Packages (NodeSource) - %s\nbaseurl=https://rpm.nodesource.com/pub_%s.x/nodistro/nodejs/%s\npriority=9\nenabled=1\ngpgcheck=1\ngpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-nodesource\nmodule_hotfixes=1\n' \
    "$arch" "$NODE_MAJOR" "$arch" | tt_nodesource_put 0644 /etc/yum.repos.d/nodesource-nodejs.repo
}

tt_node_pm() {
  local m
  for m in apt-get dnf pacman apk zypper; do
    command -v "$m" >/dev/null 2>&1 && { printf '%s' "$m"; return 0; }
  done
  return 1
}

tt_node_install() {
  tt_pkg_sudo_prime || return 1
  case "$(tt_node_pm)" in
    apt-get)
      tt_pkg_apt_argv
      tt_nodesource_apt \
        && tt_pkg_wait_lock && tt_pkg_run "apt-get install nodejs" "${TT_PKG_APT[@]}" install nodejs ;;
    dnf)
      tt_pkg_run -q "dnf module reset nodejs" sudo dnf module reset -y nodejs || true
      tt_nodesource_dnf \
        && tt_pkg_run "dnf install nodejs (NodeSource key $TT_NODESOURCE_RPM_FPR)" sudo dnf install -y nodejs ;;
    pacman) tt_pkg_run "pacman install nodejs" sudo pacman -S --noconfirm --needed nodejs npm ;;
    apk) tt_pkg_run "apk add nodejs" sudo apk add --no-cache nodejs npm ;;
    zypper) tt_pkg_run "zypper install nodejs" sudo zypper --non-interactive install -y nodejs npm ;;
    *) return 1 ;;
  esac
}

tt_node_plan() {
  case "$(tt_node_pm)" in
    apt-get|dnf)
      local host=deb.nodesource.com pm=apt
      [ "$(tt_node_pm)" = dnf ] && { host=rpm.nodesource.com; pm=dnf; }
      tt_say "      nodejs ${NODE_MAJOR} from NodeSource (${host}), a third-party repository, not your distro's."
      tt_say "      Using sudo, this adds that repository to ${pm} with NodeSource's signing key (shipped with"
      tt_say "      termtether), then installs nodejs. The repository stays, so ${pm} upgrades nodejs from it later." ;;
    '') tt_say "      no supported package manager (apt, dnf, pacman, apk or zypper) was found to install it with" ;;
    *) tt_say "      nodejs from your distro's own packages ($(tt_node_pm)), using sudo" ;;
  esac
}

tt_node_user_plan() {
  tt_say "      Node.js ${TT_NODE_DIST_VERSION} just for $(id -un), no sudo: the official build from nodejs.org, checked"
  tt_say "      against SHASUMS256.txt signed by Node's release keys (shipped with termtether), unpacked in"
  tt_say "      $(tt_node_user_root). Links named node, npm and npx go in ~/.local/bin unless you have them there."
}

tt_node_obtain() {
  local mode="${TT_NODE_INSTALL:-}" sys=1 usr=1 sys_why="" usr_why="" pick=""
  case "$mode" in
    rootless) mode=user ;;
    ''|system|user) ;;
    *) tt_err "TT_NODE_INSTALL='$mode' is not one of: system, user"; return 1 ;;
  esac
  tt_step "termtether needs Node.js ${TT_NODE_FLOOR} or newer to install itself, and this box does not have one."
  if ! tt_node_pm >/dev/null; then
    sys=""; sys_why="no supported package manager (apt, dnf, pacman, apk or zypper) was found to install it with"
  elif [ "$mode" != system ] && tt_consent_possible && ! tt_sudo_usable; then
    sys=""; sys_why="$(tt_sudo_why)"
  fi
  tt_node_dist_supported || { usr=""; usr_why="$TT_NODE_DIST_WHY"; }
  case "$mode" in
    system) usr=""; usr_why="${usr_why:-TT_NODE_INSTALL=system}" ;;
    user)   sys=""; sys_why="${sys_why:-TT_NODE_INSTALL=user}" ;;
  esac
  if [ -z "$sys$usr" ]; then
    tt_err "termtether cannot install Node.js ${TT_NODE_FLOOR}+ on this box by itself."
    tt_hint "  with the package manager: no — ${sys_why}."
    tt_hint "  without root, from nodejs.org: no — ${usr_why}."
    tt_node_ways_forward
    return 1
  fi
  if [ -n "$sys" ] && [ -n "$usr" ]; then
    tt_say "      Two ways to get it:"
    tt_say "      [s] system-wide, with sudo:"
    tt_node_plan
    tt_say "      [u] just for you, without sudo:"
    tt_node_user_plan
    if [ -n "${TERMTETHER_YES:-}" ] || ! tt_consent_possible; then
      if tt_consent_pkgs "Install it now?"; then
        pick=system
        tt_hint "installing system-wide; TT_NODE_INSTALL=user installs it just for you instead."
      fi
    else
      pick="$(tt_consent_pick "Install it system-wide (s), just for you (u), or not now? [s/u/N]" system user)" || pick=""
    fi
  elif [ -n "$sys" ]; then
    tt_node_plan
    if [ -n "$usr_why" ] && [ "$mode" != system ]; then tt_hint "(an install without sudo is not possible here: ${usr_why}.)"; fi
    if tt_consent_pkgs "Install it now?"; then pick=system; fi
  else
    if [ -n "$sys_why" ] && [ "$mode" != user ]; then tt_say "      Not system-wide: ${sys_why}."; fi
    tt_node_user_plan
    if tt_consent_pkgs "Install it now?"; then pick=user; fi
  fi
  case "$pick" in
    system)
      echo "==> installing Node.js ${NODE_MAJOR} with the package manager (have: $(tt_node_find 1 || echo none))"
      tt_say "  installing Node.js ${NODE_MAJOR} — progress goes to the log, a line here every ${TT_PKG_HEARTBEAT:-10}s while it runs."
      tt_node_install || tt_warn "the Node.js ${NODE_MAJOR} install did not complete — checking what is already on PATH." ;;
    user)
      echo "==> installing Node.js ${TT_NODE_DIST_VERSION} for $(id -un) only (no sudo)"
      tt_say "  downloading Node.js ${TT_NODE_DIST_VERSION} from nodejs.org and verifying it (about 30 MB)…"
      if tt_node_dist_install; then
        tt_node_dist_link_user_bin "$TT_NODE_DIST_BIN"
        tt_ok "Node.js ${TT_NODE_DIST_VERSION}: signature and SHA256 verified, installed in $(tt_node_user_root)"
      else
        tt_err "Node.js was not installed: a download or a check failed (the log says which). Nothing unverified was kept."
      fi ;;
    *)
      tt_err "nothing was installed, and termtether cannot install without Node.js ${TT_NODE_FLOOR}+."
      if [ -n "$sys" ] && [ -n "$usr" ]; then
        tt_hint "Re-run with the owner's yes to install it: TERMTETHER_YES=1 (or from a terminal, and answer s or u)."
      else
        tt_hint "Re-run with the owner's yes to install it: TERMTETHER_YES=1 (or from a terminal, and answer y)."
      fi
      if [ -n "$usr" ]; then tt_hint "Without sudo: TT_NODE_INSTALL=user TERMTETHER_YES=1 installs it just for you."; fi
      return 1 ;;
  esac
  return 0
}

tt_node_ways_forward() {
  local why or=""
  why="$(tt_sudo_why 2>/dev/null || true)"
  tt_hint "Ways forward:"
  if [ "${TT_NODE_INSTALL:-}" != user ] && [ "${TT_NODE_INSTALL:-}" != rootless ] && tt_node_dist_supported; then
    tt_hint "  - let termtether install Node.js ${TT_NODE_DIST_VERSION} just for you, no root needed (verified, from nodejs.org):"
    tt_hint "    re-run with   TT_NODE_INSTALL=user TERMTETHER_YES=1"
    or="or "
  fi
  tt_hint "  - ${or}install Node.js ${TT_NODE_FLOOR}+ as this user, no root needed, with nvm, fnm or volta"
  tt_hint "    (https://nodejs.org/en/download), then re-run this installer; it finds them off PATH too."
  if tt_node_pm >/dev/null; then
    tt_hint "  - or have an administrator install Node.js ${TT_NODE_FLOOR}+ system-wide, then re-run: $(tt_sudo_admin_pkg_cmd nodejs)"
    tt_hint "    works where the distro's nodejs is ${TT_NODE_FLOOR}+; older releases (Ubuntu 22.04) need NodeSource or nodejs.org.${why:+ (Not from this account: ${why}.)}"
  fi
}

tt_node_path_front() {
  local bin="$1" dir="${TT_NODE_PATH_DIR:-}" from t
  if [ -z "$dir" ] || ! tt_node_path_reusable "$dir"; then
    dir="$(mktemp -d "${TMPDIR:-/tmp}/termtether-node.XXXXXX" 2>/dev/null)" || dir=""
    [ -z "$dir" ] || TT_NODE_PATH_MADE="$dir"
  fi
  if [ -z "$dir" ]; then
    PATH="$(dirname "$bin"):$PATH"
  else
    from="$(dirname "$bin")"
    rm -f "$dir/node" "$dir/npm" "$dir/npx" "$dir/corepack"
    ln -s "$bin" "$dir/node"
    for t in npm npx corepack; do
      if [ -x "$from/$t" ]; then ln -s "$from/$t" "$dir/$t"; fi
    done
    TT_NODE_PATH_DIR="$dir"
    export TT_NODE_PATH_DIR
    case ":$PATH:" in *":$dir:"*) ;; *) PATH="$dir:$PATH" ;; esac
  fi
  export PATH
  hash -r
}

tt_node_path_reusable() {
  local d="$1"
  [ -d "$d" ] && [ ! -L "$d" ] && [ -O "$d" ] || return 1
  case "${d##*/}" in termtether-node.?*) return 0 ;; *) return 1 ;; esac
}

TT_NODE_PATH_MADE=""

tt_node_path_cleanup() {
  local d="${TT_NODE_PATH_MADE:-}"
  TT_NODE_PATH_MADE=""
  [ -n "$d" ] || return 0
  tt_node_path_reusable "$d" || return 0
  rm -f "$d/node" "$d/npm" "$d/npx" "$d/corepack" 2>/dev/null || true
  rmdir "$d" 2>/dev/null || true
  return 0
}

tt_node_ensure() {
  local want="${1:-$TT_NODE_FLOOR}" found tt_node_upgrade=""
  if ! tt_node_find "$want" >/dev/null; then
    if ! tt_node_find "$TT_NODE_FLOOR" >/dev/null; then
      tt_node_obtain || return 1
    elif ! tt_node_pm >/dev/null; then
      :   # nothing to upgrade it with; the node that is here works
    elif tt_consent_possible && ! tt_sudo_usable; then
      tt_hint "keeping Node.js $(tt_node_major "$(tt_node_find "$TT_NODE_FLOOR")") (termtether runs on it), not upgrading to ${NODE_MAJOR}: $(tt_sudo_why)."
    else
      tt_step "Node.js $(tt_node_major "$(tt_node_find "$TT_NODE_FLOOR")") is here; termtether would upgrade it to ${NODE_MAJOR}."
      tt_node_plan
      if tt_consent_pkgs "Upgrade Node.js now?"; then tt_node_upgrade=1; else tt_node_upgrade=""; fi
    fi
    if [ -n "$tt_node_upgrade" ]; then
      echo "==> installing Node.js ${NODE_MAJOR} (have: $(tt_node_find 1 || echo none))"
      tt_say "  installing Node.js ${NODE_MAJOR} — progress goes to the log, a line here every ${TT_PKG_HEARTBEAT:-10}s while it runs."
      tt_node_install || tt_warn "the Node.js ${NODE_MAJOR} install did not complete — checking what is already on PATH."
    fi
  fi
  found="$(tt_node_find "$want" || tt_node_find "$TT_NODE_FLOOR")" || {
    tt_err "Node.js ${TT_NODE_FLOOR} or newer is required, and none is on PATH (found: $(type -ap node 2>/dev/null | tr '\n' ' ' || true))."
    tt_node_ways_forward
    return 1
  }
  NODE_BIN="$found"
  export NODE_BIN
  if [ "$(command -v node 2>/dev/null || true)" != "$NODE_BIN" ]; then
    tt_node_path_front "$NODE_BIN"
  fi
  echo "    node $("$NODE_BIN" --version 2>/dev/null || echo '?') [$NODE_BIN]"
}

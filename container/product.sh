# shellcheck shell=bash
tt_product_from_base() {
  local b="${1:-termtether.io}"
  b="$(printf '%s' "$b" | tr '[:upper:]' '[:lower:]')"
  b="${b%.}"
  case "$b" in
    ''|termtether.io) printf '%s' termtether ;;
    termtether.dev) printf '%s' termtether-dev ;;
    *.termtether.io) printf 'termtether-%s' "${b%.termtether.io}" ;;
    *) printf 'termtether-%s' "$(printf '%s' "$b" | tr -c 'a-z0-9' '-' | sed 's/-\+/-/g; s/^-//; s/-$//')" ;;
  esac
}

tt_proxy_unit() {
  local p="${1:-termtether}"
  if [ "$p" = termtether ]; then printf '%s' termtether-mobilebar.service
  else printf '%s' "${p}-mobilebar.service"
  fi
}

tt_term_unit() {
  local p="${1:-termtether}"
  if [ "$p" = termtether ]; then printf '%s' termtether-term.service
  else printf '%s' "${p}-term.service"
  fi
}
tt_term_rundir() { printf '%s' "${1:-termtether}"; }

tt_mac_label() {
  local p="${1:-termtether}"
  if [ "$p" = termtether ]; then printf '%s' io.termtether.mobilebar
  else printf '%s' "io.${p}.mobilebar"
  fi
}

tt_prune_stale() {
  local dest="$1" src="$2" f base
  [ -d "$dest" ] && [ -d "$src" ] || return 0    # nothing to reconcile against — never guess
  for f in "$dest"/*; do
    [ -f "$f" ] || continue                      # directories are never pruned
    base="$(basename "$f")"
    case "$base" in
      node_modules|package-lock.json|VERSION|product.mjs|source-signing.pub) continue ;;
    esac
    [ -e "$src/$base" ] && continue              # still shipped
    echo "    retiring $base (no longer in this release)"
    rm -f "$f"
  done
}

tt_mode() {   # <path> -> octal permission bits, GNU or BSD stat; empty if neither works
  stat -c '%a' "$1" 2>/dev/null || stat -f '%OLp' "$1" 2>/dev/null || true
}

tt_set_mode() {
  local want="$1" p="$2" have
  [ -e "$p" ] || return 0
  have="$(tt_mode "$p")"
  [ "$have" = "$want" ] && return 0
  if chmod "$want" "$p" 2>/dev/null; then
    echo "    mode ${have:-?} -> $want  $p"
  else
    echo "    WARN: could not chmod $want $p (not owned by $(id -un)?)" >&2
  fi
}

tt_harden_config() {
  local dir="$1" f d
  [ -n "$dir" ] && [ -d "$dir" ] || return 0
  tt_set_mode 700 "$dir"
  for f in "$dir"/*.env "$dir"/*.json "$dir"/grants "$dir"/automode "$dir"/tls/privkey.pem; do
    [ -f "$f" ] && tt_set_mode 600 "$f"
  done
  for d in tls hdn-keys dev-signing run proxy-run; do
    [ -d "$dir/$d" ] || continue
    tt_set_mode 700 "$dir/$d"
    [ "$d" = tls ] || [ "$d" = run ] || [ "$d" = proxy-run ] && continue
    for f in "$dir/$d"/*; do [ -f "$f" ] && tt_set_mode 600 "$f"; done
  done
  return 0
}

tt_harden_code_dir() {
  local d
  for d in "$@"; do
    [ -n "$d" ] && [ -d "$d" ] || continue
    chmod -R go-w "$d" 2>/dev/null || echo "    WARN: could not strip group/world write under $d" >&2
  done
  return 0
}

tt_tmux_plugin_pin() {   # <repo-name> -> commit sha, or nothing for an unknown repo
  case "$1" in
    tmux-resurrect) printf '%s' cff343cf9e81983d3da0c8562b01616f12e8d548 ;;   # pinned upstream master commit
    tmux-continuum) printf '%s' 0698e8f4b17d6454c71bf5212895ec055c578da0 ;;   # pinned upstream master commit
    *) return 1 ;;
  esac
}

tt_clone_pinned() {
  local url="$1" dest="$2" sha="$3" tmp
  [ -d "$dest/.git" ] && return 0
  case "$sha" in *[!0-9a-f]*|'') echo "    refusing to clone $url: pin '$sha' is not a commit sha" >&2; return 1 ;; esac
  [ "${#sha}" -eq 40 ] || { echo "    refusing to clone $url: pin '$sha' is not a full commit sha" >&2; return 1; }
  tmp="$(mktemp -d "$(dirname "$dest")/.$(basename "$dest").XXXXXX")" || return 1
  if git init -q "$tmp" >/dev/null 2>&1 \
     && git -C "$tmp" remote add origin "$url" \
     && git -C "$tmp" fetch -q --depth 1 origin "$sha" >/dev/null 2>&1 \
     && git -C "$tmp" -c advice.detachedHead=false checkout -q FETCH_HEAD >/dev/null 2>&1 \
     && [ "$(git -C "$tmp" rev-parse HEAD 2>/dev/null)" = "$sha" ] \
     && mv "$tmp" "$dest"; then
    return 0
  fi
  rm -rf "${tmp:?}"
  return 1
}

TT_TMUX_FLOOR="${TT_TMUX_FLOOR:-3.5}"

tt_version_key() {
  local v="${1:-}" rank=0 rel=1 last major minor micro
  v="${v#tmux }"; v="${v# }"; v="${v#next-}"; v="${v%% *}"
  case "$v" in *-rc*) rel=0; v="${v%%-rc*}" ;; esac
  last="${v#"${v%?}"}"
  case "$last" in [a-z]) rank=$(( $(printf '%d' "'$last") - 96 )); v="${v%?}" ;; esac
  case "$v" in ''|*[!0-9.]*) return 1 ;; esac
  local IFS=.
  # shellcheck disable=SC2086
  set -- $v
  major="${1:-0}"; minor="${2:-0}"; micro="${3:-0}"
  printf '%d' "$(( ((((10#$major * 1000) + 10#$minor) * 1000 + 10#$micro) * 100 + rank) * 2 + rel ))"
}

tt_version_ge() {
  local a b
  a="$(tt_version_key "${1:-}")" || return 1
  b="$(tt_version_key "${2:-}")" || return 1
  [ "$a" -ge "$b" ]
}

tt_tmux_version() {
  local out
  out="$("${1:-tmux}" -V 2>/dev/null)" || return 1
  out="${out#tmux }"; out="${out%% *}"
  [ -n "$out" ] || return 1
  printf '%s' "$out"
}

tt_tmux_ok() {
  local v
  v="$(tt_tmux_version "${1:-tmux}")" || return 1
  tt_version_ge "$v" "$TT_TMUX_FLOOR"
}

TT_TTYD_FLOOR="${TT_TTYD_FLOOR:-1.7.7}"
TT_TTYD_SOCKET_MIN=1.4.0
if ! tt_version_ge "$TT_TTYD_FLOOR" "$TT_TTYD_SOCKET_MIN"; then TT_TTYD_FLOOR="$TT_TTYD_SOCKET_MIN"; fi

tt_ttyd_version() {
  local out
  out="$("${1:-ttyd}" --version 2>/dev/null | head -1)" || return 1
  out="${out#ttyd }"; out="${out#version }"; out="${out#v}"; out="${out%% *}"
  case "$out" in *-rc*) : ;; *-*) out="${out%%-*}" ;; esac
  [ -n "$out" ] || return 1
  printf '%s' "$out"
}

tt_ttyd_ok() {
  local v
  v="$(tt_ttyd_version "${1:-ttyd}")" || return 1
  tt_version_ge "$v" "$TT_TTYD_FLOOR"
}

tt_node_shim_install() {
  local root="$1" node="$2" src="${3:-}" dir tmp
  [ -n "$src" ] || src="$(CDPATH="" cd -- "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/node-shim.sh"
  [ -n "$root" ] && [ -f "$src" ] || { echo "tt_node_shim_install: need an install root and $src" >&2; return 1; }
  case "$node" in /*) ;; *) echo "tt_node_shim_install: '$node' is not an absolute node path" >&2; return 1 ;; esac
  dir="$root/bin"
  install -d -m 0755 "$dir" && install -m 0755 "$src" "$dir/node" || return 1
  tmp="$dir/.node.path.$$"
  printf '%s\n' "$node" > "$tmp" && chmod 0644 "$tmp" && mv -f "$tmp" "$dir/node.path" || { rm -f "$tmp"; return 1; }
  printf '%s' "$dir/node"
}

tt_relayenv_cli() {
  if [ -n "${TT_RELAYENV_CLI:-}" ] && [ -f "$TT_RELAYENV_CLI" ]; then printf '%s' "$TT_RELAYENV_CLI"; return; fi
  if [ -n "${SRC:-}" ] && [ -f "$SRC/container/mobilebar/relayenv-cli.mjs" ]; then printf '%s' "$SRC/container/mobilebar/relayenv-cli.mjs"; return; fi
  if [ -n "${BAR_DIR:-}" ] && [ -f "$BAR_DIR/relayenv-cli.mjs" ]; then printf '%s' "$BAR_DIR/relayenv-cli.mjs"; return; fi
  local here; here="$(CDPATH="" cd -- "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
  if [ -f "$here/mobilebar/relayenv-cli.mjs" ]; then printf '%s' "$here/mobilebar/relayenv-cli.mjs"; return; fi
  echo "tt_relayenv_cli: cannot find relayenv-cli.mjs" >&2
  return 1
}
tt_relay_set() {   # <relay.env> <KEY> <VALUE>
  local cli nodebin
  cli="$(tt_relayenv_cli)" || return 1
  nodebin="${NODE_BIN:-$(command -v node || true)}"
  [ -n "$nodebin" ] || { echo "tt_relay_set: node not found" >&2; return 1; }
  "$nodebin" "$cli" set "$1" "$2" "$3"
}
tt_relay_unset() { # <relay.env> <KEY>
  local cli nodebin
  cli="$(tt_relayenv_cli)" || return 1
  nodebin="${NODE_BIN:-$(command -v node || true)}"
  [ -n "$nodebin" ] || { echo "tt_relay_unset: node not found" >&2; return 1; }
  "$nodebin" "$cli" unset "$1" "$2"
}
tt_relay_seed() {  # <relay.env> KEY=VALUE...
  local cli nodebin file
  file="$1"; shift
  cli="$(tt_relayenv_cli)" || return 1
  nodebin="${NODE_BIN:-$(command -v node || true)}"
  [ -n "$nodebin" ] || { echo "tt_relay_seed: node not found" >&2; return 1; }
  "$nodebin" "$cli" seed "$file" "$@"
}


TT_NDC_VERSION=0.32.3

tt_ndc_pin_sha() {
  case "$1" in
    linux-x64)       printf '%s' 4092afc9cd594a3326eb1bd823da452b227b742ea8222689b2cea6f7344cf67a ;;
    linux-arm64)     printf '%s' 4bdbd80aeb11fb0a903318defe663a833a1f0af2615450fe10dab75c81723445 ;;
    linux-arm)       printf '%s' 4212da9a978bf6fb37e6147230268cbdf4ac19297ffa9b93cc05acde129137fb ;;
    linuxmusl-x64)   printf '%s' 543dbd84b2f15b531714b51f8ce29a4690a8d6af6ee69affd5cec5b85c54e871 ;;
    linuxmusl-arm64) printf '%s' 894f7ad9f7a78c2f8cf3ba8c1dc24774322cc3f1bad68891cadf5f1223dcfd63 ;;
    linuxmusl-arm)   printf '%s' c1d9eaf66a5c14c719947b755db91d7604ebaa6d09b8e75b7a177f239ea19950 ;;
    darwin-x64)      printf '%s' 4f79b7ff0fe035db8d2006842537aca2a2def957569aae6ff578107b56adec38 ;;
    darwin-arm64)    printf '%s' 69fbffdacb9abda2a76809693443328b6aad71af25947e0733913340365f4da8 ;;
    *) return 1 ;;
  esac
}

tt_sha256_of() {
  if   command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  elif command -v shasum    >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  else return 1; fi
}

tt_ndc_platform() {
  local node="${1:-node}" pa glibc
  pa="$("$node" -p 'process.platform+"-"+process.arch' 2>/dev/null)" || return 1
  [ -n "$pa" ] || return 1
  case "$pa" in
    linux-*)
      glibc="$("$node" -p 'process.report.getReport().header.glibcVersionRuntime||""' 2>/dev/null)" || glibc=""
      [ -n "$glibc" ] || pa="linuxmusl-${pa#linux-}" ;;
  esac
  printf '%s' "$pa"
}

_tt_ndc_warn() {
  if command -v tt_warn >/dev/null 2>&1; then tt_warn "$*"; else echo "  ⚠ $*" >&2; fi
}

tt_ndc_install() {
  local dir="$1" node="${2:-}" pkg ver suffix sha asset cache_dir cache tmp got
  pkg="$dir/node_modules/node-datachannel"
  [ -f "$pkg/package.json" ] || return 0          # not installed (optional dep skipped): nothing to do
  [ -n "$node" ] || node="$(command -v node 2>/dev/null)" || true
  [ -n "$node" ] || { _tt_ndc_warn "node-datachannel: no node to inspect the platform — WebRTC disabled"; return 0; }
  ver="$("$node" -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).version' "$pkg/package.json" 2>/dev/null)" || ver=""
  if [ "$ver" != "$TT_NDC_VERSION" ]; then
    _tt_ndc_warn "node-datachannel ${ver:-?} has no pinned prebuild — WebRTC disabled"; return 0
  fi
  suffix="$(tt_ndc_platform "$node")" || suffix=""
  sha="$(tt_ndc_pin_sha "$suffix")" || sha=""
  if [ -z "$sha" ]; then
    _tt_ndc_warn "node-datachannel: no pinned prebuild for '${suffix:-unknown}' — WebRTC disabled"; return 0
  fi
  asset="node-datachannel-v${TT_NDC_VERSION}-napi-v8-${suffix}.tar.gz"
  cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/termtether/prebuilds"
  cache="$cache_dir/$asset"
  mkdir -p "$cache_dir" 2>/dev/null || { _tt_ndc_warn "node-datachannel: cannot create $cache_dir — WebRTC disabled"; return 0; }
  if [ -f "$cache" ]; then
    got="$(tt_sha256_of "$cache")" || got=""
    if [ "$got" != "$sha" ]; then
      _tt_ndc_warn "node-datachannel: cached prebuild failed its SHA256 check — discarding it and fetching again"
      rm -f "$cache"
    fi
  fi
  if [ ! -f "$cache" ]; then
    tmp="$(mktemp "$cache_dir/.${asset}.XXXXXX")" || { _tt_ndc_warn "node-datachannel: mktemp failed — WebRTC disabled"; return 0; }
    if ! curl --proto '=https' --tlsv1.2 -fsSL \
         "https://github.com/murat-dogan/node-datachannel/releases/download/v${TT_NDC_VERSION}/${asset}" -o "$tmp"; then
      rm -f "$tmp"; _tt_ndc_warn "node-datachannel prebuild download failed — WebRTC disabled"; return 0
    fi
    got="$(tt_sha256_of "$tmp")" || { rm -f "$tmp"; _tt_ndc_warn "node-datachannel: no sha256 tool to verify the prebuild — refusing it; WebRTC disabled"; return 0; }
    if [ "$got" != "$sha" ]; then
      rm -f "$tmp"
      _tt_ndc_warn "node-datachannel prebuild SHA256 mismatch (got $got, want $sha) — refusing it; WebRTC disabled"
      return 0
    fi
    mv -f "$tmp" "$cache" || { rm -f "$tmp"; _tt_ndc_warn "node-datachannel: could not cache the prebuild — WebRTC disabled"; return 0; }
  fi
  if ! { mkdir -p "$pkg/build/Release" && tar -xzf "$cache" -C "$pkg" build/Release/node_datachannel.node; }; then
    rm -f "$pkg/build/Release/node_datachannel.node"
    _tt_ndc_warn "node-datachannel: extracting the prebuild failed — WebRTC disabled"; return 0
  fi
  echo "    node-datachannel prebuild: SHA256 verified ✓ (${suffix})"
}

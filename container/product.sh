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

# SAFETY: By default, on a first install, the session signing keys are pinned with a human present (TT_PIN_KEYS=0 or a failed fetch leaves live keys), so a compromised control plane cannot later publish its own key and mint sessions for an allowed user.
tt_session_pin_capture() {
  local relay="$1" base="$2" url body err rc=0 out nodebin here
  [ "${TT_PIN_KEYS:-1}" != "0" ] || return 0
  [ -z "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ] || return 0
  if [ -f "$relay" ] && grep -q '^TT_SESSION_JWKS=[^[:space:]]' "$relay"; then return 0; fi
  url="https://auth.$base/.well-known/jwks.json"
  body="$(mktemp "${TMPDIR:-/tmp}/tt-jwks.XXXXXX")" || return 1
  err="$(curl --proto '=https' --tlsv1.2 -fsS --max-time 15 "$url" -o "$body" 2>&1)" || rc=$?
  if [ "$rc" != 0 ]; then
    rm -f "$body"
    tt_warn "could not reach https://auth.$base ($(printf '%s' "${err:-curl exit $rc}" | head -n 1 | LC_ALL=C tr -d '\000-\037\177')) — the session signing key was NOT pinned."
    tt_hint "the box still trusts the live relay key. Re-run once auth.$base is reachable, or set"
    tt_hint "TT_PIN_KEYS=0 to acknowledge and skip."
    return 0
  fi
  here="$(CDPATH="" cd -- "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
  nodebin="${NODE_BIN:-$(command -v node || true)}"
  [ -n "$nodebin" ] || { rm -f "$body"; echo "tt_session_pin_capture: node not found" >&2; return 1; }
  rc=0
  out="$("$nodebin" "$here/mobilebar/session-jwks.mjs" < "$body")" || rc=$?
  rm -f "$body"
  if [ "$rc" != 0 ]; then
    tt_warn "auth.$base served no session keys this box can pin ($(printf '%s' "${out:-session-jwks.mjs exit $rc}" | head -n 1 | LC_ALL=C tr -d '\000-\037\177')) — the session signing key was NOT pinned."
    tt_hint "the box still trusts the live relay key. Re-run once auth.$base serves its key set, or set"
    tt_hint "TT_PIN_KEYS=0 to acknowledge and skip."
    return 0
  fi
  tt_relay_set "$relay" TT_SESSION_JWKS "$out"
  tt_ok "session signing key pinned (the control plane can no longer forge a session)"
  tt_hint "rotation for installed boxes rides the signed pin set"
}


TT_NDC_VERSION=0.33.7

tt_ndc_npm_name() {
  case "$1" in
    linux-x64)       printf '%s' linux-x64-gnu ;;
    linux-arm64)     printf '%s' linux-arm64-gnu ;;
    linuxmusl-x64)   printf '%s' linux-x64-musl ;;
    linuxmusl-arm64) printf '%s' linux-arm64-musl ;;
    darwin-x64)      printf '%s' darwin-x64 ;;
    darwin-arm64)    printf '%s' darwin-arm64 ;;
    *) return 1 ;;
  esac
}

tt_ndc_pin_sha() {
  case "$1" in
    linux-x64)       printf '%s' 43fd4f4835900e372999636a2493aadfd131fcf6e9caf60619410605ae02dafe ;;
    linux-arm64)     printf '%s' 9708ff402c7f255d92e8f1062113089d075f8fce3685afcfe114ac29003eadfa ;;
    linuxmusl-x64)   printf '%s' c19dffa4a7b56f28a6a7c3f7692bb9a9e480882cf26147320f68e0915bf66305 ;;
    linuxmusl-arm64) printf '%s' f81466fa68d2df594507d9b66aefc15f77d5be85bc3f624d00a934bd9b388f68 ;;
    darwin-x64)      printf '%s' fcab36130eaea80a38c0200ed5f59f9637b51d1ac9fe121b5963c33200a9344f ;;
    darwin-arm64)    printf '%s' 36bfd31ee246c6de11874d8695fca3b9a7fde8d81e2bdff1c0a693dc9a205e0c ;;
    *) return 1 ;;
  esac
}

tt_sha256_of() {
  if   command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  elif command -v shasum    >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  else return 1; fi
}

tt_proxy_journal_begin() {
  local f="$1/update-state" v
  TT_PROXY_JOURNAL=""
  v="$({ tr -d '[:space:]' < "$2/VERSION" || tr -d '[:space:]' < "$2/../SERVER_VERSION"; } 2>/dev/null)" || v=""
  [ -n "$v" ] || return 0
  if [ "$({ tr -d '\r' < "$f"; } 2>/dev/null | sed -n 1p)" = "pending $v" ]; then return 0; fi
  if install -d "$1" && printf 'pending %s\n' "$v" > "$f.part" && mv -f "$f.part" "$f"; then TT_PROXY_JOURNAL="$v"; fi
  return 0
}
tt_proxy_journal_end() {
  [ -n "${TT_PROXY_JOURNAL:-}" ] || return 0
  printf 'done %s\n' "$TT_PROXY_JOURNAL" > "$1/update-state.part" && mv -f "$1/update-state.part" "$1/update-state" || true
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

tt_ndc_gate() {
  local suffix
  suffix="$(tt_ndc_platform "${1:-node}")" || return 0
  [ -n "$suffix" ] || return 0
  tt_ndc_npm_name "$suffix" >/dev/null && return 0
  # shellcheck disable=SC2034  # read by the caller (install-connector.sh)
  TT_NDC_GATE_PLATFORM="$suffix"
  return 1
}

_tt_ndc_warn() {
  if command -v tt_warn >/dev/null 2>&1; then tt_warn "$*"; else echo "  ⚠ $*" >&2; fi
}

TT_NDC_BIN=node_modules/node-datachannel/build/Release/node_datachannel.node

tt_ndc_updating() { [ -n "${TT_UPDATE:-}${TT_AUTO_UPDATE:-}" ]; }

_tt_ndc_fetch() {
  local suffix="$1" sha name asset cache_dir cache tmp got try rc err
  TT_NDC_CACHE=""; TT_NDC_WHY=""
  if ! { sha="$(tt_ndc_pin_sha "$suffix")" && name="$(tt_ndc_npm_name "$suffix")"; }; then
    TT_NDC_WHY="no pinned prebuild for '${suffix:-unknown}'"; return 1
  fi
  asset="${name}-${TT_NDC_VERSION}.tgz"
  cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/termtether/prebuilds"
  cache="$cache_dir/node-datachannel-$asset"
  mkdir -p "$cache_dir" 2>/dev/null || { TT_NDC_WHY="cannot create $cache_dir"; return 1; }
  if [ -f "$cache" ]; then
    got="$(tt_sha256_of "$cache")" || got=""
    if [ "$got" = "$sha" ]; then TT_NDC_CACHE="$cache"; return 0; fi
    _tt_ndc_warn "node-datachannel: cached prebuild failed its SHA256 check — discarding it and fetching again"
    rm -f "$cache"
  fi
  tmp="$(mktemp "$cache_dir/.${asset}.XXXXXX" 2>/dev/null)" || { TT_NDC_WHY="cannot write to $cache_dir"; return 1; }
  for try in 1 2 3; do
    rc=0
    err="$(curl --proto '=https' --tlsv1.2 -fsSL --connect-timeout 15 --max-time 180 \
      "https://registry.npmjs.org/@node-datachannel/${name}/-/${asset}" -o "$tmp" 2>&1)" || rc=$?
    [ "$rc" != 0 ] || break
    err="$(printf '%s' "${err:-curl exit $rc}" | head -n 1 | LC_ALL=C tr -d '\000-\037\177')"
    if [ "$rc" = 23 ]; then rm -f "$tmp"; TT_NDC_WHY="could not write the prebuild to $cache_dir ($err)"; return 1; fi
    if [ "$try" = 3 ]; then rm -f "$tmp"; TT_NDC_WHY="prebuild download failed after $try tries ($err)"; return 1; fi
    sleep $((try * 3))
  done
  got="$(tt_sha256_of "$tmp")" || { rm -f "$tmp"; TT_NDC_WHY="no sha256 tool to verify the prebuild — refusing it"; return 1; }
  if [ "$got" != "$sha" ]; then
    rm -f "$tmp"; TT_NDC_WHY="prebuild SHA256 mismatch (got $got, want $sha) — refusing it"; return 1
  fi
  mv -f "$tmp" "$cache" || { rm -f "$tmp"; TT_NDC_WHY="could not cache the prebuild in $cache_dir"; return 1; }
  TT_NDC_CACHE="$cache"
}

_tt_ndc_extract() {
  ( tmp=""
    cd "$2" && mkdir -p build/Release && tmp="$(mktemp build/Release/.node_datachannel.XXXXXX)" \
      && tar -xzOf "$1" package/node_datachannel.node > "$tmp" && [ -s "$tmp" ] && chmod 0644 "$tmp" \
      && mv -f "$tmp" build/Release/node_datachannel.node && exit 0
    [ -z "$tmp" ] || rm -f "$tmp"
    exit 1 )
}

tt_ndc_preflight() {
  local root="$1" suffix
  TT_NDC_CACHE=""
  tt_ndc_updating || [ -f "$root/mobilebar/$TT_NDC_BIN" ] \
    || { [ -z "${TT_NDC_COPIED:-}" ] && [ -f "$root/mobilebar/node_modules/node-datachannel/package.json" ]; } || return 0
  suffix="$(tt_ndc_platform "${2:-node}")" || suffix=""
  if [ -z "$suffix" ]; then
    TT_NDC_WHY="node (${2:-node}) could not say which platform this is"
  else
    tt_ndc_npm_name "$suffix" >/dev/null || return 0
    _tt_ndc_fetch "$suffix" && return 0
  fi
  _tt_vendor_err "could not get this release's WebRTC library (node-datachannel $TT_NDC_VERSION): $TT_NDC_WHY"
  if [ -f "$root/mobilebar/$TT_NDC_BIN" ]; then
    _tt_vendor_err "Browsers reach a box only over WebRTC, so the update stopped before it replaced anything. The box stays on $(cat "$root/connector/VERSION" 2>/dev/null || echo 'the version it has') and keeps working. Automatic updates try again by themselves."
  else
    _tt_vendor_err "Nothing was replaced. This box has no WebRTC library now, so browsers cannot reach it."
  fi
  _tt_vendor_err "It needs https://registry.npmjs.org and a writable ${XDG_CACHE_HOME:-$HOME/.cache}. Run \`update\` again once that is fixed."
  return 1
}

tt_ndc_install() {
  local dir="$1" node="${2:-}" pkg ver suffix
  pkg="$dir/node_modules/node-datachannel"
  [ -f "$pkg/package.json" ] || return 0          # not installed (optional dep skipped): nothing to do
  [ -n "$node" ] || node="$(command -v node 2>/dev/null)" || true
  [ -n "$node" ] || { _tt_ndc_warn "node-datachannel: no node to inspect the platform — WebRTC disabled"; return 0; }
  ver="$("$node" -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).version' "$pkg/package.json" 2>/dev/null)" || ver=""
  if [ "$ver" != "$TT_NDC_VERSION" ]; then
    _tt_ndc_warn "node-datachannel ${ver:-?} has no pinned prebuild — WebRTC disabled"; return 0
  fi
  suffix="$(tt_ndc_platform "$node")" || suffix=""
  if _tt_ndc_fetch "$suffix"; then
    if _tt_ndc_extract "$TT_NDC_CACHE" "$pkg"; then
      echo "    node-datachannel prebuild: SHA256 verified ✓ (${suffix})"
      return 0
    fi
    TT_NDC_WHY="extracting the prebuild failed"
  fi
  _tt_ndc_warn "node-datachannel: $TT_NDC_WHY — WebRTC disabled"
  if tt_ndc_updating && tt_ndc_npm_name "$suffix" >/dev/null; then return 1; fi
  return 0
}


TT_VENDOR_MANIFEST=.tt-vendor.sha256

tt_vendor_check() {
  local nm="$1" m bad listed actual
  m="$nm/$TT_VENDOR_MANIFEST"
  [ -d "$nm" ] || { echo "no node_modules directory at $nm"; return 1; }
  [ -f "$m" ] || { echo "$nm has no $TT_VENDOR_MANIFEST (not a vendored tree)"; return 1; }
  grep -qE '^[0-9a-f]{64}  \.\./package-lock\.json$' "$m" || { echo "$m does not name the lockfile it was built from"; return 1; }
  if command -v sha256sum >/dev/null 2>&1; then
    bad="$(cd "$nm" && sha256sum -c "$TT_VENDOR_MANIFEST" 2>&1)" || {
      echo "these files do not match $m:"; printf '%s\n' "$bad" | grep -v ': OK$' | head -n 5; return 1; }
  elif command -v shasum >/dev/null 2>&1; then
    bad="$(cd "$nm" && shasum -a 256 -c "$TT_VENDOR_MANIFEST" 2>&1)" || {
      echo "these files do not match $m:"; printf '%s\n' "$bad" | grep -v ': OK$' | head -n 5; return 1; }
  else
    echo "no sha256 tool (sha256sum or shasum) to check $m"; return 1
  fi
  listed="$(sed -n 's/^[0-9a-f]\{64\}  \(\.\/.*\)$/\1/p' "$m" | LC_ALL=C sort)"
  actual="$(cd "$nm" && find . ! -type d ! -path "./$TT_VENDOR_MANIFEST" ! -path './node-datachannel/build/*' | LC_ALL=C sort)"
  if [ "$listed" != "$actual" ]; then
    echo "$nm holds files its manifest does not list:"
    printf '%s\n' "$actual" | LC_ALL=C comm -13 <(printf '%s\n' "$listed") - | head -n 5
    return 1
  fi
}

_tt_vendor_err() {
  if command -v tt_err >/dev/null 2>&1; then tt_err "$*"; else echo "  ✗ $*" >&2; fi
}

tt_vendor_require() {
  local why node
  if why="$(tt_vendor_check "$1/node_modules" 2>&1)"; then
    [ -n "${TT_INSTALL_ROOT:-}" ] || return 0
    node="${NODE_BIN:-}"
    if [ -z "$node" ] && [ -x "$TT_INSTALL_ROOT/bin/node" ]; then node="$TT_INSTALL_ROOT/bin/node"; fi
    tt_ndc_preflight "$TT_INSTALL_ROOT" "$node"
    return
  fi
  _tt_vendor_err "the proxy's dependencies are missing or do not match their manifest: $why"
  _tt_vendor_err "A release source.tgz carries them in container/mobilebar/node_modules. From a source checkout, build them with: bash scripts/vendor-node-modules.sh container/mobilebar"
  return 1
}

tt_vendor_install() {
  local src="$1/node_modules" dest="$2" new old why TT_NDC_COPIED=1
  TT_NDC_CACHE=""
  tt_vendor_require "$1" || return 1
  if [ -f "$dest/node_modules/$TT_VENDOR_MANIFEST" ] \
     && cmp -s "$src/$TT_VENDOR_MANIFEST" "$dest/node_modules/$TT_VENDOR_MANIFEST" \
     && tt_vendor_check "$dest/node_modules" >/dev/null 2>&1; then
    echo "    node_modules: already this release's vendored tree ✓"
    return 0
  fi
  new="$dest/.node_modules.new.$$"; old="$dest/.node_modules.old.$$"
  rm -rf "$new" "$old"
  if ! { mkdir -p "$new" && cp -a "$src/." "$new/"; }; then
    rm -rf "$new"; _tt_vendor_err "could not copy the vendored node_modules into $dest"; return 1
  fi
  if ! why="$(tt_vendor_check "$new" 2>&1)"; then
    rm -rf "$new"; _tt_vendor_err "the copied node_modules in $dest do not check out: $why"; return 1
  fi
  if [ -n "$TT_NDC_CACHE" ] && ! _tt_ndc_extract "$TT_NDC_CACHE" "$new/node-datachannel"; then
    rm -rf "$new"; _tt_vendor_err "could not put node-datachannel's native build in the new node_modules in $dest"; return 1
  fi
  if [ -e "$dest/node_modules" ] && ! mv "$dest/node_modules" "$old"; then
    rm -rf "$new"; _tt_vendor_err "could not move the old node_modules in $dest aside"; return 1
  fi
  if ! mv "$new" "$dest/node_modules"; then
    [ -e "$old" ] && mv "$old" "$dest/node_modules"
    rm -rf "$new"; _tt_vendor_err "could not put the new node_modules in place in $dest"; return 1
  fi
  rm -rf "$old"
  echo "    node_modules: this release's vendored tree, SHA-256 verified ✓ (no npm)"
}

tt_http_ready() {
  local url="$1" secs="${2:-15}" end
  if [ -n "${TT_HTTP_READY_SECS:-}" ]; then secs="$TT_HTTP_READY_SECS"; fi
  end=$((SECONDS + secs))
  while :; do
    curl -fsS --connect-timeout 1 --max-time 1 -o /dev/null "$url" 2>/dev/null && return 0
    [ "$SECONDS" -lt "$end" ] || return 1
    sleep 0.2
  done
}

tt_proxy_enable() {
  local out
  if ! out="$(systemctl --user enable "$1" 2>&1)"; then
    tt_err "could not enable $1, so it would not come back after a reboot: ${out:-systemctl gave no reason}"
    tt_hint "check: systemctl --user status ${1%.service}   then re-run the install"
    return 1
  fi
}

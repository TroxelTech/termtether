# shellcheck shell=bash

TT_NODE_DIST_VERSION=22.23.4   # "Jod" LTS; the same major as NODE_MAJOR's default
TT_NODE_DIST_SHA_X64=b8492284c76a54baf58d61668dd0e41ee0fc98adabf9503d30f05d08f55b4406     # node-v22.23.4-linux-x64.tar.gz
TT_NODE_DIST_SHA_ARM64=f7a1e486dbc8b286847815b477d4fb5e9fb963ed4489c3e1588853d685f589f9   # node-v22.23.4-linux-arm64.tar.gz
TT_NODE_DIST_URL=https://nodejs.org/dist
TT_NODE_RELEASE_FPRS="5BE8A3F6C8A5C01D106C0AD820B1A390B168D356 DD792F5973C6DE52C432CBDAC77ABFA00DDBF2B7 CC68F5A3106FF448322E48ED27F5E38D5B0A215F 890C08DB8579162FEE0DF9DB8BEAB4DFCF555EF4 C82FA3AE1CBEDC6BE46B9360C43CEC45C17AB93C 108F52B48DB57BB0CC439B2997B01419BD92F80A 655F3B5C1FB3FA8D1A0CA6BDE4A7D232B936D2FD A363A499291CBBC940DD62E41F10027AF002F8B0"
TT_NODE_RELEASE_KEYS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/nodejs-release"
TT_NODE_DIST_GLIBC_MIN=2.28

tt_node_user_root() { printf '%s' "$HOME/.local/share/${PRODUCT:-termtether}/node"; }

tt_node_dist_arch() {
  case "$(uname -m)" in
    x86_64|amd64) printf x64 ;;
    aarch64|arm64) printf arm64 ;;
    *) return 1 ;;
  esac
}

tt_node_dist_sha() {
  case "$1" in
    x64) printf '%s' "$TT_NODE_DIST_SHA_X64" ;;
    arm64) printf '%s' "$TT_NODE_DIST_SHA_ARM64" ;;
    *) return 1 ;;
  esac
}

tt_node_dist_bin() {
  local arch; arch="$(tt_node_dist_arch)" || return 1
  printf '%s/node-v%s-linux-%s/bin/node' "$(tt_node_user_root)" "$TT_NODE_DIST_VERSION" "$arch"
}

tt_node_dist_sha256() {
  if   command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  elif command -v shasum    >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  else return 1; fi
}

tt_node_dist_glibc_ok() {
  local v
  v="$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{print $2}')" || v=""
  [ -n "$v" ] || return 1
  [ "$(printf '%s\n%s\n' "$TT_NODE_DIST_GLIBC_MIN" "$v" | sort -V | head -n 1)" = "$TT_NODE_DIST_GLIBC_MIN" ]
}

TT_NODE_DIST_WHY=""
tt_node_dist_supported() {
  local c miss=""
  TT_NODE_DIST_WHY=""
  if ! tt_node_dist_arch >/dev/null; then
    TT_NODE_DIST_WHY="nodejs.org has no official Linux build for $(uname -m)"; return 1
  fi
  if ! tt_node_dist_glibc_ok; then
    TT_NODE_DIST_WHY="the official Node.js builds need glibc ${TT_NODE_DIST_GLIBC_MIN} or newer, and this system has $(getconf GNU_LIBC_VERSION 2>/dev/null || echo 'no glibc (musl?)')"; return 1
  fi
  for c in curl tar gzip base64 gpgv; do command -v "$c" >/dev/null 2>&1 || miss="$miss $c"; done
  command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 || miss="$miss sha256sum"
  if [ -n "$miss" ]; then
    TT_NODE_DIST_WHY="it needs${miss} to download and verify Node.js, and this system lacks them"; return 1
  fi
  return 0
}

tt_node_dist_keyring() {
  local out="$1" f k
  : > "$out" || return 1
  for f in $TT_NODE_RELEASE_FPRS; do
    k="$TT_NODE_RELEASE_KEYS/$f.asc"
    [ -s "$k" ] || { echo "    node: the vendored release key $k is missing" >&2; return 1; }
    sed -n '/^-----BEGIN PGP PUBLIC KEY BLOCK-----$/,/^-----END PGP PUBLIC KEY BLOCK-----$/p' "$k" \
      | sed '1d;$d' | grep -v -e '^[A-Za-z-]*: ' -e '^=' -e '^[[:space:]]*$' | base64 -d >> "$out" || {
      echo "    node: the vendored release key $k does not decode" >&2; return 1; }
  done
}

tt_node_dist_sig_ok() {
  local st primary f
  st="$(cat)"
  grep -qE '^\[GNUPG:\] (BADSIG|ERRSIG|EXPSIG|EXPKEYSIG|REVKEYSIG|NO_PUBKEY) ' <<<"$st" && return 1
  grep -qE '^\[GNUPG:\] GOODSIG ' <<<"$st" || return 1
  primary="$(awk '$1 == "[GNUPG:]" && $2 == "VALIDSIG" { print ($12 != "" ? $12 : $3) }' <<<"$st")"
  [ -n "$primary" ] && [ "$(wc -l <<<"$primary")" -eq 1 ] || return 1
  for f in $TT_NODE_RELEASE_FPRS; do [ "$primary" = "$f" ] && return 0; done
  return 1
}

tt_node_dist_fetch() {
  curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --retry 2 --connect-timeout 20 --max-time 600 "$1" -o "$2"
}

TT_NODE_DIST_BIN=""
tt_node_dist_install() {
  local v="$TT_NODE_DIST_VERSION" arch name want root dest tmp got st line n
  TT_NODE_DIST_BIN=""
  tt_node_dist_supported || { echo "    node: no rootless install: $TT_NODE_DIST_WHY" >&2; return 1; }
  arch="$(tt_node_dist_arch)"
  name="node-v${v}-linux-${arch}"
  want="$(tt_node_dist_sha "$arch")"
  root="$(tt_node_user_root)"
  dest="$root/$name"
  if [ -x "$dest/bin/node" ] && [ "$("$dest/bin/node" --version 2>/dev/null)" = "v$v" ]; then
    echo "    node: $dest is already here"
    TT_NODE_DIST_BIN="$dest/bin/node"
    return 0
  fi
  install -d -m 0755 "$root" || return 1
  tmp="$(mktemp -d "$root/.download.XXXXXX")" || return 1
  _tt_node_dist_fail() { echo "    node: $1 — nothing was installed." >&2; rm -rf "$tmp"; return 1; }
  echo "    node: downloading Node.js v$v ($arch) from $TT_NODE_DIST_URL/v$v/"
  tt_node_dist_fetch "$TT_NODE_DIST_URL/v$v/SHASUMS256.txt" "$tmp/SHASUMS256.txt" \
    && tt_node_dist_fetch "$TT_NODE_DIST_URL/v$v/SHASUMS256.txt.sig" "$tmp/SHASUMS256.txt.sig" \
    || { _tt_node_dist_fail "the download of SHASUMS256.txt from nodejs.org failed"; return 1; }
  tt_node_dist_keyring "$tmp/release-keys.gpg" || { _tt_node_dist_fail "the vendored Node.js release keys could not be read"; return 1; }
  mkdir -m 0700 "$tmp/gnupg" || { _tt_node_dist_fail "no scratch directory for gpgv"; return 1; }
  st="$(gpgv --homedir "$tmp/gnupg" --status-fd 1 --keyring "$tmp/release-keys.gpg" \
          "$tmp/SHASUMS256.txt.sig" "$tmp/SHASUMS256.txt" 2>"$tmp/gpgv.err")" \
    || { cat "$tmp/gpgv.err" >&2; _tt_node_dist_fail "SHASUMS256.txt's signature does not verify against Node's release keys"; return 1; }
  printf '%s\n' "$st" | tt_node_dist_sig_ok \
    || { printf '%s\n' "$st" >&2; _tt_node_dist_fail "SHASUMS256.txt is not signed by one of the pinned Node.js release keys"; return 1; }
  echo "    node: SHASUMS256.txt signature verified ($(printf '%s\n' "$st" | awk '$2 == "VALIDSIG" { print ($12 != "" ? $12 : $3) }'))"
  n="$(awk -v f="$name.tar.gz" '$2 == f' "$tmp/SHASUMS256.txt" | wc -l)"
  [ "$n" -eq 1 ] || { _tt_node_dist_fail "the signed SHASUMS256.txt lists $name.tar.gz $n times, not once"; return 1; }
  line="$(awk -v f="$name.tar.gz" '$2 == f { print $1 }' "$tmp/SHASUMS256.txt")"
  [ "$line" = "$want" ] || { _tt_node_dist_fail "the signed SHASUMS256.txt says $line for $name.tar.gz, and termtether pins $want"; return 1; }
  tt_node_dist_fetch "$TT_NODE_DIST_URL/v$v/$name.tar.gz" "$tmp/$name.tar.gz" \
    || { _tt_node_dist_fail "the download of $name.tar.gz failed"; return 1; }
  got="$(tt_node_dist_sha256 "$tmp/$name.tar.gz")" || { _tt_node_dist_fail "no sha256 tool to verify the download"; return 1; }
  [ "$got" = "$want" ] || { _tt_node_dist_fail "$name.tar.gz hashes to $got, not the signed and pinned $want (a tampered or broken download)"; return 1; }
  echo "    node: $name.tar.gz SHA256 verified"
  mkdir "$tmp/x" && tar -xzf "$tmp/$name.tar.gz" -C "$tmp/x" --no-same-owner \
    || { _tt_node_dist_fail "$name.tar.gz did not unpack"; return 1; }
  [ "$(ls -A "$tmp/x")" = "$name" ] && [ -d "$tmp/x/$name" ] && [ ! -L "$tmp/x/$name" ] && [ -f "$tmp/x/$name/bin/node" ] \
    || { _tt_node_dist_fail "$name.tar.gz does not hold $name/bin/node alone"; return 1; }
  [ "$("$tmp/x/$name/bin/node" --version 2>/dev/null)" = "v$v" ] \
    || { _tt_node_dist_fail "the unpacked node does not run here (reports '$("$tmp/x/$name/bin/node" --version 2>&1 | head -n 1)')"; return 1; }
  chmod -R go-w "$tmp/x/$name" || true
  rm -rf "$dest" && mv "$tmp/x/$name" "$dest" || { _tt_node_dist_fail "could not move it into $dest"; return 1; }
  rm -rf "$tmp"
  TT_NODE_DIST_BIN="$dest/bin/node"
  echo "    node: installed $TT_NODE_DIST_BIN"
}

tt_node_dist_link_user_bin() {
  local bin="$1" from t made=""
  from="$(dirname "$bin")"
  install -d "$HOME/.local/bin" || return 0
  for t in node npm npx; do
    [ -e "$HOME/.local/bin/$t" ] || [ -L "$HOME/.local/bin/$t" ] && continue
    [ -x "$from/$t" ] || continue
    ln -s "$from/$t" "$HOME/.local/bin/$t" && made="$made $t"
  done
  [ -z "$made" ] || echo "    node: linked${made} into $HOME/.local/bin"
  return 0
}

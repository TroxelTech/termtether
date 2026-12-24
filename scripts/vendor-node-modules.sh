#!/usr/bin/env bash
set -euo pipefail

LIST=""
if [ "${1:-}" = --list ]; then LIST=1; shift; fi
MB="${1:?usage: vendor-node-modules.sh [--list] <mobilebar-dir>}"
MB="$(cd "$MB" && pwd)"
LOCK="$MB/package-lock.json"
[ -f "$LOCK" ] || { echo "vendor-node-modules: no package-lock.json in $MB" >&2; exit 1; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../container/product.sh
. "$HERE/../container/product.sh"
CACHE="${TT_VENDOR_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/termtether/npm-vendor}"

die() { echo "vendor-node-modules: $*" >&2; exit 1; }

sha512_hex() {
  if command -v sha512sum >/dev/null 2>&1; then sha512sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then shasum -a 512 "$1" | awk '{print $1}'
  else return 1; fi
}
sha256_hex() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  else return 1; fi
}
grep -qE '^  "lockfileVersion": [23],$' "$LOCK" || die "$LOCK is not an npm lockfile version 2 or 3"

entries="$(awk '
  function b64hex(s,   A, P, i, c, v, bits, nb, b, out) {
    if (s !~ /^sha512-/) return ""
    s = substr(s, 8); A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    P[0] = 1; P[2] = 4; P[4] = 16
    bits = 0; nb = 0; out = ""
    for (i = 1; i <= length(s); i++) {
      c = substr(s, i, 1); if (c == "=") break
      v = index(A, c) - 1; if (v < 0) return ""
      bits = bits * 64 + v; nb += 6
      if (nb >= 8) { nb -= 8; b = int(bits / P[nb]); bits -= b * P[nb]; out = out sprintf("%02x", b) }
    }
    return out
  }
  /^  "packages": \{$/ { inpk = 1; next }
  inpk && /^  \}/ { inpk = 0 }
  !inpk { next }
  /^    "[^"]*": \{$/ {
    key = $0; sub(/^    "/, "", key); sub(/": \{$/, "", key)
    if (key == "") { skip = 1; next }
    skip = 0; inent = 1; v = r = i = ""; fl = ","; next
  }
  /^    \},?$/ { if (inent) print key "\t" v "\t" r "\t" i "\t" fl "\t" b64hex(i); inent = 0; skip = 0; next }
  !inent { next }
  /^      "version": "/   { v = $0; sub(/^      "version": "/, "", v); sub(/",?$/, "", v) }
  /^      "resolved": "/  { r = $0; sub(/^      "resolved": "/, "", r); sub(/",?$/, "", r) }
  /^      "integrity": "/ { i = $0; sub(/^      "integrity": "/, "", i); sub(/",?$/, "", i) }
  /^      "dev": true/         { fl = fl "dev," }
  /^      "devOptional": true/ { fl = fl "devOptional," }
  /^      "link": true/        { fl = fl "link," }
  /^      "(os|cpu|libc)": /   { fl = fl "platform," }
' "$LOCK")"
keys="$(grep -cE '^    "node_modules/[^"]*": \{$' "$LOCK" || true)"
parsed="$(printf '%s\n' "$entries" | grep -c . || true)"
[ "$keys" = "$parsed" ] || die "parsed $parsed package entries but $LOCK has $keys package keys — the lockfile layout changed"
[ "$keys" -gt 0 ] || die "$LOCK lists no packages"

if [ -n "$LIST" ]; then
  printf '%s\n' "$entries" | LC_ALL=C sort | awk -F '\t' '$5 !~ /(^|,)dev,/ && !($1 ~ /^node_modules\/@node-datachannel\/[a-z0-9-]+$/ && $5 ~ /(^|,)platform,/) { print $1 "\t" $3 "\t" $4 }'
  exit 0
fi

TMP="$(mktemp -d "$MB/.tt-vendor.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
STAGE="$TMP/node_modules"
mkdir -p "$STAGE" "$CACHE"
cp "$LOCK" "$TMP/package-lock.json"     # tt_vendor_check reads the lockfile at ../package-lock.json

# Pass 1: validate every entry; list what ships (path, url, hex). Bash builtins only: no process per package.
ship="$TMP/ship"; : > "$ship"
while IFS=$'\t' read -r path _ver url integ flags want; do
  case ",$flags" in *,dev,*) continue ;; esac
  # node-datachannel's per-platform prebuild packages (@node-datachannel/<platform>, os/cpu-restricted) never
  if [[ ",$flags" == *,platform,* && "$path" =~ ^node_modules/@node-datachannel/[a-z0-9-]+$ ]]; then continue; fi
  case ",$flags" in
    *,link,*) die "$path is a link entry — not supported" ;;
    *,devOptional,*) die "$path is devOptional — decide whether it ships before vendoring it" ;;
    *,platform,*) die "$path is restricted to an os/cpu/libc — one tree cannot serve every box; handle it like node-datachannel's prebuild" ;;
  esac
  [[ "$path" =~ ^node_modules/(@[a-z0-9._-]+/)?[a-z0-9._-]+(/node_modules/(@[a-z0-9._-]+/)?[a-z0-9._-]+)*$ ]] \
    || die "unexpected package path: $path"
  case "$path" in */./*|*/../*|*/.|*/..) die "unexpected package path: $path" ;; esac
  [[ "$url" =~ ^https://registry\.npmjs\.org/[A-Za-z0-9@%._/-]+\.tgz$ ]] || die "$path: not a registry.npmjs.org tarball: ${url:-<none>}"
  [[ "$integ" =~ ^sha512-[A-Za-z0-9+/]+=*$ ]] || die "$path: no sha512 integrity in the lockfile"
  [[ "$want" =~ ^[0-9a-f]{128}$ ]] || die "$path: could not decode its integrity"
  printf '%s\t%s\t%s\n' "$path" "$url" "$want" >> "$ship"
done < <(printf '%s\n' "$entries" | LC_ALL=C sort)

sha512_check() {   # reads "<hex>  <file>" lines; prints the files that do not match. Exits 0 on a mismatch.
  local out
  if command -v sha512sum >/dev/null 2>&1; then out="$(sha512sum -c - 2>/dev/null || true)"
  elif command -v shasum >/dev/null 2>&1; then out="$(shasum -a 512 -c - 2>/dev/null || true)"
  else out="NO-TOOL: FAILED"; fi
  printf '%s\n' "$out" | sed -n 's/: FAILED.*$//p'
}
bad="$(awk -F '\t' -v c="$CACHE" '{ f = c "/" $3 ".tgz"; if ((getline _ < f) >= 0) { close(f); print $3 "  " f } }' "$ship" | sha512_check)"
[ "$bad" != NO-TOOL ] || die "no sha512 tool (sha512sum or shasum)"
while IFS= read -r f; do
  [ -n "$f" ] || continue
  echo "vendor-node-modules: cached ${f##*/} failed its sha512 check — fetching it again" >&2
  rm -f "$f"
done <<< "$bad"
while IFS=$'\t' read -r path url want; do
  tgz="$CACHE/$want.tgz"
  [ -f "$tgz" ] && continue
  dl="$(mktemp "$CACHE/.dl.XXXXXX")"
  curl --proto '=https' --tlsv1.2 -fsSL --retry 3 "$url" -o "$dl" || { rm -f "$dl"; die "$path: download failed: $url"; }
  got="$(sha512_hex "$dl")" || { rm -f "$dl"; die "no sha512 tool (sha512sum or shasum)"; }
  [ "$got" = "$want" ] || { rm -f "$dl"; die "$path: sha512 mismatch for $url — refusing it"; }
  mv -f "$dl" "$tgz"
done < "$ship"

n=0
while IFS=$'\t' read -r path url want; do
  dest="$STAGE/${path#node_modules/}"
  d="$STAGE"; rest="${path#node_modules/}/"
  while [ -n "$rest" ]; do
    d="$d/${rest%%/*}"; rest="${rest#*/}"
    [ ! -L "$d" ] || die "$path: ${d#"$STAGE"/} is a symlink — refusing it"
  done
  [ ! -e "$dest/package.json" ] || die "$path: listed twice"
  mkdir -p "$dest"
  tar -xzf "$CACHE/$want.tgz" -C "$dest" --strip-components=1 --no-same-owner 2>"$TMP/tar.err" \
    || { cat "$TMP/tar.err" >&2; die "$path: could not extract $CACHE/$want.tgz"; }
  [ -f "$dest/package.json" ] || die "$path: its tarball has no package.json"
  n=$((n + 1))
done < "$ship"
odd="$(find "$STAGE" ! -type f ! -type d | head -n 1)"
[ -z "$odd" ] || die "a package holds something other than files and directories (${odd#"$STAGE"/}) — refusing it"
chmod -R u+rwX,go+rX,go-w "$STAGE"

sha256_many() {
  if command -v sha256sum >/dev/null 2>&1; then xargs -0 sha256sum --
  elif command -v shasum >/dev/null 2>&1; then xargs -0 shasum -a 256 --
  else return 1; fi
}
{
  printf '%s  ../package-lock.json\n' "$(sha256_hex "$TMP/package-lock.json")"
  (cd "$STAGE" && find . -type f -print0 | LC_ALL=C sort -z | sha256_many)
} > "$TMP/manifest"
! grep -q '^\\' "$TMP/manifest" || die "a file name sha256sum had to escape: $(grep '^\\' "$TMP/manifest" | head -n 1)"
mv "$TMP/manifest" "$STAGE/$TT_VENDOR_MANIFEST"
why="$(tt_vendor_check "$STAGE")" || die "the tree just built does not check out: $why"

old="$TMP/old"
[ ! -e "$MB/node_modules" ] || mv "$MB/node_modules" "$old"
mv "$STAGE" "$MB/node_modules"
echo "vendored $n packages into $MB/node_modules ($(wc -l < "$MB/node_modules/$TT_VENDOR_MANIFEST" | tr -d ' ') manifest lines)"

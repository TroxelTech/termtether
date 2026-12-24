# shellcheck shell=bash disable=SC2034  # TTYD_PIN_VERSION is read by the files that source this
TTYD_PIN_VERSION=1.7.7
TTYD_PIN_PATCH_SHA256=6ef59a9d1f44a3e6cd0cf12420529e47cf25378d1fb66d84a98bcb585c88e19a

ttyd_pin_sha() {
  [ "$(uname -s)" = Linux ] || return 1
  case "$(uname -m)" in
    x86_64)  echo 4480422b057c846e2bd6d832bc088c561d7c8cdf707da866e0a6f83d42084b7e ;;
    aarch64) echo d56ca2a180506634abc42df022452c78431c9d600eb196fb592987955cdb4931 ;;
    *) return 1 ;;
  esac
}

tt_ttyd_pin_current() {
  local want got
  want="$(ttyd_pin_sha)" || return 1
  [ -f "$1" ] && [ -x "$1" ] || return 1
  got="$(tt_sha256_of "$1")" || return 1
  [ "$got" = "$want" ]
}

ttyd_pin_dir() {
  case "$(uname -m)" in
    x86_64) echo linux-x64 ;;
    aarch64) echo linux-arm64 ;;
    *) return 1 ;;
  esac
}

tt_ttyd_pin_shipped() {
  local sha sub
  sha="$(ttyd_pin_sha)" && sub="$(ttyd_pin_dir)" && [ -f "$1/$sub/ttyd" ] || return 1
  [ "$(tt_sha256_of "$1/$sub/ttyd" 2>/dev/null)" = "$sha" ]
}

tt_ttyd_pin_install() {
  local from="$1" dir="$2" v="$TTYD_PIN_VERSION" sha sub src tmp got
  sha="$(ttyd_pin_sha)" || return 1
  sub="$(ttyd_pin_dir)" || return 1
  src="$from/$sub/ttyd"
  if [ ! -f "$src" ]; then
    echo "termtether: this release carries no pinned ttyd for $(uname -m) ($src)." >&2
    return 1
  fi
  got="$(tt_sha256_of "$src")" || { echo "termtether: no sha256 tool available to verify ttyd — refusing an unverified binary." >&2; return 1; }
  if [ "$got" != "$sha" ]; then echo "termtether: shipped ttyd SHA256 mismatch (got $got, want $sha) — refusing a possibly-tampered binary." >&2; return 1; fi
  mkdir -p "$dir" || return 1
  tmp="$(mktemp "$dir/.ttyd.XXXXXX")" || return 1
  if ! cp "$src" "$tmp" || [ "$(tt_sha256_of "$tmp")" != "$sha" ]; then rm -f "$tmp"; return 1; fi
  chmod 0755 "$tmp" && mv -f "$tmp" "$dir/ttyd" || { rm -f "$tmp"; return 1; }
  echo "    ttyd: installed termtether's pinned ${v} ($(uname -m)) -> $dir/ttyd, SHA256 verified ✓"
}

tt_ttyd_pin_ensure() {
  ttyd_pin_sha >/dev/null || return 2
  tt_ttyd_pin_current "$1/ttyd" && return 0
  tt_ttyd_pin_install "$2" "$1" || return 1
}

# SAFETY: The process is the one systemd names for this product's own user unit (MainPID), never one found by name: a box can also run the other product's ttyd or a distro ttyd service.
tt_ttyd_running() {
  local sysd="$1" uname="$2" pin="$3" proc="${TT_PROC_ROOT:-/proc}" shown pid path exe got
  shown="$("$sysd" --user show -p MainPID -p ExecStart "$uname" 2>/dev/null)" || shown=""
  case "$shown" in *MainPID=*) ;; *) echo unknown; return 0 ;; esac
  pid="$(printf '%s\n' "$shown" | sed -n 's/^MainPID=\([1-9][0-9]*\)$/\1/p')"
  path="$(printf '%s\n' "$shown" | sed -n 's/^ExecStart={ path=\([^ ;]*\) .*/\1/p')"
  [ -n "$pid" ] || { echo none; return 0; }
  [ -z "$path" ] || [ "$path" = "$pin" ] || { echo override; return 0; }
  exe="$(readlink "$proc/$pid/exe" 2>/dev/null)" || exe=""
  exe="${exe% (deleted)}"
  got=""
  if [ "${exe##*/}" = ttyd ]; then got="$(tt_sha256_of "$proc/$pid/exe" 2>/dev/null)" || got=""; fi
  if [ -z "$got" ]; then echo "unreadable $pid"
  elif [ "$got" = "$(ttyd_pin_sha)" ]; then echo current
  else echo "stale $pid $got"; fi
}

tt_ttyd_keep_running() {
  mkdir -p "$3" && cp "${TT_PROC_ROOT:-/proc}/$1/exe" "$3/ttyd.new" 2>/dev/null \
    && [ "$(tt_sha256_of "$3/ttyd.new")" = "$2" ] \
    && chmod 0755 "$3/ttyd.new" && mv -f "$3/ttyd.new" "$3/ttyd" && tt_ttyd_socket_probe "$3/ttyd"
}

tt_ttyd_pin_adopt() {
  local ud="$1" home="$2" product="${3:-termtether}" pin="${TT_TTYD_PIN_BIN:-}" sysd uname unit sock cur bak prevdir running
  prevdir="${4:-$home/.local/share/$product}/ttyd-previous"
  sysd="${TT_SYSTEMCTL:-systemctl}"
  [ -n "$pin" ] && tt_ttyd_pin_current "$pin" || return 0
  uname="$(tt_term_unit "$product")"; unit="$ud/$uname"
  [ -f "$unit" ] || return 0
  sock="$(tt_ttyd_socket_linux "" "$product")"
  [ "$(tt_unit_ttyd_socket "$unit")" = "$sock" ] && [ -z "$(tt_unit_ttyd_port "$unit")" ] || return 0
  cur="$(tt_unit_ttyd_bin "$unit")"
  running=""
  if [ "$cur" = "$pin" ]; then
    running="$(tt_ttyd_running "$sysd" "$uname" "$pin")"
    case "$running" in
      stale\ *) ;;
      unreadable\ *)
        tt_warn "could not read which ttyd the running terminal uses (pid ${running#* }), so it was not restarted."
        tt_hint "to be sure it runs the current one: systemctl --user restart ${uname%.service}   (tmux sessions keep running)"
        return 0 ;;
      unknown)
        tt_hint "could not ask systemd which ttyd the terminal runs; \`$product doctor\` checks it."
        return 0 ;;
      *) return 0 ;;
    esac
  fi
  if ! tt_ttyd_socket_probe "$pin"; then
    tt_warn "termtether's pinned ttyd ($pin) cannot serve a Unix socket on this box; the terminal keeps the one it runs."
    return 0
  fi
  bak="$unit.pre-pin"
  if [ -n "$running" ]; then
    running="${running#stale }"
    if ! { tt_ttyd_keep_running "${running% *}" "${running#* }" "$prevdir" && tt_linux_term_unit "$prevdir/ttyd" "$sock" "$product" > "$bak"; }; then
      rm -f "$bak"
      rm -rf "$prevdir"
      tt_warn "could not save a working copy of the ttyd the terminal is running (in $prevdir), so it was not restarted onto the new one."
      tt_hint "the next release's update tries again. To move now, without a way back: systemctl --user restart ${uname%.service}"
      return 0
    fi
    cur="$prevdir/ttyd"
    echo "==> the terminal ($uname) still runs the ttyd from before this update: restarting it onto the pinned ${TTYD_PIN_VERSION} [$pin]"
  else
    cp -p "$unit" "$bak" || return 0
    echo "==> the terminal ($uname) moves to termtether's pinned ttyd ${TTYD_PIN_VERSION}: $cur -> $pin"
  fi
  if ! { tt_linux_term_unit "$pin" "$sock" "$product" > "$unit.new" && mv -f "$unit.new" "$unit"; }; then
    rm -f "$unit.new"
    if [ -n "$running" ]; then rm -f "$bak"; rm -rf "$prevdir"; else mv -f "$bak" "$unit"; fi
    tt_warn "could not write $unit; the terminal keeps the ttyd it runs."
    return 0
  fi
  "$sysd" --user daemon-reload || true
  "$sysd" --user restart "$uname" || true
  if tt_ttyd_socket_answers "$sock" 100; then
    rm -f "$bak"
    rm -rf "$prevdir"
    case "$(tt_ttyd_running "$sysd" "$uname" "$pin")" in stale\ *)
      tt_warn "the terminal did not restart, so it still runs its previous ttyd. Run: systemctl --user restart ${uname%.service}"
      return 0 ;;
    esac
    tt_ok "the terminal runs termtether's pinned ttyd ${TTYD_PIN_VERSION} [$pin]"
    return 0
  fi
  mv -f "$bak" "$unit"
  "$sysd" --user daemon-reload || true
  "$sysd" --user reset-failed "$uname" 2>/dev/null || true
  "$sysd" --user restart "$uname" || true
  tt_warn "the pinned ttyd did not come up on $sock — the terminal is back on $cur."
  tt_ttyd_socket_answers "$sock" 100 && return 0
  tt_err "the terminal is DOWN: it is not answering on $sock on either ttyd."
  tt_term_notice_write term-down "The terminal is DOWN: neither the pinned ttyd nor $cur came up on its private socket after the update" \
    "check: systemctl --user status ${uname%.service}; journalctl --user -u ${uname%.service}" "$home"
  return 1
}

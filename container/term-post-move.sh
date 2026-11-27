# shellcheck shell=bash

tt_term_proxy_keep() {
  local ud="$1" own="$2" proxy="$3" rc="$4"
  [ "$rc" != 0 ] && [ ! -e "$ud/$own" ] || return 1
  tt_err "this product's terminal ($own) could not be created (see above), so $proxy is left exactly as it was."
  tt_hint "Rewriting it now would make it require $own, which does not exist, and it would not start."
  if [ -f "$ud/$proxy" ]; then
    tt_hint "$proxy still points at the terminal it used before."
  fi
  tt_hint "Fix the cause above, then re-run this installer (or \`${proxy%-mobilebar.service} update\`)."
  return 0
}

tt_term_unit_dependents() {
  local ud="$1" tu="$2" names f l n w
  names=" $tu "
  for l in "$ud"/*.service; do
    [ -L "$l" ] || continue
    [ "$(basename "$(readlink "$l")")" = "$tu" ] && names="$names${l##*/} "
  done
  for f in "$ud"/*.service; do
    [ -f "$f" ] || continue
    case "$names" in *" ${f##*/} "*) continue ;; esac
    while IFS= read -r l; do
      read -r -a w <<<"$l" || true
      for n in ${w[@]+"${w[@]}"}; do
        case "$names" in *" $n "*) printf '%s\n' "${f##*/}"; return 0 ;; esac
      done
    done <<EOF
$(sed -n -E 's/^[[:space:]]*(Requires|Requisite|BindsTo|Wants|PartOf|Upholds)[[:space:]]*=//p' "$f" 2>/dev/null)
EOF
  done
  return 1
}

tt_term_orphan_socket() {
  local ud="$1" own="$2" home="$3" f n dep act en sysd="${TT_SYSTEMCTL:-systemctl}"
  for f in "$ud"/*-term.service; do
    tt_term_unit_is_product "$f" && [ "${f##*/}" != "$own" ] || continue
    [ -z "$(tt_unit_ttyd_port "$f")" ] || continue
    tt_term_owner_proxy "$ud" "$f" "$home" >/dev/null && continue
    n="${f##*/}"
    act="$("$sysd" --user is-active "$n" 2>/dev/null || true)"
    en="$("$sysd" --user is-enabled "$n" 2>/dev/null || true)"
    case "$act" in active|activating|reloading) ;; *) case "$en" in enabled|enabled-runtime) ;; *) continue ;; esac ;; esac
    if dep="$(tt_term_unit_dependents "$ud" "$n")"; then
      tt_warn "$n belongs to no installed product, but $dep still depends on it, so it is left running."
      continue
    fi
    echo "==> $n belongs to no installed product and serves nobody (a terminal of the shared-unit era): stopping and disabling it"
    "$sysd" --user disable --now "$n" >/dev/null 2>&1 || tt_warn "could not stop $n — run: systemctl --user disable --now $n"
  done
  return 0
}

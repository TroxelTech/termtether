# shellcheck shell=bash


tt_ui_is_true() {
  case "${1:-}" in
    ''|0|no|No|NO|false|False|FALSE|off|Off|OFF) return 1 ;;
    *) return 0 ;;
  esac
}

tt_ui_utf8() {
  case "${LC_ALL:-}${LC_CTYPE:-}${LANG:-}" in
    *UTF-8*|*utf-8*|*UTF8*|*utf8*) return 0 ;;
    *) return 1 ;;
  esac
}

tt_ui_style() {
  local tty="${TT_UI_TTY:-}"
  if [ -z "$tty" ] && [ -t 1 ]; then tty=1; fi
  if [ -n "$tty" ] && [ -z "${NO_COLOR+x}" ] && [ "${TERM:-}" != dumb ]; then
    TT_UI_B=$'\033[1m'; TT_UI_DIM=$'\033[2m'; TT_UI_GRN=$'\033[32m'
    TT_UI_YEL=$'\033[33m'; TT_UI_RED=$'\033[31m'; TT_UI_R=$'\033[0m'
  else
    TT_UI_B=''; TT_UI_DIM=''; TT_UI_GRN=''; TT_UI_YEL=''; TT_UI_RED=''; TT_UI_R=''
  fi
  if tt_ui_utf8; then TT_UI_GOK='✓'; TT_UI_GBAD='✗'; TT_UI_GARR='▸'
  else TT_UI_GOK='ok'; TT_UI_GBAD='xx'; TT_UI_GARR='->'
  fi
}

tt_ui_log_path() {
  local dir="${XDG_STATE_HOME:-$HOME/.local/state}/termtether"
  if ! mkdir -p "$dir" 2>/dev/null; then
    dir="$(mktemp -d "${TMPDIR:-/tmp}/termtether-install.XXXXXX" 2>/dev/null)" || dir=''
    if [ -z "$dir" ] || [ -L "$dir" ] || [ ! -d "$dir" ] || [ ! -O "$dir" ]; then printf '/dev/null'; return 0; fi
  fi
  printf '%s/install-%s.log' "$dir" "$(date +%Y%m%d-%H%M%S)"
}

TT_UI_LOG_KEEP=20
TT_UI_LOG_FAILED_DAYS=30
tt_ui_prune_logs() (
  set +euf
  exec </dev/null >/dev/null 2>&1
  dir="${1%/*}"; mine="${1##*/}"
  [ -d "$dir" ] && [ ! -L "$dir" ] && [ -O "$dir" ] && cd "$dir" || exit 0
  LC_ALL=C; export LC_ALL; unset IFS
  d4='[0-9][0-9][0-9][0-9]'
  logs=(); n=0
  for f in install-${d4}${d4}-${d4}[0-9][0-9].log; do   # by name, so oldest first
    [ "$f" != "$mine" ] && [ -f "$f" ] && [ ! -L "$f" ] || continue
    logs[n]="$f"; n=$((n + 1))
  done
  n=$((n - TT_UI_LOG_KEEP + 1))
  [ "$n" -gt 0 ] || exit 0
  [ "$n" -le 2000 ] || n=2000                      # one command line's worth; the next run takes the rest
  ended="$(grep -lF 'full log: ' "${logs[@]:0:n}")"
  # shellcheck disable=SC2046
  [ -z "$ended" ] || rm -f $(grep -LF 'install failed (exit ' $ended)
  find "${logs[@]:0:n}" -type f -mtime +"$TT_UI_LOG_FAILED_DAYS" -exec rm -f {} +
  exit 0
)

tt_ui_init() {
  if [ -n "${TT_UI_ACTIVE:-}" ]; then
    if ! { : >&4; } 2>/dev/null; then exec 4>&1; fi
    tt_ui_style
    return 0
  fi

  [ -t 1 ] && TT_UI_TTY=1 || TT_UI_TTY=''
  if [ -n "${TT_VERBOSE+x}" ]; then
    if tt_ui_is_true "${TT_VERBOSE:-}"; then TT_UI_VERBOSE=1; else TT_UI_VERBOSE=''; fi
  elif [ -n "$TT_UI_TTY" ]; then
    TT_UI_VERBOSE=''
  else
    TT_UI_VERBOSE=1
  fi

  local ours=''
  [ -n "${TT_INSTALL_LOG:-}" ] || { TT_INSTALL_LOG="$(tt_ui_log_path)"; ours=1; }
  if ! ( umask 077; : >> "$TT_INSTALL_LOG" ) 2>/dev/null; then TT_INSTALL_LOG=/dev/null; fi
  if [ -n "$ours" ] && [ "$TT_INSTALL_LOG" != /dev/null ]; then tt_ui_prune_logs "$TT_INSTALL_LOG" || true; fi

  exec 4>&1
  if [ "$TT_INSTALL_LOG" != /dev/null ]; then
    if [ -n "$TT_UI_VERBOSE" ]; then
      if command -v tee >/dev/null 2>&1; then exec > >(tee -a "$TT_INSTALL_LOG") 2>&1; fi
    else
      exec >> "$TT_INSTALL_LOG" 2>&1
    fi
  elif [ -z "$TT_UI_VERBOSE" ]; then
    exec >/dev/null 2>&1
  fi

  if [ -z "${TT_NOTICES_FILE:-}" ]; then
    TT_NOTICES_FILE="$(umask 077; mktemp "${TMPDIR:-/tmp}/tt-notices.XXXXXX" 2>/dev/null || true)"
  fi

  TT_UI_ACTIVE=1
  TT_UI_OWNER="$$"
  export TT_UI_ACTIVE TT_UI_TTY TT_UI_VERBOSE TT_INSTALL_LOG TT_UI_OWNER TT_NOTICES_FILE
  tt_ui_style
  printf '=== %s | %s | %s\n' "${1:-termtether install}" "$(date '+%Y-%m-%d %H:%M:%S')" "$(uname -srm 2>/dev/null)"
  return 0
}

tt_ui_emit() {
  printf '%s\n' "$1" >&4 2>/dev/null || true
  if [ -n "${TT_INSTALL_LOG:-}" ] && [ "$TT_INSTALL_LOG" != /dev/null ]; then
    printf '%s\n' "$1" >> "$TT_INSTALL_LOG" 2>/dev/null || true
  fi
  return 0
}

tt_say()  { tt_ui_emit "$*"; }
tt_step() { tt_ui_emit ""; tt_ui_emit "${TT_UI_B}${TT_UI_GARR} $*${TT_UI_R}"; }
tt_ok()   { tt_ui_emit "  ${TT_UI_GRN}${TT_UI_GOK}${TT_UI_R} $*"; }
tt_warn() { tt_ui_emit "  ${TT_UI_YEL}!${TT_UI_R} $*"; }
tt_err()  { tt_ui_emit "  ${TT_UI_RED}${TT_UI_GBAD}${TT_UI_R} $*"; }
tt_hint() { tt_ui_emit "    ${TT_UI_DIM}$*${TT_UI_R}"; }

tt_notice() {
  local kind="${1:-note}" text="${2:-}" fix="${3:-}" tab
  tab="$(printf '\t')"
  case "$kind" in action|note|info) ;; *) kind=note ;; esac
  text="$(printf '%s' "$text" | tr '\t\n' '  ')"
  fix="$(printf '%s' "$fix" | tr '\t\n' '  ')"
  if [ -n "${TT_NOTICES_FILE:-}" ] && [ -w "$TT_NOTICES_FILE" ]; then
    if grep -qxF -- "$kind$tab$text$tab$fix" "$TT_NOTICES_FILE" 2>/dev/null; then return 0; fi
    printf '%s\t%s\t%s\n' "$kind" "$text" "$fix" >> "$TT_NOTICES_FILE" 2>/dev/null || true
    if [ -n "${TT_INSTALL_LOG:-}" ] && [ "$TT_INSTALL_LOG" != /dev/null ]; then
      { printf 'NOTICE[%s]: %s\n' "$kind" "$text"; [ -z "$fix" ] || printf '  fix: %s\n' "$fix"; } >> "$TT_INSTALL_LOG" 2>/dev/null || true
    fi
    return 0
  fi
  if [ "$kind" = action ]; then tt_warn "$text"; else tt_hint "$text"; fi
  [ -z "$fix" ] || tt_hint "fix: $fix"
  return 0
}

tt_ui_summary() {
  local nf="${TT_NOTICES_FILE:-}" na nn row text fix tab
  tab="$(printf '\t')"
  [ -n "$nf" ] && [ -s "$nf" ] || return 0
  na="$(grep -c "^action$tab" "$nf" 2>/dev/null || true)"; na="${na:-0}"
  nn="$(grep -vc "^action$tab" "$nf" 2>/dev/null || true)"; nn="${nn:-0}"
  if [ "$na" -gt 0 ]; then
    printf '\n  %sNeeds your attention (%s)%s\n' "$TT_UI_B" "$na" "$TT_UI_R" >&4 2>/dev/null || true
    grep "^action$tab" "$nf" | while IFS= read -r row; do
      text="${row#*"$tab"}"; fix="${text#*"$tab"}"; text="${text%%"$tab"*}"
      printf '  %s!%s %s\n' "$TT_UI_YEL" "$TT_UI_R" "$text" >&4 2>/dev/null || true
      [ -z "$fix" ] || printf '      %sfix: %s%s\n' "$TT_UI_DIM" "$fix" "$TT_UI_R" >&4 2>/dev/null || true
    done
  fi
  if [ "$nn" -gt 0 ]; then
    printf '\n  %sNotes%s\n' "$TT_UI_B" "$TT_UI_R" >&4 2>/dev/null || true
    grep -v "^action$tab" "$nf" | while IFS= read -r row; do
      text="${row#*"$tab"}"; fix="${text#*"$tab"}"; text="${text%%"$tab"*}"
      printf '  - %s\n' "$text" >&4 2>/dev/null || true
      [ -z "$fix" ] || printf '      %sfix: %s%s\n' "$TT_UI_DIM" "$fix" "$TT_UI_R" >&4 2>/dev/null || true
    done
  fi
  return 0
}

tt_github_leadin() {
  tt_say ""
  tt_say "  Next: confirm this box in your browser"
}

tt_owner_hint_valid() {
  local LC_ALL=C re='^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'
  [ -n "${1:-}" ] && [ "${#1}" -le 254 ] && [[ $1 =~ $re ]]
}
tt_owner_hint_suffix() {
  if tt_owner_hint_valid "${TT_OWNER_HINT:-}"; then printf ' --owner %s' "$TT_OWNER_HINT"; fi
}
tt_owner_hint_show() {
  [ -n "${TT_OWNER_HINT:-}" ] || return 1
  if ! tt_owner_hint_valid "$TT_OWNER_HINT"; then
    tt_warn "ignoring TT_OWNER_HINT: it is not an email address"
    return 1
  fi
  tt_say ""
  local q
  q="Set up this machine as TermTether box $1.
  Only $TT_OWNER_HINT will be able to open it through TermTether (local and SSH logins are not changed). Continue? [y/N]"
  printf '  %s ' "$q" >&3 2>/dev/null || true
  tt_log "prompt: $q"   # the question goes to the terminal only; the transcript keeps it too
  return 0
}
# shellcheck disable=SC2034  # TT_OWNER_ARG is the caller's to read
tt_owner_hint_take() {
  TT_OWNER_ARG=""
  tt_owner_hint_valid "${TT_OWNER_HINT:-}" || return 0
  case "${1:-}" in
    y|Y|yes|YES|Yes) TT_OWNER_ARG="$TT_OWNER_HINT"; return 0 ;;
    *) tt_say "  Not enrolled. Nothing was changed."; return 1 ;;
  esac
}

tt_owner_line() {
  local who h on
  if ! type tt_env_get >/dev/null 2>&1; then
    # shellcheck source=../notify/termtether-product-dirs.sh
    . "$(CDPATH="" cd -- "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)/../notify/termtether-product-dirs.sh"
  fi
  who="$(tt_env_get "$1" TT_OWNER)"
  case "$who" in email:*) who="${who#email:}" ;; *) who="" ;; esac
  h="$(tt_env_get "$1" TT_HANDLE)"
  case "$who" in ''|*[!A-Za-z0-9._%+@-]*) return 0 ;; esac
  case "$who" in *@*.*) ;; *) return 0 ;; esac
  case "$h" in ''|*[!a-z0-9-]*) on="This box" ;; *) on="$h" ;; esac
  echo "TermTether is installed. $on is owned by the GitHub account with email $who: anyone who can sign in to that account can reach this box."
  echo "  If that is not what you intended, run \`$2 uninstall\` to remove it."
}

tt_log() {
  if [ -n "${TT_INSTALL_LOG:-}" ] && [ "$TT_INSTALL_LOG" != /dev/null ]; then
    printf '%s\n' "$*" >> "$TT_INSTALL_LOG" 2>/dev/null || true
  else
    printf '%s\n' "$*"
  fi
  return 0
}

tt_ui_tail() {
  local n="${1:-25}" mark="${2:-}" line
  [ -n "${TT_INSTALL_LOG:-}" ] && [ -r "${TT_INSTALL_LOG:-}" ] || return 0
  if [ -n "$mark" ]; then
    head -c "$mark" "$TT_INSTALL_LOG" 2>/dev/null | tt_ui_tail_lines "$n" | while IFS= read -r line; do
      printf '    %s\n' "$line" >&4 2>/dev/null || true
    done || true
  else
    tt_ui_tail_lines "$n" < "$TT_INSTALL_LOG" 2>/dev/null | while IFS= read -r line; do
      printf '    %s\n' "$line" >&4 2>/dev/null || true
    done || true
  fi
  return 0
}

tt_ui_tail_lines() {
  local esc
  esc="$(printf '\033')"
  tail -c 65536 2>/dev/null \
    | LC_ALL=C sed "s#${esc}\[[0-9;?]*[ -/]*[@-~]##g" \
    | LC_ALL=C tr '\r\t' '\n ' \
    | LC_ALL=C tr -d '\000-\010\013-\037\177' \
    | LC_ALL=C grep -v '^[[:space:]]*$' | tail -n "${1:-25}" || true
}

tt_ui_on_exit() {
  local rc="${1:-0}"
  [ "${TT_UI_OWNER:-}" = "$$" ] || return 0
  local has='' fixable=''
  [ -n "${TT_NOTICES_FILE:-}" ] && [ -s "${TT_NOTICES_FILE:-}" ] && has=1
  [ -n "$has" ] && grep -q "^action$(printf '\t')" "$TT_NOTICES_FILE" 2>/dev/null && fixable=1
  if [ "$rc" != 0 ]; then
    local mark=""
    if [ -f "${TT_INSTALL_LOG:-}" ] && [ "${TT_INSTALL_LOG:-}" != /dev/null ]; then
      mark="$(wc -c < "$TT_INSTALL_LOG" | tr -d '[:space:]')"
    fi
    tt_ui_emit ""
    tt_err "install failed (exit $rc)."
    if [ -z "${TT_UI_VERBOSE:-}" ] && [ "${TT_INSTALL_LOG:-/dev/null}" != /dev/null ]; then
      tt_say "    last ${TT_UI_TAIL:-25} lines of the log:"
      tt_ui_tail "${TT_UI_TAIL:-25}" "$mark"
    fi
  elif [ -n "$has" ]; then
    tt_ui_emit ""
    tt_ok "install finished."
  fi
  tt_ui_summary
  if [ "${TT_INSTALL_LOG:-/dev/null}" != /dev/null ]; then
    tt_ui_emit ""
    tt_hint "full log: $TT_INSTALL_LOG"
  fi
  if [ -n "$fixable" ]; then
    tt_ui_emit ""
    tt_say "  Run \`${CLI_NAME:-termtether} doctor\` to fix these."
  fi
  if [ -n "${TT_NOTICES_FILE:-}" ] && [ "$TT_NOTICES_FILE" != /dev/null ]; then rm -f "$TT_NOTICES_FILE" 2>/dev/null || true; fi
  return 0
}

tt_ui_style

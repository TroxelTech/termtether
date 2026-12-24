# shellcheck shell=bash
case $- in *i*) __tt_exit_i=1 ;; *) __tt_exit_i= ;; esac
if [ -n "$__tt_exit_i" ] && [ -n "${TMUX_PANE:-}" ] && [ -z "${__tt_exit_hooked:-}" ] && { [ -n "${BASH_VERSION:-}" ] || [ -n "${ZSH_VERSION:-}" ]; }; then
  __tt_exit_hooked=1
  __tt_exit_last=
  __tt_mk_n=
  __tt_exit_report() {
    __tt_exit_now=$?
    if [ -n "$__tt_mk_n" ]; then printf '\033]133;D;%s;tt=%s\007' "$__tt_exit_now" "$__tt_mk_n"; __tt_mk_seen; fi
    if [ "$__tt_exit_now" != "$__tt_exit_last" ]; then
      if [ -z "$__tt_exit_last" ] && [ -n "$__tt_mk_n" ]; then
        command tmux set-option -p -t "$TMUX_PANE" @tt_exit "$__tt_exit_now" \; set-option -p -t "$TMUX_PANE" @tt_shell_marks "$$ $__tt_mk_n" >/dev/null 2>&1 || :
      else
        command tmux set-option -p -t "$TMUX_PANE" @tt_exit "$__tt_exit_now" >/dev/null 2>&1 || :
      fi
      __tt_exit_last=$__tt_exit_now
    fi
    if [ -n "${ZSH_VERSION:-}" ]; then return 0; fi
    return "$__tt_exit_now"
  }
  if [ -n "${ZSH_VERSION:-}" ]; then
    eval 'typeset -ga precmd_functions; precmd_functions=(__tt_exit_report $precmd_functions)'
  else
    PROMPT_COMMAND="__tt_exit_report 2>/dev/null && :${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
    if [ "${BASH_VERSINFO[0]:-0}" -gt 4 ] || { [ "${BASH_VERSINFO[0]:-0}" -eq 4 ] && [ "${BASH_VERSINFO[1]:-0}" -ge 4 ]; }; then
      if [ -n "${SRANDOM:-}" ]; then printf -v __tt_mk_n '%08x%08x' "$SRANDOM" "$SRANDOM"
      else printf -v __tt_mk_n '%04x%04x%04x%04x' "$RANDOM" "$RANDOM" "$RANDOM" "$RANDOM"; fi
      __tt_mk_hn() { local l; l=$(HISTTIMEFORMAT='' builtin history 1 2>/dev/null); l=${l:0:64}; l=${l#"${l%%[![:space:]]*}"}; printf '%s' "${l%%[![:digit:]]*}"; }
      __tt_mk_seen() { __tt_mk_h=$(__tt_mk_hn); }
      __tt_mk_h=
      __tt_mk_max=2048
      __tt_mk_c() {
        local l n
        l=$(HISTTIMEFORMAT='' builtin history 1 2>/dev/null); l=${l:0:$((__tt_mk_max + 32))}
        l=${l#"${l%%[![:space:]]*}"}; n=${l%%[![:digit:]]*}
        if [ -n "$n" ] && [ "$n" != "$__tt_mk_h" ]; then l=${l#"$n"}; l=${l#"${l%%[![:space:]]*}"}; else l=; fi
        l=${l:0:$__tt_mk_max}
        l=${l//\\/\\x5c}; l=${l//;/\\x3b}; l=${l//$'\n'/\\x0a}; l=${l//$'\r'/\\x0d}; l=${l//$'\t'/\\x09}
        l=${l//$'\033'/\\x1b}; l=${l//$'\007'/\\x07}; l=${l//[[:cntrl:]]/?}
        printf '\033]633;E;%s;tt=%s\007\033]133;C;tt=%s\007' "$l" "$__tt_mk_n" "$__tt_mk_n"
      }
      PS0='$(__tt_mk_c 2>/dev/null)'"${PS0:-}"
      PS1='\[\033]133;A;tt='"$__tt_mk_n"'\007\]'"${PS1:-\\s-\\v\\\$ }"'\[\033]133;B;tt='"$__tt_mk_n"'\007\]'
    fi
  fi
fi
unset __tt_exit_i

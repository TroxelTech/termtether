# shellcheck shell=bash
case $- in *i*) __tt_exit_i=1 ;; *) __tt_exit_i= ;; esac
if [ -n "$__tt_exit_i" ] && [ -n "${TMUX_PANE:-}" ] && [ -z "${__tt_exit_hooked:-}" ] && { [ -n "${BASH_VERSION:-}" ] || [ -n "${ZSH_VERSION:-}" ]; }; then
  __tt_exit_hooked=1
  __tt_exit_last=
  __tt_exit_report() {
    __tt_exit_now=$?
    if [ "$__tt_exit_now" != "$__tt_exit_last" ]; then
      __tt_exit_last=$__tt_exit_now
      command tmux set-option -p -t "$TMUX_PANE" @tt_exit "$__tt_exit_now" >/dev/null 2>&1 || :
    fi
    if [ -n "${ZSH_VERSION:-}" ]; then return 0; fi
    return "$__tt_exit_now"
  }
  if [ -n "${ZSH_VERSION:-}" ]; then
    eval 'typeset -ga precmd_functions; precmd_functions=(__tt_exit_report $precmd_functions)'
  else
    PROMPT_COMMAND="__tt_exit_report 2>/dev/null && :${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
  fi
fi
unset __tt_exit_i

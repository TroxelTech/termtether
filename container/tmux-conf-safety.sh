# shellcheck shell=bash
tt_conf_home_problem() {
  (
    LC_ALL=C
    case "$1" in
      '') echo 'home directory is empty' ;;
      *[\'\"\\\$\#\`]* | *[[:cntrl:]]*)
        echo 'home directory contains a quote, $, #, backslash, backtick or control character' ;;
    esac
  )
}

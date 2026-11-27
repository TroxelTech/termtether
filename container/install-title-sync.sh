#!/usr/bin/env bash
set -euo pipefail
DEV_USER="${DEV_USER:-dev}"
HOME_DIR="$(getent passwd "$DEV_USER" | cut -d: -f6)"
[ -n "$HOME_DIR" ] || { echo "no home directory for user '$DEV_USER'" >&2; exit 1; }
SRC="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=container/as-user.sh
. "$SRC/as-user.sh"

install -m 0755 "$SRC/claude-tmux-title.sh" /usr/local/bin/claude-tmux-title
install -m 0755 "$SRC/termtether-title-watch.sh" /usr/local/bin/termtether-title-watch

# shellcheck disable=SC2016  # expanded by the inner bash, as $DEV_USER
tt_as_user "$DEV_USER" env HOME="$HOME_DIR" bash -c '
  set -euo pipefail
  mkdir -p "$HOME/.claude"
  SETTINGS="$HOME/.claude/settings.json"
  [ -e "$SETTINGS" ] || echo "{}" > "$SETTINGS"
  tmp="$(mktemp "$SETTINGS.XXXXXX")"
  # Dollars stay for the hook. The bash -c body is single quoted, so a backslash-dollar
  # reaches the inner bash and install time does not bake in the installer TMUX_PANE.
  clear="[ -n \"\${TMUX:-}\" ] && [ -n \"\${TMUX_PANE:-}\" ] && tmux set-option -p -u -t \"\$TMUX_PANE\" @tt_agent >/dev/null 2>&1 || true"
  oldclear="tmux set-option -p -u @tt_agent >/dev/null 2>&1 || true"
  jq --arg clear "$clear" --arg oldclear "$oldclear" ".hooks = ((.hooks // {}) + {
    \"SessionStart\": ((.hooks.SessionStart // []) + [{\"hooks\":[{\"type\":\"command\",\"command\":\"/usr/local/bin/claude-tmux-title\"}]}])
  })
  | .hooks.SessionEnd = (
      [ (.hooks.SessionEnd // [])[] | select([.hooks[]?.command] | index(\$oldclear) | not) ] as \$n
      | if ([ \$n[]? | .. | objects | .command? // empty ] | index(\$clear)) != null then \$n
        else \$n + [{hooks:[{type:\"command\", command:\$clear}]}] end)" "$SETTINGS" > "$tmp" && mv "$tmp" "$SETTINGS" || { rm -f "$tmp"; exit 1; }
'
echo "Installed. SessionStart hook -> claude-tmux-title; watcher renames the tmux window"
echo "to the Claude conversation name (custom /rename title preferred, else auto ai-title)."

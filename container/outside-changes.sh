# shellcheck shell=bash

tt_outside_block() {
  if [ -n "${TT_AUTO_UPDATE:-}" ]; then
    printf '%s' "the unattended auto-update does not ask"
  elif [ -n "${TT_UPDATE:-}" ]; then
    printf '%s' "an update does not ask"
  elif [ -n "${TERMTETHER_YES:-}" ]; then
    printf '%s' "TERMTETHER_YES does not cover this"
  elif ! tt_consent_tty; then
    printf '%s' "no interactive terminal"
  fi
}

tt_outside_durable() {
  case "$1" in
    installed|merged|wrote|upgraded|linked|cloned|applied) return 0 ;;
  esac
  return 1
}

tt_outside_ephemeral() {
  case "$1" in
    skipped|already|kept|declined|failed|refused) return 0 ;;
  esac
  return 1
}

tt_outside_state() {
  local line
  [ -n "$1" ] && [ -f "$1" ] || return 0
  line="$(grep "^${2}	" "$1" 2>/dev/null || true)"
  line="${line%%$'\n'*}"
  [ -n "$line" ] || return 0
  line="${line#*	}"
  printf '%s\n' "${line%%	*}"
}

tt_outside_record() {
  local file="$1" key="$2" state="$3" undo="$4" dir tmp line prior
  [ -n "$file" ] || return 0
  if [ -f "$file" ]; then
    line="$(grep "^${key}	" "$file" 2>/dev/null || true)"
    line="${line%%$'\n'*}"
    if [ -n "$line" ]; then
      prior="${line#*	}"
      prior="${prior%%	*}"
      if tt_outside_durable "$prior" && tt_outside_ephemeral "$state"; then
        return 0
      fi
    fi
  fi
  dir="$(dirname "$file")"
  install -d "$dir" 2>/dev/null || return 0
  tmp="$(mktemp "$dir/.outside-changes.XXXXXX" 2>/dev/null)" || return 0
  if [ -f "$file" ]; then
    grep -v "^${key}	" "$file" > "$tmp" || true
  else
    : > "$tmp"
  fi
  printf '%s\t%s\t%s\n' "$key" "$state" "$undo" >> "$tmp"
  mv -f "$tmp" "$file" || { rm -f "$tmp"; return 0; }
  chmod 600 "$file" 2>/dev/null || true
  return 0
}

tt_outside_preview() {
  local platform="$1"
  tt_step "Changes outside TermTether's own directories"
  tt_say "  Optional steps ask next. Enter leaves each one unchanged (the default is no)."
  tt_hint "tmux config — TermTether's own ~/.tmux/termtether.conf, loaded by one source-file line in ~/.tmux.conf. A ~/.tmux.conf you edited gets just that line, at its bottom; any option your file sets is left out of termtether's, so yours still win."
  tt_hint "    Undo: delete that line, or ~/.tmux.conf / copy ~/.tmux.conf.pre-termtether back while its sha256 still matches."
  tt_hint "    tmux-resurrect and tmux-continuum are cloned under ~/.tmux/plugins when that directory is not already a checkout."
  tt_hint "    Undo: delete only a plugin whose origin and commit still match the clone that was recorded."
  if [ "$platform" != mac ]; then
    tt_hint "Claude settings (~/.claude/settings.json) — a SessionStart hook so the tmux window name follows the Claude conversation, and the script ~/.claude/hooks/claude-tmux-title.sh."
    tt_hint "    Undo: remove that hook, and delete ~/.claude/hooks/claude-tmux-title.sh."
    tt_hint "Claude Code and Codex — installed for your account under ~/.local. Each uses your own login. Not installed when claude or codex is already on PATH."
    tt_hint "    Undo: npm uninstall -g --prefix ~/.local @anthropic-ai/claude-code @openai/codex"
  fi
  if [ "$platform" = mac ]; then
    tt_hint "Sleep — sudo pmset -a sleep 0 disksleep 0, for the whole Mac, so it does not sleep the tunnel. Uninstall does not revert it."
    tt_hint "    Undo: sudo pmset -a sleep 1 disksleep 10"
  fi
}

tt_outside_npm_cli() {
  local ledger="$1" key="$2" pkg="$3" label="$4"
  if npm install -g --prefix "$HOME/.local" "$pkg" >/dev/null 2>&1; then
    tt_ok "$label installed under ~/.local"
    tt_outside_record "$ledger" "$key" installed "npm uninstall -g --prefix ~/.local $pkg"
    return 0
  fi
  tt_warn "$label: not installed (npm failed)"
  tt_outside_record "$ledger" "$key" failed "npm install -g --prefix ~/.local $pkg"
  return 1
}

tt_outside_agent_clis() {
  local ledger="$1" block claude_path="" codex_path="" claude_ok=0 codex_ok=0
  if [ -n "${SKIP_AGENT_CLIS:-}" ]; then
    tt_step "Agent CLIs: skipped (SKIP_AGENT_CLIS set) — ttyd+tmux runs any CLI anyway"
    tt_outside_record "$ledger" cli-claude skipped "not installed (SKIP_AGENT_CLIS)"
    tt_outside_record "$ledger" cli-codex skipped "not installed (SKIP_AGENT_CLIS)"
    tt_notice info "Claude Code and Codex were not installed (SKIP_AGENT_CLIS)." \
      "Install later: npm install -g --prefix ~/.local @anthropic-ai/claude-code @openai/codex"
    return 0
  fi
  claude_path="$(command -v claude 2>/dev/null || true)"
  codex_path="$(command -v codex 2>/dev/null || true)"
  if [ -n "$claude_path" ] || [ -n "$codex_path" ]; then
    tt_step "Agent CLIs: not installing — claude or codex is already on PATH"
    [ -z "$claude_path" ] || tt_hint "claude: $claude_path"
    [ -z "$codex_path" ] || tt_hint "codex: $codex_path"
    tt_hint "No second copy is installed under ~/.local."
    if [ -n "$claude_path" ]; then
      tt_outside_record "$ledger" cli-claude already "already on PATH: $claude_path"
    else
      tt_outside_record "$ledger" cli-claude skipped "not installed; claude or codex is already on PATH"
    fi
    if [ -n "$codex_path" ]; then
      tt_outside_record "$ledger" cli-codex already "already on PATH: $codex_path"
    else
      tt_outside_record "$ledger" cli-codex skipped "not installed; claude or codex is already on PATH"
    fi
    tt_notice info "Claude Code and Codex were not installed because claude or codex is already on PATH." \
      "Undo is nothing. To add the missing one yourself: npm install -g --prefix ~/.local @anthropic-ai/claude-code or @openai/codex"
    return 0
  fi
  block="$(tt_outside_block)"
  if [ -n "$block" ]; then
    tt_step "Agent CLIs: not installed ($block)"
    tt_outside_record "$ledger" cli-claude skipped "not installed ($block)"
    tt_outside_record "$ledger" cli-codex skipped "not installed ($block)"
    tt_notice info "Claude Code and Codex were not installed ($block)." \
      "Install them from a terminal, without TERMTETHER_YES, and answer y."
    return 0
  fi
  if tt_consent_ask "Also install Claude Code and Codex CLIs?"; then
    tt_step "Agent CLIs (your account only, under ~/.local; each uses your own login)"
    tt_outside_npm_cli "$ledger" cli-claude @anthropic-ai/claude-code "claude-code" && claude_ok=1
    tt_outside_npm_cli "$ledger" cli-codex @openai/codex "codex" && codex_ok=1
    if [ "$claude_ok" = 1 ] && [ "$codex_ok" = 1 ]; then
      tt_notice note "Installed Claude Code and Codex under ~/.local." \
        "Undo: npm uninstall -g --prefix ~/.local @anthropic-ai/claude-code @openai/codex"
    elif [ "$claude_ok" = 1 ] || [ "$codex_ok" = 1 ]; then
      tt_notice note "One of Claude Code and Codex was installed under ~/.local. The other failed." \
        "Undo the one that installed: npm uninstall -g --prefix ~/.local @anthropic-ai/claude-code or @openai/codex"
    else
      tt_notice info "Claude Code and Codex were not installed (npm failed)." \
        "Try: npm install -g --prefix ~/.local @anthropic-ai/claude-code @openai/codex"
    fi
    return 0
  fi
  tt_step "Agent CLIs: not installed"
  tt_outside_record "$ledger" cli-claude declined "not installed"
  tt_outside_record "$ledger" cli-codex declined "not installed"
  tt_notice info "You declined Claude Code and Codex. They were not installed." \
    "Install later: npm install -g --prefix ~/.local @anthropic-ai/claude-code @openai/codex"
  return 0
}

tt_outside_hook_decide() {
  local home="$1" ledger="$2" settings cmd block
  settings="$home/.claude/settings.json"
  cmd="$home/.claude/hooks/claude-tmux-title.sh"
  TT_OUTSIDE_HOOK_MODE=skip
  export TT_OUTSIDE_HOOK_MODE
  if [ -f "$settings" ] && command -v jq >/dev/null 2>&1 \
    && jq -e --arg cmd "$cmd" '(.hooks.SessionStart // []) | any(.hooks[]?.command == $cmd)' "$settings" >/dev/null 2>&1; then
    tt_step "Claude title sync: SessionStart hook already in ~/.claude/settings.json"
    tt_outside_record "$ledger" claude-hook already "remove the SessionStart command $cmd from ~/.claude/settings.json, and delete $cmd"
    tt_notice info "The Claude SessionStart hook is already in ~/.claude/settings.json." \
      "Undo: remove that hook, and delete ~/.claude/hooks/claude-tmux-title.sh"
    TT_OUTSIDE_HOOK_MODE=heal
    return 0
  fi
  block="$(tt_outside_block)"
  if [ -n "$block" ]; then
    tt_step "Claude title sync: not changing ~/.claude/settings.json ($block)"
    tt_outside_record "$ledger" claude-hook skipped "not added ($block)"
    tt_notice info "No Claude SessionStart hook was added to ~/.claude/settings.json ($block)." \
      "Add it from a terminal, without TERMTETHER_YES, and answer y."
    TT_OUTSIDE_HOOK_MODE=skip
    return 0
  fi
  if tt_consent_ask "Add a SessionStart hook to ~/.claude/settings.json so tmux window names follow the Claude conversation?"; then
    TT_OUTSIDE_HOOK_MODE=merge
    return 0
  fi
  tt_step "Claude title sync: not changing ~/.claude/settings.json"
  tt_outside_record "$ledger" claude-hook declined "not added"
  tt_notice info "You declined the Claude SessionStart hook. ~/.claude/settings.json was not changed." \
    "Add it later by re-running the installer from a terminal and answering y."
  TT_OUTSIDE_HOOK_MODE=skip
  return 0
}

tt_outside_pmset_apply() {
  local ledger="$1"
  if sudo pmset -a sleep 0 disksleep 0 2>/dev/null; then
    tt_ok "sleep and disksleep are 0 for the whole Mac"
    tt_outside_record "$ledger" pmset applied "sudo pmset -a sleep 1 disksleep 10"
    tt_notice note "pmset set sleep and disksleep to 0 for the whole Mac." \
      "Undo: sudo pmset -a sleep 1 disksleep 10"
  else
    tt_warn "pmset failed (non-fatal) — the Mac may sleep the tunnel"
    tt_outside_record "$ledger" pmset failed "sudo pmset -a sleep 0 disksleep 0"
    tt_notice info "pmset did not change sleep settings (the command failed)." \
      "Try: sudo pmset -a sleep 0 disksleep 0"
  fi
  return 0
}

tt_outside_pmset() {
  local ledger="$1" block
  if [ -z "${TT_AUTO_UPDATE:-}" ] && [ -n "${TERMTETHER_YES:-}" ]; then
    tt_step "pmset: TERMTETHER_YES is set — changing sleep settings without asking"
    tt_outside_pmset_apply "$ledger"
    return 0
  fi
  block="$(tt_outside_block)"
  if [ -n "$block" ]; then
    tt_step "pmset: not changing sleep settings ($block)"
    tt_outside_record "$ledger" pmset skipped "not changed ($block)"
    tt_notice info "Sleep settings were not changed ($block)." \
      "To keep the Mac awake: sudo pmset -a sleep 0 disksleep 0"
    return 0
  fi
  if tt_consent_ask "Change this Mac's sleep settings (sudo pmset -a sleep 0 disksleep 0) so it stays awake for the tunnel? This applies to the whole Mac."; then
    tt_outside_pmset_apply "$ledger"
    return 0
  fi
  tt_step "pmset: not changing sleep settings"
  tt_outside_record "$ledger" pmset declined "not changed"
  tt_notice info "You declined the sleep change. pmset was not run." \
    "To keep the Mac awake: sudo pmset -a sleep 0 disksleep 0"
  return 0
}

tt_outside_sha256() {
  local f="$1" line
  [ -n "$f" ] && [ -f "$f" ] && [ ! -L "$f" ] || return 1
  if command -v sha256sum >/dev/null 2>&1; then
    line="$(sha256sum -- "$f" 2>/dev/null || true)"
  elif command -v shasum >/dev/null 2>&1; then
    line="$(shasum -a 256 -- "$f" 2>/dev/null || true)"
  else
    return 1
  fi
  line="${line%% *}"
  case "$line" in
    *[!0-9a-f]*) return 1 ;;
  esac
  [ "${#line}" -eq 64 ] || return 1
  printf '%s' "$line"
}

tt_outside_tmux_note() {
  local ledger="$1" did="$2" conf="${3:-$HOME/.tmux.conf}" hash="" undo
  case "$did" in
    wrote|upgraded) hash="$(tt_outside_sha256 "$conf" || true)" ;;
  esac
  if [ -n "$hash" ]; then
    undo="sha256:$hash"
  else
    undo="sha256 unavailable"
  fi
  case "$did" in
    wrote)
      tt_outside_record "$ledger" tmux-conf wrote "$undo"
      tt_notice note "Wrote ~/.tmux.conf (TermTether's stock tmux config)." \
        "Undo: delete ~/.tmux.conf only while its sha256 is still ${hash:-unknown}" ;;
    upgraded)
      tt_outside_record "$ledger" tmux-conf upgraded "$undo"
      tt_notice note "Replaced TermTether's stock ~/.tmux.conf. The previous file is ~/.tmux.conf.pre-termtether." \
        "Undo: copy ~/.tmux.conf.pre-termtether back only while the sha256 is still ${hash:-unknown}" ;;
    linked)
      tt_outside_record "$ledger" tmux-conf linked "remove termtether's source-file line from ~/.tmux.conf"
      tt_notice note "Added one line to the bottom of your ~/.tmux.conf: it loads ~/.tmux/termtether.conf (termtether's settings and session persistence), leaving out every option your file sets. The previous file is ~/.tmux.conf.pre-termtether." \
        "Undo: delete the line (termtether uninstall does)" ;;
    kept-linked)
      tt_outside_record "$ledger" tmux-conf linked "remove termtether's source-file line from ~/.tmux.conf" ;;
    kept-custom)
      tt_outside_record "$ledger" tmux-conf kept "left your edited ~/.tmux.conf alone"
      tt_notice info "Left your edited ~/.tmux.conf alone." "" ;;
    refused)
      tt_outside_record "$ledger" tmux-conf refused "not written"
      tt_notice info "Did not write ~/.tmux.conf (this home path cannot be quoted safely)." "" ;;
    *)
      tt_outside_record "$ledger" tmux-conf kept "left the existing stock ~/.tmux.conf alone" ;;
  esac
  return 0
}

tt_outside_tmux_after_hooks() {
  local ledger="$1" before="$2" conf="${3:-$HOME/.tmux.conf}"
  local line state undo after
  [ -n "$ledger" ] && [ -f "$ledger" ] && [ ! -L "$ledger" ] || return 0
  case "$before" in
    *[!0-9a-f]*|'') return 0 ;;
  esac
  [ "${#before}" -eq 64 ] || return 0
  line="$(grep '^tmux-conf	' "$ledger" 2>/dev/null || true)"
  line="${line%%$'\n'*}"
  [ -n "$line" ] || return 0
  state="${line#*	}"
  state="${state%%	*}"
  undo="${line#*	*	}"
  case "$state" in
    wrote|upgraded) ;;
    *) return 0 ;;
  esac
  [ "$undo" = "sha256:$before" ] || return 0
  after="$(tt_outside_sha256 "$conf" || true)"
  [ -n "$after" ] && [ "$after" != "$before" ] || return 0
  tt_outside_record "$ledger" tmux-conf "$state" "sha256:$after"
  return 0
}

tt_outside_plugin_cloned() {
  local ledger="$1" name="$2" origin="$3" commit="$4" expect
  case "$name" in
    tmux-resurrect|tmux-continuum) ;;
    *) return 0 ;;
  esac
  expect="https://github.com/tmux-plugins/$name"
  [ "$origin" = "$expect" ] || return 0
  case "$commit" in
    *[!0-9a-f]*|'') return 0 ;;
  esac
  [ "${#commit}" -eq 40 ] || return 0
  tt_outside_record "$ledger" "tmux-plugin:$name" cloned "origin=$origin commit=$commit"
  tt_notice note "Cloned $name under ~/.tmux/plugins." \
    "Undo: delete ~/.tmux/plugins/$name if its origin is still $origin and its commit is still $commit."
  return 0
}

tt_outside_plugins_note() {
  local ledger="$1" new="${2-}" fail="${3-}"
  new="${new# }"
  fail="${fail# }"
  if [ -n "$fail" ]; then
    tt_outside_record "$ledger" tmux-plugins failed "clone failed: $fail"
    tt_notice info "Could not clone $fail under ~/.tmux/plugins." \
      "Session restore needs those plugins. Re-run when git can reach github.com."
  elif [ -z "$new" ]; then
    tt_outside_record "$ledger" tmux-plugins kept "already present under ~/.tmux/plugins"
  fi
  return 0
}

tt_outside_plugins_nogit() {
  tt_outside_record "$1" tmux-plugins skipped "git was not available"
  tt_notice info "tmux-resurrect and tmux-continuum were not cloned (git is not installed)." \
    "Install git and re-run to get session restore."
  return 0
}


export const GROUPS = Object.freeze([
  { id: 'scrolling', label: 'Scrolling & history' },
  { id: 'mouse', label: 'Mouse & selection' },
  { id: 'panes', label: 'Panes' },
  { id: 'windows', label: 'Windows' },
  { id: 'status', label: 'Status bar' },
  { id: 'look', label: 'Look & colour' },
  { id: 'keys', label: 'Keys & input' },
  { id: 'sessions', label: 'Sessions & lifecycle' },
  { id: 'behaviour', label: 'Behaviour helpers' },
].map((g) => Object.freeze(g)));

export const SCOPES = Object.freeze(['server', 'session', 'window', 'pane']);
export const TYPES = Object.freeze(['bool', 'enum', 'number', 'string', 'style', 'key', 'colour']);
export const MIN_VERSION = '3.0';
export const VALUE_MAX = 2000;

function o(name, scope, type, def, since, group, description, asks, extra = {}) {
  return Object.freeze({
    name, scope, type, default: def, since, group, description, asks: Object.freeze([...asks]),
    ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, Array.isArray(v) ? Object.freeze([...v]) : v])),
  });
}

export const TMUX_OPTIONS = Object.freeze([
  o('backspace', 'server', 'key', 'C-?', '3.1', 'keys', 'The key tmux sends to a pane for Backspace.', ['backspace sends the wrong key'], { mcp: true }),
  o('buffer-limit', 'server', 'number', '50', '3.0', 'behaviour', 'How many automatic paste buffers tmux keeps before dropping the oldest.', ['keep more copied buffers'], { min: 1, max: 2147483647, mcp: true }),
  o('command-alias', 'server', 'string', 'split-pane=split-window,splitp=split-window,server-info=show-messages -JT,info=show-messages -JT,choose-window=choose-tree -w,choose-session=choose-tree -s', '3.0', 'behaviour', 'Short names for tmux commands (alias=command entries).', ['add a tmux command alias'], { runs: true, array: true }),
  o('codepoint-widths', 'server', 'string', '', '3.6', 'look', 'Override how many cells chosen Unicode codepoints take (U+XXXX=width entries).', ['emoji take the wrong width', 'fix wide character alignment'], { array: true, mcp: true }),
  o('copy-command', 'server', 'string', '', '3.2', 'mouse', 'A shell command that receives text copied in copy mode (for example xclip or pbcopy).', ['pipe copied text to a command', 'copy to the system clipboard with xclip'], { runs: true }),
  o('cursor-colour', 'pane', 'colour', 'none', '3.3', 'look', 'Colour of the terminal cursor in a pane.', ['change the cursor colour'], { mcp: true }),
  o('cursor-style', 'pane', 'enum', 'default', '3.3', 'look', 'Shape and blink of the terminal cursor in a pane.', ['use a bar cursor', 'stop the cursor blinking', 'block cursor'], { values: ['default', 'blinking-block', 'block', 'blinking-underline', 'underline', 'blinking-bar', 'bar'], mcp: true }),
  o('default-client-command', 'server', 'string', 'new-session', '3.6', 'sessions', 'The command a bare `tmux` runs when given no command.', ['make plain tmux attach instead of making a new session'], { runs: true }),
  o('default-terminal', 'server', 'string', 'tmux-256color', '3.0', 'look', 'The TERM value panes get inside tmux.', ['set TERM to tmux-256color', 'colours look wrong inside tmux'], { note: 'Build and host dependent; tmux-256color or screen-256color are the usual choices.' }),
  o('editor', 'server', 'string', '', '3.2', 'behaviour', 'The editor tmux opens for commands that edit text (defaults to $EDITOR).', ['change the editor tmux uses'], { runs: true, note: 'Default comes from $VISUAL or $EDITOR.' }),
  o('escape-time', 'server', 'number', '10', '3.0', 'keys', 'Milliseconds tmux waits after Escape to see if it starts a key sequence.', ['Escape is slow in vim', 'remove the escape delay'], { min: 0, max: 2147483647, olderDefaults: [['3.5', '500']], mcp: true }),
  o('exit-empty', 'server', 'bool', 'on', '3.0', 'sessions', 'Exit the tmux server when no sessions are left.', [], { owned: 'TermTether\'s attach turns it off and on again while it restores sessions after a reboot.' }),
  o('exit-unattached', 'server', 'bool', 'off', '3.0', 'sessions', 'Exit the tmux server when no clients are attached.', [], { owned: 'Closing the browser tab detaches the last client; with this on the tmux server, and every session in it, would exit.' }),
  o('extended-keys', 'server', 'enum', 'off', '3.2', 'keys', 'Pass modified keys (like Ctrl+Enter, Shift+Tab) to applications that ask for them.', ['make Ctrl+Enter work', 'Shift+Enter in Claude Code', 'extended keys / CSI u'], { values: ['off', 'on', 'always'], mcp: true }),
  o('extended-keys-format', 'server', 'enum', 'xterm', '3.5', 'keys', 'Encoding tmux uses for extended keys sent to applications.', ['send keys in CSI u format'], { values: ['csi-u', 'xterm'], mcp: true }),
  o('focus-events', 'server', 'bool', 'off', '3.0', 'keys', 'Tell applications when the terminal gains or loses focus.', ['vim autoread on focus', 'enable focus events'], { mcp: true }),
  o('history-file', 'server', 'string', '', '3.0', 'behaviour', 'A file where tmux keeps its command-prompt history across restarts.', ['save tmux command history']),
  o('input-buffer-size', 'server', 'number', '1048576', '3.6', 'behaviour', 'Bytes of pending pane output tmux buffers before it pauses reading.', ['raise the input buffer size'], { min: 1048576, max: 4294967295, mcp: true }),
  o('menu-style', 'window', 'style', 'default', '3.4', 'look', 'Style of tmux menus.', ['change menu colours'], { mcp: true }),
  o('menu-selected-style', 'window', 'style', 'bg=yellow,fg=black', '3.4', 'look', 'Style of the selected item in tmux menus.', ['change the highlighted menu item colour'], { mcp: true }),
  o('menu-border-style', 'window', 'style', 'default', '3.4', 'look', 'Style of the border around tmux menus.', ['change menu border colour'], { mcp: true }),
  o('menu-border-lines', 'window', 'enum', 'single', '3.4', 'look', 'Line set used for tmux menu borders.', ['rounded menu borders'], { values: ['single', 'double', 'heavy', 'simple', 'rounded', 'padded', 'none'], mcp: true }),
  o('message-limit', 'server', 'number', '1000', '3.0', 'behaviour', 'How many log messages tmux keeps for show-messages.', ['keep more tmux messages'], { min: 0, max: 2147483647, mcp: true }),
  o('prefix-timeout', 'server', 'number', '0', '3.5', 'keys', 'Milliseconds after the prefix key before tmux cancels it (0 waits forever).', ['cancel the prefix after a while'], { min: 0, max: 2147483647, mcp: true }),
  o('prompt-history-limit', 'server', 'number', '100', '3.3', 'behaviour', 'How many command-prompt history entries tmux keeps.', ['longer command prompt history'], { min: 0, max: 2147483647, mcp: true }),
  o('set-clipboard', 'server', 'enum', 'external', '3.0', 'mouse', 'Whether tmux passes copies to the outer terminal clipboard (OSC 52).', ['copy to my clipboard'], { values: ['off', 'external', 'on'], owned: 'Copying in tmux reaches the phone and browser clipboard through OSC 52; TermTether sets this on.' }),
  o('terminal-overrides', 'server', 'string', 'linux*:AX@', '3.0', 'look', 'Per-terminal capability overrides (pattern:capability entries).', ['enable true colour with RGB', 'override a terminfo capability'], { array: true, note: 'An array: add an entry with append rather than replacing the list.' }),
  o('terminal-features', 'server', 'string', 'xterm*:clipboard:ccolour:cstyle:focus:title,screen*:title,rxvt*:ignorefkeys', '3.2', 'look', 'Features tmux assumes per outer terminal (pattern:feature entries such as RGB, hyperlinks).', ['turn on true colour', 'enable RGB / 24-bit colour'], { array: true, appendOnly: 'TermTether keeps its clipboard and hyperlinks entries here; add your own with append, never replace the list.', mcp: true }),
  o('user-keys', 'server', 'string', '', '3.0', 'keys', 'Extra key sequences tmux can bind as User0, User1 and so on.', ['bind an unusual key sequence'], { array: true, mcp: true }),
  o('variation-selector-always-wide', 'server', 'bool', 'on', '3.6', 'look', 'Treat a character followed by an emoji variation selector as two cells wide.', ['emoji alignment is off'], { mcp: true }),
  o('activity-action', 'session', 'enum', 'other', '3.0', 'windows', 'Which windows raise an alert when monitored activity happens.', ['alert on activity in any window'], { values: ['none', 'any', 'current', 'other'], mcp: true }),
  o('assume-paste-time', 'session', 'number', '1', '3.0', 'keys', 'Treat keys arriving faster than this many milliseconds as a paste, not key bindings.', ['pasting triggers key bindings'], { min: 0, max: 2147483647, mcp: true }),
  o('base-index', 'session', 'number', '0', '3.0', 'windows', 'Number given to the first window in a session.', ['start window numbering at 1'], { min: 0, max: 2147483647, mcp: true }),
  o('bell-action', 'session', 'enum', 'any', '3.0', 'windows', 'Which windows raise an alert on a bell.', [], { values: ['none', 'any', 'current', 'other'], owned: 'TermTether turns a bell into a phone notification; its notify hooks set this to any.' }),
  o('default-command', 'session', 'string', '', '3.0', 'sessions', 'The command new panes run (empty means a login shell).', [], { runs: true, owned: 'On macOS TermTether runs panes as a login shell through this, so the termtether CLI is on PATH.' }),
  o('default-shell', 'session', 'string', '', '3.0', 'sessions', 'The shell new panes start (defaults to $SHELL).', ['use zsh in new panes', 'change the shell tmux starts'], { runs: true, note: 'Default comes from $SHELL.' }),
  o('default-size', 'session', 'string', '80x24', '3.0', 'windows', 'Size of new windows before any client is attached (WIDTHxHEIGHT).', ['set the detached window size'], { mcp: true }),
  o('destroy-unattached', 'session', 'enum', 'off', '3.0', 'sessions', 'Destroy a session when its last client detaches.', [], { owned: 'Closing the browser tab detaches the session\'s last client; with this on the session would be destroyed instead of kept for the next attach.', values: ['off', 'on', 'keep-last', 'keep-group'] }),
  o('detach-on-destroy', 'session', 'enum', 'on', '3.0', 'sessions', 'What an attached client does when its session is destroyed.', [], { values: ['off', 'on', 'no-detached', 'previous', 'next'], owned: 'TermTether attaches with this off, so closing the last window of a session never detaches the browser.' }),
  o('display-panes-active-colour', 'session', 'colour', 'red', '3.0', 'panes', 'Colour of the active pane number shown by display-panes.', ['change pane number colours'], { mcp: true }),
  o('display-panes-colour', 'session', 'colour', 'blue', '3.0', 'panes', 'Colour of the other pane numbers shown by display-panes.', ['change pane number colours'], { mcp: true }),
  o('display-panes-time', 'session', 'number', '1000', '3.0', 'panes', 'Milliseconds display-panes keeps pane numbers on screen.', ['show pane numbers for longer'], { min: 1, max: 2147483647, mcp: true }),
  o('display-time', 'session', 'number', '750', '3.0', 'behaviour', 'Milliseconds status-line messages stay on screen.', ['messages vanish too fast'], { min: 0, max: 2147483647, mcp: true }),
  o('history-limit', 'session', 'number', '2000', '3.0', 'scrolling', 'Lines of scrollback each new pane keeps.', ['more scrollback', 'keep more history', 'increase the scrollback buffer'], { min: 0, max: 2147483647, note: 'Applies to panes created after the change.', mcp: true }),
  o('initial-repeat-time', 'session', 'number', '0', '3.6', 'keys', 'Milliseconds to wait for the first repeat of a repeatable key (0 uses repeat-time).', ['give more time for the first repeat'], { min: 0, max: 2000000, mcp: true }),
  o('key-table', 'session', 'string', 'root', '3.0', 'keys', 'The key table keys are looked up in by default.', ['use a custom key table'], { mcp: true }),
  o('lock-after-time', 'session', 'number', '0', '3.0', 'sessions', 'Seconds of inactivity before tmux locks the session (0 never).', ['lock tmux after idle'], { min: 0, max: 2147483647, mcp: true }),
  o('lock-command', 'session', 'string', 'lock -np', '3.0', 'sessions', 'The command tmux runs to lock a client.', ['change the lock command'], { runs: true }),
  o('message-command-style', 'session', 'style', 'bg=black,fg=yellow', '3.0', 'status', 'Style of the command prompt when in vi command mode.', ['change the command prompt colour'], { mcp: true }),
  o('message-line', 'session', 'enum', '0', '3.4', 'status', 'Which status line the message and prompt use.', ['show messages on the second status line'], { values: ['0', '1', '2', '3', '4'], mcp: true }),
  o('message-style', 'session', 'style', 'bg=yellow,fg=black', '3.0', 'status', 'Style of status-line messages and the command prompt.', ['change message colours'], { mcp: true }),
  o('mouse', 'session', 'bool', 'off', '3.0', 'mouse', 'Let the mouse select panes and windows, resize panes, and scroll into tmux history.', ['turn on mouse mode', 'scroll with the mouse wheel', 'click to switch panes', 'drag pane borders', 'drag the scrollbar'], { note: 'TermTether turns this on. Off: the browser wheel and touch scrolling stop scrolling tmux history; on: hold Shift for the browser\'s own text selection.', mcp: true }),
  o('prefix', 'session', 'key', 'C-b', '3.0', 'keys', 'The prefix key.', ['change the prefix to Ctrl+a', 'use C-a like screen'], { mcp: true }),
  o('prefix2', 'session', 'key', 'None', '3.0', 'keys', 'A second prefix key.', ['add a second prefix key'], { mcp: true }),
  o('renumber-windows', 'session', 'bool', 'off', '3.0', 'windows', 'Renumber windows to close gaps when one is closed.', ['renumber windows automatically', 'no gaps in window numbers'], { mcp: true }),
  o('repeat-time', 'session', 'number', '500', '3.0', 'keys', 'Milliseconds a repeatable key (-r binding) can be pressed again without the prefix.', ['make pane resizing repeat longer', 'repeat timeout'], { min: 0, max: 2000000, mcp: true }),
  o('set-titles', 'session', 'bool', 'off', '3.0', 'sessions', 'Set the outer terminal title from tmux.', [], { owned: 'TermTether\'s integration relies on the outer terminal title as tmux leaves it.' }),
  o('set-titles-string', 'session', 'string', '#S:#I:#W - "#T" #{session_alerts}', '3.0', 'sessions', 'The title tmux sets on the outer terminal when set-titles is on.', [], { runs: true, format: true, owned: 'TermTether\'s integration relies on the outer terminal title as tmux leaves it.' }),
  o('silence-action', 'session', 'enum', 'other', '3.0', 'windows', 'Which windows raise an alert when monitored silence happens.', ['alert on silence in any window'], { values: ['none', 'any', 'current', 'other'], mcp: true }),
  o('status', 'session', 'enum', 'on', '3.0', 'status', 'Show the status line, and how many lines it has (on, off, or 2 to 5).', ['hide the status bar', 'two-line status bar', 'turn off the status line'], { values: ['off', 'on', '2', '3', '4', '5'], note: 'tmux-continuum autosaves sessions from a #() in status-right, so with the status line off the 15-minute autosave stops.', mcp: true }),
  o('status-bg', 'session', 'colour', 'default', '3.0', 'status', 'Status line background colour (deprecated; use status-style).', [], { note: 'Deprecated: prefer status-style.', mcp: true }),
  o('status-fg', 'session', 'colour', 'default', '3.0', 'status', 'Status line foreground colour (deprecated; use status-style).', [], { note: 'Deprecated: prefer status-style.', mcp: true }),
  o('status-format', 'session', 'string', '', '3.0', 'status', 'Formats for each status line (an array, one entry per line).', ['customise the second status line'], { runs: true, array: true, format: true, mcp: true }),
  o('status-interval', 'session', 'number', '15', '3.0', 'status', 'Seconds between status line refreshes.', ['update the clock every second', 'refresh the status bar faster'], { min: 0, max: 2147483647, note: 'tmux-continuum autosaves from the status line refresh, so 0 (never refresh) is refused while continuum is loaded.', mcp: true }),
  o('status-justify', 'session', 'enum', 'left', '3.0', 'status', 'Where the window list sits in the status line.', ['centre the window list', 'right-align window tabs'], { values: ['left', 'centre', 'right', 'absolute-centre'], mcp: true }),
  o('status-keys', 'session', 'enum', 'emacs', '3.0', 'keys', 'Key style in the command prompt: emacs or vi.', ['vi keys in the command prompt'], { values: ['emacs', 'vi'], note: 'Default is vi when $VISUAL or $EDITOR names vi.', mcp: true }),
  o('status-left', 'session', 'string', '[#{session_name}] ', '3.0', 'status', 'Content shown at the left of the status line.', ['show the hostname in the status bar', 'change status left'], { format: true, runs: true, mcp: true }),
  o('status-left-length', 'session', 'number', '10', '3.0', 'status', 'Maximum width of status-left.', ['session name is cut off'], { min: 0, max: 32767, mcp: true }),
  o('status-left-style', 'session', 'style', 'default', '3.0', 'status', 'Style of status-left.', ['colour the left of the status bar'], { mcp: true }),
  o('status-position', 'session', 'enum', 'bottom', '3.0', 'status', 'Put the status line at the top or bottom.', ['move the status bar to the top'], { values: ['top', 'bottom'], mcp: true }),
  o('status-right', 'session', 'string', '#{?window_bigger,[#{window_offset_x}#,#{window_offset_y}] ,}"#{=21:pane_title}" %H:%M %d-%b-%y', '3.0', 'status', 'Content shown at the right of the status line.', ['show the date in the status bar', 'show battery or load in the status bar'], { format: true, runs: true, note: 'tmux-continuum autosaves sessions from a #() at the front of status-right; TermTether keeps it there when this is set.', mcp: true }),
  o('status-right-length', 'session', 'number', '40', '3.0', 'status', 'Maximum width of status-right.', ['status right is cut off'], { min: 0, max: 32767, mcp: true }),
  o('status-right-style', 'session', 'style', 'default', '3.0', 'status', 'Style of status-right.', ['colour the right of the status bar'], { mcp: true }),
  o('status-style', 'session', 'style', 'bg=green,fg=black', '3.0', 'status', 'Style of the whole status line.', ['change the status bar colour', 'dark status bar'], { note: 'TermTether matches the dark theme only while the value is its own; any value set here is kept.', mcp: true }),
  o('pane-status-current-style', 'window', 'style', 'default', '3.6', 'status', 'Style of the current pane in a pane list shown in the status line.', ['style the current pane in the status line'], { mcp: true }),
  o('pane-status-style', 'window', 'style', 'default', '3.6', 'status', 'Style of panes in a pane list shown in the status line.', ['style panes in the status line'], { mcp: true }),
  o('prompt-cursor-colour', 'session', 'colour', 'cyan', '3.6', 'look', 'Cursor colour in the command prompt.', ['change the prompt cursor colour'], { mcp: true }),
  o('prompt-cursor-style', 'session', 'enum', 'default', '3.6', 'look', 'Cursor shape in the command prompt.', ['bar cursor in the command prompt'], { values: ['default', 'blinking-block', 'block', 'blinking-underline', 'underline', 'blinking-bar', 'bar'], mcp: true }),
  o('session-status-current-style', 'window', 'style', 'default', '3.6', 'status', 'Style of the current session in a session list shown in the status line.', ['style the current session in the status line'], { mcp: true }),
  o('session-status-style', 'window', 'style', 'default', '3.6', 'status', 'Style of sessions in a session list shown in the status line.', ['style sessions in the status line'], { mcp: true }),
  o('update-environment', 'session', 'string', 'DISPLAY KRB5CCNAME MSYSTEM SSH_ASKPASS SSH_AUTH_SOCK SSH_AGENT_PID SSH_CONNECTION WINDOWID XAUTHORITY', '3.0', 'behaviour', 'Environment variables copied from the client into the session on attach.', ['update SSH_AUTH_SOCK on attach'], { array: true, separator: ' ' }),
  o('visual-activity', 'session', 'enum', 'off', '3.0', 'windows', 'Show a message (and or a bell) on monitored activity.', ['show a message on activity'], { values: ['off', 'on', 'both'], mcp: true }),
  o('visual-bell', 'session', 'enum', 'off', '3.0', 'windows', 'Show a message (and or a bell) on a bell.', ['visual bell instead of a beep'], { values: ['off', 'on', 'both'], mcp: true }),
  o('visual-silence', 'session', 'enum', 'off', '3.0', 'windows', 'Show a message (and or a bell) on monitored silence.', ['show a message when a window goes quiet'], { values: ['off', 'on', 'both'], mcp: true }),
  o('word-separators', 'session', 'string', '!"#$%&\'()*+,-./:;<=>?@[\\]^`{|}~', '3.0', 'mouse', 'Characters that end a word for double-click and word motions in copy mode.', ['double-click selects too much', 'treat dots as word separators'], { mcp: true }),
  o('aggressive-resize', 'window', 'bool', 'off', '3.0', 'windows', 'Size a window to the clients viewing it rather than all clients of the session.', ['windows shrink to the smallest device'], { note: 'TermTether turns this on, so a phone does not shrink the desktop view.', mcp: true }),
  o('allow-passthrough', 'pane', 'enum', 'off', '3.3', 'look', 'Let applications send escape sequences straight to the outer terminal.', ['images in the terminal', 'allow passthrough for kitty graphics'], { values: ['off', 'on', 'all'] }),
  o('allow-rename', 'pane', 'bool', 'off', '3.0', 'windows', 'Let applications rename windows with escape sequences.', ['let programs rename windows'], { mcp: true }),
  o('allow-set-title', 'pane', 'bool', 'on', '3.5', 'panes', 'Let applications set the pane title with escape sequences.', ['stop programs changing the pane title'], { mcp: true }),
  o('alternate-screen', 'pane', 'bool', 'on', '3.0', 'scrolling', 'Let full-screen programs use the alternate screen.', ['keep vim output after quitting', 'alternate screen'], { note: 'Full-screen programs (Claude Code, vim, less) keep their own history; tmux scrollback and scrollbars cannot scroll them.', mcp: true }),
  o('automatic-rename', 'window', 'bool', 'on', '3.0', 'windows', 'Rename windows after the running command.', ['stop windows renaming themselves', 'keep my window names'], { mcp: true }),
  o('automatic-rename-format', 'window', 'string', '#{?pane_in_mode,[tmux],#{pane_current_command}}#{?pane_dead,[dead],}', '3.0', 'windows', 'The format automatic-rename uses for window names.', ['name windows after the directory'], { format: true, runs: true, mcp: true }),
  o('clock-mode-colour', 'window', 'colour', 'blue', '3.0', 'look', 'Colour of the big clock (clock-mode).', ['change the clock colour'], { mcp: true }),
  o('clock-mode-style', 'window', 'enum', '24', '3.0', 'look', 'Clock-mode time format.', ['12-hour clock'], { values: ['12', '24', '12-with-seconds', '24-with-seconds'], mcp: true }),
  o('copy-mode-match-style', 'window', 'style', 'bg=cyan,fg=black', '3.2', 'scrolling', 'Style of search matches in copy mode.', ['change search highlight colour'], { mcp: true }),
  o('copy-mode-current-match-style', 'window', 'style', 'bg=magenta,fg=black', '3.2', 'scrolling', 'Style of the current search match in copy mode.', ['change current match colour'], { mcp: true }),
  o('copy-mode-mark-style', 'window', 'style', 'bg=red,fg=black', '3.2', 'scrolling', 'Style of the marked line in copy mode.', ['change copy mode mark colour'], { mcp: true }),
  o('copy-mode-position-format', 'pane', 'string', '#[align=right]#{t/p:top_line_time}#{?#{e|>:#{top_line_time},0}, ,}[#{scroll_position}/#{history_size}]#{?search_timed_out, (timed out),#{?search_count, (#{search_count}#{?search_count_partial,+,} results),}}', '3.6', 'scrolling', 'The position indicator shown in copy mode.', ['change the copy mode position indicator'], { runs: true, format: true, mcp: true }),
  o('copy-mode-position-style', 'window', 'style', '#{E:mode-style}', '3.6', 'scrolling', 'Style of the copy-mode position indicator.', ['style the copy mode position'], { mcp: true }),
  o('copy-mode-selection-style', 'window', 'style', '#{E:mode-style}', '3.6', 'scrolling', 'Style of the selection in copy mode.', ['change selection colour'], { mcp: true }),
  o('fill-character', 'window', 'string', '', '3.3', 'look', 'Character used for the unused area of a window smaller than the client.', ['fill unused space with dots'], { mcp: true }),
  o('main-pane-height', 'window', 'string', '24', '3.0', 'panes', 'Height of the main pane in main-horizontal layouts (lines or a percentage).', ['bigger main pane'], { mcp: true }),
  o('main-pane-width', 'window', 'string', '80', '3.0', 'panes', 'Width of the main pane in main-vertical layouts (columns or a percentage).', ['wider main pane'], { mcp: true }),
  o('mode-keys', 'window', 'enum', 'emacs', '3.0', 'scrolling', 'Copy-mode key style: emacs or vi.', ['vi keys in copy mode', 'use vim keys to scroll'], { values: ['emacs', 'vi'], note: 'Default is vi when $VISUAL or $EDITOR names vi.', mcp: true }),
  o('mode-style', 'window', 'style', 'noattr,bg=yellow,fg=black', '3.0', 'scrolling', 'Style of copy mode and choose-tree highlights.', ['change copy mode colours'], { olderDefaults: [['3.6', 'bg=yellow,fg=black']], mcp: true }),
  o('monitor-activity', 'window', 'bool', 'off', '3.0', 'windows', 'Mark a window with activity in the status line.', ['highlight windows with new output'], { mcp: true }),
  o('monitor-bell', 'window', 'bool', 'on', '3.0', 'windows', 'Mark a window that rang the bell.', [], { owned: 'TermTether turns a bell into a phone notification; it needs this on.' }),
  o('monitor-silence', 'window', 'number', '0', '3.0', 'windows', 'Seconds of silence after which the window is marked (0 off).', ['tell me when a window goes quiet'], { min: 0, max: 2147483647, note: 'TermTether binds prefix e to toggle a 20 second silence watch.', mcp: true }),
  o('other-pane-height', 'window', 'string', '0', '3.0', 'panes', 'Height of the other panes in main-horizontal layouts.', ['size the other panes'], { mcp: true }),
  o('other-pane-width', 'window', 'string', '0', '3.0', 'panes', 'Width of the other panes in main-vertical layouts.', ['size the other panes'], { mcp: true }),
  o('pane-active-border-style', 'window', 'style', '#{?pane_in_mode,fg=yellow,#{?synchronize-panes,fg=red,fg=green}}', '3.0', 'panes', 'Style of the active pane border.', ['make the active pane border stand out', 'change the active border colour'], { mcp: true }),
  o('pane-base-index', 'window', 'number', '0', '3.0', 'panes', 'Number given to the first pane in a window.', ['start pane numbering at 1'], { min: 0, max: 65535, mcp: true }),
  o('pane-border-format', 'pane', 'string', '#{?pane_active,#[reverse],}#{pane_index}#[default] "#{pane_title}"', '3.0', 'panes', 'The text in pane borders when pane-border-status is on.', ['show the command in the pane border', 'pane titles'], { format: true, runs: true, mcp: true }),
  o('pane-border-indicators', 'window', 'enum', 'colour', '3.3', 'panes', 'How the active pane is marked on its border.', ['arrows on the active pane border'], { values: ['off', 'colour', 'arrows', 'both'], mcp: true }),
  o('pane-border-lines', 'window', 'enum', 'single', '3.2', 'panes', 'Line set used for pane borders.', ['double pane borders', 'heavy pane borders', 'thicker pane borders'], { values: ['single', 'double', 'heavy', 'simple', 'number', 'spaces'], mcp: true }),
  o('pane-border-status', 'window', 'enum', 'off', '3.0', 'panes', 'Show a status line in each pane border (pane titles).', ['show pane titles', 'label each pane'], { values: ['off', 'top', 'bottom'], mcp: true }),
  o('pane-border-style', 'window', 'style', 'default', '3.0', 'panes', 'Style of inactive pane borders.', ['change pane border colour'], { mcp: true }),
  o('pane-colours', 'pane', 'colour', '', '3.3', 'look', 'The palette applications in the pane see (an array of colours).', ['change the pane colour palette'], { array: true, mcp: true }),
  o('pane-scrollbars', 'window', 'enum', 'off', '3.6', 'scrolling', 'Pane scrollbars: off, on (always) or modal (only in copy mode).', ['show a scrollbar', 'turn on scrollbars', 'scrollbar only while scrolling'], { values: ['off', 'modal', 'on'], note: 'Tracks tmux scrollback only. A full-screen program (Claude Code, vim, less) owns its own history, so the bar shows nothing there. Dragging it needs mouse on.', mcp: true }),
  o('pane-scrollbars-style', 'pane', 'style', 'bg=black,fg=white,width=1,pad=0', '3.6', 'scrolling', 'Scrollbar colours plus width= and pad= sizes.', ['wider scrollbar', 'change scrollbar colour'], { mcp: true }),
  o('pane-scrollbars-position', 'window', 'enum', 'right', '3.6', 'scrolling', 'Scrollbar on the left or right of the pane.', ['scrollbar on the left'], { values: ['right', 'left'], mcp: true }),
  o('popup-style', 'window', 'style', 'default', '3.3', 'look', 'Style of popups.', ['change popup colours'], { mcp: true }),
  o('popup-border-style', 'window', 'style', 'default', '3.3', 'look', 'Style of popup borders.', ['change popup border colour'], { mcp: true }),
  o('popup-border-lines', 'window', 'enum', 'single', '3.3', 'look', 'Line set used for popup borders.', ['rounded popup borders'], { values: ['single', 'double', 'heavy', 'simple', 'rounded', 'padded', 'none'], mcp: true }),
  o('remain-on-exit', 'pane', 'enum', 'off', '3.0', 'panes', 'Keep a pane open after its program exits (on, off, or only on failure).', ['keep panes open when the command exits', 'see the output after a crash'], { values: ['off', 'on', 'failed'], mcp: true }),
  o('remain-on-exit-format', 'pane', 'string', 'Pane is dead (#{?#{!=:#{pane_dead_status},},status #{pane_dead_status},}#{?#{!=:#{pane_dead_signal},},signal #{pane_dead_signal},}, #{t:pane_dead_time})', '3.3', 'panes', 'The message shown in a dead pane kept by remain-on-exit.', ['change the dead pane message'], { runs: true, format: true, mcp: true }),
  o('scroll-on-clear', 'pane', 'bool', 'on', '3.3', 'scrolling', 'Keep the screen in history when it is cleared.', ['keep output in scrollback after clear'], { mcp: true }),
  o('synchronize-panes', 'pane', 'bool', 'off', '3.0', 'panes', 'Send typed input to every pane in the window at once.', ['type in all panes at once', 'sync panes'], { note: 'Usually set per window for this session only, not persistently.', mcp: true }),
  o('tiled-layout-max-columns', 'window', 'number', '0', '3.6', 'panes', 'Most columns the tiled layout uses (0 no limit).', ['limit tiled layout columns'], { min: 0, max: 65535, mcp: true }),
  o('window-active-style', 'pane', 'style', 'default', '3.0', 'look', 'Style (colours) of the active pane.', ['dim inactive panes', 'highlight the active pane background'], { mcp: true }),
  o('window-size', 'window', 'enum', 'latest', '3.0', 'windows', 'How window size follows clients: latest, largest, smallest or manual.', ['window size follows the latest device', 'stop windows resizing'], { values: ['largest', 'smallest', 'manual', 'latest'], mcp: true }),
  o('window-style', 'pane', 'style', 'default', '3.0', 'look', 'Default style (colours) of panes.', ['dim inactive panes', 'change the pane background'], { mcp: true }),
  o('window-status-activity-style', 'window', 'style', 'reverse', '3.0', 'status', 'Style of a window with activity in the window list.', ['colour windows with activity'], { mcp: true }),
  o('window-status-bell-style', 'window', 'style', 'reverse', '3.0', 'status', 'Style of a window that rang the bell in the window list.', ['colour windows that rang the bell'], { mcp: true }),
  o('window-status-current-format', 'window', 'string', '#I:#W#{?window_flags,#{window_flags}, }', '3.0', 'status', 'Format of the current window in the window list.', ['change how the current window tab looks'], { runs: true, format: true, mcp: true }),
  o('window-status-current-style', 'window', 'style', 'default', '3.0', 'status', 'Style of the current window in the window list.', ['highlight the current window tab'], { mcp: true }),
  o('window-status-format', 'window', 'string', '#I:#W#{?window_flags,#{window_flags}, }', '3.0', 'status', 'Format of other windows in the window list.', ['change how window tabs look', 'show the directory in window tabs'], { runs: true, format: true, mcp: true }),
  o('window-status-last-style', 'window', 'style', 'default', '3.0', 'status', 'Style of the last-used window in the window list.', ['mark the previous window'], { mcp: true }),
  o('window-status-separator', 'window', 'string', ' ', '3.0', 'status', 'Text between windows in the window list.', ['change the separator between window tabs'], { mcp: true }),
  o('window-status-style', 'window', 'style', 'default', '3.0', 'status', 'Style of other windows in the window list.', ['colour window tabs'], { mcp: true }),
  o('wrap-search', 'window', 'bool', 'on', '3.0', 'scrolling', 'Searches in copy mode wrap around the history.', ['stop search wrapping'], { mcp: true }),
  o('xterm-keys', 'window', 'bool', 'on', '3.0', 'keys', 'Send xterm-style modified function keys (kept for old configs).', [], { note: 'Deprecated: extended-keys replaces it.', mcp: true }),
]);

const BY_NAME = new Map(TMUX_OPTIONS.map((e) => [e.name, e]));

export function optionSpec(name) { return BY_NAME.get(String(name || '')) || null; }

export const OWNED_OPTIONS = Object.freeze(TMUX_OPTIONS.filter((e) => e.owned).map((e) => e.name));
export const APPEND_ONLY_OPTIONS = Object.freeze(TMUX_OPTIONS.filter((e) => e.appendOnly).map((e) => e.name));

export const FEATURES = Object.freeze([
  { id: 'multi-line-status', label: 'Status line of 2 to 5 lines', since: '3.0', options: ['status', 'status-format'] },
  { id: 'menus', label: 'Menus (display-menu)', since: '3.0', options: [] },
  { id: 'popups', label: 'Popups (display-popup)', since: '3.2', options: [] },
  { id: 'extended-keys', label: 'Extended keys (Ctrl+Enter, Shift+Enter and the like)', since: '3.2', options: ['extended-keys'] },
  { id: 'pane-border-lines', label: 'Pane border line sets (double, heavy)', since: '3.2', options: ['pane-border-lines'] },
  { id: 'copy-command', label: 'Copy to a command (copy-command)', since: '3.2', options: ['copy-command'] },
  { id: 'cursor-style', label: 'Cursor shape and colour per pane', since: '3.3', options: ['cursor-style', 'cursor-colour'] },
  { id: 'popup-styles', label: 'Popup styles and border line sets (rounded)', since: '3.3', options: ['popup-style', 'popup-border-style', 'popup-border-lines'] },
  { id: 'passthrough', label: 'Escape-sequence passthrough (images)', since: '3.3', options: ['allow-passthrough'] },
  { id: 'hyperlinks', label: 'OSC 8 hyperlinks', since: '3.4', options: ['terminal-features'] },
  { id: 'menu-styles', label: 'Menu styles and border lines', since: '3.4', options: ['menu-style', 'menu-border-lines'] },
  { id: 'allow-set-title', label: 'Stop programs setting the pane title', since: '3.5', options: ['allow-set-title'] },
  { id: 'prefix-timeout', label: 'Prefix key timeout', since: '3.5', options: ['prefix-timeout'] },
  { id: 'scrollbars', label: 'Pane scrollbars', since: '3.6', options: ['pane-scrollbars', 'pane-scrollbars-position', 'pane-scrollbars-style'] },
  { id: 'copy-mode-position', label: 'Copy-mode position indicator and selection styles', since: '3.6', options: ['copy-mode-position-format', 'copy-mode-selection-style'] },
  { id: 'codepoint-widths', label: 'Per-codepoint width overrides', since: '3.6', options: ['codepoint-widths'] },
].map((f) => Object.freeze({ ...f, options: Object.freeze([...f.options]) })));

export const RECIPES = Object.freeze([
  { id: 'scrollbars', group: 'scrolling', title: 'Scrollbars on every pane', since: '3.6', asks: ['show a scrollbar', 'scrollbars'],
    set: [['pane-scrollbars', 'on'], ['mouse', 'on']],
    note: 'tmux 3.6 or later. The bar follows tmux scrollback, so it is empty for a full-screen program (Claude Code, vim, less) that keeps its own history. Use modal to show it only while scrolling.' },
  { id: 'scrollbars-modal', group: 'scrolling', title: 'Scrollbar only while scrolling', since: '3.6', asks: ['scrollbar only in copy mode'],
    set: [['pane-scrollbars', 'modal']] },
  { id: 'more-history', group: 'scrolling', title: 'More scrollback', since: '3.0', asks: ['more scrollback', 'keep more history'],
    set: [['history-limit', '100000']], note: 'New panes only. TermTether\'s stock config already keeps 100000 lines.' },
  { id: 'vi-copy-mode', group: 'scrolling', title: 'Vi keys in copy mode', since: '3.0', asks: ['vim keys to scroll', 'vi copy mode'],
    set: [['mode-keys', 'vi']], conf: ['bind -T copy-mode-vi v send -X begin-selection', 'bind -T copy-mode-vi y send -X copy-pipe-and-cancel'] },
  { id: 'wheel-speed', group: 'scrolling', title: 'Mouse wheel scroll speed', since: '3.0', asks: ['scroll faster with the wheel', 'wheel scrolls too slowly'],
    set: [], conf: ['bind -T copy-mode WheelUpPane send -N5 -X scroll-up', 'bind -T copy-mode WheelDownPane send -N5 -X scroll-down', 'bind -T copy-mode-vi WheelUpPane send -N5 -X scroll-up', 'bind -T copy-mode-vi WheelDownPane send -N5 -X scroll-down'],
    note: 'Key bindings, not options: add them in Settings → tmux → config edit.' },
  { id: 'mouse', group: 'mouse', title: 'Mouse mode', since: '3.0', asks: ['turn on the mouse', 'click to select panes'],
    set: [['mouse', 'on']], note: 'TermTether turns this on. With it on, hold Shift for the browser\'s own selection.' },
  { id: 'double-click-word', group: 'mouse', title: 'What a double-click selects', since: '3.0', asks: ['double-click selects too much'],
    set: [['word-separators', ' -_@./:']], note: 'Double and triple click are key bindings (DoubleClick1Pane, TripleClick1Pane); word-separators decides where a word ends.' },
  { id: 'status-top', group: 'status', title: 'Status bar at the top', since: '3.0', asks: ['move the status bar to the top'], set: [['status-position', 'top']] },
  { id: 'status-off', group: 'status', title: 'Hide the status bar', since: '3.0', asks: ['hide the status bar'], set: [['status', 'off']],
    note: 'Session autosave (tmux-continuum) runs from the status line, so it stops while the bar is hidden.' },
  { id: 'status-two-lines', group: 'status', title: 'Two-line status bar', since: '3.0', asks: ['two status lines'], set: [['status', '2']] },
  { id: 'status-clock-seconds', group: 'status', title: 'Clock with seconds', since: '3.0', asks: ['show seconds in the status bar'],
    set: [['status-right', '%H:%M:%S'], ['status-interval', '1']], note: 'TermTether keeps tmux-continuum\'s autosave hook at the front of status-right.' },
  { id: 'pane-titles', group: 'panes', title: 'Pane titles in the border', since: '3.0', asks: ['show pane titles', 'label each pane'],
    set: [['pane-border-status', 'top'], ['pane-border-format', ' #{pane_index}: #{pane_current_command} ']] },
  { id: 'heavy-borders', group: 'panes', title: 'Heavy or double pane borders', since: '3.2', asks: ['thicker pane borders'], set: [['pane-border-lines', 'heavy']] },
  { id: 'sync-panes', group: 'panes', title: 'Type into every pane of a window', since: '3.0', asks: ['type in all panes at once'],
    set: [['synchronize-panes', 'on']], note: 'Set it for one window and this session only (target the window, persist false).' },
  { id: 'remain-on-exit', group: 'panes', title: 'Keep a pane after its command exits', since: '3.0', asks: ['keep the output after a command exits'], set: [['remain-on-exit', 'on']] },
  { id: 'dim-inactive', group: 'look', title: 'Dim inactive panes', since: '3.0', asks: ['dim inactive panes'],
    set: [['window-style', 'fg=colour245'], ['window-active-style', 'fg=default']] },
  { id: 'number-from-1', group: 'windows', title: 'Number windows and panes from 1', since: '3.0', asks: ['start numbering at 1'],
    set: [['base-index', '1'], ['pane-base-index', '1'], ['renumber-windows', 'on']] },
  { id: 'keep-names', group: 'windows', title: 'Keep window names', since: '3.0', asks: ['stop windows renaming themselves'],
    set: [['automatic-rename', 'off'], ['allow-rename', 'off']] },
  { id: 'activity', group: 'windows', title: 'Highlight windows with new output', since: '3.0', asks: ['tell me about activity in other windows'],
    set: [['monitor-activity', 'on'], ['visual-activity', 'on']] },
  { id: 'prefix-c-a', group: 'keys', title: 'Prefix Ctrl+a', since: '3.0', asks: ['use C-a as the prefix'],
    set: [['prefix', 'C-a']], conf: ['unbind C-b', 'bind C-a send-prefix'] },
  { id: 'fast-escape', group: 'keys', title: 'No Escape delay', since: '3.0', asks: ['Escape is slow in vim'], set: [['escape-time', '0']] },
  { id: 'extended-keys', group: 'keys', title: 'Ctrl+Enter, Shift+Enter and other modified keys', since: '3.2', asks: ['make Shift+Enter work'],
    set: [['extended-keys', 'on'], ['terminal-features', 'xterm*:extkeys', 'append']] },
  { id: 'truecolor', group: 'look', title: 'True colour (24-bit)', since: '3.2', asks: ['true colour', 'RGB colours look wrong'],
    set: [['terminal-features', 'xterm-256color:RGB', 'append']] },
  { id: 'focus-events', group: 'keys', title: 'Focus events for editors', since: '3.0', asks: ['vim autoread on focus'], set: [['focus-events', 'on']] },
  { id: 'popups', group: 'look', title: 'Rounded popup borders', since: '3.3', asks: ['nicer popups'],
    set: [['popup-border-lines', 'rounded']], note: 'Popups themselves are a command: bind a key to display-popup in Settings → tmux → config edit (tmux 3.2 or later).' },
].map((r) => Object.freeze({ ...r, asks: Object.freeze([...r.asks]), set: Object.freeze(r.set.map((s) => Object.freeze([...s]))), ...(r.conf ? { conf: Object.freeze([...r.conf]) } : {}) })));


export function parseVersion(text) {
  const m = /(?:^|[^\d.])(\d{1,2})\.(\d{1,2})[a-z]?(?![\d.])/.exec(` ${String(text || '').trim()}`);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), text: String(text).trim().replace(/^tmux\s+/, '') };
}

export function versionAtLeast(have, need) {
  const h = typeof have === 'object' && have ? have : parseVersion(have);
  const n = parseVersion(need);
  if (!h || !n) return false;
  return h.major !== n.major ? h.major > n.major : h.minor >= n.minor;
}

export function defaultOn(spec, version) {
  if (!spec) return '';
  if (version) for (const [until, value] of spec.olderDefaults || []) if (!versionAtLeast(version, until)) return value;
  return spec.default;
}

export function supportedOn(spec, version) {
  if (!spec) return false;
  if (!version) return null;
  return versionAtLeast(version, spec.since);
}


const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
const KEY_RE = /^[\x21-\x7e]{1,32}$/;
const COLOUR_RE = /^[A-Za-z0-9#]{1,24}$/;
const BOOL = new Map([['on', 'on'], ['off', 'off'], ['true', 'on'], ['false', 'off'], ['yes', 'on'], ['no', 'off'], ['1', 'on'], ['0', 'off']]);

export function normalizeValue(spec, raw) {
  if (!spec) return { error: 'unknown option' };
  if (raw === undefined || raw === null) return { error: 'value is required' };
  if (typeof raw === 'boolean') {
    if (spec.type !== 'bool') return { error: `${spec.name} is not on/off` };
    return { value: raw ? 'on' : 'off' };
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { error: 'value must be finite' };
    raw = String(raw);
  }
  if (typeof raw !== 'string') return { error: 'value must be a string, number or boolean' };
  if (raw.length > VALUE_MAX) return { error: `value is longer than ${VALUE_MAX} characters` };
  if (HIDDEN.test(raw)) return { error: 'value has a control, bidi or zero-width character' };
  const v = raw.trim();
  switch (spec.type) {
    case 'bool': {
      const b = BOOL.get(v.toLowerCase());
      return b ? { value: b } : { error: `${spec.name} takes on or off` };
    }
    case 'enum':
      return spec.values.includes(v) ? { value: v } : { error: `${spec.name} takes one of: ${spec.values.join(', ')}` };
    case 'number': {
      if (!/^-?\d{1,10}$/.test(v)) return { error: `${spec.name} takes a whole number` };
      const n = Number(v);
      if (n < spec.min || n > spec.max) return { error: `${spec.name} takes ${spec.min} to ${spec.max}` };
      return { value: String(n) };
    }
    case 'key':
      return KEY_RE.test(v) ? { value: v } : { error: `${spec.name} takes a key name such as C-a, M-x or None` };
    case 'colour':
      return COLOUR_RE.test(v) ? { value: v } : { error: `${spec.name} takes a colour such as red, colour234, #1c1c1c or default` };
    default:
      return { value: raw };
  }
}

export function refusal(spec, { append = false, version = null, unset = false } = {}) {
  if (!spec) return 'not a tmux option TermTether knows; tmux_info lists them';
  if (spec.owned) return `${spec.name} is TermTether's: ${spec.owned}`;
  if (spec.appendOnly && (!append || unset)) return `${spec.name} only takes appended entries: ${spec.appendOnly}`;
  if (append && !spec.array && spec.type !== 'string' && spec.type !== 'style') return `${spec.name} cannot be appended to`;
  if (version && !versionAtLeast(version, spec.since)) return `${spec.name} needs tmux ${spec.since} or later; this box runs tmux ${typeof version === 'object' ? version.text : version}`;
  return '';
}


const SESSION_RE = /^[A-Za-z0-9 ._-]{1,60}$/;
const WINDOW_RE = /^(?:[A-Za-z0-9 ._-]{1,60}:\d{1,4}|@\d{1,6})$/;
const PANE_RE = /^%\d{1,6}$/;

export function targetLevel(t) {
  if (typeof t !== 'string') return '';
  if (PANE_RE.test(t)) return 'pane';
  if (WINDOW_RE.test(t)) return 'window';
  if (SESSION_RE.test(t)) return 'session';
  return '';
}

export function scopeFlags(spec, target = '') {
  if (!target) {
    if (spec.scope === 'server') return { flags: ['-s'] };
    if (spec.scope === 'session') return { flags: ['-g'] };
    return { flags: ['-gw'] };
  }
  const level = targetLevel(target);
  if (!level) return { error: 'target must be a session name, a window (session:index or @id) or a pane id (%N)' };
  if (spec.scope === 'server') return { error: `${spec.name} is a server option and has no target` };
  if (spec.scope === 'session') return level === 'session' ? { flags: ['-t', target] } : { error: `${spec.name} is a session option: target a session` };
  if (spec.scope === 'window') return level === 'session' ? { error: `${spec.name} is a window option: target a window or pane` } : { flags: ['-w', '-t', target] };
  if (level === 'pane') return { flags: ['-p', '-t', target] };
  return level === 'window' ? { flags: ['-w', '-t', target] } : { error: `${spec.name} is a pane option: target a window or pane` };
}

export function setArgv(spec, value, { target = '', append = false } = {}) {
  const s = scopeFlags(spec, target);
  if (s.error) return s;
  const flags = [...s.flags];
  if (value === null) return { argv: ['set-option', '-u', ...flags, spec.name] };
  if (append) flags.unshift('-a');
  return { argv: ['set-option', ...flags, spec.name, value] };
}


const BARE_RE = /^[A-Za-z0-9_.,:=@+/-]+$/;

export function confQuote(v) {
  const s = String(v);
  if (BARE_RE.test(s) && !s.startsWith('-')) return s;
  if (!s.includes('\'')) return `'${s}'`;
  return s.split('\'').map((p) => (p ? `'${p}'` : '')).join('"\'"');
}

const CONF_FLAGS = { server: 's', session: 'g', window: 'gw', pane: 'gw' };

export function confLines(spec, value, { append = false } = {}) {
  const flags = `-${append ? 'a' : ''}${CONF_FLAGS[spec.scope]}`;
  const line = `set ${flags} ${spec.name} ${confQuote(value)}`;
  if (spec.since === MIN_VERSION) return [line];
  return [`%if "#{>=:#{version},${spec.since}}"`, line, '%endif'];
}

function confWord(s) {
  let out = '';
  let i = 0;
  while (i < s.length && !/\s/.test(s[i])) {
    if (s[i] === '\'') {
      const end = s.indexOf('\'', i + 1);
      if (end < 0) return null;
      out += s.slice(i + 1, end);
      i = end + 1;
    } else if (s[i] === '"') {
      let j = i + 1;
      for (; j < s.length && s[j] !== '"'; j++) {
        const c = s[j];
        if (c === '\\' && j + 1 < s.length) { out += s[++j]; continue; }
        if (c === '$' || c === '~') return null;
        out += c;
      }
      if (j >= s.length) return null;
      i = j + 1;
    } else {
      const m = /^[^\s'";#\\{}~$]+/.exec(s.slice(i));
      if (!m) return null;
      out += m[0];
      i += m[0].length;
    }
  }
  return i ? { value: out, rest: s.slice(i) } : null;
}

const SET_RE = /^(set|set-option|setw|set-window-option) -([a-z]+) ([a-z][a-z0-9-]*) (.+)$/;
const GATE_RE = /^%if "#\{>=:#\{version\},(\d+\.\d+)\}"$/;

export function parseSetLine(line) {
  const m = SET_RE.exec(String(line).trim());
  if (!m) return null;
  let flags = m[2];
  if (m[1].startsWith('setw') || m[1] === 'set-window-option') flags += 'w';
  if (!/^[gswap]+$/.test(flags)) return null;
  const w = confWord(m[4]);
  if (!w || w.rest.trim() !== '') return null;
  return { name: m[3], append: flags.includes('a'), value: w.value, flags };
}

export function parseManaged(body) {
  const lines = String(body || '').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const items = [];
  for (let i = 0; i < lines.length; i++) {
    const g = GATE_RE.exec(lines[i].trim());
    if (g && i + 2 < lines.length && lines[i + 2].trim() === '%endif') {
      const s = parseSetLine(lines[i + 1]);
      if (s) { items.push({ kind: 'opt', ...s, gate: g[1], lines: lines.slice(i, i + 3) }); i += 2; continue; }
    }
    const s = parseSetLine(lines[i]);
    items.push(s ? { kind: 'opt', ...s, gate: '', lines: [lines[i]] } : { kind: 'raw', lines: [lines[i]] });
  }
  return items;
}

export function renderManaged(items) {
  return items.flatMap((it) => it.lines).join('\n');
}

const sameSlot = (it, name, append, value) => it.kind === 'opt' && it.name === name && it.append === append && (!append || it.value === value);

export function setManaged(items, spec, value, { append = false } = {}) {
  const lines = confLines(spec, value, { append });
  const item = { kind: 'opt', name: spec.name, append, value, flags: '', gate: spec.since === MIN_VERSION ? '' : spec.since, lines };
  const at = items.findIndex((it) => sameSlot(it, spec.name, append, value));
  if (at < 0) return [...items, item];
  return items.map((it, i) => (i === at ? item : it)).filter((it, i) => i === at || !sameSlot(it, spec.name, append, value));
}

export function unsetManaged(items, name, { append = false, value } = {}) {
  return items.filter((it) => !sameSlot(it, name, append, value));
}


export const CONTINUUM_SAVE_RE = /#\([^()]*\/tmux-continuum\/scripts\/continuum_save\.sh\)/;
const CONTINUUM_RUN_RE = /^[ \t]*run(?:-shell)?[ \t][^\n]*?([^\s'"]*\/tmux-continuum)\/continuum\.tmux/m;
const CONTINUUM_TPM_RE = /^[ \t]*set(?:-option)?[ \t]+-g[ \t]+@plugin[ \t]+['"]?tmux-plugins\/tmux-continuum['"]?[ \t]*$/m;
const SAFE_DIR_RE = /^\/[A-Za-z0-9_.@+/-]+$/;
const CONTINUUM_PLUGINS_FILE_RE = /^[ \t]*source-file\b[^\n]*\.tmux\/termtether\.conf\b/m;

export function continuumHook({ statusRight = '', conf = '', home = '' } = {}) {
  const live = CONTINUUM_SAVE_RE.exec(String(statusRight || ''));
  if (live) return live[0];
  const text = String(conf || '');
  const run = CONTINUUM_RUN_RE.exec(text);
  const stockDir = (CONTINUUM_TPM_RE.test(text) || CONTINUUM_PLUGINS_FILE_RE.test(text)) && home;
  let dir = run ? run[1] : (stockDir ? `${home}/.tmux/plugins/tmux-continuum` : '');
  if (home && dir.startsWith('~/')) dir = home + dir.slice(1);
  if (home && dir.startsWith('$HOME/')) dir = home + dir.slice(5);
  return SAFE_DIR_RE.test(dir) ? `#(${dir}/scripts/continuum_save.sh)` : '';
}

export function withContinuumHook(value, hook) {
  const v = String(value ?? '');
  return !hook || CONTINUUM_SAVE_RE.test(v) ? v : hook + v;
}


export function searchOptions(q, { group = '' } = {}) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  return TMUX_OPTIONS.filter((e) => {
    if (group && e.group !== group) return false;
    const hay = [e.name, e.description, e.group, ...e.asks, e.note || ''].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export function searchRecipes(q, { group = '' } = {}) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  return RECIPES.filter((r) => {
    if (group && r.group !== group) return false;
    const hay = [r.id, r.title, r.group, ...r.asks, ...r.set.map((s) => s[0]), r.note || ''].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

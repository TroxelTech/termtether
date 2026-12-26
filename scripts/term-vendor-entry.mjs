import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { CanvasAddon } from '@xterm/addon-canvas';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import css from '@xterm/xterm/css/xterm.css';

globalThis.__ttXterm = Object.freeze({ Terminal, FitAddon, WebLinksAddon, CanvasAddon, Unicode11Addon, css });

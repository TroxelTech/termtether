#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { set, unset, update, parse } from './relayenv.mjs';
import { COMMAND_WAIT_MS } from './config-lock.mjs';

const wait = { waitMs: COMMAND_WAIT_MS };

const [cmd, path, ...rest] = process.argv.slice(2);
if (!cmd || !path) {
  console.error('usage: relayenv-cli.mjs set|unset|seed <path> ...');
  process.exit(2);
}

try {
  if (cmd === 'set') {
    const [key, val] = rest;
    if (!key || val === undefined) throw new Error('set requires KEY VALUE');
    update(path, (cur) => set(cur, key, val), wait);
  } else if (cmd === 'unset') {
    const [key] = rest;
    if (!key) throw new Error('unset requires KEY');
    if (!existsSync(path)) process.exit(0);
    update(path, (cur) => unset(cur, key), wait);
  } else if (cmd === 'seed') {
    if (existsSync(path)) throw new Error(`seed: ${path} already exists`);
    let text = '';
    for (const kv of rest) {
      const eq = kv.indexOf('=');
      if (eq < 1) throw new Error(`seed: not KEY=VALUE: ${kv}`);
      text = set(text, kv.slice(0, eq), kv.slice(eq + 1));
    }
    parse(text);
    update(path, (cur) => { if (cur) throw new Error(`seed: ${path} already exists`); return text; }, wait);
  } else {
    throw new Error(`unknown command ${cmd}`);
  }
} catch (e) {
  console.error(String(e && e.message ? e.message : e));
  process.exit(1);
}

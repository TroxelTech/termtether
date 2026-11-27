#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';
import { set, unset, write, parse } from './relayenv.mjs';

const [cmd, path, ...rest] = process.argv.slice(2);
if (!cmd || !path) {
  console.error('usage: relayenv-cli.mjs set|unset|seed <path> ...');
  process.exit(2);
}

try {
  if (cmd === 'set') {
    const [key, val] = rest;
    if (!key || val === undefined) throw new Error('set requires KEY VALUE');
    const cur = existsSync(path) ? readFileSync(path, 'utf8') : '';
    write(path, set(cur, key, val));
  } else if (cmd === 'unset') {
    const [key] = rest;
    if (!key) throw new Error('unset requires KEY');
    if (!existsSync(path)) process.exit(0);
    write(path, unset(readFileSync(path, 'utf8'), key));
  } else if (cmd === 'seed') {
    if (existsSync(path)) throw new Error(`seed: ${path} already exists`);
    let text = '';
    for (const kv of rest) {
      const eq = kv.indexOf('=');
      if (eq < 1) throw new Error(`seed: not KEY=VALUE: ${kv}`);
      text = set(text, kv.slice(0, eq), kv.slice(eq + 1));
    }
    parse(text);
    write(path, text);
  } else {
    throw new Error(`unknown command ${cmd}`);
  }
} catch (e) {
  console.error(String(e && e.message ? e.message : e));
  process.exit(1);
}

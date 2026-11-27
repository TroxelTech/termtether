import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function load(file, name) {
  const src = readFileSync(fileURLToPath(new URL('./' + file, import.meta.url)), 'utf8');
  const win = {};
  new Function('window', src)(win);
  if (!win[name]) throw new Error(file + ' did not publish window.' + name);
  return win[name];
}

const QR = load('fp-qr.js', '__ttQr');
const WORDS = load('fp-words.js', '__ttFpWords');

export const qrMatrix = QR.qrMatrix;
export const fpWords = WORDS.fpWords;
export const fpBytes = WORDS.fpBytes;
export const wordList = WORDS.wordList;

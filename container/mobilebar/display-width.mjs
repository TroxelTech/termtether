
const SEG = new Intl.Segmenter('en', { granularity: 'grapheme' });

const ZERO_CH = /^[\p{Mn}\p{Me}\p{Cf}]$/u;
const DRAWN_CF = /^[\u00ad\u0600-\u0605\u06dd\u070f\u0890\u0891\u08e2\u{110bd}\u{110cd}]$/u;
const EMOJI_WIDE = /^\p{Emoji_Presentation}$/u;
const EMOJI_BASE = /^[\p{Extended_Pictographic}\p{Emoji_Presentation}]/u;
const EMOJI_ANY = /^\p{Emoji}/u;
const EMOJI_KEYCAP = /[\ufe0f\u20e3]/u;
const EMOJI_JOIN = /[\ufe0f\u200d\p{Emoji_Modifier}\p{Regional_Indicator}\u{e0020}-\u{e007f}]/u;

function isZeroWidth(ch, cp) {
  if (DRAWN_CF.test(ch)) return false;
  return ZERO_CH.test(ch) || (cp >= 0x1160 && cp <= 0x11ff) || (cp >= 0xd7b0 && cp <= 0xd7ff);
}

const WIDE = [
  [0x1100, 0x115f], [0x2329, 0x232a], [0x2e80, 0x303e], [0x3040, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3],
  [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6],
  [0x16fe0, 0x16fe4], [0x16ff0, 0x16ff1], [0x17000, 0x18cd5], [0x18d00, 0x18d08],
  [0x1aff0, 0x1b2fb], [0x1f200, 0x1f265], [0x20000, 0x2fffd], [0x30000, 0x3fffd],
];
function isWide(ch, cp) {
  if (EMOJI_WIDE.test(ch)) return true;
  for (const [a, b] of WIDE) {
    if (cp < a) return false;
    if (cp <= b) return true;
  }
  return false;
}

function codePointWidth(ch) {
  const cp = ch.codePointAt(0);
  if (isZeroWidth(ch, cp)) return 0;
  return isWide(ch, cp) ? 2 : 1;
}

function isEmojiSequence(g) {
  const rest = g.slice(g.codePointAt(0) > 0xffff ? 2 : 1);
  if (!EMOJI_JOIN.test(rest)) return false;
  return EMOJI_BASE.test(g) || (EMOJI_ANY.test(g) && EMOJI_KEYCAP.test(rest));
}

function clusterWidth(g) {
  let w = 0, n = 0;
  for (const ch of g) { w += codePointWidth(ch); n++; }
  if (n > 1 && isEmojiSequence(g)) return 2;
  return w;
}

export function displayWidth(str) {
  let w = 0;
  for (const { segment } of SEG.segment(String(str || ''))) w += clusterWidth(segment);
  return w;
}

export function indexAtColumn(str, col) {
  const s = String(str || '');
  if (!(col >= 0)) return 0;
  let w = 0;
  for (const { segment, index } of SEG.segment(s)) {
    w += clusterWidth(segment);
    if (w > col) return index + 1;
  }
  return 0;
}

const STRIP = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

export const PASTE_MAX = 4000;

export function sanitizePaste(text, max = PASTE_MAX) {
  return String(text == null ? '' : text).replace(STRIP, '').slice(0, max);
}

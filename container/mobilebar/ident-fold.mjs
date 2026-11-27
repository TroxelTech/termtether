
export function foldIdentity(s) {
  return String(s == null ? '' : s).replace(/[A-Z]+/g, (m) => m.toLowerCase());
}

export function foldSubject(sub) {
  return sub ? foldIdentity(sub) : '';
}

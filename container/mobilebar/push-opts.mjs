export const URGENT_TTL_S = 60 * 60;
export const ROUTINE_TTL_S = 12 * 60 * 60;

export function pushSendOptions(urgent) {
  return urgent ? { urgency: 'high', TTL: URGENT_TTL_S } : { urgency: 'normal', TTL: ROUTINE_TTL_S };
}

const part = (s) => String(s || '').replace(/[^A-Za-z0-9 ._:-]/g, '').slice(0, 64);

export function pushTag(m, handle) {
  const own = part(m && m.tag);
  if (own) return own;
  return ['termtether', part(handle), part(m && m.win)].filter(Boolean).join(':');
}

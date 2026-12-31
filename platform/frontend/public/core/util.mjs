// Dates are India time. Money is rounded to paise.
export const DAY = 864e5;
export const clock = { shift: 0, now: () => Date.now() + clock.shift }; // shift is only used to back-date sample data
export const nowISO = () => new Date(clock.now()).toISOString();
export const today = (t = clock.now()) => new Date(t + 330 * 6e4).toISOString().slice(0, 10);
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
export function addWorkdays(d, n, workdays = [1, 2, 3, 4, 5, 6]) {
  let left = Math.max(0, Math.round(n)), cur = d;
  const ok = (x) => workdays.includes(new Date(x + 'T00:00:00Z').getUTCDay());
  while (!ok(cur)) cur = addDays(cur, 1);
  while (left > 0) { cur = addDays(cur, 1); if (ok(cur)) left--; }
  return cur;
}
export const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
export const sum = (a, f = (x) => x) => a.reduce((s, x) => s + (Number(f(x)) || 0), 0);
export const maxDate = (...d) => d.filter(Boolean).sort().at(-1) || null;
export const clip = (s, n = 500) => String(s ?? '').trim().slice(0, n);
export class Refused extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
export const need = (ok, msg, status) => { if (!ok) throw new Refused(msg, status); };
export const num = (v, label, { min = 0, max = 1e12 } = {}) => { const n = Number(v); need(v !== '' && v != null && Number.isFinite(n) && n >= min && n <= max, `${label} must be a number${min === 0 ? ' of zero or more' : ` of at least ${min}`}.`); return n; };
// Reject impossible days rather than allowing Date.parse to roll into the next month.
export function validDay(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const stamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value;
}
export function date(value, label, optional) {
  if ((value == null || value === '') && optional) return null;
  need(validDay(value), `${label} needs a valid calendar date.`);
  return value;
}

// GSTIN: 15 characters, the last one is a mod-36 check character. (Kept from the earlier platform's invoice checks.)
export function gstinStatus(g) {
  if (!g) return 'missing';
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return 'format';
  const A = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'; let s = 0;
  for (let i = 0; i < 14; i++) { const v = A.indexOf(g[i]) * (i % 2 ? 2 : 1); s += Math.floor(v / 36) + (v % 36); }
  return A[(36 - (s % 36)) % 36] === g[14] ? 'ok' : 'check';
}

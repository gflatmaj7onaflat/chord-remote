// Small shared helpers.

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 83.4 -> "1:23" ; with cs: "1:23.40" */
export function fmt(t, cs) {
  t = Math.max(0, t || 0);
  const m = Math.floor(t / 60), s = t - m * 60;
  if (!cs) return m + ':' + String(Math.floor(s)).padStart(2, '0');
  const whole = Math.floor(s), hund = Math.floor((s - whole) * 100);
  return m + ':' + String(whole).padStart(2, '0') + '.' + String(hund).padStart(2, '0');
}

export const PC = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
export const noteName = (m) => PC[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);

export class Emitter {
  constructor() { this._ev = {}; }
  on(name, fn) { (this._ev[name] = this._ev[name] || []).push(fn); return () => this.off(name, fn); }
  off(name, fn) { const a = this._ev[name]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } }
  emit(name, ...args) { for (const fn of (this._ev[name] || []).slice()) fn(...args); }
}

let idn = 0;
export const uid = () => (++idn).toString(36) + Math.random().toString(36).slice(2, 7);

/** Signed semitones + cents as shown in the toolbar: "+2", "−3 +12¢", "0" */
export function pitchLabel(semis, cents) {
  const sign = (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x);
  if (!semis && !cents) return '0';
  return (semis ? sign(semis) : '0') + (cents ? ' ' + sign(cents) + '¢' : '');
}

export function debounce(fn, ms) {
  let t = 0;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

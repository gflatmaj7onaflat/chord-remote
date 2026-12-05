// Colour schemes. A scheme names eight colours (custom schemes pick exactly these); everything else,
// the CSS variables and every colour drawn on a canvas, is worked out from them. Presets can pin a
// few derived colours to keep their look exact.

export const TOKENS = [
  ['bg', 'Panels'],
  ['deep', 'Buttons and inputs'],
  ['edge', 'Borders'],
  ['ink', 'Text'],
  ['dim', 'Quiet text'],
  ['accent', 'Lights, playhead, loops'],
  ['field', 'Screens (waveform, spectrum)'],
  ['fieldInk', 'Drawing on the screens'],
];

export const THEMES = [
  { id: 'classic', label: 'Chord Feature', note: 'Ink-blue powder coat, cream print, red LEDs',
    c: { bg: '#1d2c52', deep: '#15213f', edge: '#2d4072', ink: '#ede4cc', dim: '#b3ad99', accent: '#ff4b3e', field: '#111a33', fieldInk: '#ede4cc' },
    pin: { accentOff: '#4f2330', fieldDim: '#b3ad99', wave: '#cfc6ae', lane: '#0d1530', ruler: '#15213f', textZone: '#131d39', roll: '#0c1430', keyW: '#ede4cc', keyB: '#15213f', chipText: '#15213f', ovBg: '#15213f' } },
  { id: 'dark', label: 'Dark', note: 'Charcoal, for a dim room',
    c: { bg: '#17181c', deep: '#0f1013', edge: '#2e3038', ink: '#e8e8e5', dim: '#a1a4aa', accent: '#ff5a4a', field: '#0b0c0f', fieldInk: '#dcdcd7' } },
  { id: 'mpc', label: 'Akai MPC2000XL', note: 'Grey case, rubber buttons, green LCD, red LEDs',
    c: { bg: '#b5b7b5', deep: '#9a9d9c', edge: '#6f7374', ink: '#16181b', dim: '#3f4448', accent: '#c4261d', field: '#c3cdb4', fieldInk: '#1b2433' },
    pin: { accentOff: '#8f6c68', fieldDim: '#4f5c4c', keyW: '#e4e9dc', keyB: '#1b2433', ovBg: '#b6c0a6', ruler: '#b6c0a6', lane: '#bfc9b0' } },
  { id: 'light', label: 'Daylight', note: 'Light grey, for a bright room',
    c: { bg: '#e7e9ec', deep: '#f8f9fa', edge: '#c2c6cd', ink: '#15181d', dim: '#525964', accent: '#d4372c', field: '#ffffff', fieldInk: '#1b2230' } },
  { id: 'contrast', label: 'High contrast', note: 'Black, white and yellow',
    c: { bg: '#000000', deep: '#000000', edge: '#f2f2f2', ink: '#ffffff', dim: '#e6e6e6', accent: '#ffd60a', field: '#000000', fieldInk: '#ffffff' },
    pin: { accentOff: '#4d4100', fieldDim: '#e6e6e6', keyW: '#ffffff', keyB: '#000000' } },
];

const byId = Object.fromEntries(THEMES.map((t) => [t.id, t]));

// --------------------------------------------------------------- colour maths
const HEX = /^#[0-9a-f]{6}$/i;
export const validHex = (h) => typeof h === 'string' && HEX.test(h);
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hex = (a) => '#' + a.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
export const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * t)); };
export const alpha = (h, a) => { const [r, g, b] = rgb(h); return `rgba(${r},${g},${b},${+a.toFixed(3)})`; };
/** relative luminance (WCAG) */
export function lum(h) {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const [r, g, b] = rgb(h).map(f);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

/** The eight base colours of the scheme in effect. */
export function baseColours(S) {
  if (S.theme === 'custom' && S.customTheme) {
    const c = Object.assign({}, byId.classic.c);
    for (const [k] of TOKENS) if (validHex(S.customTheme[k])) c[k] = S.customTheme[k];
    return c;
  }
  return Object.assign({}, (byId[S.theme] || byId.classic).c);
}

/** Every colour the app uses, from the base colours (and a preset's pinned extras). */
export function palette(c, pin = {}) {
  const lightField = lum(c.field) > 0.4;
  const p = {
    scheme: lum(c.bg) > 0.4 ? 'light' : 'dark',
    accentOff: mix(c.accent, c.bg, 0.72),
    fieldDim: mix(c.fieldInk, c.field, 0.38),
    wave: mix(c.fieldInk, c.field, 0.12),
    lane: mix(c.field, lightField ? c.fieldInk : '#000000', lightField ? 0.025 : 0.18),
    ruler: mix(c.field, c.fieldInk, 0.07),
    textZone: mix(c.field, c.fieldInk, 0.035),
    roll: mix(c.field, lightField ? c.fieldInk : '#000000', lightField ? 0.02 : 0.15),
    keyW: !lightField ? c.fieldInk : lum(c.field) > 0.85 ? mix(c.field, c.fieldInk, 0.06) : mix(c.field, '#ffffff', 0.65), // white keys stand apart from a white screen
    keyB: lightField ? c.fieldInk : mix(c.field, c.deep, 0.5),
    chipText: c.field,
  };
  Object.assign(p, c, pin);
  p.ovBg = pin.ovBg || p.ruler;
  return p;
}

// ------------------------------------------------------------ canvas colours
// One shared, mutable object: drawing code reads C.* at draw time, so a scheme change only needs a redraw.
export const C = {};
function canvasColours(p) {
  const lightField = lum(p.field) > 0.4;
  Object.assign(C, {
    // waveform
    bg: p.field, lane: p.lane, mid: alpha(p.fieldInk, 0.10), wave: p.wave, halo: alpha(p.field, 0.85),
    beat: alpha(p.fieldInk, 0.30), beatX: alpha(p.fieldInk, 0.6), bar: p.fieldInk, sec: p.accent,
    sel: alpha(p.fieldInk, lightField ? 0.13 : 0.11), selEdge: alpha(p.fieldInk, 0.7), loop: alpha(p.accent, lightField ? 0.2 : 0.16), loopEdge: p.accent,
    ruler: p.ruler, rulerText: p.fieldDim, text: p.fieldInk, zone: p.ruler, textZone: p.textZone, chipText: p.chipText,
    stereoLine: lightField ? alpha(p.fieldInk, 0.18) : 'rgba(0,0,0,.35)', laneLabel: p.fieldDim, playhead: p.accent, rulerMinor: alpha(p.fieldDim, 0.5),
    // piano roll
    roll: p.roll, rollEdge: lightField ? alpha(p.fieldInk, 0.25) : 'rgba(0,0,0,.5)', rollBlack: lightField ? alpha(p.fieldInk, 0.06) : 'rgba(0,0,0,.22)',
    rollOctave: alpha(p.fieldInk, 0.12), rollNote: (a) => alpha(p.fieldInk, a), rollText: alpha(p.fieldDim, 0.8),
    // overview strip
    ovBg: p.ovBg, ovPeak: alpha(p.fieldInk, 0.55), ovMid: alpha(p.fieldInk, 0.12), ovSel: alpha(p.fieldInk, 0.22), ovLoop: alpha(p.accent, 0.35), ovView: p.fieldInk,
    // spectrum and keyboard
    specFill: alpha(p.fieldInk, 0.16), specLine: alpha(p.fieldInk, 0.85), keyW: p.keyW, keyB: p.keyB,
    keyWHover: mix(p.keyW, lightField ? p.fieldInk : '#ffffff', lightField ? 0.08 : 0.5), keyBHover: mix(p.keyB, p.keyW, 0.22),
    keyWOn: mix(p.accent, p.keyW, 0.55), keyBOn: p.accent, keyLabel: mix(p.keyB, p.keyW, 0.45), dot: p.accent, noteName: p.fieldInk,
    // EQ
    eqGrid: alpha(p.fieldInk, 0.1), eqZero: alpha(p.fieldInk, 0.45), eqText: alpha(p.fieldDim, 0.9), eqBar: p.fieldInk, eqCut: alpha(p.accent, 0.85), eqOff: alpha(p.fieldInk, 0.25),
    // footswitch trace (drawn on the panel colour)
    traceGrid: alpha(p.ink, 0.12), traceLine: p.ink,
  });
}

// ------------------------------------------------------------------- apply
const listeners = new Set();
export const onTheme = (fn) => { listeners.add(fn); };

export function applyTheme(S) {
  const t = S.theme === 'custom' ? null : byId[S.theme] || byId.classic;
  const p = palette(baseColours(S), t ? t.pin : {});
  const st = document.documentElement.style;
  const vars = {
    '--coat': p.bg, '--coat-deep': p.deep, '--coat-edge': p.edge, '--ink': p.ink, '--ink-dim': p.dim,
    '--led': p.accent, '--led-off': p.accentOff, '--wave-bg': p.field, '--field-ink': p.fieldInk, '--field-dim': p.fieldDim,
    '--key-w': p.keyW, '--key-b': p.keyB,
  };
  for (const [k, v] of Object.entries(vars)) st.setProperty(k, v);
  st.colorScheme = p.scheme;
  try { localStorage.setItem('chordRemote.themeVars', JSON.stringify(Object.assign({ scheme: p.scheme }, vars))); } catch (e) { /* storage full or blocked */ }
  document.documentElement.dataset.scheme = p.scheme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', p.bg);
  canvasColours(p);
  listeners.forEach((fn) => { try { fn(p); } catch (e) { /* a broken redraw shouldn't stop the others */ } });
  return p;
}

// Keyboard shortcuts. Defaults follow Transcribe! where its documentation says what a key does
// (Space, S/M/B markers, Ctrl+[ ] measures, Alt+[ ] sections, Ctrl+1/2/4 speeds, Ctrl+arrows zoom,
// Z plays while held, Shift+L/C/R stereo mix); the rest are our own. All can be changed.
import { esc } from './util.js';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform) || (window.chordRemoteDesktop && window.chordRemoteDesktop.platform === 'darwin');
const MOD = MAC ? 'Meta' : 'Ctrl';

const RAW_DEFAULTS = {
  toggle: 'Space', playHeld: 'KeyZ', playSelection: 'Enter',
  back: 'ArrowLeft', forward: 'ArrowRight', toStart: 'Home', toEnd: 'End',
  markS: 'KeyS', markM: 'KeyM', markB: 'KeyB', addText: 'Mod+KeyT',
  prevBeat: 'BracketLeft', nextBeat: 'BracketRight',
  prevMeasure: 'Mod+BracketLeft', nextMeasure: 'Mod+BracketRight',
  prevSection: 'Alt+BracketLeft', nextSection: 'Alt+BracketRight',
  speed100: 'Mod+Digit1', speed50: 'Mod+Digit2', speed25: 'Mod+Digit4',
  speedUp: 'Mod+ArrowUp', speedDown: 'Mod+ArrowDown', pitchUp: 'Alt+ArrowUp', pitchDown: 'Alt+ArrowDown',
  zoomIn: 'Mod+ArrowRight', zoomOut: 'Mod+ArrowLeft', zoomFit: 'Mod+Digit0',
  loopAB: 'KeyL', loopToggle: 'Mod+KeyL', selectMeasure: 'Mod+KeyM', selectSection: 'Mod+Shift+KeyM',
  mixLeft: 'Shift+KeyL', mixCentre: 'Shift+KeyC', mixRight: 'Shift+KeyR', mixStereo: 'Shift+KeyS', karaoke: 'Shift+KeyK',
  fx: 'KeyF', addLick: 'KeyK', tunerPedal: 'KeyT', looperPedal: 'KeyO', open: 'Mod+KeyO', save: 'Mod+KeyS', undo: 'Mod+KeyZ', redo: 'Mod+Shift+KeyZ',
  // like YouTube: 0 jumps to the start, 1 to 10% ... 9 to 90%
  jump0: 'Digit0', jump1: 'Digit1', jump2: 'Digit2', jump3: 'Digit3', jump4: 'Digit4', jump5: 'Digit5', jump6: 'Digit6', jump7: 'Digit7', jump8: 'Digit8', jump9: 'Digit9',
};
export const DEFAULT_KEYS = Object.fromEntries(Object.entries(RAW_DEFAULTS).map(([k, v]) => [k, v.replace('Mod', MOD)]));

export function comboOf(e) {
  const p = [];
  if (e.ctrlKey) p.push('Ctrl');
  if (e.metaKey) p.push('Meta');
  if (e.altKey) p.push('Alt');
  if (e.shiftKey) p.push('Shift');
  p.push(e.code);
  return p.join('+');
}

const NAMES = {
  Space: 'Space', Enter: 'Enter', Home: 'Home', End: 'End', Delete: 'Delete', Backspace: '⌫', Escape: 'Esc', Tab: 'Tab',
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', BracketLeft: '[', BracketRight: ']',
  Comma: ',', Period: '.', Slash: '/', Minus: '-', Equal: '=', Semicolon: ';', Quote: "'", Backquote: '`', Backslash: '\\',
  PageUp: 'PgUp', PageDown: 'PgDn', Insert: 'Ins',
};
export function keyLabel(combo) {
  if (!combo) return 'none';
  return combo.split('+').map((p) => {
    if (p === 'Ctrl') return 'Ctrl'; if (p === 'Meta') return MAC ? '⌘' : 'Super'; if (p === 'Alt') return MAC ? '⌥' : 'Alt'; if (p === 'Shift') return 'Shift';
    if (/^Key[A-Z]$/.test(p)) return p.slice(3);
    if (/^Digit\d$/.test(p)) return p.slice(5);
    if (/^Numpad/.test(p)) return 'Num ' + p.slice(6);
    return NAMES[p] || p;
  }).join('+');
}

// Which keys a focused element keeps. A text field keeps them all. A control reached with Tab or the arrow keys keeps
// Space and Enter (that's how the keyboard presses it), and a form control its other keys too. A control that was
// clicked, or given the focus by the page, keeps nothing more: after a click, Space and Enter are the player's again.
const TEXT = 'textarea, [contenteditable]:not([contenteditable=false]), input:not([type]), input[type=text], input[type=search], input[type=url], input[type=email], input[type=number], input[type=password], input[type=tel]';
const CONTROL = 'button, a[href], summary, select, input, [role=button], [role=tab], [role=switch], [role=slider], [role=checkbox], [role=radio], [role=menuitem], [role=option]';
const NAV_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
let navAt = -Infinity;
const byKeyboard = new WeakSet();
document.addEventListener('keydown', (e) => { if (NAV_KEYS.has(e.key)) navAt = performance.now(); }, true);
document.addEventListener('focusin', (e) => { if (performance.now() - navAt < 400) byKeyboard.add(e.target); else byKeyboard.delete(e.target); }, true);
export function keyOwner(e) {
  const t = e.target;
  if (!t || !t.closest) return { kind: 'app' };
  if (t.closest(TEXT)) return { kind: 'field' };
  const el = t.closest(CONTROL);
  if (!el) return { kind: 'app' };
  return { kind: byKeyboard.has(el) ? 'control' : 'clicked', el, form: el.matches('select, input, [role=slider]') };
}
const isPress = (e) => e.code === 'Space' || e.code === 'Enter' || e.code === 'NumpadEnter';

export class Shortcuts {
  /** commands: { id: { label, run(), down?(), up?(), repeat? } } */
  constructor(app, commands, order) {
    this.app = app; this.cmds = commands; this.order = order; this.held = null; this.waiting = null;
    document.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('keyup', (e) => this.onKeyUp(e));
    window.addEventListener('blur', () => { if (this.held) { const c = this.cmds[this.held]; this.held = null; if (c && c.up) c.up(); } });
  }
  map() {
    const m = Object.assign({}, DEFAULT_KEYS);
    for (const [k, v] of Object.entries(this.app.S.keymap || {})) m[k] = v;
    return m;
  }
  lookup(combo) {
    for (const [id, c] of Object.entries(this.map())) if (c && c === combo && this.cmds[id]) return id;
    return null;
  }
  keyFor(id) { return this.map()[id] || null; }
  onKey(e) {
    if (this.waiting) { this.capture(e); return; }
    const own = keyOwner(e), press = isPress(e);
    if (own.kind === 'field' || (own.kind === 'control' && (press || own.form))) return;
    if (own.kind === 'clicked') {
      if (press) { own.el.blur(); e.preventDefault(); } // a clicked button isn't pressed again by Space or Enter
      else if (own.form) return;                         // a clicked list or slider keeps its arrows
    }
    if (this.app.keyIntercept && this.app.keyIntercept(e, 'down')) return; // the looper's footswitch, while it's out
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    const id = this.lookup(comboOf(e));
    if (!id) return;
    const c = this.cmds[id];
    e.preventDefault();
    if (c.down) { if (!e.repeat) { this.held = id; c.down(); } return; }
    if (e.repeat && !c.repeat) return;
    c.run();
  }
  onKeyUp(e) {
    const own = keyOwner(e);
    if (own.kind === 'field' || (own.kind === 'control' && (isPress(e) || own.form))) return;
    if (this.app.keyIntercept && this.app.keyIntercept(e, 'up')) return;
    if (!this.held) return;
    const id = this.held, combo = this.keyFor(id);
    if (combo && combo.split('+').pop() === e.code) { this.held = null; const c = this.cmds[id]; if (c.up) c.up(); }
  }

  // ------------------------------------------------------------ settings UI
  render(box) {
    this.box = box;
    const m = this.map();
    box.innerHTML = this.order.filter((id) => this.cmds[id]).map((id) => `<span>${esc(this.cmds[id].label)}</span><button type="button" data-cmd="${id}" class="${m[id] ? '' : 'unset'}">${esc(keyLabel(m[id]))}</button>`).join('');
    box.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => this.wait(b.dataset.cmd)));
  }
  wait(id) {
    this.waiting = id;
    const b = this.box.querySelector(`[data-cmd="${id}"]`);
    if (b) { b.textContent = 'Press a key…'; b.classList.add('wait'); }
  }
  capture(e) {
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    const id = this.waiting; this.waiting = null;
    if (e.code === 'Escape') { this.render(this.box); return; }
    const S = this.app.S;
    S.keymap = S.keymap || {};
    if (e.code === 'Backspace' || e.code === 'Delete') S.keymap[id] = null;
    else {
      const combo = comboOf(e), m = this.map();
      for (const [other, c] of Object.entries(m)) if (other !== id && c === combo) S.keymap[other] = null;
      S.keymap[id] = combo;
    }
    this.app.save();
    this.render(this.box);
    this.app.emit('keys');
  }
  reset() { this.app.S.keymap = {}; this.app.save(); if (this.box) this.render(this.box); this.app.emit('keys'); }
}

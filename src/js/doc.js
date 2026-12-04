// The working document for one recording: markers, stored loops and positions, text notes.
// Every edit goes through edit() so it can be undone.
import { Emitter, uid } from './util.js';

const TYPES = { S: 'Section', M: 'Measure', B: 'Beat' };
export const MARKER_TYPES = TYPES;
const EPS = 0.015;

export class Doc extends Emitter {
  constructor() {
    super();
    this.markers = []; this.loops = []; this.positions = []; this.texts = [];
    this.defaultBeats = 4;
    this.undoStack = []; this.redoStack = [];
  }

  isEmpty() { return !this.markers.length && !this.loops.length && !this.positions.length && !this.texts.length; }

  data() {
    return {
      markers: this.markers.map((m) => { const o = { t: +m.t.toFixed(4), type: m.type }; if (m.label) o.label = m.label; if (m.beats) o.beats = m.beats; return o; }),
      loops: this.loops.map((l) => ({ name: l.name, a: +l.a.toFixed(4), b: +l.b.toFixed(4) })),
      positions: this.positions.map((p) => ({ name: p.name, t: +p.t.toFixed(4) })),
      texts: this.texts.map((x) => ({ t: +x.t.toFixed(4), text: x.text })),
    };
  }

  load(d, keepHistory) {
    d = d || {};
    const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
    this.markers = (Array.isArray(d.markers) ? d.markers : []).filter((m) => m && TYPES[m.type] && num(m.t) != null)
      .map((m) => ({ id: uid(), t: Math.max(0, m.t), type: m.type, label: typeof m.label === 'string' ? m.label.slice(0, 60) : '', beats: m.beats >= 1 && m.beats <= 32 ? Math.round(m.beats) : undefined }));
    this.loops = (Array.isArray(d.loops) ? d.loops : []).filter((l) => l && num(l.a) != null && num(l.b) != null && l.b > l.a)
      .map((l) => ({ id: uid(), name: String(l.name || '').slice(0, 60), a: l.a, b: l.b }));
    this.positions = (Array.isArray(d.positions) ? d.positions : []).filter((p) => p && num(p.t) != null)
      .map((p) => ({ id: uid(), name: String(p.name || '').slice(0, 60), t: p.t }));
    this.texts = (Array.isArray(d.texts) ? d.texts : []).filter((x) => x && num(x.t) != null && typeof x.text === 'string')
      .map((x) => ({ id: uid(), t: x.t, text: x.text.slice(0, 2000) }));
    this._sort();
    if (!keepHistory) { this.undoStack = []; this.redoStack = []; }
    this.emit('change', 'load');
  }

  _snap() { return JSON.stringify(this.data()); }
  _sort() {
    this.markers.sort((a, b) => a.t - b.t || 'SMB'.indexOf(a.type) - 'SMB'.indexOf(b.type));
    this.texts.sort((a, b) => a.t - b.t);
  }

  /** Run fn as one undoable step. */
  edit(fn, label) {
    const before = this._snap();
    const r = fn();
    this._sort();
    if (this._snap() !== before) {
      this.undoStack.push(before);
      if (this.undoStack.length > 200) this.undoStack.shift();
      this.redoStack.length = 0;
      this.emit('change', label || 'edit');
    }
    return r;
  }
  /** For drags: take a snapshot first, change things live without history, then commit once. */
  begin() { return this._snap(); }
  commit(before, label) {
    this._sort();
    if (this._snap() === before) return;
    this.undoStack.push(before);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack.length = 0;
    this.emit('change', label || 'edit');
  }
  undo() {
    if (!this.undoStack.length) return false;
    this.redoStack.push(this._snap());
    this.load(JSON.parse(this.undoStack.pop()), true);
    return true;
  }
  redo() {
    if (!this.redoStack.length) return false;
    this.undoStack.push(this._snap());
    this.load(JSON.parse(this.redoStack.pop()), true);
    return true;
  }

  // ------------------------------------------------------------- markers
  marker(id) { return this.markers.find((m) => m.id === id) || null; }

  nextSectionLabel() {
    const used = new Set(this.markers.filter((m) => m.type === 'S').map((m) => m.label));
    for (let round = 1; ; round++) {
      for (let c = 65; c <= 90; c++) {
        const l = String.fromCharCode(c) + (round > 1 ? round : '');
        if (!used.has(l)) return l;
      }
    }
  }

  addMarker(type, t, extra) {
    if (!TYPES[type]) return null;
    const near = this.markers.find((m) => m.type === type && Math.abs(m.t - t) < EPS);
    if (near) return near.id;
    return this.edit(() => {
      const m = { id: uid(), t: Math.max(0, t), type, label: '', beats: undefined };
      if (type === 'S') m.label = this.nextSectionLabel();
      if (extra) Object.assign(m, extra);
      this.markers.push(m);
      return m.id;
    }, 'marker');
  }
  moveMarker(id, t, noHistory) {
    const m = this.marker(id);
    if (!m) return;
    if (noHistory) { m.t = Math.max(0, t); this._sort(); this.emit('change', 'drag'); return; }
    this.edit(() => { m.t = Math.max(0, t); }, 'move');
  }
  updateMarker(id, props) { const m = this.marker(id); if (m) this.edit(() => Object.assign(m, props), 'marker'); }
  removeMarker(id) { this.edit(() => { this.markers = this.markers.filter((m) => m.id !== id); }, 'remove'); }
  clearMarkers() { this.edit(() => { this.markers = []; }, 'clear'); }

  /** Measures from section and measure markers. t1 of the last one is guessed from the one before. */
  measures(duration) {
    const ms = this.markers.filter((m) => m.type !== 'B');
    const out = [];
    let beats = this.defaultBeats, section = null;
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i];
      if (m.type === 'S') section = m;
      if (m.beats) beats = m.beats;
      let t1 = i + 1 < ms.length ? ms[i + 1].t : null;
      if (t1 == null && i > 0) t1 = m.t + (m.t - ms[i - 1].t);
      if (t1 != null && duration) t1 = Math.min(t1, duration);
      out.push({ n: i + 1, t0: m.t, t1, beats, id: m.id, type: m.type, section: section ? section.label : '', sectionId: section ? section.id : null });
    }
    return out;
  }

  /** All beat positions to draw: explicit beat markers, or evenly spaced ones inside each measure. */
  beatTimes(duration) {
    const explicit = this.markers.filter((m) => m.type === 'B');
    const out = [];
    const measures = this.measures(duration);
    for (const ms of measures) {
      if (ms.t1 == null || ms.t1 <= ms.t0) continue;
      const inside = explicit.filter((b) => b.t > ms.t0 + EPS && b.t < ms.t1 - EPS);
      if (inside.length) continue; // drawn as explicit below
      for (let k = 1; k < ms.beats; k++) out.push({ t: ms.t0 + (k * (ms.t1 - ms.t0)) / ms.beats, implied: true });
    }
    for (const b of explicit) out.push({ t: b.t, implied: false, id: b.id });
    out.sort((a, b) => a.t - b.t);
    return out;
  }

  /** Previous / next marker time around t. kind: 'S' sections, 'M' measures (incl. sections), 'B' beats (incl. measures). */
  neighbours(t, kind, duration) {
    let times;
    if (kind === 'S') times = this.markers.filter((m) => m.type === 'S').map((m) => m.t);
    else if (kind === 'M') times = this.markers.filter((m) => m.type !== 'B').map((m) => m.t);
    else times = this.markers.filter((m) => m.type !== 'B').map((m) => m.t).concat(this.beatTimes(duration).map((b) => b.t));
    times.sort((a, b) => a - b);
    let prev = null, next = null;
    for (const x of times) {
      if (x < t - 0.05) prev = x;
      else if (x > t + EPS && next == null) next = x;
    }
    return { prev, next };
  }

  /** The stretch between the nearest marks (of any kind) around t. */
  regionAround(t, duration, kind) {
    let times;
    if (kind === 'S') times = this.markers.filter((m) => m.type === 'S').map((m) => m.t);
    else if (kind === 'M') times = this.markers.filter((m) => m.type !== 'B').map((m) => m.t);
    else times = this.markers.map((m) => m.t).concat(this.beatTimes(duration).map((b) => b.t));
    let a = 0, b = duration;
    for (const x of times) { if (x <= t + 1e-6 && x > a) a = x; if (x > t + 1e-6 && x < b) b = x; }
    if (kind && (a === 0 && b === duration) && !times.length) return null;
    return [a, b];
  }

  /** Where t falls: measure number, beat, section label. */
  locate(t, duration) {
    const ms = this.measures(duration);
    let cur = null;
    for (const m of ms) if (m.t0 <= t + 1e-6) cur = m;
    if (!cur) return null;
    let beat = null;
    if (cur.t1 != null && t < cur.t1) {
      const bs = this.beatTimes(duration).filter((b) => b.t > cur.t0 && b.t < cur.t1);
      beat = 1 + bs.filter((b) => b.t <= t + 1e-6).length;
    }
    const len = cur.t1 != null ? cur.t1 - cur.t0 : 0;
    const bpm = len > 0 && cur.beats ? (cur.beats * 60) / len : null; // the tempo this measure implies
    return { measure: cur.n, beat, section: cur.section, beyond: cur.t1 != null && t >= cur.t1, bpm };
  }

  // --------------------------------------------------- loops, positions, texts
  addLoop(a, b, name) { return this.edit(() => { const l = { id: uid(), a, b, name: name || `Loop ${this.loops.length + 1}` }; this.loops.push(l); return l.id; }, 'loop'); }
  renameLoop(id, name) { const l = this.loops.find((x) => x.id === id); if (l) this.edit(() => { l.name = name; }, 'loop'); }
  removeLoop(id) { this.edit(() => { this.loops = this.loops.filter((x) => x.id !== id); }, 'loop'); }
  addPosition(t, name) { return this.edit(() => { const p = { id: uid(), t, name: name || `Position ${this.positions.length + 1}` }; this.positions.push(p); return p.id; }, 'position'); }
  renamePosition(id, name) { const p = this.positions.find((x) => x.id === id); if (p) this.edit(() => { p.name = name; }, 'position'); }
  removePosition(id) { this.edit(() => { this.positions = this.positions.filter((x) => x.id !== id); }, 'position'); }
  text(id) { return this.texts.find((x) => x.id === id) || null; }
  addText(t, text) { return this.edit(() => { const x = { id: uid(), t, text }; this.texts.push(x); return x.id; }, 'text'); }
  updateText(id, props) { const x = this.text(id); if (x) this.edit(() => Object.assign(x, props), 'text'); }
  moveText(id, t, noHistory) {
    const x = this.text(id);
    if (!x) return;
    if (noHistory) { x.t = Math.max(0, t); this.emit('change', 'drag'); return; }
    this.edit(() => { x.t = Math.max(0, t); }, 'text');
  }
  removeText(id) { this.edit(() => { this.texts = this.texts.filter((x) => x.id !== id); }, 'text'); }
}

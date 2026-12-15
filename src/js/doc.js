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
    this.grid = []; // beat times found by Find bars: the beats inside measures come from these when they fit
    this.found = null; // what Find bars heard ({ t, d, f }, js/bars.js), to lay the bars again from
    this.defaultBeats = 4;
    this.undoStack = []; this.redoStack = [];
  }

  isEmpty() { return !this.markers.length && !this.loops.length && !this.positions.length && !this.texts.length && !this.grid.length && !this.found; }

  data() {
    return {
      markers: this.markers.map((m) => { const o = { t: +m.t.toFixed(4), type: m.type }; if (m.label) o.label = m.label; if (m.beats) o.beats = m.beats; return o; }),
      loops: this.loops.map((l) => ({ name: l.name, a: +l.a.toFixed(4), b: +l.b.toFixed(4) })),
      positions: this.positions.map((p) => ({ name: p.name, t: +p.t.toFixed(4) })),
      texts: this.texts.map((x) => ({ t: +x.t.toFixed(4), text: x.text })),
      ...(this.grid.length ? { grid: this.grid.map((t) => +t.toFixed(3)) } : {}),
      ...(this.found ? { found: this.found } : {}),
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
    this.grid = (Array.isArray(d.grid) ? d.grid : []).filter((t) => num(t) != null && t >= 0).sort((a, b) => a - b);
    const f = d.found;
    this.found = f && Array.isArray(f.t) && Array.isArray(f.d) && Array.isArray(f.f) && f.t.length > 1 && f.d.length === f.t.length && f.t.every((x) => num(x) != null) && f.d.every((x) => num(x) != null)
      ? { t: f.t.slice(), d: f.d.slice(), f: f.f.filter((i) => Number.isInteger(i) && i >= 0 && i < f.t.length) } : null;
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
  clearMarkers() { this.edit(() => { this.markers = []; this.grid = []; this.found = null; }, 'clear'); }

  /**
   * Bars from found beats and downbeats (Find bars): a measure marker on every downbeat with its count of
   * beats, a pickup measure for beats before the first downbeat, and the beats kept so the beats inside
   * each measure fall where they were heard. Section markers stay; one close to a downbeat moves onto it
   * and starts that measure. Measure and beat markers that were there are replaced (one undo step).
   * found: what was heard (js/bars.js), kept so the bars can be laid again (other time signatures, half time).
   */
  setBars(beats, downbeats, duration, found) {
    if (!downbeats.length || beats.length < 2) return 0;
    const counts = downbeats.map((t, i) => {
      const next = downbeats[i + 1];
      return next == null ? null : beats.filter((b) => b > t - 0.03 && b < next - 0.03).length;
    });
    const known = counts.filter((c) => c > 0).sort((a, b) => a - b);
    const typical = known.length ? known[known.length >> 1] : 4;
    for (let i = 0; i < counts.length; i++) if (!(counts[i] >= 1 && counts[i] <= 32)) counts[i] = i ? counts[i - 1] || typical : typical;
    const spb = beats.length > 1 ? (beats[beats.length - 1] - beats[0]) / (beats.length - 1) : 0.5;
    return this.edit(() => {
      const sections = this.markers.filter((m) => m.type === 'S');
      const out = [], taken = new Set();
      let prevBeats = null;
      const put = (t, n, type) => {
        const near = type === 'M' ? sections.find((s) => !taken.has(s) && Math.abs(s.t - t) < 0.35 * spb) : null;
        const m = near || { id: uid(), t, type: 'M', label: '', beats: undefined };
        if (near) { taken.add(near); near.t = t; }
        m.beats = n !== prevBeats ? n : undefined;
        prevBeats = n;
        out.push(m);
      };
      const before = beats.filter((b) => b < downbeats[0] - 0.03);
      if (before.length && before.length < counts[0]) put(before[0], before.length, 'M');
      downbeats.forEach((t, i) => put(t, counts[i], 'M'));
      for (const s of sections) if (!taken.has(s)) out.push(s);
      this.markers = out.map((m) => ({ ...m, t: Math.max(0, Math.min(duration || Infinity, m.t)) }));
      this.grid = beats.slice();
      if (found !== undefined) this.found = found || null;
      return downbeats.length;
    }, 'bars');
  }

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
    // a first measure with fewer beats than the next is a pickup: measure 0, as scores number it
    if (out.length > 1 && out[0].beats < out[1].beats) for (const m of out) m.n -= 1;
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
      // the beats Find bars heard, when the measure still holds the right number of them; else even
      const heard = this.grid.length ? this.gridInside(ms.t0, ms.t1) : null;
      if (heard && heard.length === ms.beats - 1) { for (const t of heard) out.push({ t, implied: true }); continue; }
      for (let k = 1; k < ms.beats; k++) out.push({ t: ms.t0 + (k * (ms.t1 - ms.t0)) / ms.beats, implied: true });
    }
    for (const b of explicit) out.push({ t: b.t, implied: false, id: b.id });
    out.sort((a, b) => a.t - b.t);
    return out;
  }

  /** Found beats strictly inside (t0, t1), keeping clear of the ends by a fifth of the beat. */
  gridInside(t0, t1) {
    const g = this.grid;
    let lo = 0, hi = g.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (g[mid] < t0) lo = mid + 1; else hi = mid; }
    const out = [];
    for (let i = lo; i < g.length && g[i] < t1; i++) out.push(g[i]);
    if (!out.length) return out;
    const gap = Math.min(out[0] - t0, t1 - out[out.length - 1]), step = (t1 - t0) / (out.length + 1);
    return gap > 0.2 * step ? out : out.filter((t) => t - t0 > 0.2 * step && t1 - t > 0.2 * step);
  }

  /** Each measure's beat times from its start to its end (for the score): [{ t0, t1, bt }]. */
  barGrid(duration) {
    const beats = this.beatTimes(duration).map((b) => b.t);
    return this.measures(duration).filter((m) => m.t1 != null && m.t1 > m.t0 + 0.05).map((m) => {
      const inside = beats.filter((t) => t > m.t0 + EPS && t < m.t1 - EPS);
      return { t0: m.t0, t1: m.t1, n: m.n, bt: [m.t0, ...inside, m.t1] };
    });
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

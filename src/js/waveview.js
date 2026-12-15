// The scrolling waveform with its marker zone, time ruler and text-note strip, plus the whole-track
// navigation bar above it. Drawing is split in two canvases: everything static on `base` (redrawn
// only when something changes), the moving playhead on `over` (every frame).
import { Emitter, clamp, fmt } from './util.js';
import { C } from './theme.js'; // colours come from the colour scheme

const TOP = 26, RULER = 20, TEXT = 30;
const FONT = '"Archivo", "Arial Narrow", sans-serif';        // ruler, measure numbers: figures
const TEXT_FONT = '"PP Kyoto", "Archivo", sans-serif';         // section names

function fitCanvas(cv) {
  const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const cx = cv.getContext('2d');
  cx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { cx, W, H };
}

function niceStep(secPerPx, targetPx) {
  const want = secPerPx * targetPx;
  const steps = [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200];
  return steps.find((s) => s >= want) || 1800;
}

export class WaveView extends Emitter {
  constructor(el, app) {
    super();
    this.el = el; this.app = app;
    this.base = el.querySelector('canvas.base');
    this.over = el.querySelector('canvas.over');
    this.textsEl = el.querySelector('.texts');
    this.emptyEl = el.querySelector('.wave-empty');
    this.peaks = null; this.sr = 48000; this.stereo = false; this.duration = 0; this.norm = 1;
    this.t0 = 0; this.pps = 50; this.dirty = true;
    this.sel = null; this.pendingA = null; this.followHold = 0;
    this.drag = null;
    new ResizeObserver(() => { this.clampView(); this.dirty = true; }).observe(el);
    el.addEventListener('pointerdown', (e) => this.onDown(e));
    el.addEventListener('pointermove', (e) => this.onMove(e));
    el.addEventListener('pointerup', (e) => this.onUp(e));
    el.addEventListener('pointercancel', () => { this.drag = null; });
    el.addEventListener('dblclick', (e) => this.onDouble(e));
    el.addEventListener('contextmenu', (e) => this.onContext(e));
    el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    app.doc.on('change', () => { this.dirty = true; this.renderTexts(); });
  }

  // ------------------------------------------------------------- geometry
  get W() { return this.el.clientWidth; }
  get H() { return this.el.clientHeight; }
  get visible() { return this.W / this.pps; }
  x(t) { return (t - this.t0) * this.pps; }
  tAt(x) { return this.t0 + x / this.pps; }
  zoneAt(y) {
    const H = this.H;
    if (y < TOP) return 'top';
    if (y >= H - TEXT) return 'text';
    if (y >= H - TEXT - RULER) return 'ruler';
    return 'lanes';
  }
  minPps() { return this.duration ? this.W / this.duration : 1; }
  clampView() {
    if (!this.duration) return;
    this.pps = clamp(this.pps, this.minPps(), 3000);
    this.t0 = clamp(this.t0, 0, Math.max(0, this.duration - this.visible));
  }

  setMedia(m) {
    this.peaks = m.peaks || null; this.sr = m.sr || 48000; this.stereo = !!m.stereo;
    this.duration = m.duration || 0;
    this.norm = 1;
    if (this.peaks) {
      const top = this.peaks.levels[this.peaks.levels.length - 1];
      let mx = 1e-4;
      for (const ch of top.ch) for (let i = 0; i < top.n; i++) mx = Math.max(mx, -ch.mn[i], ch.mx[i]);
      this.norm = 0.92 / mx;
    }
    this.sel = null; this.pendingA = null;
    this.emptyEl.textContent = this.peaks ? '' : m.message || '';
    this.fit();
    this.renderTexts();
  }
  setDuration(d) { if (Math.abs(d - this.duration) > 0.01) { const fitted = this.pps <= this.minPps() * 1.001; this.duration = d; if (fitted || !this.pps) this.fit(); this.clampView(); this.dirty = true; this.renderTexts(); } }
  // A recording opened while the Track screen is hidden has no width to fit to; zooming to 0 pixels per
  // second would make the time ruler count to infinity (the page froze when you then opened the Track
  // screen), so the fit waits until there's a width.
  fit() {
    this.t0 = 0;
    this.fitLater = !!this.duration && !this.W;
    this.pps = this.duration && this.W ? this.W / this.duration : 50;
    this.dirty = true; this.renderTexts();
  }
  zoom(f, at) {
    if (!this.duration) return;
    if (at == null) at = this.app.player.has() && this.isVisible(this.app.player.time()) ? this.app.player.time() : this.t0 + this.visible / 2;
    const ax = this.x(at);
    this.pps = clamp(this.pps * f, this.minPps(), 3000);
    this.t0 = at - ax / this.pps;
    this.clampView(); this.dirty = true; this.followHold = performance.now() + 1500;
    this.renderTexts();
  }
  scrollBy(sec) { this.t0 += sec; this.clampView(); this.dirty = true; this.followHold = performance.now() + 2500; this.renderTexts(); }
  centerOn(t) { this.t0 = t - this.visible / 2; this.clampView(); this.dirty = true; this.renderTexts(); }
  isVisible(t) { return t >= this.t0 && t <= this.t0 + this.visible; }
  reveal(t) { if (!this.isVisible(t)) { this.t0 = t - this.visible * 0.1; this.clampView(); this.dirty = true; this.renderTexts(); } }

  setSelection(sel, silent) {
    this.sel = sel && sel.b - sel.a > 1e-3 ? { a: sel.a, b: sel.b } : null;
    this.dirty = true;
    if (!silent) this.emit('selection', this.sel);
  }

  // -------------------------------------------------------------- drawing
  frame(now, playhead, playing) {
    if (!this.W) return; // hidden
    if (this.fitLater) this.fit();
    if (this.duration && playing && this.app.S.followPlay && now > this.followHold && !this.drag) {
      const v = this.visible;
      if (playhead > this.t0 + v * 0.92 || playhead < this.t0) { this.t0 = playhead - v * 0.04; this.clampView(); this.dirty = true; this.renderTexts(); }
    }
    if (this.dirty) { this.drawBase(); this.dirty = false; }
    this.drawOver(playhead);
  }

  rollOn() { return !!(this.app.S.showRoll && this.app.player.kind === 'audio'); }
  rollBox() {
    if (!this.rollOn()) return null;
    const bottom = this.H - RULER - TEXT;
    return { y0: TOP + Math.round((bottom - TOP) * 0.4), y1: bottom };
  }
  lanes() {
    const H = this.H, top = TOP, rb = this.rollBox(), bottom = rb ? rb.y0 : H - RULER - TEXT;
    if (!this.stereo) return [{ y0: top, y1: bottom, ch: 0 }];
    const mid = (top + bottom) / 2;
    return [{ y0: top, y1: mid, ch: 0, label: 'L' }, { y0: mid, y1: bottom, ch: 1, label: 'R' }];
  }

  drawRoll(cx, W, y0, y1) {
    const app = this.app, roll = app.roll;
    const tn = app.transcription && app.transcription.rollNotes ? app.transcription.rollNotes() : null;
    cx.fillStyle = C.roll; cx.fillRect(0, y0, W, y1 - y0);
    cx.fillStyle = C.rollEdge; cx.fillRect(0, y0, W, 1);
    cx.font = `600 11px ${FONT}`; cx.textBaseline = 'middle';
    if (tn && tn.length) { this.drawNotes(cx, W, y0, y1, tn, roll); return; }
    if (!roll) {
      const p = app.rollProgress ? app.rollProgress() : null;
      cx.fillStyle = C.rulerText; cx.textAlign = 'center';
      cx.fillText(`Finding the notes${p != null ? '… ' + Math.round(p * 100) + '%' : '…'}`, W / 2, (y0 + y1) / 2);
      cx.textAlign = 'left';
      return;
    }
    const PCN = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
    const shift = app.player.semis + ({ Bb: 2, Eb: 9, F: 7, '8va': 12 }[app.S.transpose] || 0);
    const n = roll.hi - roll.lo + 1, rh = (y1 - y0 - 2) / n;
    const yOf = (m) => y1 - (m - roll.lo + 1) * rh;
    for (let m = roll.lo; m <= roll.hi; m++) {
      const pc = (((m + shift) % 12) + 12) % 12;
      if ([1, 3, 6, 8, 10].includes(pc)) { cx.fillStyle = C.rollBlack; cx.fillRect(0, yOf(m), W, rh); }
      if (pc === 0) { cx.fillStyle = C.rollOctave; cx.fillRect(0, Math.round(yOf(m) + rh), W, 1); }
    }
    const t0 = this.t0, t1 = t0 + this.visible, hop = roll.hop;
    const i0 = Math.max(0, Math.floor((t0 - roll.offset) / hop) - 1), i1 = Math.min(roll.frames.length, Math.ceil((t1 - roll.offset) / hop) + 1);
    const w = Math.max(1, hop * this.pps + 0.5);
    for (let i = i0; i < i1; i++) {
      const f = roll.frames[i];
      if (!f || !f.length) continue;
      const x = this.x(roll.offset + i * hop - hop / 2);
      for (const [m, st] of f) {
        if (m < roll.lo || m > roll.hi) continue;
        cx.fillStyle = C.rollNote(0.25 + 0.75 * st);
        cx.fillRect(x, yOf(m) + 0.5, w, Math.max(1, rh - 1));
      }
    }
    // octave labels on the left
    cx.fillStyle = C.rulerText;
    for (let m = roll.lo; m <= roll.hi; m++) {
      const mm = m + shift;
      if (((mm % 12) + 12) % 12 === 0 && rh >= 4) cx.fillText(PCN[0] + (Math.floor(mm / 12) - 1), 4, yOf(m) + rh / 2);
    }
  }

  /** The transcribed notes as bars (Score → Transcribe), over the guessed notes dimmed. */
  drawNotes(cx, W, y0, y1, notes, roll) {
    const app = this.app;
    let lo = 127, hi = 0;
    for (const n of notes) { if (n.p < lo) lo = n.p; if (n.p > hi) hi = n.p; }
    if (roll) { lo = Math.min(lo, roll.lo); hi = Math.max(hi, roll.hi); }
    if (hi - lo < 14) { const c = Math.round((lo + hi) / 2); lo = c - 7; hi = c + 7; }
    lo -= 1; hi += 1;
    const PCN = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
    const shift = app.player.semis + ({ Bb: 2, Eb: 9, F: 7, '8va': 12 }[app.S.transpose] || 0);
    const n = hi - lo + 1, rh = (y1 - y0 - 2) / n;
    const yOf = (m) => y1 - (m - lo + 1) * rh;
    for (let m = lo; m <= hi; m++) {
      const pc = (((m + shift) % 12) + 12) % 12;
      if ([1, 3, 6, 8, 10].includes(pc)) { cx.fillStyle = C.rollBlack; cx.fillRect(0, yOf(m), W, rh); }
      if (pc === 0) { cx.fillStyle = C.rollOctave; cx.fillRect(0, Math.round(yOf(m) + rh), W, 1); }
    }
    const t0 = this.t0, t1 = t0 + this.visible;
    if (roll) {
      const hop = roll.hop, w = Math.max(1, hop * this.pps + 0.5);
      const i0 = Math.max(0, Math.floor((t0 - roll.offset) / hop) - 1), i1 = Math.min(roll.frames.length, Math.ceil((t1 - roll.offset) / hop) + 1);
      for (let i = i0; i < i1; i++) {
        const f = roll.frames[i];
        if (!f || !f.length) continue;
        const x = this.x(roll.offset + i * hop - hop / 2);
        for (const [m, st] of f) { cx.fillStyle = C.rollNote(0.06 + 0.16 * st); cx.fillRect(x, yOf(m) + 0.5, w, Math.max(1, rh - 1)); }
      }
    }
    const h = Math.max(2, rh - 1);
    for (const nt of notes) {
      if (nt.t1 < t0 || nt.t0 > t1) continue;
      const x0 = this.x(nt.t0), x1 = Math.max(x0 + 2, this.x(nt.t1)), y = yOf(nt.p) + 0.5;
      cx.fillStyle = C.rollNote(0.45 + 0.5 * Math.min(1, nt.a * 1.4));
      cx.fillRect(x0, y, x1 - x0, h);
      cx.fillStyle = C.playhead;
      cx.fillRect(x0, y, Math.min(2, x1 - x0), h);
    }
    cx.fillStyle = C.rulerText;
    for (let m = lo; m <= hi; m++) {
      const mm = m + shift;
      if (((mm % 12) + 12) % 12 === 0 && rh >= 4) cx.fillText(PCN[0] + (Math.floor(mm / 12) - 1), 4, yOf(m) + rh / 2);
    }
  }

  drawBase() {
    const { cx, W, H } = fitCanvas(this.base);
    cx.fillStyle = C.bg; cx.fillRect(0, 0, W, H);
    cx.fillStyle = C.zone; cx.fillRect(0, 0, W, TOP);
    cx.fillStyle = C.ruler; cx.fillRect(0, H - TEXT - RULER, W, RULER);
    cx.fillStyle = C.textZone; cx.fillRect(0, H - TEXT, W, TEXT);
    if (!this.duration || !(this.pps > 0) || !Number.isFinite(this.visible)) return;
    const lanes = this.lanes();
    const app = this.app, doc = app.doc, d = this.duration;
    const laneTop = TOP, laneBot = H - RULER - TEXT;

    // selection / loop band
    const sel = this.sel;
    if (sel) {
      const looping = app.loopOn && app.player.loop;
      const x0 = this.x(sel.a), x1 = this.x(sel.b);
      cx.fillStyle = looping ? C.loop : C.sel;
      cx.fillRect(x0, laneTop, x1 - x0, laneBot - laneTop + RULER);
      cx.fillStyle = looping ? C.loopEdge : C.selEdge;
      cx.fillRect(Math.round(x0) - 1, laneTop, 2, laneBot - laneTop + RULER);
      cx.fillRect(Math.round(x1) - 1, laneTop, 2, laneBot - laneTop + RULER);
    }

    // waveform
    for (const ln of lanes) {
      const mid = (ln.y0 + ln.y1) / 2, half = (ln.y1 - ln.y0) / 2 - 3;
      cx.fillStyle = C.mid; cx.fillRect(0, Math.round(mid), W, 1);
      if (this.stereo && ln.ch === 1) { cx.fillStyle = C.stereoLine; cx.fillRect(0, Math.round(ln.y0), W, 1); }
      if (this.peaks) this.drawPeaks(cx, W, ln.ch, mid, half);
      if (ln.label) { cx.fillStyle = C.rulerText; cx.font = `600 11px ${FONT}`; cx.fillText(ln.label, 6, ln.y0 + 14); }
    }

    const rb = this.rollBox();
    if (rb) this.drawRoll(cx, W, rb.y0, rb.y1);

    // beats, measures, sections
    const t0 = this.t0, t1 = this.t0 + this.visible;
    // marker lines get a dark halo so they read on top of the waveform
    const vline = (x, y0, y1, color, w, dash) => {
      cx.setLineDash(dash || []);
      cx.strokeStyle = C.halo; cx.lineWidth = w + 2; cx.beginPath(); cx.moveTo(x, y0); cx.lineTo(x, y1); cx.stroke();
      cx.strokeStyle = color; cx.lineWidth = w; cx.beginPath(); cx.moveTo(x, y0); cx.lineTo(x, y1); cx.stroke();
      cx.setLineDash([]);
    };
    const beats = doc.beatTimes(d).filter((b) => b.t >= t0 && b.t <= t1);
    const dense = beats.length > this.W / 9; // too close together to be useful: draw only explicit ones
    for (const b of beats) {
      if (b.implied && dense) continue;
      const x = Math.round(this.x(b.t)) + 0.5;
      vline(x, laneTop, laneBot, b.implied ? C.beat : C.beatX, 1, b.implied ? [3, 4] : null);
      if (!b.implied) { cx.fillStyle = C.beatX; cx.fillRect(x - 2.5, TOP - 6, 5, 6); }
    }
    const measures = doc.measures(d);
    let lastLabelX = -1e9;
    cx.font = `600 11px ${FONT}`; cx.textBaseline = 'middle';
    for (const m of measures) {
      if (m.t0 < t0 - 1 || m.t0 > t1) continue;
      const x = Math.round(this.x(m.t0)) + 0.5;
      if (m.type === 'S') vline(x, laneTop, laneBot, C.sec, 2);
      else vline(x, TOP - 8, laneBot, C.bar, 1);
      if (m.type !== 'S' && x - lastLabelX > 22) { cx.fillStyle = C.rulerText; cx.fillText(String(m.n), x + 3, TOP / 2 + 1); lastLabelX = x; }
    }
    // section chips last so they sit on top
    for (const m of doc.markers) {
      if (m.type !== 'S' || m.t < t0 - 30 || m.t > t1) continue;
      const x = Math.round(this.x(m.t));
      const ms = measures.find((q) => q.id === m.id);
      const label = (m.label || 'Section') + (ms ? '  ' + ms.n : '');
      cx.font = `12px ${TEXT_FONT}`;
      const w = cx.measureText(label).width + 12;
      cx.fillStyle = C.sec; cx.fillRect(x - 1, 3, w, TOP - 6);
      cx.fillStyle = C.chipText; cx.fillText(label, x + 5, TOP / 2 + 1);
      lastLabelX = x + w;
    }
    // pending loop start (from the Loop A-B gesture or key)
    if (this.pendingA != null && this.pendingA >= t0 && this.pendingA <= t1) {
      const x = Math.round(this.x(this.pendingA));
      cx.fillStyle = C.loopEdge; cx.fillRect(x - 1, laneTop, 2, laneBot - laneTop);
      cx.fillRect(x - 1, laneTop, 14, 12); cx.fillStyle = C.chipText; cx.font = `700 10px ${FONT}`; cx.fillText('A', x + 2, laneTop + 6.5);
    }

    // ruler
    const step = niceStep(1 / this.pps, 90), y = H - TEXT - RULER;
    cx.fillStyle = C.rulerText; cx.font = `500 11px ${FONT}`; cx.textBaseline = 'middle';
    const first = Math.ceil(t0 / step) * step;
    for (let t = first; t <= t1; t += step) {
      const x = Math.round(this.x(t)) + 0.5;
      cx.fillRect(x - 0.5, y, 1, 5);
      cx.fillText(step < 1 ? fmt(t, true).replace(/0$/, '') : fmt(t), x + 4, y + RULER / 2 + 1);
    }
    const minor = step / 5;
    cx.fillStyle = C.rulerMinor;
    for (let t = Math.ceil(t0 / minor) * minor; t <= t1; t += minor) { const x = Math.round(this.x(t)); cx.fillRect(x, y, 1, 2); }
  }

  drawPeaks(cx, W, ch, mid, half) {
    const lv = this.peaks.levels, sr = this.sr, spp = sr / this.pps; // samples per pixel
    let L = lv[0];
    for (const l of lv) if (l.bucket <= spp) L = l;
    const data = L.ch[Math.min(ch, L.ch.length - 1)], bucket = L.bucket, g = half * this.norm;
    cx.fillStyle = C.wave;
    if (spp >= bucket) {
      for (let x = 0; x < W; x++) {
        const s0 = (this.t0 + x / this.pps) * sr, s1 = s0 + spp;
        let i0 = Math.floor(s0 / bucket), i1 = Math.max(i0 + 1, Math.ceil(s1 / bucket));
        if (i0 >= L.n) break;
        if (i1 <= 0) continue;
        i0 = Math.max(0, i0); i1 = Math.min(L.n, i1);
        let lo = 1e9, hi = -1e9;
        for (let i = i0; i < i1; i++) { if (data.mn[i] < lo) lo = data.mn[i]; if (data.mx[i] > hi) hi = data.mx[i]; }
        const y0 = mid - hi * g, y1 = mid - lo * g;
        cx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
      }
    } else {
      // zoomed in past the finest level: one bar per bucket
      const pxPer = bucket / spp;
      const i0 = Math.max(0, Math.floor((this.t0 * sr) / bucket)), i1 = Math.min(L.n, Math.ceil(((this.t0 + this.visible) * sr) / bucket));
      for (let i = i0; i < i1; i++) {
        const x = this.x((i * bucket) / sr);
        const y0 = mid - data.mx[i] * g, y1 = mid - data.mn[i] * g;
        cx.fillRect(x, y0, Math.max(1, pxPer - 0.5), Math.max(1, y1 - y0));
      }
    }
  }

  drawOver(t) {
    const { cx, W, H } = fitCanvas(this.over);
    cx.clearRect(0, 0, W, H);
    if (!this.duration || !this.app.player.has()) return;
    const x = Math.round(this.x(t));
    if (x < -2 || x > W + 2) return;
    cx.fillStyle = C.playhead;
    cx.fillRect(x - 1, TOP, 2, H - TOP - TEXT);
    cx.beginPath(); cx.moveTo(x - 6, TOP); cx.lineTo(x + 6, TOP); cx.lineTo(x, TOP + 7); cx.fill();
    const yb = H - TEXT;
    cx.beginPath(); cx.moveTo(x - 6, yb); cx.lineTo(x + 6, yb); cx.lineTo(x, yb - 7); cx.fill();
  }

  // ------------------------------------------------------------ text notes
  renderTexts() {
    const box = this.textsEl;
    box.textContent = '';
    if (!this.duration) return;
    const t1 = this.t0 + this.visible;
    for (const n of this.app.doc.texts) {
      if (n.t < this.t0 - 60 || n.t > t1) continue;
      const el = document.createElement('div');
      el.className = 'tnote';
      el.textContent = n.text.split('\n')[0] || '…';
      el.title = n.text + '\n\nDrag to move, click to edit';
      el.style.left = Math.round(this.x(n.t)) + 'px';
      el.dataset.id = n.id;
      el.addEventListener('pointerdown', (e) => this.noteDown(e, n.id));
      box.appendChild(el);
    }
  }
  noteDown(e, id) {
    e.stopPropagation();
    if (e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const n = this.app.doc.text(id);
    const before = this.app.doc.begin(), x0 = e.clientX, t0 = n.t;
    let moved = false;
    const move = (ev) => {
      const dx = ev.clientX - x0;
      if (Math.abs(dx) > 3) moved = true;
      if (moved) { const t = clamp(t0 + dx / this.pps, 0, this.duration); n.t = t; el.style.left = Math.round(this.x(t)) + 'px'; }
    };
    const up = (ev) => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up);
      if (moved) this.app.doc.commit(before, 'text');
      else this.emit('edit-text', id, ev.clientX, ev.clientY);
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
  }

  // ----------------------------------------------------------- interaction
  local(e) { const r = this.el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  markerAt(x) {
    let best = null, bd = 6;
    for (const m of this.app.doc.markers) {
      const d = Math.abs(this.x(m.t) - x) - (m.type === 'S' ? 1.5 : m.type === 'M' ? 1 : 0);
      if (d < bd) { bd = d; best = m; }
    }
    return best;
  }
  onDown(e) {
    if (!this.duration || e.button !== 0 || e.target.closest('.tnote')) return;
    this.el.focus({ preventScroll: true });
    const { x, y } = this.local(e), zone = this.zoneAt(y), t = clamp(this.tAt(x), 0, this.duration);
    this.el.setPointerCapture(e.pointerId);
    if (zone === 'top') {
      const m = this.markerAt(x);
      if (m) { this.drag = { kind: 'marker', id: m.id, before: this.app.doc.begin(), x0: x, moved: false, cx: e.clientX, cy: e.clientY }; return; }
    }
    if (zone === 'text') { this.drag = null; return; }
    let anchor = t;
    if (e.shiftKey) {
      const cur = this.sel ? (Math.abs(t - this.sel.a) < Math.abs(t - this.sel.b) ? this.sel.b : this.sel.a) : this.app.player.time();
      anchor = cur;
      this.setSelection({ a: Math.min(anchor, t), b: Math.max(anchor, t) });
      this.drag = { kind: 'select', anchor, x0: x, moved: true };
      return;
    }
    this.drag = { kind: 'select', anchor, x0: x, moved: false };
  }
  onMove(e) {
    const dg = this.drag;
    if (!dg) return;
    const { x } = this.local(e), t = clamp(this.tAt(x), 0, this.duration);
    if (Math.abs(x - dg.x0) > 3) dg.moved = true;
    if (!dg.moved) return;
    if (dg.kind === 'marker') { this.app.doc.moveMarker(dg.id, t, true); return; }
    if (dg.kind === 'select') {
      this.setSelection({ a: Math.min(dg.anchor, t), b: Math.max(dg.anchor, t) }, true);
      // drag past an edge: scroll
      const W = this.W;
      if (x < 12) this.scrollBy(-this.visible * 0.02); else if (x > W - 12) this.scrollBy(this.visible * 0.02);
    }
  }
  onUp(e) {
    const dg = this.drag;
    this.drag = null;
    if (!dg) return;
    const { x } = this.local(e), t = clamp(this.tAt(x), 0, this.duration);
    if (dg.kind === 'marker') {
      if (dg.moved) this.app.doc.commit(dg.before, 'move');
      else this.emit('edit-marker', dg.id, dg.cx, dg.cy);
      return;
    }
    if (dg.kind === 'select') {
      if (dg.moved) this.emit('selection', this.sel, true);
      else { this.setSelection(null, true); this.emit('click', t); }
    }
  }
  onDouble(e) {
    if (!this.duration || e.target.closest('.tnote')) return;
    const { x, y } = this.local(e), zone = this.zoneAt(y), t = clamp(this.tAt(x), 0, this.duration);
    if (zone === 'top') { if (!this.markerAt(x)) this.emit('add-marker', t, e.clientX, e.clientY); return; }
    if (zone === 'text') { this.emit('add-text', t, e.clientX, e.clientY); return; }
    const r = this.app.doc.regionAround(t, this.duration);
    if (r) { this.setSelection({ a: r[0], b: r[1] }, true); this.emit('selection', this.sel, true); }
  }
  onContext(e) {
    const { x, y } = this.local(e);
    if (this.zoneAt(y) !== 'top') return;
    const m = this.markerAt(x);
    if (m) { e.preventDefault(); this.emit('edit-marker', m.id, e.clientX, e.clientY); }
  }
  onWheel(e) {
    if (!this.duration) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) { const { x } = this.local(e); this.zoom(Math.exp(-e.deltaY * 0.0022), this.tAt(x)); return; }
    const px = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    this.scrollBy((px * (e.deltaMode === 1 ? 16 : 1)) / this.pps);
  }
}

// ---------------------------------------------------------------- overview
export class Overview {
  constructor(el, app, view) {
    this.el = el; this.app = app; this.view = view; this.cv = el.querySelector('canvas');
    this.cache = null; this.dirty = true;
    new ResizeObserver(() => { this.cache = null; }).observe(el);
    app.doc.on('change', () => { this.dirty = true; });
    let dragging = false;
    const go = (e) => {
      const r = el.getBoundingClientRect(), d = view.duration;
      if (!d) return;
      view.centerOn(((e.clientX - r.left) / r.width) * d);
      view.followHold = performance.now() + 2500;
    };
    el.addEventListener('pointerdown', (e) => { if (!view.duration) return; dragging = true; el.setPointerCapture(e.pointerId); go(e); });
    el.addEventListener('pointermove', (e) => { if (dragging) go(e); });
    el.addEventListener('pointerup', () => { dragging = false; });
  }
  invalidate() { this.cache = null; }
  frame(t) {
    const { cx, W, H } = fitCanvas(this.cv);
    const v = this.view, d = v.duration;
    cx.fillStyle = C.ovBg; cx.fillRect(0, 0, W, H);
    if (!d) return;
    // peaks, cached as an image
    if (!this.cache || this.cache.w !== W || this.cache.peaks !== v.peaks || this.cache.colour !== C.ovPeak) {
      const off = document.createElement('canvas'); const dpr = window.devicePixelRatio || 1;
      off.width = Math.round(W * dpr); off.height = Math.round(H * dpr);
      const oc = off.getContext('2d'); oc.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (v.peaks) {
        const lv = v.peaks.levels; let L = lv[lv.length - 1];
        for (const l of lv) if (l.n >= W * 2) L = l;
        const per = L.n / W, mid = H / 2, g = (H / 2 - 3) * v.norm;
        oc.fillStyle = C.ovPeak;
        for (let x = 0; x < W; x++) {
          const i0 = Math.floor(x * per), i1 = Math.max(i0 + 1, Math.floor((x + 1) * per));
          let hi = 0;
          for (let i = i0; i < i1 && i < L.n; i++) for (const ch of L.ch) hi = Math.max(hi, ch.mx[i], -ch.mn[i]);
          oc.fillRect(x, mid - hi * g, 1, Math.max(1, 2 * hi * g));
        }
      } else {
        oc.fillStyle = C.ovMid; oc.fillRect(0, H / 2 - 1, W, 2);
      }
      this.cache = { w: W, img: off, peaks: v.peaks, colour: C.ovPeak };
    }
    cx.drawImage(this.cache.img, 0, 0, W, H);
    const X = (s) => (s / d) * W;
    if (v.sel) { cx.fillStyle = this.app.loopOn && this.app.player.loop ? C.ovLoop : C.ovSel; cx.fillRect(X(v.sel.a), 0, Math.max(2, X(v.sel.b) - X(v.sel.a)), H); }
    cx.fillStyle = C.sec;
    for (const m of this.app.doc.markers) if (m.type === 'S') cx.fillRect(Math.round(X(m.t)), 0, 2, H);
    // visible window
    const x0 = X(v.t0), w = Math.max(4, X(v.visible));
    cx.strokeStyle = C.ovView; cx.lineWidth = 1.5; cx.strokeRect(x0 + 0.75, 0.75, Math.min(w, W - x0) - 1.5, H - 1.5);
    if (this.app.player.has()) { cx.fillStyle = C.playhead; cx.fillRect(Math.round(X(t)) - 1, 0, 2, H); }
  }
}

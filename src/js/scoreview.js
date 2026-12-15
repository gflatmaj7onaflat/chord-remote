// The score strip: the transcription engraved by OpenSheetMusicDisplay (BSD-3, loaded the first time it's
// needed) on one long line that scrolls with playback, a playhead that moves through each bar in step with
// its notes, and a click on a bar to play from there. Also lays the score out on pages for printing.
// The line is engraved in stretches of CHUNK bars side by side: a browser won't draw a picture much wider
// than 32,000 pixels, which a long song on one line would pass.
import { TPB, beatPos, timeAt, toMusicXML } from './score.js';

const CHUNK = 24;

const UNIT = 10; // OSMD's unit, in pixels at zoom 1
let osmdLib = null;
export function loadOsmd() {
  if (window.opensheetmusicdisplay) return Promise.resolve(window.opensheetmusicdisplay);
  if (!osmdLib) {
    osmdLib = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/osmd.min.js';
      s.onload = () => (window.opensheetmusicdisplay ? resolve(window.opensheetmusicdisplay) : reject(new Error('the score engraver didn’t load')));
      s.onerror = () => { osmdLib = null; reject(new Error('the score engraver couldn’t be loaded')); };
      document.head.appendChild(s);
    });
  }
  return osmdLib;
}

const css = (name, fallback) => (getComputedStyle(document.documentElement).getPropertyValue(name) || '').trim() || fallback;

export function initScoreView(app, { view, sheet, head, onSeek, onLayout }) {
  const P = app.player;
  let sc = null, geo = null, follow = 0, rendering = null, lastX = -1, zoom = 0.9, lib = null;
  const parts = []; // [{ el, osmd, from, to }]

  const options = () => ({
    backend: 'svg', autoResize: false, drawTitle: false, drawSubtitle: false, drawComposer: false, drawLyricist: false,
    drawCredits: false, drawPartNames: false, drawMeasureNumbers: true, measureNumberInterval: 1, renderSingleHorizontalStaffline: true,
    autoBeam: false, disableCursor: true, tripletsBracketed: true, defaultFontFamily: 'Archivo, Arial, sans-serif',
    defaultColorMusic: css('--paper-ink', '#15213f'), pageBackgroundColor: '#00000000',
  });

  /** Engrave a score (from buildScore), CHUNK bars at a time, letting the page breathe in between. */
  async function show(score) {
    sc = score;
    lib = await loadOsmd();
    const job = rendering = {};
    const n = score.bars.length, want = Math.ceil(n / CHUNK);
    while (parts.length > want) { const p = parts.pop(); try { p.osmd.clear(); } catch (e) { /* drawn nothing */ } p.el.remove(); }
    geo = new Array(n).fill(null);
    for (let c = 0; c < want; c++) {
      if (c) await new Promise((r) => setTimeout(r, 0));
      if (rendering !== job) return;
      let p = parts[c];
      if (!p) { const el = document.createElement('div'); el.className = 'score-chunk'; sheet.insertBefore(el, head); p = parts[c] = { el, osmd: new lib.OpenSheetMusicDisplay(el, options()) }; }
      else p.osmd.setOptions(options());
      p.from = c * CHUNK; p.to = Math.min(n, p.from + CHUNK) - 1;
      await p.osmd.load(toMusicXML(score, { from: p.from, to: p.to }));
      if (rendering !== job) return;
      p.osmd.zoom = zoom;
      // stretches meet with little space between (each still starts with its clef, key and time)
      const R = p.osmd.EngravingRules;
      if (R) { R.PageRightMargin = c + 1 < want ? 0.5 : 3; R.PageLeftMargin = c ? 0.5 : 3; }
      p.osmd.render();
      measure(p);
      if (c === 0) { align(); lastX = -1; frame(P.time(), true); }
    }
    align();
    lastX = -1;
    frame(P.time(), true);
  }

  function clear() {
    rendering = null; sc = null; geo = null;
    for (const p of parts) { try { p.osmd.clear(); } catch (e) { /* drawn nothing */ } p.el.remove(); }
    parts.length = 0;
    head.hidden = true;
  }

  /** Where each bar of a stretch and each of its notes sits, from what OSMD drew. */
  function measure(p) {
    const k = UNIT * p.osmd.zoom;
    p.top = null;
    p.osmd.GraphicSheet.MeasureList.forEach((staves) => {
      const gm = staves && staves.find((m) => m);
      if (!gm) return;
      const i = p.from + gm.parentSourceMeasure.measureListIndex;
      if (p.top == null && gm.ParentStaffLine) p.top = gm.ParentStaffLine.PositionAndShape.AbsolutePosition.y * k;
      const x0 = gm.PositionAndShape.AbsolutePosition.x * k, x1 = x0 + gm.PositionAndShape.Size.width * k;
      const pts = new Map(); // whole notes from the bar's start → x, over all staves
      for (const m of staves) {
        if (!m) continue;
        for (const e of m.staffEntries || []) {
          const f = e.relInMeasureTimestamp ? e.relInMeasureTimestamp.RealValue : null;
          if (f == null) continue;
          const x = e.PositionAndShape.AbsolutePosition.x * k;
          if (!pts.has(f) || x < pts.get(f)) pts.set(f, x);
        }
      }
      geo[i] = { p, x0, x1, pts: [...pts].sort((a, b) => a[0] - b[0]) };
    });
  }
  /** Line the stretches' staves up (each sits as low as its own highest note needs), then place the bars. */
  function align() {
    const top = Math.max(0, ...parts.filter((p) => p.top != null).map((p) => p.top));
    for (const p of parts) p.el.style.marginTop = p.top != null ? Math.round(top - p.top) + 'px' : '0px';
    let h = 0;
    for (const p of parts) h = Math.max(h, p.el.offsetTop + p.el.offsetHeight);
    sheet.style.setProperty('--sheet-h', h + 'px');
    if (onLayout) onLayout(h);
  }
  /** A bar's place on the whole strip: its stretch's offset plus where OSMD put it. */
  function bar(i) {
    const g = geo && geo[i];
    if (!g) return null;
    const o = g.p.el.offsetLeft;
    return { x0: g.x0 + o, x1: g.x1 + o, pts: g.pts.map(([w, x]) => [w, x + o]) };
  }

  const beatWhole = () => (sc && sc.compound ? 3 / 8 : 1 / 4);
  /** Bar index and whole notes into it for time t, or null outside the score. */
  function locate(t) {
    if (!sc) return null;
    const pos = beatPos(sc.grid, t);
    for (let i = sc.bars.length - 1; i >= 0; i--) {
      const gb = sc.grid.bars[sc.start + i], from = gb.b0 + (i === 0 ? sc.pickup : 0);
      if (pos >= from) return pos <= gb.b0 + gb.beats + 1e-9 ? { i, w: (pos - from) * beatWhole() } : null;
    }
    return null;
  }
  function xAt(t) {
    const l = locate(t);
    const g = l && bar(l.i);
    if (!g) return null;
    const len = (sc.bars[l.i].beats - (l.i === 0 ? sc.pickup : 0)) * beatWhole();
    const pts = [[0, g.pts.length ? Math.min(g.pts[0][1], g.x0 + 0.35 * (g.x1 - g.x0)) : g.x0], ...g.pts.filter((p) => p[0] > 0), [len, g.x1]];
    for (let j = 0; j + 1 < pts.length; j++) {
      const [w0, x0] = pts[j], [w1, x1] = pts[j + 1];
      if (l.w <= w1 || j + 2 === pts.length) return x0 + (w1 > w0 ? ((Math.min(l.w, w1) - w0) / (w1 - w0)) * (x1 - x0) : 0);
    }
    return g.x0;
  }
  function timeAtX(x) {
    if (!geo || !sc) return null;
    let i = -1, g = null;
    for (let j = 0; j < geo.length && i < 0; j++) { const b = bar(j); if (b && x >= b.x0 && x < b.x1) { i = j; g = b; } }
    if (i < 0) return null;
    const len = (sc.bars[i].beats - (i === 0 ? sc.pickup : 0)) * beatWhole();
    const pts = [[0, g.pts.length ? Math.min(g.pts[0][1], g.x0 + 0.35 * (g.x1 - g.x0)) : g.x0], ...g.pts.filter((p) => p[0] > 0), [len, g.x1]];
    let w = 0;
    for (let j = 0; j + 1 < pts.length; j++) {
      const [w0, x0] = pts[j], [w1, x1] = pts[j + 1];
      if (x <= x1 || j + 2 === pts.length) { w = x1 > x0 ? w0 + ((Math.max(x0, Math.min(x, x1)) - x0) / (x1 - x0)) * (w1 - w0) : w0; break; }
    }
    // clicks land on the note under them: snap to the nearest note start when close
    const near = g.pts.reduce((best, p) => (Math.abs(p[1] - x) < Math.abs(best[1] - x) ? p : best), [w, Infinity]);
    if (Math.abs(near[1] - x) < 14) w = near[0];
    const gb = sc.grid.bars[sc.start + i];
    return timeAt(sc.grid, gb.b0 + (i === 0 ? sc.pickup : 0) + w / beatWhole());
  }

  /** Each animation frame: move the playhead, light the bar, keep it in view while playing. */
  function frame(t, force) {
    if (!sc || !geo || view.hidden) return;
    const x = xAt(t);
    if (x == null) { head.hidden = true; return; }
    if (!force && Math.abs(x - lastX) < 0.5) return;
    lastX = x;
    head.hidden = false;
    head.style.transform = `translateX(${x.toFixed(1)}px)`;
    if ((P.playing() || force) && performance.now() > follow) {
      const w = view.clientWidth, target = x - w * 0.3;
      if (x < view.scrollLeft + 40 || x > view.scrollLeft + w * 0.75 || force) view.scrollLeft = Math.max(0, target);
    }
  }

  // hands off the scrolling for a moment when it's moved by hand
  view.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && !e.shiftKey) { view.scrollLeft += e.deltaY; e.preventDefault(); }
    follow = performance.now() + 2500;
  }, { passive: false });
  view.addEventListener('pointerdown', () => { follow = performance.now() + 2500; });
  sheet.addEventListener('click', (e) => {
    const r = sheet.getBoundingClientRect();
    const t = timeAtX(e.clientX - r.left);
    if (t != null) { follow = 0; onSeek(Math.max(0, t)); }
  });

  function setZoom(z) {
    zoom = Math.max(0.5, Math.min(1.6, z));
    if (sc) show(sc).catch(() => {});
    return zoom;
  }

  /** Lay the score out on pages in el (for printing): returns when drawn. */
  async function pages(el, xml, { letter, title } = {}) {
    const lib = await loadOsmd();
    const o = new lib.OpenSheetMusicDisplay(el, {
      backend: 'svg', autoResize: false, drawTitle: !!title, drawSubtitle: false, drawComposer: false, drawCredits: true, drawPartNames: false,
      drawMeasureNumbers: true, measureNumberInterval: 1, drawMeasureNumbersOnlyAtSystemStart: true, autoBeam: false, disableCursor: true,
      tripletsBracketed: true, defaultFontFamily: 'Times New Roman, serif', pageFormat: letter ? 'Letter_P' : 'A4_P', pageBackgroundColor: '#FFFFFF',
    });
    await o.load(xml);
    o.render();
    return o;
  }

  return { show, clear, frame, setZoom, get zoom() { return zoom; }, pages, hasScore: () => !!sc, xAt, timeAtX, geometry: () => geo && geo.map((g, i) => bar(i)) };
}

export { TPB };

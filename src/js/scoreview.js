// The score strip: a score engraved by OpenSheetMusicDisplay (BSD-3, loaded the first time it's needed) on
// one long line that scrolls with playback, keeping the playhead in the middle, a playhead that moves through
// each bar in step with its notes, and a click on a bar to play from there. The score is drawn as tall as the
// strip: drag the strip's top edge and it grows or shrinks with it. Also lays a score out on pages for printing.
// The line is engraved in stretches of CHUNK bars side by side: a browser won't draw a picture much wider
// than 32,000 pixels, which a long song on one line would pass.
//
// What it shows is a "sheet": { n (measures), xml(from, to) (MusicXML of those measures as a score of their
// own), span(i) → { pos0, len, whole } (where measure i's written music lies on the grid, in beats, and its
// written length in whole notes), grid }. sheetOf() makes one from a transcription (js/score.js); an imported
// score (js/musicxml.js) makes its own.
import { TPB, beatPos, timeAt, toMusicXML } from './score.js';

const CHUNK = 24;
const UNIT = 10; // OSMD's unit, in pixels at zoom 1
const ZMIN = 0.3, ZMAX = 3;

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

/** A transcription (buildScore's result) as a sheet. */
export function sheetOf(sc) {
  const whole = sc.compound ? 3 / 8 : 1 / 4;
  return {
    n: sc.bars.length, grid: sc.grid,
    xml: (from, to) => toMusicXML(sc, { from, to }),
    span: (i) => {
      const gb = sc.grid.bars[sc.start + i], k0 = i === 0 ? sc.pickup : 0;
      return { pos0: gb.b0 + k0, len: gb.beats - k0, whole: (gb.beats - k0) * whole };
    },
  };
}

const css = (name, fallback) => (getComputedStyle(document.documentElement).getPropertyValue(name) || '').trim() || fallback;

/**
 * size(hz): the strip's height for a score hz pixels tall at zoom 1; it sets the strip to it and returns
 * the height there is to draw in. The score is zoomed to fill that.
 */
export function initScoreView(app, { view, sheet, head, onSeek, size }) {
  const P = app.player;
  let sh = null, geo = null, follow = 0, rendering = null, lastX = -1, zoom = 0.9, lib = null, hz = 0, contentH = 0;
  const parts = []; // [{ el, osmd, from, to, top }]

  const options = () => ({
    backend: 'svg', autoResize: false, drawTitle: false, drawSubtitle: false, drawComposer: false, drawLyricist: false,
    drawCredits: false, drawPartNames: false, drawMeasureNumbers: true, measureNumberInterval: 1, renderSingleHorizontalStaffline: true,
    autoBeam: false, disableCursor: true, tripletsBracketed: true, defaultFontFamily: 'Archivo, Arial, sans-serif',
    defaultColorMusic: css('--paper-ink', '#15213f'), pageBackgroundColor: '#00000000',
  });
  const targetZoom = () => {
    if (!hz || !size) return zoom;
    const avail = size(hz);
    return avail > 0 ? Math.max(ZMIN, Math.min(ZMAX, avail / hz)) : zoom;
  };
  const off = (z) => Math.abs(z - zoom) / zoom > 0.03;

  function draw(p, c, want) {
    p.osmd.zoom = zoom;
    // stretches meet with little space between (each still starts with its clef, key and time), and the
    // score sits close to the strip's top and bottom
    const R = p.osmd.EngravingRules;
    if (R) { R.PageRightMargin = c + 1 < want ? 0.5 : 3; R.PageLeftMargin = c ? 0.5 : 3; R.PageTopMargin = 1; R.PageBottomMargin = 1; }
    p.osmd.render();
    measure(p);
  }

  /** Engrave a sheet, CHUNK bars at a time, letting the page breathe in between. */
  async function show(s) {
    const keepT = centreTime(); // what's in the middle now stays there (unless it's playing: then the playhead is)
    sh = s;
    sheet.style.transform = '';
    lib = await loadOsmd();
    const job = rendering = {};
    const n = s.n, want = Math.ceil(n / CHUNK);
    while (parts.length > want) { const p = parts.pop(); try { p.osmd.clear(); } catch (e) { /* drawn nothing */ } p.el.remove(); }
    geo = new Array(n).fill(null);
    const settle = () => { align(); lastX = -1; if (keepT != null) centreOn(keepT); else frame(P.time(), true); };
    for (let c = 0; c < want; c++) {
      if (c) await new Promise((r) => setTimeout(r, 0));
      if (rendering !== job) return;
      let p = parts[c];
      if (!p) { const el = document.createElement('div'); el.className = 'score-chunk'; sheet.insertBefore(el, head); p = parts[c] = { el, osmd: new lib.OpenSheetMusicDisplay(el, options()) }; }
      else p.osmd.setOptions(options());
      p.from = c * CHUNK; p.to = Math.min(n, p.from + CHUNK) - 1;
      await p.osmd.load(s.xml(p.from, p.to));
      if (rendering !== job) return;
      draw(p, c, want);
      if (c === 0) {
        // the first stretch says how tall the score is: zoom it to the strip before drawing the rest
        hz = (p.el.offsetHeight || 0) / zoom;
        const z = targetZoom();
        if (off(z)) { zoom = z; draw(p, c, want); }
        settle();
      }
    }
    settle();
    // the other stretches can need more room above or below than the first: fit the whole of it
    if (rendering === job && off(targetZoom())) await refit();
  }

  /** Draw again at the strip's height (after a resize), without reading the score again. */
  async function refit() {
    if (!sh || !parts.length) return;
    sheet.style.transform = '';
    const z = targetZoom();
    if (!off(z)) { align(); frame(P.time(), false); return; }
    zoom = z;
    const job = rendering = {};
    const keepT = centreTime();
    for (let c = 0; c < parts.length; c++) {
      if (c) await new Promise((r) => setTimeout(r, 0));
      if (rendering !== job) return;
      draw(parts[c], c, parts.length);
      if (c === 0) align();
    }
    align();
    lastX = -1;
    if (keepT != null) centreOn(keepT); else frame(P.time(), true);
  }

  function clear() {
    rendering = null; sh = null; geo = null;
    for (const p of parts) { try { p.osmd.clear(); } catch (e) { /* drawn nothing */ } p.el.remove(); }
    parts.length = 0;
    head.hidden = true;
    sheet.style.transform = '';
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
      if (i < geo.length) geo[i] = { p, x0, x1, pts: [...pts].sort((a, b) => a[0] - b[0]) };
    });
  }
  /**
   * Line the stretches' staves up (each sits as low as its own highest note needs) and put the score in the
   * middle of the strip, up and down (and across, when it's shorter than the strip).
   */
  function align() {
    const drawn = parts.filter((p) => p.top != null);
    const top = Math.max(0, ...drawn.map((p) => p.top));
    const below = Math.max(0, ...drawn.map((p) => p.el.offsetHeight - p.top));
    contentH = top + below;
    if (contentH > 0) hz = contentH / zoom;
    const pad = Math.max(0, Math.floor((view.clientHeight - contentH) / 2));
    for (const p of parts) p.el.style.marginTop = (p.top != null ? Math.round(pad + top - p.top) : pad) + 'px';
    sheet.style.setProperty('--head-top', pad + 'px');
    sheet.style.setProperty('--head-h', Math.max(0, contentH) + 'px');
  }
  /** A bar's place on the whole strip: its stretch's offset plus where OSMD put it. */
  function bar(i) {
    const g = geo && geo[i];
    if (!g) return null;
    const o = g.p.el.offsetLeft;
    return { x0: g.x0 + o, x1: g.x1 + o, pts: g.pts.map(([w, x]) => [w, x + o]) };
  }

  /** Bar index and whole notes into it for time t, or null outside the score. */
  function locate(t) {
    if (!sh) return null;
    const pos = beatPos(sh.grid, t);
    for (let i = sh.n - 1; i >= 0; i--) {
      const s = sh.span(i);
      if (pos >= s.pos0 - 1e-9) return pos <= s.pos0 + s.len + 1e-9 && s.len > 0 ? { i, w: ((pos - s.pos0) / s.len) * s.whole } : null;
    }
    return null;
  }
  const anchors = (g, whole) => [[0, g.pts.length ? Math.min(g.pts[0][1], g.x0 + 0.35 * (g.x1 - g.x0)) : g.x0], ...g.pts.filter((p) => p[0] > 0 && p[0] < whole), [whole, g.x1]];
  function xAt(t) {
    const l = locate(t);
    const g = l && bar(l.i);
    if (!g) return null;
    const pts = anchors(g, sh.span(l.i).whole);
    for (let j = 0; j + 1 < pts.length; j++) {
      const [w0, x0] = pts[j], [w1, x1] = pts[j + 1];
      if (l.w <= w1 || j + 2 === pts.length) return x0 + (w1 > w0 ? ((Math.min(l.w, w1) - w0) / (w1 - w0)) * (x1 - x0) : 0);
    }
    return g.x0;
  }
  function timeAtX(x, snap = true) {
    if (!geo || !sh) return null;
    let i = -1, g = null;
    for (let j = 0; j < geo.length && i < 0; j++) { const b = bar(j); if (b && x >= b.x0 && x < b.x1) { i = j; g = b; } }
    if (i < 0) return null;
    const s = sh.span(i), pts = anchors(g, s.whole);
    let w = 0;
    for (let j = 0; j + 1 < pts.length; j++) {
      const [w0, x0] = pts[j], [w1, x1] = pts[j + 1];
      if (x <= x1 || j + 2 === pts.length) { w = x1 > x0 ? w0 + ((Math.max(x0, Math.min(x, x1)) - x0) / (x1 - x0)) * (w1 - w0) : w0; break; }
    }
    if (snap) {
      // clicks land on the note under them: snap to the nearest note start when close
      const near = g.pts.reduce((best, p) => (Math.abs(p[1] - x) < Math.abs(best[1] - x) ? p : best), [w, Infinity]);
      if (Math.abs(near[1] - x) < 14) w = near[0];
    }
    return timeAt(sh.grid, s.pos0 + (s.whole > 0 ? (w / s.whole) * s.len : 0));
  }
  /** The time at the middle of the strip, to keep it there through a redraw. */
  function centreTime() {
    if (!sh || !geo || !parts.length || P.playing()) return null;
    return timeAtX(view.scrollLeft + view.clientWidth / 2, false);
  }
  function centreOn(t) {
    const x = xAt(t);
    if (x != null) view.scrollLeft = Math.max(0, x - view.clientWidth / 2);
    frame(P.time(), false);
  }

  /** Each animation frame: move the playhead and keep it in the middle of the strip while playing. */
  function frame(t, force) {
    if (!sh || !geo || view.hidden) return;
    const x = xAt(t);
    if (x == null) { head.hidden = true; return; }
    if (!force && Math.abs(x - lastX) < 0.5) return;
    lastX = x;
    head.hidden = false;
    head.style.transform = `translateX(${x.toFixed(1)}px)`;
    if ((P.playing() || force) && performance.now() > follow) {
      const target = Math.max(0, Math.round(x - view.clientWidth / 2));
      if (Math.abs(view.scrollLeft - target) >= 1) view.scrollLeft = target;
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
    if (t != null) { follow = performance.now() + 1200; onSeek(Math.max(0, t)); }
  });

  /**
   * While the strip is dragged taller or shorter: the score drawn so far, scaled about the middle of what's
   * in view (dy: how far that middle moved down), until it's drawn again at the new size.
   */
  function preview(scale, dy = 0) {
    if (!sh) return;
    const live = scale && Math.abs(scale - 1) > 0.005;
    sheet.style.transformOrigin = `${Math.round(view.scrollLeft + view.clientWidth / 2)}px ${Math.round((view.clientHeight - dy * 2) / 2)}px`;
    sheet.style.transform = live ? `translateY(${dy.toFixed(1)}px) scale(${scale.toFixed(3)})` : '';
    head.hidden = live;
    if (!live) { lastX = -1; frame(P.time(), false); }
  }

  /** Lay the score out on pages in el (for printing): returns when drawn. */
  async function pages(el, xml, { letter, title } = {}) {
    const lib = await loadOsmd();
    const o = new lib.OpenSheetMusicDisplay(el, {
      backend: 'svg', autoResize: false, drawTitle: !!title, drawSubtitle: false, drawComposer: false, drawCredits: true, drawPartNames: true,
      drawMeasureNumbers: true, measureNumberInterval: 1, drawMeasureNumbersOnlyAtSystemStart: true, autoBeam: false, disableCursor: true,
      tripletsBracketed: true, defaultFontFamily: 'Times New Roman, serif', pageFormat: letter ? 'Letter_P' : 'A4_P', pageBackgroundColor: '#FFFFFF',
    });
    await o.load(xml);
    o.render();
    return o;
  }

  return {
    show, clear, frame, refit, preview, pages, hasScore: () => !!sh, xAt, timeAtX,
    get zoom() { return zoom; }, natural: () => hz, height: () => contentH,
    geometry: () => geo && geo.map((g, i) => bar(i)),
  };
}

export { TPB };

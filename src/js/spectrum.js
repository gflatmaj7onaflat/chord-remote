// The spectrum pane under the waveform: pitch strength over a piano keyboard, guessed notes and
// chord names for the selection (or around the playhead), and the whole-track piano roll.
import { C, onTheme } from './theme.js';
import { $, clamp, PC } from './util.js';
import { spectrum, findPeaks, guessNotes, guessChords, mtof, detectTuning } from './analysis.js';
import { RefTone } from './tone.js';

const LO = 21, HI = 96; // A0 .. C7
const isBlack = (m) => [1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12);
export const TRANSPOSE = [
  { id: 'C', semis: 0, label: 'Concert pitch' },
  { id: 'Bb', semis: 2, label: 'B♭ instruments (trumpet, tenor sax, clarinet)' },
  { id: 'Eb', semis: 9, label: 'E♭ instruments (alto and baritone sax)' },
  { id: 'F', semis: 7, label: 'F instruments (horn)' },
  { id: '8va', semis: 12, label: 'Guitar and bass as written (an octave up)' },
];

export function initSpectrum(app) {
  const S = app.S, P = app.player, pane = $('#spec'), cv = $('#specCanvas');
  const tone = new RefTone();
  let last = { key: '', at: 0 }, result = null, keys = null, hoverKey = null;

  const ref = () => 440 * Math.pow(2, -P.cents / 1200); // tuned recordings: analyse against the same grid you hear
  const tr = () => (TRANSPOSE.find((x) => x.id === S.transpose) || TRANSPOSE[0]).semis;
  const shown = (m) => m + P.semis + tr();
  const nm = (m) => PC[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  // guessed notes are spelled the way the chord is written (G♯ in E major)
  const spelled = (m) => { const names = result && result.chords.length ? result.chords[0].spell : PC; return names[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1); };

  // What the pane reads: while playing, the half second just heard; after a stop, still that half second (a
  // loop's selection read whole would add the notes of every other bar in it); a selection just made, until
  // it plays, whole; otherwise the half second from the playhead on
  let heldAt = null, freshSel = !!app.view.sel;
  P.on('state', () => { if (P.playing()) { heldAt = null; freshSel = false; } else heldAt = P.time(); });
  app.on('selection', () => { heldAt = null; freshSel = !!app.view.sel; });
  function heard(t) {
    const L = P.loop;
    if (L && t >= L.a && t - 0.5 < L.a) {
      if (t - L.a >= 0.2) return [L.a, t];         // the loop's start, not what lies before it and was never heard
      return [Math.max(L.a, L.b - 0.5), L.b];       // it has only just wrapped: its end is what's still ringing
    }
    return [Math.max(0, t - 0.5), t];
  }
  function region() {
    const t = P.time(), sel = app.view.sel;
    if (P.playing()) { const [t0, t1] = heard(t); return { t0, t1, label: 'while playing: the last half second', live: true }; }
    if (heldAt != null && Math.abs(t - heldAt) < 1e-3) { const [t0, t1] = heard(t); return { t0, t1, label: 'the last half second before the stop' }; }
    if (sel && freshSel) {
      const len = sel.b - sel.a;
      return len <= 12 ? { t0: sel.a, t1: sel.b, label: `the selection (${len.toFixed(2)} s)` } : { t0: sel.a, t1: sel.a + 12, label: 'the first 12 s of the selection' };
    }
    return { t0: t, t1: t + 0.5, label: 'half a second at the playhead' };
  }

  // PP Kyoto has no condensed width, so a long name like B♭maj7♯11/A is set smaller rather than wrapped
  const chordEl = $('#specChord');
  function setChord(text) {
    chordEl.textContent = text;
    chordEl.style.fontSize = '';
    const w = chordEl.clientWidth, need = chordEl.scrollWidth;
    if (w && need > w) chordEl.style.fontSize = Math.max(24, Math.floor(parseFloat(getComputedStyle(chordEl).fontSize) * w / need)) + 'px';
  }
  if (document.fonts) document.fonts.ready.then(() => setChord(chordEl.textContent));

  const source = () => (app.analysisNow ? app.analysisNow() : app.analysis);
  function analyse(now) {
    if (pane.hidden) return;
    const a = source();
    if (!a || P.kind !== 'audio') {
      if (result !== null) { result = null; draw(); }
      setChord('–');
      $('#specAlt').textContent = '';
      $('#specNotes').textContent = '';
      $('#specSrc').textContent = P.kind === 'yt' ? 'YouTube doesn’t share its audio, so there’s nothing to analyse. Open the recording as a file.' : P.has() ? 'Simple mode can’t analyse this file.' : 'Open a recording to see its notes.';
      return;
    }
    const r = region();
    const key = `${r.t0.toFixed(3)}|${r.t1.toFixed(3)}|${P.semis}|${P.cents}|${S.transpose}|${a === app.analysis ? 'mix' : app.stems.mix.listen}`;
    if (key === last.key || (r.live && now - last.at < 110)) return;
    last = { key, at: now };
    const sp = spectrum(a.data, a.sr, r.t0, r.t1);
    if (!sp || sp.max < 1e-4) { result = { sp: null, notes: [], chords: [], label: r.label }; }
    else {
      const notes = guessNotes(findPeaks(sp), ref());
      result = { sp, notes, chords: guessChords(notes, P.semis + tr()), label: r.label };
    }
    const c = result.chords;
    setChord(c.length ? c[0].name : '–');
    $('#specAlt').textContent = c.length > 1 && !c[0].single ? 'or ' + c.slice(1, 4).map((x) => x.name).join(', ') : '';
    $('#specNotes').textContent = result.notes.map((n) => spelled(shown(n.midi))).join('  ');
    const stem = a !== app.analysis ? app.stems.mix.listen : '';
    $('#specSrc').textContent = 'From ' + (stem ? `the ${stem} stem, ` : '') + result.label + (tr() ? ', named for ' + TRANSPOSE.find((x) => x.id === S.transpose).label.split(' (')[0] : '');
    draw();
  }

  // ---------------------------------------------------------- keyboard
  function layout(W) {
    const whites = [];
    for (let m = LO; m <= HI; m++) if (!isBlack(m)) whites.push(m);
    const ww = W / whites.length, cx = {};
    whites.forEach((m, i) => { cx[m] = (i + 0.5) * ww; });
    for (let m = LO; m <= HI; m++) if (isBlack(m)) cx[m] = (cx[m - 1] + cx[m + 1]) / 2;
    return { ww, cx, whites };
  }
  function midiAtX(x, L) {
    for (let m = LO; m < HI; m++) if (x >= L.cx[m] && x <= L.cx[m + 1]) return m + (x - L.cx[m]) / (L.cx[m + 1] - L.cx[m]);
    return x < L.cx[LO] ? LO : HI;
  }

  onTheme(() => draw());
  function draw() {
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const cx = cv.getContext('2d');
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx.clearRect(0, 0, W, H);
    const KH = Math.min(58, Math.round(H * 0.42)), top = 6, gy = H - KH;
    const L = layout(W);
    keys = { L, KH, gy };
    // spectrum
    if (result && result.sp) {
      const { mag, binHz, max } = result.sp;
      cx.beginPath(); cx.moveTo(0, gy);
      for (let x = 0; x < W; x++) {
        const m0 = midiAtX(x - 0.5, L), m1 = midiAtX(x + 0.5, L);
        const b0 = Math.max(1, Math.floor(mtof(m0, ref()) / binHz)), b1 = Math.min(mag.length - 1, Math.ceil(mtof(m1, ref()) / binHz));
        let v = 0;
        for (let b = b0; b <= b1; b++) if (mag[b] > v) v = mag[b];
        const db = clamp(20 * Math.log10(v / max + 1e-9), -60, 0);
        cx.lineTo(x, gy - 2 - ((db + 60) / 60) * (gy - top - 4));
      }
      cx.lineTo(W, gy); cx.closePath();
      cx.fillStyle = C.specFill; cx.fill();
      cx.strokeStyle = C.specLine; cx.lineWidth = 1.2; cx.stroke();
    }
    // keys
    const on = new Set(result ? result.notes.map((n) => n.midi + P.semis) : []);
    for (const m of L.whites) {
      const x = L.cx[m] - L.ww / 2;
      cx.fillStyle = on.has(m) ? C.keyWOn : m === hoverKey ? C.keyWHover : C.keyW;
      cx.fillRect(Math.round(x) + 0.5, gy, Math.max(1, Math.round(L.ww) - 1), KH);
      if (m % 12 === 0 && L.ww > 9) { cx.fillStyle = C.keyLabel; cx.font = `600 ${L.ww > 16 ? 10 : 8}px "Archivo", sans-serif`; cx.textAlign = 'center'; cx.fillText(nm(m + tr()).replace('♭', 'b'), L.cx[m], gy + KH - 5); }
    }
    for (let m = LO; m <= HI; m++) {
      if (!isBlack(m)) continue;
      const bw = L.ww * 0.62;
      cx.fillStyle = on.has(m) ? C.keyBOn : m === hoverKey ? C.keyBHover : C.keyB;
      cx.fillRect(L.cx[m] - bw / 2, gy, bw, KH * 0.6);
    }
    // guessed notes: a red dot on the key and its name above
    cx.textAlign = 'center'; cx.font = '700 11px "Archivo", sans-serif';
    for (const m of on) {
      if (m < LO || m > HI) continue;
      const y = isBlack(m) ? gy + KH * 0.6 - 9 : gy + KH - 20;
      cx.fillStyle = C.dot; cx.beginPath(); cx.arc(L.cx[m], y, Math.min(5, L.ww * 0.3), 0, 7); cx.fill();
      cx.fillStyle = C.noteName; cx.fillText(spelled(m + tr()), L.cx[m], gy - 6);
    }
    cx.textAlign = 'left';
  }

  function keyAt(e) {
    if (!keys) return null;
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (y < keys.gy) return null;
    const { L, KH, gy } = keys;
    if (y < gy + KH * 0.6) for (let m = LO; m <= HI; m++) if (isBlack(m) && Math.abs(x - L.cx[m]) < L.ww * 0.31) return m;
    for (const m of L.whites) if (Math.abs(x - L.cx[m]) <= L.ww / 2) return m;
    return null;
  }
  cv.addEventListener('pointerdown', (e) => {
    const m = keyAt(e);
    if (m == null) return;
    tone.pluck(mtof(m, (+S.refA4 || 440)));
    hoverKey = m; draw();
    setTimeout(() => { hoverKey = null; draw(); }, 220);
  });
  cv.title = 'Click a key to hear that note';
  new ResizeObserver(() => draw()).observe(cv);

  // ------------------------------------------------------- pane toggle
  function setVisible(on) {
    S.showSpectrum = !!on; app.save();
    pane.hidden = !on;
    $('#tSpec').setAttribute('aria-pressed', String(!!on));
    last.key = '';
    if (on) { analyse(performance.now()); requestAnimationFrame(draw); }
    app.view.dirty = true;
  }
  $('#tSpec').addEventListener('click', () => setVisible(pane.hidden));
  setVisible(!!S.showSpectrum);

  // --------------------------------------------------------- piano roll
  let job = null;
  function startRoll() {
    const a = source();
    if (!a || app.roll || job) return;
    const id = Math.random();
    const w = new Worker(URL.createObjectURL(new Blob([__NOTES_WORKER__], { type: 'text/javascript' })));
    job = { w, id, progress: 0, media: app.media, a };
    const copy = a.data.slice();
    w.onmessage = (e) => {
      const d = e.data;
      if (!job || d.id !== job.id) return;
      if (d.progress != null) { job.progress = d.progress; app.view.dirty = true; return; }
      if (d.done) {
        let lo = 127, hi = 0;
        for (const f of d.frames) for (const [m] of f) { if (m < lo) lo = m; if (m > hi) hi = m; }
        if (lo > hi) { lo = 40; hi = 64; }
        if (hi - lo < 14) { const c = Math.round((lo + hi) / 2); lo = c - 7; hi = c + 7; }
        if (job.media === app.media && job.a === source()) app.roll = { frames: d.frames, hop: d.hop, offset: d.offset, lo: lo - 1, hi: hi + 1, ref: ref() };
        w.terminate(); job = null; app.view.dirty = true;
      }
    };
    w.postMessage({ id, data: copy, sr: a.sr, ref: ref(), hop: 0.05 }, [copy.buffer]);
  }
  function stopRoll() { if (job) { job.w.terminate(); job = null; } }
  function setRoll(on) {
    S.showRoll = !!on; app.save();
    $('#tRoll').setAttribute('aria-pressed', String(!!on));
    if (on) startRoll();
    app.view.dirty = true;
  }
  $('#tRoll').addEventListener('click', () => setRoll(!S.showRoll));
  app.rollProgress = () => (job ? job.progress : null);
  P.on('media', () => {
    stopRoll(); app.roll = null; last.key = '';
    const can = P.kind === 'audio' || !P.b;
    for (const id of ['#tSpec', '#tRoll']) { const b = $(id); b.disabled = !can; b.title = can ? b.dataset.title : 'Needs the recording’s audio: open it as a file'; }
    if (S.showRoll && P.kind === 'audio') setTimeout(startRoll, 50);
  });
  for (const id of ['#tSpec', '#tRoll']) $(id).dataset.title = $(id).title;
  // the notes come from another stem (or the whole mix again): look again, and redo the piano roll
  const again = () => { last.key = ''; stopRoll(); app.roll = null; app.view.dirty = true; if (S.showRoll && P.kind === 'audio') setTimeout(startRoll, 50); };
  app.on('analysisSource', again);
  setRoll(!!S.showRoll);

  // ----------------------------------------------------- tuning detection
  $('#findTuning').addEventListener('click', () => {
    const a = source(), out = $('#tuneResult');
    if (!a || P.kind !== 'audio') { out.textContent = 'Open the recording as a file to measure its tuning.'; return; }
    const sel = app.view.sel;
    const t0 = sel ? sel.a : 0, t1 = sel ? sel.b : a.data.length / a.sr;
    const r = detectTuning(a.data, a.sr, t0, t1, 440);
    if (!r || r.confidence < 0.25) { out.textContent = 'Couldn’t pin down the tuning: try selecting a passage with clear, sustained notes.'; return; }
    const c = Math.round(r.cents);
    out.innerHTML = Math.abs(c) < 3 ? 'The recording is in tune with A = 440.'
      : `The recording is ${Math.abs(c)} cents ${c > 0 ? 'sharp' : 'flat'} of A = 440 (A = ${(440 * Math.pow(2, c / 1200)).toFixed(1)} Hz). <button type="button" id="applyTuning">Play it at A = 440</button>`;
    const b = $('#applyTuning');
    if (b) b.onclick = () => { P.setPitch(P.semis, clamp(-c, -50, 50)); out.textContent = `Fine tuning set to ${-c > 0 ? '+' : ''}${-c} cents, so it now plays at A = 440.`; };
  });
  const trSel = $('#transpose');
  trSel.innerHTML = TRANSPOSE.map((t) => `<option value="${t.id}">${t.label}</option>`).join('');
  trSel.value = S.transpose || 'C';
  trSel.addEventListener('change', () => { S.transpose = trSel.value; app.save(); last.key = ''; });

  return { frame: analyse, draw, tone };
}

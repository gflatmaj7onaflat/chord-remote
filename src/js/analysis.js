// Note and chord guessing for recorded audio (Transcribe!'s spectrum, note guess and chord guess).
// Works on the mono analysis copy made when a file is opened. Also used inside the piano-roll worker.
const CR = require('../engine.js');

const ffts = {}, hanns = {};
const fft = (n) => ffts[n] || (ffts[n] = CR.makeFFT(n));
function hann(n) {
  if (hanns[n]) return hanns[n];
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return (hanns[n] = w);
}
export const mtof = (m, ref = 440) => ref * Math.pow(2, (m - 69) / 12);
export const ftom = (f, ref = 440) => 69 + 12 * Math.log2(f / ref);

/** Average magnitude spectrum of data[t0..t1] (Welch, Hann, zero-padded to N). */
export function spectrum(data, sr, t0, t1, N = 16384, maxFrames = 12) {
  const i0 = Math.max(0, Math.floor(t0 * sr)), i1 = Math.min(data.length, Math.ceil(t1 * sr));
  const len = i1 - i0;
  if (len < 256) return null;
  const seg = Math.min(len, N);
  const starts = [];
  if (len <= N) starts.push(i0);
  else {
    const count = Math.min(maxFrames, Math.floor((len - seg) / (seg / 2)) + 1);
    for (let k = 0; k < count; k++) starts.push(i0 + Math.round((k * (len - seg)) / Math.max(1, count - 1)));
  }
  const re = new Float64Array(N), im = new Float64Array(N), acc = new Float64Array(N / 2);
  const w = hann(seg), F = fft(N);
  for (const s of starts) {
    re.fill(0); im.fill(0);
    for (let i = 0; i < seg; i++) re[i] = data[s + i] * w[i];
    F.forward(re, im);
    for (let k = 0; k < N / 2; k++) acc[k] += Math.hypot(re[k], im[k]);
  }
  const mag = new Float32Array(N / 2);
  let max = 1e-12;
  // scale so a full-scale sine reads 1.0
  const scale = 4 / seg / starts.length;
  for (let k = 0; k < N / 2; k++) { mag[k] = acc[k] * scale; if (mag[k] > max) max = mag[k]; }
  return { mag, binHz: sr / N, max, seg, N, seconds: seg / sr };
}

/** Spectral peaks with interpolated frequency and amplitude, side lobes of stronger peaks removed. */
export function findPeaks(sp, rel = 0.003, fmin = 25, fmax = 6000) {
  const { mag, binHz, max, seg, N } = sp;
  const r = Math.max(2, Math.ceil((2 * N) / seg)); // half a Hann main lobe, in padded bins
  const thr = Math.max(max * rel, 2e-4);
  const out = [];
  const k1 = Math.min(mag.length - r - 1, Math.floor(fmax / binHz));
  for (let k = Math.max(r + 1, Math.ceil(fmin / binHz)); k < k1; k++) {
    const v = mag[k];
    if (v < thr || v < mag[k - 1] || v <= mag[k + 1]) continue;
    let top = true;
    for (let j = k - r; j <= k + r; j++) if (mag[j] > v) { top = false; break; }
    if (!top) continue;
    const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(v), c = Math.log(mag[k + 1] + 1e-12);
    const den = a - 2 * b + c;
    const d = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
    out.push({ f: (k + d) * binHz, a: Math.exp(b - 0.25 * (a - c) * d) });
  }
  return out;
}

function nearest(peaks, f, cents) {
  // peaks sorted by f: binary search, then look around
  let lo = 0, hi = peaks.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (peaks[mid].f < f) lo = mid + 1; else hi = mid; }
  let best = null, ba = 0;
  for (let i = Math.max(0, lo - 2); i <= Math.min(peaks.length - 1, lo + 2); i++) {
    const p = peaks[i];
    if (Math.abs(1200 * Math.log2(p.f / f)) <= cents && p.a > ba) { ba = p.a; best = p; }
  }
  return best;
}

/** Harmonic sieve with cancellation: the strongest note explaining the peaks, remove it, repeat. */
export function guessNotes(peaks, ref = 440, opts = {}) {
  const lo = opts.lo || 24, hi = opts.hi || 96, maxNotes = opts.maxNotes || 6, H = 10;
  const P = peaks.map((p) => ({ f: p.f, a: p.a }));
  const notes = [];
  let first = 0;
  const amp = (f, h) => { const p = nearest(P, f, h > 5 ? 60 : 40); return p ? p.a : 0; };
  for (let iter = 0; iter < maxNotes; iter++) {
    let best = null;
    for (let m = lo; m <= hi; m++) {
      if (notes.some((n) => n.midi === m)) continue;
      const f0 = mtof(m, ref);
      const a1 = amp(f0, 1);
      if (!a1) continue;
      let s = 0, top4 = 0;
      const amps = [0];
      for (let h = 1; h <= H; h++) {
        const a = amp(h * f0, h);
        amps.push(a);
        if (h <= 4 && a > top4) top4 = a;
        s += a / Math.sqrt(h);
      }
      if (a1 < 0.12 * top4) continue; // a weak "fundamental" under strong harmonics is usually a note an octave up
      // sitting on a lower note's 2nd, 3rd or 4th harmonic: leftovers of that note look like this, so ask for more
      const overtone = notes.some((n) => [12, 19, 24].includes(m - n.midi));
      if (first && s < (overtone ? 0.3 : 0.16) * first) continue;
      if (!best || s > best.s) best = { m, s, a1, amps };
    }
    if (!best || best.s < 0.002) break;
    if (!first) first = best.s;
    notes.push({ midi: best.m, strength: best.s });
    // Take this note's partials out. A partial far stronger than its neighbours is shared with another
    // note: remove only this note's likely share (the neighbours' level), so the other note survives.
    const f0 = mtof(best.m, ref), A0 = best.amps;
    for (let h = 1; h <= H; h++) {
      const p = nearest(P, h * f0, h > 5 ? 60 : 40);
      if (!p) continue;
      const nb = h === 1 ? Math.min(A0[1], A0[2] || A0[1]) : h === H ? A0[h - 1] : 0.5 * (A0[h - 1] + A0[h + 1]);
      const own = Math.max(nb, h === 1 ? 0 : A0[1] / (2 * h));
      p.a = h > 1 ? Math.max(0, p.a - 1.15 * own) : 0;
    }
  }
  for (const n of notes) n.strength /= first || 1;
  return notes.sort((a, b) => a.midi - b.midi);
}

const PCS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const CHORDS = [
  ['', [0, 4, 7]], ['m', [0, 3, 7]], ['5', [0, 7]], ['°', [0, 3, 6]], ['+', [0, 4, 8]], ['sus2', [0, 2, 7]], ['sus4', [0, 5, 7]],
  ['6', [0, 4, 7, 9]], ['m6', [0, 3, 7, 9]], ['7', [0, 4, 7, 10]], ['maj7', [0, 4, 7, 11]], ['m7', [0, 3, 7, 10]], ['m(maj7)', [0, 3, 7, 11]],
  ['m7♭5', [0, 3, 6, 10]], ['°7', [0, 3, 6, 9]], ['7sus4', [0, 5, 7, 10]], ['7♯5', [0, 4, 8, 10]], ['7♭5', [0, 4, 6, 10]],
  ['add9', [0, 2, 4, 7]], ['m(add9)', [0, 2, 3, 7]], ['6/9', [0, 2, 4, 7, 9]], ['9', [0, 2, 4, 7, 10]], ['maj9', [0, 2, 4, 7, 11]],
  ['m9', [0, 2, 3, 7, 10]], ['7♭9', [0, 1, 4, 7, 10]], ['7♯9', [0, 3, 4, 7, 10]], ['11', [0, 2, 5, 7, 10]], ['m11', [0, 2, 3, 5, 7, 10]],
  ['13', [0, 2, 4, 7, 9, 10]], ['maj7♯11', [0, 4, 6, 7, 11]],
];

/** Chord names for a set of guessed notes, best first. tr: semitones added to every name (transposing instruments). */
// Spelling: a chord's notes are named the way the chord is written (G♯ in E major, A♭ in F minor),
// and the root gets whichever of its two names makes the chord simplest to read (D♭ major, C♯ minor).
const LETTERS = 'CDEFGAB', LETTER_PC = [0, 2, 4, 5, 7, 9, 11], ACC = ['𝄫', '♭', '', '♯', '𝄪'];
const ROOTS = [['C'], ['C♯', 'D♭'], ['D'], ['E♭', 'D♯'], ['E'], ['F'], ['F♯', 'G♭'], ['G'], ['A♭', 'G♯'], ['A'], ['B♭', 'A♯'], ['B']];
const CHORD_STEP = [0, 1, 1, 2, 2, 3, 4, 4, 4, 5, 6, 6]; // semitones above the root -> letters above it (♭9 9 ♭3 3 11 ♭5 5 ♯5 6 ♭7 7)
const OTHER_STEP = [0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6]; // notes outside the chord: ♭2 2 ♭3 3 4 ♯4 5 ♭6 6 ♭7 7
const STEP_FIX = { '7♯9': { 3: 1 }, 'maj7♯11': { 6: 3 } };
const AWKWARD = /^(E♯|B♯|F♭|C♭)$/;
function spellAbove(root, semis, step) {
  const L = LETTERS.indexOf(root[0]), rootPc = (LETTER_PC[L] + (root.includes('♯') ? 1 : root.includes('♭') ? -1 : 0) + 12) % 12;
  const letter = (L + step) % 7, acc = ((((rootPc + semis - LETTER_PC[letter]) % 12) + 18) % 12) - 6;
  return Math.abs(acc) > 2 ? null : LETTERS[letter] + ACC[acc + 2];
}
/** Names for all twelve pitch classes (indexed by pitch class) in the context of a chord. */
export function spellChord(rootPc, suffix, iv) {
  const fix = STEP_FIX[suffix] || {};
  const tones = (root) => iv.map((i) => spellAbove(root, i, fix[i] != null ? fix[i] : CHORD_STEP[i]));
  const cost = (names) => names.reduce((c, n) => c + (!n ? 10 : (n.match(/[♯♭]/g) || []).length + (/𝄫|𝄪/.test(n) ? 3 : 0) + (AWKWARD.test(n) ? 1.5 : 0)), 0);
  const cands = ROOTS[rootPc];
  let root = cands[0], best = cost(tones(root));
  for (const c of cands.slice(1)) { const k = cost(tones(c)); if (k < best) { best = k; root = c; } }
  const names = PCS.slice(), inChord = tones(root);
  for (let pc = 0; pc < 12; pc++) {
    const semis = (pc - rootPc + 12) % 12, k = iv.indexOf(semis);
    const n = k >= 0 ? inChord[k] : spellAbove(root, semis, OTHER_STEP[semis]);
    if (n && !/𝄫|𝄪/.test(n) && (k >= 0 || !AWKWARD.test(n))) names[pc] = n;
  }
  names[rootPc] = root;
  return names;
}

export function guessChords(notes, tr = 0) {
  if (!notes.length) return [];
  const shift = (pc) => (((pc + tr) % 12) + 12) % 12;
  const lowest = notes[0].midi;
  if (notes.length === 1) return [{ name: PCS[shift(lowest % 12)], score: 1, single: true, spell: PCS.slice() }];
  const w = new Array(12).fill(0);
  for (const n of notes) w[n.midi % 12] += 0.35 + n.strength;
  const tot = w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < 12; i++) w[i] /= tot;
  const bass = lowest % 12;
  const out = [];
  for (let r = 0; r < 12; r++) {
    for (const [suffix, iv] of CHORDS) {
      let inside = 0, missing = 0;
      for (const i of iv) {
        const v = w[(r + i) % 12];
        inside += v;
        if (v < 0.02) missing += i === 7 ? 0.4 : i === 0 ? 1.5 : 1;
      }
      // a plain triad over a foreign bass note is a slash chord (F/G): the bass is accounted for
      const slash = iv.length === 3 && suffix.length <= 4 && !iv.some((i) => (r + i) % 12 === bass);
      if (slash) inside += w[bass];
      const score = inside - 0.9 * (1 - inside) - 0.12 * missing - 0.015 * iv.length + (bass === r ? 0.1 : 0);
      out.push({ r, suffix, iv, score });
    }
  }
  out.sort((a, b) => b.score - a.score);
  const seen = new Set(), res = [];
  for (const c of out) {
    const spell = spellChord(shift(c.r), c.suffix, c.iv);
    const name = spell[shift(c.r)] + c.suffix + (bass !== c.r ? '/' + spell[shift(bass)] : '');
    if (seen.has(name)) continue;
    seen.add(name); res.push({ name, score: c.score, spell });
    if (res.length === 4) break;
  }
  return res;
}

/** How far the recording sits from A = ref, in cents (positive: sharp). */
export function detectTuning(data, sr, t0, t1, ref = 440) {
  const N = 16384, seg = N, frames = 30;
  const i0 = Math.max(0, Math.floor(t0 * sr)), i1 = Math.min(data.length, Math.floor(t1 * sr));
  if (i1 - i0 < seg) return null;
  let C = 0, S = 0, W = 0;
  for (let k = 0; k < frames; k++) {
    const s = i0 + Math.round((k * (i1 - i0 - seg)) / Math.max(1, frames - 1));
    const sp = spectrum(data, sr, s / sr, (s + seg) / sr, N, 1);
    if (!sp || sp.max < 1e-3) continue;
    for (const p of findPeaks(sp, 0.03, 60, 2500)) {
      const dev = 1200 * Math.log2(p.f / ref);
      const frac = ((dev % 100) + 150) % 100 - 50;
      const th = (2 * Math.PI * frac) / 100, wt = p.a;
      C += wt * Math.cos(th); S += wt * Math.sin(th); W += wt;
    }
  }
  if (!W) return null;
  return { cents: (Math.atan2(S, C) / (2 * Math.PI)) * 100, confidence: Math.hypot(C, S) / W };
}

/** Guessed notes every `hop` seconds over the whole recording (for the piano roll). */
export function noteFrames(data, sr, ref, hop, onProgress) {
  const N = 8192, seg = Math.min(N, Math.round(0.37 * sr));
  const n = Math.max(0, Math.floor((data.length - seg) / (hop * sr)) + 1);
  const frames = new Array(n);
  for (let i = 0; i < n; i++) {
    const s = Math.round(i * hop * sr);
    const sp = spectrum(data, sr, s / sr, (s + seg) / sr, N, 1);
    frames[i] = sp && sp.max > 2e-3 ? guessNotes(findPeaks(sp, 0.01, 30, 5000), ref, { maxNotes: 5 }).map((x) => [x.midi, +x.strength.toFixed(2)]) : [];
    if (onProgress && i % 50 === 49) onProgress(i / n, frames);
  }
  // a note heard in one frame only is almost always a stray overtone: drop it
  const has = (i, m) => i >= 0 && i < n && frames[i].some((x) => x[0] === m);
  const clean = frames.map((f, i) => f.filter(([m]) => has(i - 1, m) || has(i + 1, m)));
  return { frames: clean, hop, offset: seg / sr / 2 };
}

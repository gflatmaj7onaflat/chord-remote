// From timed notes and the bar markers to notation. The bars (measure and section markers, with their
// beats) are the grid: each note's start and end become positions in beats, rounded to the sixteenths of
// their beat, or to its triplets where those fit the playing clearly better. The notes are then laid out
// bar by bar as chords with ties, rests, triplet groups and beams, spelled in a key, and written out as
// MusicXML (for the score view and for notation programs) and as MIDI with a tempo map that keeps it in
// time with the recording. Pure functions, no DOM: test/score.mjs runs them in Node.

export const TPB = 12; // ticks per beat: sixteenths (3) and triplet eighths (4) both fit

// ------------------------------------------------------------------ instruments
// written = sounding + chromatic (transposing instruments); clefs: G, F, G8 (treble 8vb), F8 (bass 8vb)
export const INSTRUMENTS = [
  { id: 'auto', label: 'Automatic', single: false, program: 0 },
  { id: 'piano', label: 'Piano', clefs: ['G', 'F'], range: [21, 108], single: false, program: 0 },
  { id: 'guitar', label: 'Guitar', clefs: ['G8'], range: [35, 88], single: false, program: 25 },
  { id: 'bass', label: 'Bass', clefs: ['F8'], range: [23, 67], single: true, line: 'low', program: 33 },
  { id: 'treble', label: 'Voice, flute, violin… (treble clef)', clefs: ['G'], range: [48, 105], single: true, line: 'high', program: 73 },
  { id: 'lowclef', label: 'Cello, trombone, bassoon… (bass clef)', clefs: ['F'], range: [28, 76], single: true, line: 'low', program: 42 },
  { id: 'bb', label: 'B♭ trumpet, clarinet', clefs: ['G'], range: [50, 89], single: true, line: 'high', program: 56, transpose: { chromatic: 2, diatonic: 1, fifths: 2 } },
  { id: 'tenor', label: 'B♭ tenor sax', clefs: ['G'], range: [44, 77], single: true, line: 'high', program: 66, transpose: { chromatic: 14, diatonic: 8, fifths: 2 } },
  { id: 'alto', label: 'E♭ alto sax', clefs: ['G'], range: [49, 82], single: true, line: 'high', program: 65, transpose: { chromatic: 9, diatonic: 5, fifths: 3 } },
  { id: 'bari', label: 'E♭ baritone sax', clefs: ['G'], range: [36, 70], single: true, line: 'low', program: 67, transpose: { chromatic: 21, diatonic: 12, fifths: 3 } },
  { id: 'horn', label: 'F horn', clefs: ['G'], range: [34, 77], single: true, line: 'high', program: 60, transpose: { chromatic: 7, diatonic: 4, fifths: 1 } },
];
export const instrument = (id) => INSTRUMENTS.find((x) => x.id === id) || INSTRUMENTS[0];

// ------------------------------------------------------------------ the grid
/**
 * bars: [{ bt }], bt holding a bar's beat times from its start to its end (so beats = bt.length - 1),
 * in order and touching. Copies of the first and last bar are added until from…to is covered; the
 * first copy before the marked bars is flagged lead (it becomes a pickup bar if the music allows).
 */
export function makeGrid(bars, from, to) {
  const bs = bars.filter((b) => b.bt && b.bt.length >= 2 && b.bt[b.bt.length - 1] > b.bt[0] + 1e-3).map((b) => ({ bt: b.bt.slice() }));
  if (!bs.length) return null;
  const len = (b) => b.bt[b.bt.length - 1] - b.bt[0];
  for (let g = 0; from != null && from < bs[0].bt[0] - 1e-6 && g < 2000; g++) bs.unshift({ bt: bs[0].bt.map((t) => t - len(bs[0])), lead: true });
  for (let g = 0; to != null && to > bs[bs.length - 1].bt[bs[bs.length - 1].bt.length - 1] + 1e-6 && g < 20000; g++) {
    const l = bs[bs.length - 1];
    bs.push({ bt: l.bt.map((t) => t + len(l)), tail: true });
  }
  let b0 = 0;
  for (const b of bs) { b.beats = b.bt.length - 1; b.b0 = b0; b0 += b.beats; b.t0 = b.bt[0]; b.t1 = b.bt[b.beats]; }
  return { bars: bs, beats: b0 };
}

function barIndexAt(grid, t) {
  const bars = grid.bars;
  let lo = 0, hi = bars.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (bars[mid].t0 <= t) lo = mid; else hi = mid - 1; }
  return lo;
}

/** Position of time t in beats from the start of the grid (fractional; beyond the ends at the end beats' pace). */
export function beatPos(grid, t) {
  const bars = grid.bars, first = bars[0], last = bars[bars.length - 1];
  if (t <= first.t0) return (t - first.bt[0]) / (first.bt[1] - first.bt[0]);
  if (t >= last.t1) { const n = last.beats; return last.b0 + n + (t - last.bt[n]) / (last.bt[n] - last.bt[n - 1]); }
  const b = bars[barIndexAt(grid, t)], bt = b.bt;
  let k = 0;
  while (k + 1 < b.beats && bt[k + 1] <= t) k++;
  return b.b0 + k + (t - bt[k]) / (bt[k + 1] - bt[k]);
}

/** Time of a position in beats (inverse of beatPos). */
export function timeAt(grid, pos) {
  const bars = grid.bars, first = bars[0], last = bars[bars.length - 1];
  if (pos <= 0) return first.bt[0] + pos * (first.bt[1] - first.bt[0]);
  if (pos >= grid.beats) { const n = last.beats; return last.bt[n] + (pos - grid.beats) * (last.bt[n] - last.bt[n - 1]); }
  let lo = 0, hi = bars.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (bars[mid].b0 <= pos) lo = mid; else hi = mid - 1; }
  const b = bars[lo], k = Math.min(b.beats - 1, Math.floor(pos - b.b0)), f = pos - b.b0 - k;
  return b.bt[k] + f * (b.bt[k + 1] - b.bt[k]);
}

// ------------------------------------------------------------------ swing
// Swung eighths are played long-short: the note between two beats comes late, at about two thirds of the
// beat in triplet swing, three quarters in a hard shuffle. Written out literally that's triplets or dotted
// rhythms, so a swung stretch is written the way charts write it: plain eighths under a Swing marking.
// swingMap measures it: a beat whose notes between beats sit together (one note or one chord) is a sample
// of where its off-beat falls, measured from the note on the beat to the note on the next in the same
// line. A stretch swings where, over about eight bars, the samples' median is late and most of them sit
// close to it (a straight tune's dotted rhythms and pushed notes sit late here and there, not together);
// it reaches out to the first straight note either side, and changes shorter than four bars don't count.
// quantize then writes each swung beat's off-beat where a straight one goes before reading the rhythm,
// except in beats that hold something else between beats (a triplet's middle note, sixteenths), which keep
// their own rhythm.
export const SWING_FROM = 0.57; // a later off-beat than this swings (straight eighths: 0.5)
const MIDDLE = [0.12, 0.88];

/** Where the notes between beats fall, beat by beat: per beat, [{ f (the share of the beat), w (how loud) }]. */
function middles(pos, nb) {
  const per = Array.from({ length: nb }, () => []);
  // the notes on each beat
  const heads = Array.from({ length: nb + 1 }, () => []);
  for (const e of pos) {
    const k = Math.round(e.on), d = e.on - k;
    if (k >= 0 && k <= nb && Math.abs(d) <= MIDDLE[0]) heads[k].push({ d, p: e.p });
  }
  // the one nearest in pitch: the same line, most likely
  const head = (k, p) => {
    let best = null;
    for (const h of heads[k] || []) if (p != null && h.p != null && Math.abs(h.p - p) <= 12 && (!best || Math.abs(h.p - p) < Math.abs(best.p - p))) best = h;
    return best;
  };
  for (const e of pos) {
    const b = Math.floor(e.on), f = e.on - b;
    if (!(b >= 0 && b < nb && f > MIDDLE[0] && f < MIDDLE[1])) continue;
    // measured from the note on the beat to the note on the next where the line has them, so that a sound
    // that starts slowly, which delays all its notes alike, leaves the two eighths' proportions as played
    const h0 = head(b, e.p), h1 = head(b + 1, e.p);
    per[b].push({ f: h0 && h1 ? (f - h0.d) / (1 + h1.d - h0.d) : h0 ? f - h0.d : f, w: e.w });
  }
  return per;
}

/**
 * How the music swings, beat by beat: { r: Float64Array (the swing ratio of each beat's stretch, 0 where
 * straight), ratio (overall) }. mode: 'auto' (measure), 'swing' (as measured, or 2:1 when it can't tell),
 * 'straight' (never).
 */
const STRAIGHT_BELOW = 0.545; // a middle note earlier than this is straight
export function swingMap(notes, grid, { mode = 'auto' } = {}) {
  const nb = grid.beats + 2, r = new Float64Array(nb);
  if (mode === 'straight' || !notes.length) return { r, ratio: 0 };
  const pos = notes.map((n) => ({ on: beatPos(grid, n.t0), w: n.a == null ? 0.7 : n.a, p: n.p })).filter((e) => e.on > -0.5 && e.on < nb);
  const per = middles(pos, nb);
  // a sample: a beat whose notes between beats sit together (one note or one chord) where a swung or
  // straight eighth would, not where a triplet's middle note or a sixteenth would
  const samples = new Array(nb).fill(null);
  for (let b = 0; b < nb; b++) {
    const m = per[b];
    if (!m.length) continue;
    const lo = Math.min(...m.map((x) => x.f)), hi = Math.max(...m.map((x) => x.f));
    if (hi - lo > 0.08 || lo < 0.42 || hi > 0.84) continue;
    samples[b] = { f: m.reduce((a, x) => a + x.f * x.w, 0) / m.reduce((a, x) => a + x.w, 0), w: m.reduce((a, x) => a + x.w, 0) };
  }
  const median = (xs) => {
    if (!xs.length) return null;
    xs.sort((a, b) => a.f - b.f);
    const half = xs.reduce((a, x) => a + x.w, 0) / 2;
    let acc = 0;
    for (const x of xs) { acc += x.w; if (acc >= half) return x.f; }
    return xs[xs.length - 1].f;
  };
  // swung where the middle notes sit late, and together: a straight tune has most of them in the middle
  // of the beat, and its dotted rhythms and pushed notes sit late here and there, not at one place
  const swungIn = (xs) => {
    const m = median(xs.slice());
    if (m == null || m < SWING_FROM) return 0;
    const w = xs.reduce((a, x) => a + x.w, 0), wt = (ok) => xs.reduce((a, x) => a + (ok(x.f) ? x.w : 0), 0);
    return wt((f) => f < STRAIGHT_BELOW) <= 0.25 * w && wt((f) => Math.abs(f - m) <= 0.07) >= 0.6 * w ? m : 0;
  };
  const all = samples.filter(Boolean);
  const overall = swungIn(all);
  // told it swings: as measured where it clearly does, otherwise the usual triplet swing
  const told = (x) => (x >= SWING_FROM ? x : 2 / 3);
  if (!all.length) { if (mode === 'swing') r.fill(2 / 3); return { r, ratio: mode === 'swing' ? 2 / 3 : 0 }; }
  // about eight bars around each beat
  const span = 16;
  const local = new Float64Array(nb);
  for (let b = 0; b < nb; b++) {
    const xs = [];
    for (let k = Math.max(0, b - span); k <= Math.min(nb - 1, b + span); k++) if (samples[k]) xs.push(samples[k]);
    local[b] = xs.length >= 8 ? swungIn(xs) : overall; // a few late notes alone could be dotted rhythms
  }
  if (mode === 'swing') {
    for (let b = 0; b < nb; b++) r[b] = told(local[b]);
    return { r, ratio: told(overall) };
  }
  const on = Array.from(local, (x) => x >= SWING_FROM), rr = Float64Array.from(local);
  // a swung stretch reaches as far as its late middle notes do, up to the first straight one either side
  const sampleFrom = (b, dir) => { for (let k = b; k >= 0 && k < nb; k += dir) if (samples[k]) return samples[k]; return null; };
  for (let b = 1; b < nb; b++) if (on[b - 1] && !on[b]) { const x = sampleFrom(b, 1); if (x && x.f >= STRAIGHT_BELOW) { on[b] = true; rr[b] = rr[b - 1]; } }
  for (let b = nb - 2; b >= 0; b--) if (on[b + 1] && !on[b]) { const x = sampleFrom(b, -1); if (x && x.f >= STRAIGHT_BELOW) { on[b] = true; rr[b] = rr[b + 1]; } }
  // changes that don't last four bars don't count
  const minRun = 16;
  for (let b = 0; b < nb;) {
    let e = b;
    while (e < nb && on[e] === on[b]) e++;
    if (e - b < minRun && b > 0 && e < nb) for (let k = b; k < e; k++) on[k] = !on[k];
    b = e;
  }
  for (let b = 0; b < nb; b++) r[b] = on[b] && rr[b] >= SWING_FROM ? rr[b] : 0;
  // beats that swing with their neighbours but measured nothing of their own: the nearest ratio
  for (let b = 0; b < nb; b++) if (on[b] && !r[b]) {
    for (let d = 1; d < nb; d++) { const x = (b - d >= 0 && r[b - d]) || (b + d < nb && r[b + d]); if (x) { r[b] = x; break; } }
  }
  const sw = Array.from(r).filter((x) => x > 0);
  return { r, ratio: sw.length ? overall || sw.reduce((a, x) => a + x, 0) / sw.length : 0 };
}

/** A beat position with a swung off-beat slid back to the middle of the beat (r: the beat's ratio). */
const straighten = (p, r) => {
  const b = Math.floor(p), f = p - b;
  return b + (f < r ? (f * 0.5) / r : 0.5 + ((f - r) * 0.5) / (1 - r));
};
/** The other way: a written position played swung. */
export const swingPos = (p, r) => {
  const b = Math.floor(p), f = p - b;
  return b + (f < 0.5 ? f * 2 * r : r + (f - 0.5) * 2 * (1 - r));
};

// ------------------------------------------------------------------ rhythm
/**
 * Read the notes' rhythm off the grid. Each beat is split in sixteenths (or eighths, with sub = 2), or in
 * triplets when the starts in it sit clearly closer to triplet positions; in compound time (a beat of three
 * eighths) in eighths or sixteenths. swing: a swingMap, whose swung beats are read straightened. Returns
 * { notes: [{ on, off, p, a }] in ticks, division per beat, tripletShare, swung } where tripletShare is the
 * share of beats with off-beat starts that read as triplets and swung the ratio of each beat read swung.
 */
export function quantize(notes, grid, { sub = 4, triplets = true, compound = false, swing = null } = {}) {
  const nb = grid.beats + 2;
  let pos = notes.map((n) => ({ n, on: beatPos(grid, n.t0), off: beatPos(grid, n.t1), w: n.a == null ? 0.7 : n.a, p: n.p })).filter((e) => e.on > -0.5 && e.on < grid.beats + 0.5);
  if (swing && !compound) {
    // swung beats: those of a swung stretch whose notes between beats are all where its off-beat falls
    const per = middles(pos, nb), sw = new Float64Array(nb);
    for (let b = 0; b < nb; b++) {
      const r = swing.r[b];
      if (r > 0.5 && per[b].every((x) => Math.abs(x.f - r) < 0.1)) sw[b] = r;
    }
    // the swung eighth goes where a straight one is written (it was measured note to note, so a slow start
    // that puts it late doesn't push it on to a triplet); the rest of the beat is stretched to fit
    const at = (p, start) => {
      const b = Math.floor(p), r = b >= 0 && b < nb ? sw[b] : 0;
      if (!r) return p;
      const f = p - b;
      if (start ? f > MIDDLE[0] && f < MIDDLE[1] : Math.abs(f - r) < 0.15) return b + 0.5;
      return straighten(p, r);
    };
    pos = pos.map((e) => ({ ...e, on: at(e.on, true), off: at(e.off, false) }));
    swing = sw;
  } else swing = null;
  const straight = compound ? (sub >= 4 ? 6 : 3) : sub;
  const div = new Uint8Array(nb).fill(straight);
  const beatOf = (b) => Math.max(0, Math.min(nb - 1, b));
  // each start votes for the grid it clearly fits better (sixteenths, even when eighths are asked for, so
  // sixteenths don't pass for triplets; in compound time sixteenths against eighth-note triplets don't
  // arise), weighted by how strongly it was heard; starts on the beat fit both and don't vote
  const voteT = new Float64Array(nb), voteS = new Float64Array(nb);
  for (const e of pos) {
    const fine = compound ? 6 : 4, b = beatOf(Math.floor(Math.round(e.on * fine) / fine));
    const f = e.on - b, e4 = Math.abs(f - Math.round(f * fine) / fine), e3 = Math.abs(f - Math.round(f * 3) / 3);
    const w = e.n.a == null ? 0.7 : e.n.a;
    if (e3 + 0.04 < e4 && Math.round(f * 3) % 3) voteT[b] += w;
    else if (e4 + 0.04 < e3) voteS[b] += w;
  }
  let tb = 0, ob = 0;
  for (let b = 0; b < nb; b++) {
    if (!voteT[b] && !voteS[b]) continue;
    ob++;
    const t = voteT[b] > 1.5 * voteS[b];
    if (t) tb++;
    if (t && triplets && !compound) div[b] = 3;
  }
  const tick = (p) => {
    const b = beatOf(Math.floor(p)), G = div[b];
    return b * TPB + Math.round((p - b) * G) * (TPB / G);
  };
  let out = pos.map((e) => {
    const on = tick(e.on), ob2 = beatOf(Math.floor(on / TPB)), step = TPB / div[ob2];
    return { on, off: Math.max(on + step, tick(e.off)), p: e.n.p, a: e.n.a == null ? 0.7 : e.n.a };
  }).filter((e) => e.on >= 0);
  // one note per key at a time: the same key started twice at one tick keeps the longer; overlaps end early
  out.sort((x, y) => x.p - y.p || x.on - y.on || y.off - x.off);
  const kept = [];
  for (const e of out) {
    const prev = kept[kept.length - 1];
    if (prev && prev.p === e.p) {
      if (prev.on === e.on) continue;
      if (prev.off > e.on) prev.off = e.on;
    }
    kept.push(e);
  }
  out = kept.sort((x, y) => x.on - y.on || x.p - y.p);
  return { notes: out, div, tripletShare: ob ? tb / ob : 0, swung: swing };
}

// ------------------------------------------------------------------ keys and spelling
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** Key from the notes' pitch classes (Krumhansl–Kessler profiles, weighted by duration): { fifths, mode }. */
export function estimateKey(notes) {
  const h = new Float64Array(12);
  for (const n of notes) h[((n.p % 12) + 12) % 12] += Math.min(2, Math.max(0.05, (n.t1 != null ? n.t1 - n.t0 : (n.off - n.on) / TPB / 2)));
  let best = { r: -2, fifths: 0, mode: 'major' };
  const corr = (prof, t) => {
    let mx = 0, my = 0;
    for (let i = 0; i < 12; i++) { mx += h[i]; my += prof[i]; }
    mx /= 12; my /= 12;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < 12; i++) { const x = h[(i + t) % 12] - mx, y = prof[i] - my; sxy += x * y; sxx += x * x; syy += y * y; }
    return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
  };
  for (let t = 0; t < 12; t++) {
    for (const [prof, mode] of [[KK_MAJOR, 'major'], [KK_MINOR, 'minor']]) {
      const r = corr(prof, t);
      if (r > best.r) best = { r, fifths: fifthsOf(mode === 'major' ? t : (t + 3) % 12), mode, tonic: t };
    }
  }
  return best;
}
/** Key signature (−6…6, flats for the six-accidental keys) of a major key's tonic pitch class. */
export function fifthsOf(pc) { const q = (7 * pc) % 12; return q >= 6 ? q - 12 : q; }
export const keyName = (fifths, mode) => {
  const n = nameOf(mode === 'minor' ? fifths + 3 : fifths);
  return n[0] + n.slice(1).replace(/#/g, '♯').replace(/b/g, '♭') + (mode === 'minor' ? ' minor' : ' major');
};

const LETTERS = 'FCGDAEB';
const LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** Note name at position q on the line of fifths (C = 0, G = 1, F = −1…). */
function nameOf(q) {
  const letter = LETTERS[(((q + 1) % 7) + 7) % 7], alter = Math.floor((q + 1) / 7);
  return letter + (alter > 0 ? '#'.repeat(alter) : 'b'.repeat(-alter));
}
function spellQ(q, p) {
  const step = LETTERS[(((q + 1) % 7) + 7) % 7], alter = Math.floor((q + 1) / 7);
  const octave = Math.round((p - alter - LETTER_PC[step]) / 12) - 1;
  return { step, alter, octave };
}
/**
 * Spell MIDI pitch p in a key: the spelling within a window of twelve fifths around the key (in C major
 * A♭ E♭ B♭ … F♯ C♯; in A minor up to G♯), unless `lean` (+1 / −1, a step up or down that follows) asks for
 * the sharp or the flat and that spelling is still an ordinary one (no E♯, C♭ or doubles in C).
 */
export function spell(p, fifths = 0, mode = 'major', lean = 0) {
  const pc = ((p % 12) + 12) % 12, q0 = (7 * pc) % 12; // q ≡ 7·pc (mod 12)
  const lo = fifths + (mode === 'minor' ? -3 : -4);
  let q = q0;
  while (q < lo) q += 12;
  while (q > lo + 11) q -= 12;
  if (lean) {
    const diatonic = q >= fifths - 1 && q <= fifths + 5;
    const alt = lean > 0 ? (q < fifths - 1 ? q + 12 : q) : (q > fifths + 5 ? q - 12 : q);
    if (!diatonic && alt !== q && alt >= fifths - 6 && alt <= fifths + 10) q = alt;
  }
  return spellQ(q, p);
}

// ------------------------------------------------------------------ layout
const SIMPLE = [[72, 'whole', 1], [48, 'whole', 0], [36, 'half', 1], [24, 'half', 0], [18, 'quarter', 1], [12, 'quarter', 0], [9, 'eighth', 1], [6, 'eighth', 0], [3, '16th', 0]];
const COMPOUND = [[48, 'whole', 1], [32, 'whole', 0], [24, 'half', 1], [16, 'half', 0], [12, 'quarter', 1], [8, 'quarter', 0], [6, 'eighth', 1], [4, 'eighth', 0], [2, '16th', 0]];
const BEAMS = { eighth: 1, '16th': 2 };

/**
 * A bar's notes and rests: chords [{ s, e, ps, tieIn, tieOut }] (ticks from the bar's start, in order, not
 * overlapping) → atoms [{ s, d, type, dots, ps (empty for a rest), tieIn, tieOut, tuplet, beams }].
 * div: the division of each of the bar's beats. Notes may span beats when they start on one and are a
 * plain or dotted value; otherwise they are tied at the beat. Rests follow the beats, with half rests on
 * the bar's strong beats and a whole-bar rest when nothing sounds.
 */
export function layoutBar(chords, beats, div, compound = false, pickup = 0) {
  const len = beats * TPB, VALUES = compound ? COMPOUND : SIMPLE;
  const segs = [];
  let t = pickup * TPB;
  for (const c of chords) {
    if (c.s > t) segs.push({ s: t, e: c.s, ps: [] });
    segs.push(c);
    t = c.e;
  }
  if (t < len) segs.push({ s: t, e: len, ps: [] });
  if (!pickup && segs.length === 1 && !segs[0].ps.length) return [{ s: 0, d: len, measureRest: true, ps: [] }];
  const atoms = [];
  for (const g of segs) {
    const rest = !g.ps.length, parts = [];
    let s = g.s;
    while (s < g.e) {
      const b = Math.floor(s / TPB), bs = b * TPB, be = bs + TPB, G = div[b] || 4;
      let d = 0, v = null, tuplet = false;
      if (G === 3 && !compound && !(s === bs && g.e - s >= TPB)) {
        d = Math.min(g.e, be) - s; // triplet eighths (4) or quarter (8)
        v = d >= 8 ? [8, 'quarter', 0] : [4, 'eighth', 0];
        d = v[0];
        tuplet = true;
      } else if (s === bs && g.e - s >= TPB) {
        for (const c of VALUES) {
          if (c[0] < TPB || c[0] > g.e - s || s + c[0] > len) continue;
          const endBeat = (s + c[0]) / TPB;
          // the beats it covers whole must be plain ones; a dotted value may end half way into the next
          let ok = true;
          for (let k = b; k < Math.floor(endBeat); k++) if (div[k] === 3 && !compound) ok = false;
          if (!Number.isInteger(endBeat) && (compound || div[Math.floor(endBeat)] === 3 || (endBeat * 2) % 1)) ok = false;
          if (rest && (c[2] || (c[0] === 2 * TPB && b % 2) || (c[0] > 2 * TPB))) ok = false;
          if (ok) { v = c; break; }
        }
        d = v ? v[0] : TPB;
        if (!v) v = compound ? [12, 'quarter', 1] : [12, 'quarter', 0];
      } else {
        const room = Math.min(g.e, be) - s;
        for (const c of VALUES) if (c[0] <= room && c[0] < TPB) { v = c; break; }
        if (!v) { v = VALUES[VALUES.length - 1]; } // shouldn't happen on a quantized grid
        d = v[0];
      }
      parts.push({ s, d, type: v[1], dots: v[2], tuplet, ps: g.ps });
      s += d;
    }
    parts.forEach((a, i) => {
      a.tieIn = i > 0 || (!rest && !!g.tieIn);
      a.tieOut = i < parts.length - 1 || (!rest && !!g.tieOut);
      if (rest) a.tieIn = a.tieOut = false;
      atoms.push(a);
    });
  }
  // triplet brackets: each triplet beat is one group
  for (let i = 0; i < atoms.length; i++) {
    if (!atoms[i].tuplet) continue;
    const b = Math.floor(atoms[i].s / TPB);
    let j = i;
    while (j + 1 < atoms.length && atoms[j + 1].tuplet && Math.floor(atoms[j + 1].s / TPB) === b) j++;
    atoms[i].tupletStart = true; atoms[j].tupletStop = true;
    i = j;
  }
  beam(atoms, beats, compound);
  return atoms;
}

/** Beams within each beat (pairs of beats of plain eighths in 4/4 share one), with sixteenth-level beams and hooks. */
function beam(atoms, beats, compound) {
  const groups = [];
  let cur = null;
  for (const a of atoms) {
    const level = a.ps.length ? BEAMS[a.type] || 0 : 0;
    const b = Math.floor(a.s / TPB), ends = Math.ceil((a.s + a.d) / TPB - 1e-9);
    if (!level || ends - b > 1) { cur = null; continue; }
    if (!cur || cur.beat !== b) { cur = { beat: b, atoms: [] }; groups.push(cur); }
    cur.atoms.push(a);
    if ((a.s + a.d) % TPB === 0) cur = null;
  }
  // 4/4: two beats of two plain eighths each beam as four
  if (!compound && beats === 4) {
    for (let i = 0; i + 1 < groups.length; i++) {
      const g = groups[i], h = groups[i + 1];
      const plain = (x) => x.atoms.length === 2 && x.atoms.every((a) => a.type === 'eighth' && !a.dots && !a.tuplet);
      if (g.beat % 2 === 0 && h.beat === g.beat + 1 && plain(g) && plain(h)) { g.atoms.push(...h.atoms); groups.splice(i + 1, 1); }
    }
  }
  for (const g of groups) {
    if (g.atoms.length < 2) continue;
    const n = g.atoms.length;
    for (let i = 0; i < n; i++) g.atoms[i].beams = [i === 0 ? 'begin' : i === n - 1 ? 'end' : 'continue'];
    // sixteenth level: runs of sixteenths beam together; a lone one gets a hook toward its neighbour
    let i = 0;
    while (i < n) {
      if (BEAMS[g.atoms[i].type] < 2) { i++; continue; }
      let j = i;
      while (j + 1 < n && BEAMS[g.atoms[j + 1].type] >= 2) j++;
      if (j === i) g.atoms[i].beams.push(i === 0 ? 'forward hook' : 'backward hook');
      else for (let k = i; k <= j; k++) g.atoms[k].beams.push(k === i ? 'begin' : k === j ? 'end' : 'continue');
      i = j + 1;
    }
  }
}

// ------------------------------------------------------------------ the whole score
/** Chords of one staff: notes sharing a start sound together; each lasts until the next starts at the latest. */
function chordsOf(notes, { gap = 3 } = {}) {
  const groups = [];
  for (const n of notes) {
    const g = groups[groups.length - 1];
    if (g && g.on === n.on) { g.ps.push(n.p); g.off = Math.max(g.off, n.off); g.notes.push(n); }
    else groups.push({ on: n.on, off: n.off, ps: [n.p], notes: [n] });
  }
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i], next = groups[i + 1];
    if (next) {
      if (g.off > next.on) g.off = next.on;
      if (next.on - g.off <= gap) g.off = next.on; // a slightly early release is not a rest
    }
    g.ps.sort((a, b) => a - b);
  }
  return groups;
}

/** Staff layout for "Automatic": by where the notes lie. */
function autoClefs(notes) {
  if (!notes.length) return ['G'];
  const ps = notes.map((n) => n.p).sort((a, b) => a - b), at = (f) => ps[Math.min(ps.length - 1, Math.floor(f * ps.length))];
  const lo = at(0.1), mid = at(0.5), hi = at(0.9);
  if (lo < 55 && hi > 67 && hi - lo > 20) return ['G', 'F'];
  if (mid < 45) return ['F8'];
  if (mid < 59) return ['F'];
  return ['G'];
}

/** One staff for a voice: treble, or treble an octave down for a low one. */
function oneStaff(notes) {
  const ps = notes.map((n) => n.p).sort((a, b) => a - b);
  return [ps.length && ps[ps.length >> 1] < 57 ? 'G8' : 'G'];
}

/**
 * Everything the writers need. opts: { instrument, key ('auto' or { fifths, mode }), sub, triplets,
 * meter ('auto' | 'simple' | 'compound'), swing ('auto' | 'straight' | 'swing'), single, title, parts }.
 * parts, for a score of several instruments: [{ name, instrument (an INSTRUMENTS id or entry), program,
 * single, notes }]; each is written on staves of its own, and they share the bars, the key, the time, the
 * swing and the pickup. The first part's staves are also at the top level (clefs, bars[i].staves, …), as
 * for a score of one.
 */
export function buildScore(notesIn, bars, opts = {}) {
  const given = opts.parts || [{ instrument: opts.instrument, single: opts.single, notes: notesIn }];
  const parts = given.map((p) => ({ ...p, ins: typeof p.instrument === 'object' && p.instrument ? p.instrument : instrument(p.instrument), notes: (p.notes || []).filter((n) => n.t1 > n.t0) })).filter((p) => p.notes.length);
  const all = parts.flatMap((p) => p.notes);
  if (!all.length) return null;
  let from = Infinity, to = -Infinity;
  for (const n of all) { if (n.t0 < from) from = n.t0; if (n.t1 > to) to = n.t1; }
  const grid = makeGrid(bars, from, to);
  if (!grid) return null;
  const key = opts.key && opts.key !== 'auto' ? opts.key : estimateKey(all);
  // each part's staves first (a grand staff splits at middle C), then each staff's rhythm on its own: a
  // melody's triplets over a bass line's eighths are written so
  const split = 60;
  for (const p of parts) {
    p.clefs = p.ins.clefs || (p.ins.oneStaff ? oneStaff(p.notes) : autoClefs(p.notes));
    p.byStaff = p.clefs.map(() => []);
    for (const n of p.notes) p.byStaff[p.clefs.length > 1 && n.p < split ? 1 : 0].push(n);
  }
  let compound = opts.meter === 'compound';
  // swing, measured from every part (they swing together), unless the beats are split in three
  let swing = compound || opts.swing === 'straight' ? null : swingMap(all, grid, { mode: opts.swing === 'swing' ? 'swing' : 'auto' });
  if (swing && !swing.ratio) swing = null;
  const qopts = (c) => ({ sub: opts.sub || 4, triplets: opts.triplets !== false, compound: c, swing: c ? null : swing });
  for (const p of parts) p.qs = p.byStaff.map((ns) => quantize(ns, grid, qopts(compound)));
  if (opts.meter === 'auto') {
    const qs = parts.flatMap((p) => p.qs);
    const share = qs.reduce((a, q) => a + q.tripletShare * q.notes.length, 0) / Math.max(1, qs.reduce((a, q) => a + q.notes.length, 0));
    // beats in three throughout: 12/8; swung music that also holds many real triplets (a slow blues)
    // reads better in 12/8 too
    if (opts.swing !== 'swing' && share >= (swing ? 0.35 : 0.6)) { compound = true; swing = null; for (const p of parts) p.qs = p.byStaff.map((ns) => quantize(ns, grid, qopts(true))); }
  }
  const qn = parts.flatMap((p) => p.qs.flatMap((x) => x.notes));
  if (!qn.length) return null;
  // the bars that hold music: from the first marked one (or the pickup) to the one the music ends in
  let lastTick = -Infinity, firstTick = Infinity;
  for (const n of qn) { if (n.off > lastTick) lastTick = n.off; if (n.on < firstTick) firstTick = n.on; }
  let nBars = grid.bars.length;
  while (nBars > 1 && grid.bars[nBars - 1].b0 * TPB >= lastTick) nBars--;
  let start = 0;
  while (start < nBars - 1 && grid.bars[start].lead && (grid.bars[start].b0 + grid.bars[start].beats) * TPB <= firstTick) start++;
  const bars2 = grid.bars.slice(start, nBars);
  // a pickup: the first bar before the marked ones, or a first marked bar shorter than the next
  let pickup = 0;
  if (bars2[0].lead) pickup = Math.max(0, Math.min(bars2[0].beats - 1, Math.floor((firstTick - bars2[0].b0 * TPB) / TPB)));
  const implicit = pickup > 0 || (!bars2[0].lead && bars2.length > 1 && bars2[0].beats < bars2[1].beats);
  // the tempo marking: the typical beat over the first bars
  const spans = [];
  for (const b of bars2.slice(0, 9)) for (let k = 0; k < b.beats; k++) spans.push(b.bt[k + 1] - b.bt[k]);
  spans.sort((a, b) => a - b);
  const out = {
    title: opts.title || '', compound, key, grid, start, pickup, implicit, bars: [], played: [], parts: [],
    tempo: Math.round(60 / spans[spans.length >> 1]),
    // each bar's swing (0: straight), for the markings and MIDI
    swing: bars2.map((b) => {
      if (!swing) return 0;
      const rs = [];
      for (let k = 0; k < b.beats; k++) rs.push(swing.r[b.b0 + k] || 0);
      const on = rs.filter((x) => x > 0.5);
      return on.length * 2 > rs.length ? on.reduce((a, x) => a + x, 0) / on.length : 0;
    }),
  };
  for (const p of parts) {
    const ins = p.ins, T = ins.transpose || { chromatic: 0, diatonic: 0, fifths: 0 };
    let wf = key.fifths + T.fifths;
    if (wf > 6) wf -= 12; else if (wf < -6) wf += 12;
    // the beats whose swung notes were slid straight (MIDI plays them swung again)
    const swung = new Float64Array(grid.beats + 2);
    for (const q of p.qs) if (q.swung) for (let b = 0; b < swung.length; b++) swung[b] = Math.max(swung[b], q.swung[b] || 0);
    const part = { swung, name: p.name || '', abbr: p.abbr || '', instrument: ins, program: p.program != null ? p.program : ins.program || 0, clefs: p.clefs, transpose: T, written: { fifths: wf, mode: key.mode }, bars: [], played: [], src: p.notes };
    const staffChords = p.qs.map((x) => chordsOf(x.notes, { gap: compound ? 2 : 3 }));
    const staffDiv = p.qs.map((x) => x.div);
    const single = p.single != null ? p.single : ins.single;
    if (single) for (const cs of staffChords) for (const c of cs) if (c.ps.length > 1) c.ps = [c.notes.reduce((a, b) => (b.a > a.a ? b : a)).p];
    // what the score shows, as notes (for MIDI): each chord's notes last as long as the chord
    for (const cs of staffChords) for (const c of cs) for (const pp of c.ps) part.played.push({ on: c.on, off: c.off, p: pp, a: (c.notes.find((n) => n.p === pp) || c.notes[0]).a });
    part.played.sort((x, y) => x.on - y.on || x.p - y.p);
    for (let i = 0; i < bars2.length; i++) {
      const b = bars2[i], s0 = b.b0 * TPB, e0 = s0 + b.beats * TPB;
      const bar = { index: start + i, t0: b.t0, t1: b.t1, beats: b.beats, staves: [] };
      for (let st = 0; st < staffChords.length; st++) {
        const cs = staffChords[st], div = Array.from(staffDiv[st].subarray(b.b0, b.b0 + b.beats + 1));
        const inBar = [];
        for (const c of cs) {
          if (c.off <= s0 || c.on >= e0) continue;
          inBar.push({ s: Math.max(c.on, s0) - s0, e: Math.min(c.off, e0) - s0, ps: c.ps, tieIn: c.on < s0, tieOut: c.off > e0 });
        }
        bar.staves.push(layoutBar(inBar, b.beats, div, compound, i === 0 ? pickup : 0));
      }
      part.bars.push(bar);
    }
    // spelling: written pitches in the written key; a chromatic note in a single line leans toward its next note
    for (let st = 0; st < part.clefs.length; st++) {
      const seq = [];
      for (const bar of part.bars) for (const a of bar.staves[st]) if (a.ps.length) seq.push(a);
      seq.forEach((a, i) => {
        const next = seq.slice(i + 1).find((x) => !x.tieIn);
        a.spelled = a.ps.map((pp) => {
          const w = pp + T.chromatic;
          let lean = 0;
          if (a.ps.length === 1 && next && next.ps.length === 1) { const d = next.ps[0] - pp; lean = d === 1 ? 1 : d === -1 ? -1 : 0; }
          return spell(w, wf, key.mode, lean);
        });
      });
    }
    out.parts.push(part);
  }
  // the first part at the top level, as a score of one
  const p0 = out.parts[0];
  Object.assign(out, { instrument: p0.instrument, clefs: p0.clefs, transpose: p0.transpose, written: p0.written, bars: p0.bars });
  out.played = out.parts.flatMap((p) => p.played).sort((x, y) => x.on - y.on || x.p - y.p);
  return out;
}

// ------------------------------------------------------------------ MusicXML
const xesc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const CLEF = { G: ['G', 2, 0], F: ['F', 4, 0], G8: ['G', 2, -1], F8: ['F', 4, -1], C3: ['C', 3, 0] };
const ACC = { '-2': 'flat-flat', '-1': 'flat', 0: 'natural', 1: 'sharp', 2: 'double-sharp' };

/** The score as a MusicXML 4.0 partwise document; from…to (bar indices) writes just those bars, as a score of their own. */
export function toMusicXML(sc, { date, from = 0, to = sc.bars.length - 1 } = {}) {
  const divisions = sc.compound ? TPB * 2 / 3 : TPB; // ticks per quarter note
  const beatType = sc.compound ? 8 : 4, timeBeats = (b) => (sc.compound ? b * 3 : b);
  const parts = sc.parts && sc.parts.length ? sc.parts : [{ name: '', instrument: sc.instrument, program: sc.instrument.program, clefs: sc.clefs, transpose: sc.transpose, written: sc.written, bars: sc.bars }];
  const L = [];
  L.push('<?xml version="1.0" encoding="UTF-8" standalone="no"?>');
  L.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  L.push('<score-partwise version="4.0">');
  if (sc.title) L.push(`<work><work-title>${xesc(sc.title)}</work-title></work>`);
  L.push(`<identification><encoding><software>Chord Feature</software>${date ? `<encoding-date>${date}</encoding-date>` : ''}</encoding></identification>`);
  L.push('<part-list>');
  parts.forEach((pt, k) => {
    const id = `P${k + 1}`;
    const name = pt.name || (pt.instrument.id === 'auto' ? 'Transcription' : pt.instrument.label.replace(/ \(.*\)$/, ''));
    const abbr = pt.abbr || name.split(/\s+/).map((w) => w.slice(0, w.length > 4 ? 3 : w.length)).join(' ') + '.';
    L.push(`<score-part id="${id}"><part-name>${xesc(name)}</part-name>${parts.length > 1 ? `<part-abbreviation>${xesc(abbr)}</part-abbreviation>` : ''}<score-instrument id="${id}-I1"><instrument-name>${xesc(name)}</instrument-name></score-instrument><midi-instrument id="${id}-I1"><midi-channel>${k >= 9 ? k + 2 : k + 1}</midi-channel><midi-program>${(pt.program || 0) + 1}</midi-program></midi-instrument></score-part>`);
  });
  L.push('</part-list>');
  parts.forEach((pt, k) => {
    L.push(`<part id="P${k + 1}">`);
    writePart(L, sc, pt, k, { from, to, divisions, beatType, timeBeats });
    L.push('</part>');
  });
  L.push('</score-partwise>');
  return L.join('\n');
}

function writePart(L, sc, pt, k, { from, to, divisions, beatType, timeBeats }) {
  const nStaves = pt.clefs.length;
  let prevBeats = null;
  pt.bars.forEach((bar, i) => {
    if (i < from || i > to) return;
    const first = i === from;
    const pickupBar = i === 0 && sc.implicit;
    const number = pickupBar ? 0 : i + (sc.implicit ? 0 : 1);
    L.push(`<measure number="${number}"${pickupBar ? ' implicit="yes"' : ''}>`);
    const attrs = [];
    if (first) {
      attrs.push(`<divisions>${divisions}</divisions>`);
      attrs.push(`<key><fifths>${pt.written.fifths}</fifths><mode>${pt.written.mode}</mode></key>`);
    }
    // a pickup bar shows the time of the bars after it
    const shown = pickupBar && pt.bars[1] ? pt.bars[1].beats : bar.beats;
    if (shown !== prevBeats) attrs.push(`<time><beats>${timeBeats(shown)}</beats><beat-type>${beatType}</beat-type></time>`);
    if (first) {
      if (nStaves > 1) attrs.push(`<staves>${nStaves}</staves>`);
      pt.clefs.forEach((c, j) => {
        const [sign, line, oct] = CLEF[c];
        attrs.push(`<clef${nStaves > 1 ? ` number="${j + 1}"` : ''}><sign>${sign}</sign><line>${line}</line>${oct ? `<clef-octave-change>${oct}</clef-octave-change>` : ''}</clef>`);
      });
      const T = pt.transpose;
      if (T.chromatic) {
        const oct = Math.floor(T.chromatic / 12), ch = T.chromatic - 12 * oct, di = T.diatonic - 7 * oct;
        attrs.push(`<transpose><diatonic>${-di}</diatonic><chromatic>${-ch}</chromatic>${oct ? `<octave-change>${-oct}</octave-change>` : ''}</transpose>`);
      }
    }
    prevBeats = shown;
    if (attrs.length) L.push(`<attributes>${attrs.join('')}</attributes>`);
    if (i === 0 && k === 0) L.push(`<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit>${sc.compound ? '<beat-unit-dot/>' : ''}<per-minute>${sc.tempo}</per-minute></metronome></direction-type><sound tempo="${sc.compound ? Math.round(sc.tempo * 1.5) : sc.tempo}"/></direction>`);
    // Swing where it starts (and at the start of a stretch drawn on its own), Straight where it stops; the
    // words over the top part, the playback setting (MusicXML 4's swing) in every part
    const sw = sc.swing ? sc.swing[i] || 0 : 0, was = i > from && sc.swing ? sc.swing[i - 1] || 0 : 0;
    if ((sw && (!was || i === from)) || (!sw && was)) {
      const play = sw ? `<sound><swing><first>${swingRatio(sw)[0]}</first><second>${swingRatio(sw)[1]}</second><swing-type>eighth</swing-type></swing></sound>` : '<sound><swing><straight/></swing></sound>';
      if (k === 0) L.push(`<direction placement="above"><direction-type><words font-weight="bold">${sw ? 'Swing' : 'Straight'}</words></direction-type>${play}</direction>`);
      else L.push(play);
    }
    bar.staves.forEach((atoms, st) => {
      if (st > 0) L.push(`<backup><duration>${barTicks(bar, i === 0 ? sc.pickup : 0)}</duration></backup>`);
      const voice = st * 4 + 1;
      const staffTag = nStaves > 1 ? `<staff>${st + 1}</staff>` : '';
      // accidentals: what each line or space currently means, starting from the key signature
      const keyAlter = keyAlters(pt.written.fifths), state = new Map();
      for (const a of atoms) {
        if (a.measureRest) { L.push(`<note><rest measure="yes"/><duration>${a.d}</duration><voice>${voice}</voice>${staffTag}</note>`); continue; }
        const tm = a.tuplet ? '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>' : '';
        const type = `<type>${a.type}</type>${a.dots ? '<dot/>' : ''}`;
        if (!a.ps.length) {
          const nt = [a.tupletStart ? '<tuplet type="start" bracket="yes"/>' : '', a.tupletStop ? '<tuplet type="stop"/>' : ''].join('');
          L.push(`<note><rest/><duration>${a.d}</duration><voice>${voice}</voice>${type}${tm}${staffTag}${nt ? `<notations>${nt}</notations>` : ''}</note>`);
          continue;
        }
        a.spelled.forEach((sp, j) => {
          const where = sp.step + sp.octave, cur = state.has(where) ? state.get(where) : keyAlter[sp.step];
          let acc = '';
          if (!a.tieIn && cur !== sp.alter) acc = `<accidental>${ACC[sp.alter]}</accidental>`;
          state.set(where, sp.alter);
          const ties = (a.tieIn ? '<tie type="stop"/>' : '') + (a.tieOut ? '<tie type="start"/>' : '');
          const tied = (a.tieIn ? '<tied type="stop"/>' : '') + (a.tieOut ? '<tied type="start"/>' : '');
          const tup = j === 0 ? (a.tupletStart ? '<tuplet type="start" bracket="yes"/>' : '') + (a.tupletStop ? '<tuplet type="stop"/>' : '') : '';
          const beams = j === 0 && a.beams ? a.beams.map((b, q) => `<beam number="${q + 1}">${b}</beam>`).join('') : '';
          const pitch = `<pitch><step>${sp.step}</step>${sp.alter ? `<alter>${sp.alter}</alter>` : ''}<octave>${sp.octave}</octave></pitch>`;
          const notations = tied + tup ? `<notations>${tied}${tup}</notations>` : '';
          L.push(`<note>${j ? '<chord/>' : ''}${pitch}<duration>${a.d}</duration>${ties}<voice>${voice}</voice>${type}${acc}${tm}${staffTag}${beams}${notations}</note>`);
        });
      }
    });
    L.push('</measure>');
  });
}

const barTicks = (bar, pickup) => (bar.beats - pickup) * TPB;
/** A swing ratio as the nearest of the ratios musicians name: 3:2, 5:3, 2:1, 5:2, 3:1. */
export function swingRatio(r) {
  const named = [[3, 2], [5, 3], [2, 1], [5, 2], [3, 1]];
  return named.reduce((best, x) => (Math.abs(x[0] / (x[0] + x[1]) - r) < Math.abs(best[0] / (best[0] + best[1]) - r) ? x : best), named[0]);
}
function keyAlters(fifths) {
  const o = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  for (let i = 0; i < fifths; i++) o['FCGDAEB'[i]] = 1;
  for (let i = 0; i < -fifths; i++) o['BEADGCF'[i]] = -1;
  return o;
}

// ------------------------------------------------------------------ MIDI
/**
 * A standard MIDI file (format 0, 480 per quarter). measures: [{ pos0, len (where the measure's music lies
 * on the grid, in beats), quarters (its written length), num, den (its time signature) }]; tracks:
 * [{ program, drums, notes: [{ s, e, p, a }] in grid beats }], each on a channel of its own. The tempo map
 * follows the grid beat by beat, and a lead-in covers the time before the first measure, so the file lines
 * up with the recording from 0:00 when dropped into a DAW.
 */
export function midiFile({ grid, measures, title, key, tracks }) {
  const PPQ = 480;
  const ev = []; // [tick, order, bytes]
  const startT = timeAt(grid, measures[0].pos0);
  // lead-in: a quarter note for each second or so (fine enough to place a note in it within a millisecond),
  // in bars of 4/4 after a short one, timed to end where the first written beat is
  const leadBeats = startT > 0.02 ? Math.min(255, Math.max(1, Math.ceil(startT - 1e-6))) : 0, lead = leadBeats * PPQ;
  const tempo = (tick, secPerQuarter) => {
    const us = Math.max(1, Math.min(0xffffff, Math.round(secPerQuarter * 1e6)));
    ev.push([tick, 0, [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255]]);
  };
  const timeSig = (tick, num, den) => ev.push([tick, 0, [0xff, 0x58, 4, Math.max(1, Math.min(255, Math.round(num))), Math.max(0, Math.round(Math.log2(den))), den === 8 && num % 3 === 0 ? 36 : 24, 8]]);
  if (leadBeats) {
    const part = leadBeats % 4;
    if (part) timeSig(0, part, 4);
    if (leadBeats >= 4) timeSig(part * PPQ, 4, 4);
    tempo(0, startT / leadBeats);
  }
  const starts = [];
  let tk = lead;
  for (const m of measures) { starts.push(tk); tk += Math.round(m.quarters * PPQ); }
  const tickAt = (pos) => {
    // before the first measure: the lead-in, which runs at a tempo of its own
    if (pos < measures[0].pos0 - 1e-9) return leadBeats ? Math.round((Math.max(0, timeAt(grid, pos)) / startT) * lead) : 0;
    let lo = 0, hi = measures.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (measures[mid].pos0 <= pos + 1e-9) lo = mid; else hi = mid - 1; }
    const m = measures[lo];
    return starts[lo] + Math.round(((pos - m.pos0) / (m.len || 1)) * m.quarters * PPQ);
  };
  let prevSig = null;
  measures.forEach((m, k) => {
    const sig = `${m.num}/${m.den}`;
    if (sig !== prevSig) { timeSig(starts[k], m.num, m.den); prevSig = sig; }
    // a tempo for each beat of the grid in the measure (and for a part beat where it starts or ends mid-beat)
    const qpb = m.quarters / (m.len || 1), end = m.pos0 + m.len;
    for (let p = m.pos0; p < end - 1e-6;) {
      const next = Math.min(end, Math.floor(p + 1e-6) + 1);
      const dt = timeAt(grid, next) - timeAt(grid, p), dq = (next - p) * qpb;
      if (dq > 0 && dt > 0) tempo(starts[k] + Math.round((p - m.pos0) * qpb * PPQ), dt / dq);
      p = next;
    }
  });
  if (key) ev.push([0, 0, [0xff, 0x59, 2, key.fifths & 255, key.mode === 'minor' ? 1 : 0]]);
  let ch = 0;
  for (const tr of tracks) {
    const c = tr.drums ? 9 : ch === 9 ? ++ch : ch;
    if (!tr.drums) ch = Math.min(15, ch + 1);
    if (!tr.drums) ev.push([0, 0, [0xc0 | c, tr.program || 0]]);
    for (const n of tr.notes) {
      const s = tickAt(n.s), e = tickAt(n.e);
      if (s < 0 || e <= s || n.p < 0 || n.p > 127) continue;
      const vel = Math.max(1, Math.min(127, Math.round(127 * (n.a == null ? 0.7 : n.a))));
      ev.push([s, 2, [0x90 | c, n.p, vel]]);
      ev.push([e, 1, [0x80 | c, n.p, 0]]);
    }
  }
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const body = [];
  const vlq = (v) => { const out = [v & 127]; while ((v >>= 7)) out.unshift((v & 127) | 128); return out; };
  const name = Array.from(new TextEncoder().encode(title || 'Transcription')).slice(0, 120);
  body.push(0, 0xff, 0x03, ...vlq(name.length), ...name);
  let last = 0;
  for (const [tick, , bytes] of ev) { body.push(...vlq(tick - last), ...bytes); last = tick; }
  body.push(0, 0xff, 0x2f, 0);
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, PPQ >> 8, PPQ & 255];
  const len = body.length;
  return new Uint8Array([...head, 0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 255, (len >> 16) & 255, (len >> 8) & 255, len & 255, ...body]);
}

/** A transcription as MIDI. quantized: the score's rhythm; otherwise the notes as played. */
export function toMidi(sc, notesIn, { quantized = true } = {}) {
  const grid = sc.grid, perQ = sc.compound ? 1.5 : 1;
  const measures = sc.bars.map((b, i) => {
    const gb = grid.bars[sc.start + i], k0 = i === 0 ? sc.pickup || 0 : 0, len = gb.beats - k0;
    return { pos0: gb.b0 + k0, len, quarters: len * perQ, num: sc.compound ? len * 3 : len, den: sc.compound ? 8 : 4 };
  });
  const asPlayed = (ns) => ns.map((n) => ({ s: beatPos(grid, n.t0), e: beatPos(grid, n.t1), p: n.p, a: n.a == null ? 0.7 : n.a }));
  // as written: the score's rhythm, with its swung eighths played swung again
  const asWritten = (pt, ns) => ns.map((n) => {
    const at = (x) => { const r = pt.swung ? pt.swung[Math.floor(x)] || 0 : 0; return r > 0.5 ? swingPos(x, r) : x; };
    return { s: at(n.on / TPB), e: at(n.off / TPB), p: n.p, a: n.a };
  });
  const parts = sc.parts && sc.parts.length ? sc.parts : null;
  const tracks = parts && parts.length > 1
    ? parts.map((pt) => ({ program: pt.program || 0, notes: quantized ? asWritten(pt, pt.played) : asPlayed(pt.src) }))
    : [{ program: sc.instrument.program || 0, notes: quantized ? asWritten(parts ? parts[0] : {}, sc.played) : asPlayed(notesIn) }];
  return midiFile({ grid, measures, title: sc.title, key: sc.key, tracks });
}

// Checks note, chord and tuning guessing on synthesized recordings.
// usage: node test/analysis.js   (bundles src/js/analysis.js with esbuild first)
'use strict';
const path = require('path');
const esbuild = require('esbuild');
const out = path.join(require('os').tmpdir(), 'chord-remote-analysis-test.js');
esbuild.buildSync({ entryPoints: [path.join(__dirname, '../src/js/analysis.js')], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'error' });
const A = require(out);
const { rng, addChord, addPluck, addNoise } = require('./synth');

const sr = 22050;
const PCN = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const nn = (m) => PCN[m % 12] + (Math.floor(m / 12) - 1);
let fails = 0;
function check(ok, what, detail) { console.log((ok ? '  ok   ' : '  FAIL ') + what + (detail ? '  [' + detail + ']' : '')); if (!ok) fails++; }

function render(build, dur = 2, detune = 0) {
  const x = new Float32Array(Math.round(sr * dur));
  const R = rng(3);
  build(x, R);
  addNoise(x, sr, R, { hissDb: -75, humDb: -90 });
  if (detune) { // resample to shift the whole recording by `detune` cents
    const k = Math.pow(2, detune / 1200), y = new Float32Array(x.length);
    for (let i = 0; i < y.length; i++) { const p = i * k, i0 = Math.floor(p), f = p - i0; y[i] = i0 + 1 < x.length ? x[i0] * (1 - f) + x[i0 + 1] * f : 0; }
    return y;
  }
  return x;
}
function analyse(x, t0 = 0.15, t1 = 1.2) {
  const sp = A.spectrum(x, sr, t0, t1);
  const notes = A.guessNotes(A.findPeaks(sp), 440);
  return { notes, chords: A.guessChords(notes) };
}

console.log('notes and chords');
const CASES = [
  ['A minor, guitar', [57, 60, 64, 69], 'gtrWarm', 'Am'],
  ['C major 7, guitar', [48, 52, 55, 59], 'gtrWarm', 'Cmaj7'],
  ['G7, guitar', [43, 47, 50, 53], 'gtrBright', 'G7'],
  ['D minor 7, guitar', [50, 57, 60, 65], 'gtrWarm', 'Dm7'],
  ['E7♯9, guitar', [40, 44, 50, 55], 'gtrBright', 'E7♯9'],
  ['F/G on bass', [43, 53, 57, 60], 'bassFinger', 'F/G|G11'],
  ['B half-diminished', [47, 50, 53, 57], 'gtrWarm', 'Bm7♭5'],
];
for (const [label, midis, timbre, want] of CASES) {
  // real strings are never exactly in tune with each other: a few cents apart, so doubled notes beat instead of cancelling
  const x = render((buf, R) => addChord(buf, sr, { t0: 0.05, midis: midis.map((m, i) => m + [0.02, -0.03, 0.04, -0.02, 0.03][i % 5]), dur: 1.9, timbre, amp: 0.5 }, R));
  const r = analyse(x);
  const got = r.notes.map((n) => n.midi);
  // what a player needs: the bass note right, every pitch class there, little extra
  // (an octave doubling can hide inside the lower note's overtones; spectra can't tell those apart)
  const pcs = new Set(got.map((m) => m % 12));
  const okNotes = got[0] === midis[0] && midis.every((m) => pcs.has(m % 12)) && got.length <= midis.length + 2;
  check(okNotes, `${label}: notes`, got.map(nn).join(' ') + ' (played ' + midis.map(nn).join(' ') + ')');
  check(r.chords.length && want.split('|').includes(r.chords[0].name) && (!want.includes('|') || want.split('|').every((w) => r.chords.some((c) => c.name === w))), `${label}: chord`, r.chords.map((c) => c.name).join(', '));
}
for (const m of [28, 33, 40, 45, 52]) {
  const x = render((buf, R) => addPluck(buf, sr, { t0: 0.05, midi: m, dur: 1.9, timbre: 'bassFinger', amp: 0.6 }, R));
  const r = analyse(x);
  check(r.notes.length === 1 && r.notes[0].midi === m, `bass note ${nn(m)} alone`, r.notes.map((n) => nn(n.midi)).join(' '));
}
console.log('transposition');
{
  const x = render((buf, R) => addChord(buf, sr, { t0: 0.05, midis: [48, 52, 55], dur: 1.9, timbre: 'gtrWarm', amp: 0.5 }, R));
  const notes = analyse(x).notes;
  check(A.guessChords(notes, 2)[0].name === 'D', 'concert C shows as D for a B♭ instrument', A.guessChords(notes, 2)[0].name);
}
console.log('tuning');
for (const cents of [0, 23, -31]) {
  const x = render((buf, R) => { for (let i = 0; i < 8; i++) addChord(buf, sr, { t0: 0.05 + i * 1.2, midis: [[45, 52, 57, 60, 64], [43, 50, 55, 59, 62], [41, 48, 53, 57, 60], [40, 47, 52, 56, 59]][i % 4], dur: 1.15, timbre: 'gtrWarm', amp: 0.5 }, R); }, 10, cents);
  const t = A.detectTuning(x, sr, 0, 10);
  check(t && Math.abs(t.cents - cents) < 4, `a recording ${cents} cents off A = 440 is found`, t && t.cents.toFixed(1) + ' cents, confidence ' + t.confidence.toFixed(2));
}
console.log('\n' + (fails ? fails + ' check(s) failed' : 'all checks passed'));
process.exit(fails ? 1 : 0);

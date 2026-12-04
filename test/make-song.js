// A 32-second stereo test song at 120 bpm in 4/4 (one bar = 2 s): bass on the left, strummed chords
// on the right. Used by the Track-screen tests. usage: node test/make-song.js e2e/song.wav
'use strict';
const fs = require('fs');
const { rng, addPluck, addChord, addNoise } = require('./synth');

const sr = 44100, dur = 32, n = sr * dur;
const bass = new Float32Array(n), chords = new Float32Array(n);
const R = rng(7);
const ROOTS = [33, 38, 40, 33]; // A1 D2 E2 A1
const CHORDS = [[57, 60, 64], [62, 65, 69], [64, 68, 71], [57, 60, 64]]; // Am Dm E Am
for (let bar = 0; bar < 16; bar++) {
  const t = bar * 2, k = bar % 4;
  for (let beat = 0; beat < 4; beat++) {
    addPluck(bass, sr, { t0: t + beat * 0.5, midi: ROOTS[k] + (beat === 3 ? 7 : 0), dur: 0.45, timbre: 'bassFinger', amp: beat === 0 ? 0.55 : 0.4 }, R);
  }
  addChord(chords, sr, { t0: t, midis: CHORDS[k], dur: 0.95, timbre: 'gtrWarm', amp: 0.22 }, R);
  addChord(chords, sr, { t0: t + 1, midis: CHORDS[k], dur: 0.95, timbre: 'gtrWarm', amp: 0.16, down: false }, R);
}
addNoise(bass, sr, R, { hissDb: -80, humDb: -90 });
addNoise(chords, sr, R, { hissDb: -80, humDb: -90 });

const out = process.argv[2] || 'e2e/song.wav';
const b = Buffer.alloc(44 + n * 4);
b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVE', 8);
b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34);
b.write('data', 36); b.writeUInt32LE(n * 4, 40);
const q = (x) => Math.max(-32768, Math.min(32767, Math.round(x * 32767)));
for (let i = 0; i < n; i++) {
  b.writeInt16LE(q(0.85 * bass[i] + 0.25 * chords[i]), 44 + i * 4);
  b.writeInt16LE(q(0.85 * chords[i] + 0.25 * bass[i]), 46 + i * 4);
}
fs.writeFileSync(out, b);
console.log('wrote', out);

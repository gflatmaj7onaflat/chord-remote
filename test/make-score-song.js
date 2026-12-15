// A test song for the score: drums, a bass line and a melody at 100 BPM in 4/4, forty bars with a
// one-beat pickup, chords changing on every downbeat. Writes the WAV and, next to it, a JSON file with
// what was played: the bar starts, the beats, and every bass and melody note.
// usage: node test/make-score-song.js e2e/score-song.wav
'use strict';
const fs = require('fs');
const path = require('path');
const S = require('./notesynth.js');

const out = process.argv[2] || 'e2e/score-song.wav';
const SR = 44100, BPM = 100, spb = 60 / BPM, start = 1.0 + spb; // the pickup beat starts at 1.0 s
const BARS = 40;
const beatAt = (b) => start + b * spb; // beat 0 = the first downbeat

const prog = [[48, 52, 55], [45, 48, 52], [41, 45, 48], [43, 47, 50]]; // C Am F G
const bass = [], melody = [], chords = [];
// pickup: G4 on beat 4 before bar 1
melody.push([-1, 1, 67]);
const tunes = [
  [[0, 1, 72], [1, 0.5, 71], [1.5, 0.5, 72], [2, 1, 74], [3, 1, 76]],
  [[0, 1.5, 76], [1.5, 0.5, 74], [2, 0.25, 72], [2.25, 0.25, 74], [2.5, 0.5, 72], [3, 1, 69]],
  [[0, 1 / 3, 69], [1 / 3, 1 / 3, 71], [2 / 3, 1 / 3, 72], [1, 1, 74], [2, 2, 72]],
  [[0, 0.75, 71], [0.75, 0.25, 72], [1, 1, 74], [2, 0.5, 71], [2.5, 0.5, 67], [3, 1, 67]],
];
for (let bar = 0; bar < BARS; bar++) {
  const b0 = bar * 4, ch = prog[bar % 4];
  bass.push([b0, 1.5, ch[0] - 12], [b0 + 1.5, 0.5, ch[0] - 12], [b0 + 2, 1, ch[2] - 12], [b0 + 3, 1, ch[1] - 12]);
  chords.push([b0, 3.9, ch]);
  if (bar < BARS - 1) for (const [b, l, p] of tunes[bar % 4]) melody.push([b0 + b, l, p]);
  else melody.push([b0, 4, 72]);
}
const toNotes = (ev, gap) => ev.flatMap(([b, l, ps]) => [].concat(ps).map((p) => ({ t0: beatAt(b), t1: beatAt(b + l) - gap, p })));
const bassN = toNotes(bass, 0.03), melN = toNotes(melody, 0.02), chordN = toNotes(chords, 0.05).map((n) => ({ ...n, v: 0.06 }));
const length = beatAt(BARS * 4) + 1.5;
const mix = new Float32Array(Math.ceil(length * SR));
const add = (x, g) => { for (let i = 0; i < x.length && i < mix.length; i++) mix[i] += g * x[i]; };
add(S.render(bassN.map((n) => ({ ...n, v: 0.32 })), { sr: SR, voice: 'pluck', length }), 1);
add(S.render(melN.map((n) => ({ ...n, v: 0.22 })), { sr: SR, voice: 'piano', length }), 1);
add(S.render(chordN, { sr: SR, voice: 'organ', length, noise: 0 }), 1);

// drums: kick on 1 and 3, snare on 2 and 4, eighth hats, a crash on every fourth bar's downbeat
let seed = 5;
const noise = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
function hit(t, kind) {
  const i0 = Math.round(t * SR);
  const len = { kick: 0.35, snare: 0.22, hat: 0.05, crash: 1.4 }[kind] * SR;
  let ph = 0, lp = 0, hp = 0, prev = 0;
  for (let k = 0; k < len && i0 + k < mix.length; k++) {
    const tt = k / SR;
    let v = 0;
    if (kind === 'kick') { ph += (2 * Math.PI * (45 + 90 * Math.exp(-tt * 30))) / SR; v = 0.9 * Math.sin(ph) * Math.exp(-tt * 9); }
    else {
      const n = noise();
      hp = 0.6 * (hp + n - prev); prev = n; lp += 0.3 * (n - lp);
      if (kind === 'snare') { ph += (2 * Math.PI * 190) / SR; v = (0.35 * lp + 0.25 * Math.sin(ph)) * Math.exp(-tt * 18); }
      else if (kind === 'hat') v = 0.16 * hp * Math.exp(-tt * 70);
      else v = 0.22 * hp * Math.exp(-tt * 2.5);
    }
    mix[i0 + k] += v;
  }
}
for (let bar = 0; bar < BARS; bar++) {
  for (let k = 0; k < 4; k++) {
    const t = beatAt(bar * 4 + k);
    hit(t, k % 2 ? 'snare' : 'kick');
    hit(t, 'hat'); hit(t + spb / 2, 'hat');
  }
  if (bar % 4 === 0) hit(beatAt(bar * 4), 'crash');
}
let peak = 0;
for (const v of mix) peak = Math.max(peak, Math.abs(v));
const g = 0.8 / peak;
const pcm = Buffer.alloc(44 + mix.length * 4);
pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + mix.length * 4, 4); pcm.write('WAVE', 8); pcm.write('fmt ', 12);
pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(2, 22); pcm.writeUInt32LE(SR, 24); pcm.writeUInt32LE(SR * 4, 28);
pcm.writeUInt16LE(4, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(mix.length * 4, 40);
for (let i = 0; i < mix.length; i++) {
  const v = Math.max(-32768, Math.min(32767, Math.round(mix[i] * g * 32767)));
  pcm.writeInt16LE(v, 44 + i * 4); pcm.writeInt16LE(v, 46 + i * 4);
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, pcm);
const truth = {
  bpm: BPM, bars: Array.from({ length: BARS }, (_, i) => beatAt(i * 4)), beats: Array.from({ length: BARS * 4 }, (_, i) => beatAt(i)),
  bass: bassN, melody: melN, pickup: beatAt(-1),
};
fs.writeFileSync(out.replace(/\.wav$/, '.json'), JSON.stringify(truth));
console.log(`${out}: ${(mix.length / SR).toFixed(1)} s, ${bassN.length} bass and ${melN.length} melody notes`);

// A scripted "performance" for the browser test: gestures separated by silence, plus one ordinary chord.
const S = require('./synth.js');
const SR = 48000, R = S.rng(42);
const plan = [
  [3, 'chord', [48, 52, 56], 'aug -> pause'],
  [6, 'chord', [43, 53, 57, 60], 'F/G (G | F A C) -> play'],
  [9, 'gliss', 55, -3, 'minor-third gliss down -> back'],
  [12, 'gliss', 43, 3, 'minor-third gliss up -> forward'],
  [15, 'chord', [47, 50, 53], 'dim -> loop start'],
  [18, 'chord', [47, 50, 53], 'dim -> loop end'],
  [21, 'chord', [52, 53], 'semitone -> speed'],
  [24, 'chord', [41, 45, 48, 55], 'F(add9), F in the bass: same notes as F/G (should do nothing)'],
];
const buf = new Float32Array(SR * 28);
for (const p of plan) {
  if (p[1] === 'chord') S.addChord(buf, SR, { t0: p[0], midis: p[2], dur: 1.6, timbre: 'bassFinger', amp: 0.09, strum: 0.03 }, R);
  else S.addPluck(buf, SR, { t0: p[0], midi: p[2], dur: 1.4, timbre: 'bassFinger', amp: 0.1, glide: S.slide({ start: 0.2, dur: 0.12, span: p[3], fretted: true }) }, R);
}
S.addNoise(buf, SR, R);
S.writeWav(process.argv[2], buf, SR);
console.log(plan.map((p) => p[0] + 's ' + p[p.length - 1]).join('\n'));

// A scripted performance for the jump and your-voicings browser test (see test/jump_e2e.py).
const S = require('./synth.js');
const SR = 48000, R = S.rng(7);
const plan = [
  [3.0, [33, 40, 49], 'your voicing A1 E2 C#3 (1-5-10) -> jump, then'],
  [4.2, [45], '   the note A -> 50%'],
  [7.0, [38, 45, 54], 'the same voicing on D (any key) -> jump, then'],
  [8.2, [49], '   the note C# -> 90%'],
  [11.0, [40, 47, 52], 'E1-5-8: not that voicing, does nothing'],
  [14.0, [48, 52, 56], 'augmented (built-in) -> pause'],
  [17.0, [33, 40, 49], 'your voicing again, then no note -> no jump'],
];
const buf = new Float32Array(SR * 21);
for (const [t0, midis] of plan) S.addChord(buf, SR, { t0, midis, dur: midis.length === 1 ? 1.0 : 0.9, timbre: 'bassFinger', amp: 0.09, strum: 0.03 }, R);
S.addNoise(buf, SR, R);
S.writeWav(process.argv[2], buf, SR);
console.log(plan.map((p) => p[0] + 's ' + p[2]).join('\n'));

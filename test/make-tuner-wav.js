// For test/gestures_ui_e2e.py's fake microphone: a bass plucking E1 eight cents sharp, then a low B in tune,
// four times each, 3 s apart. usage: node test/make-tuner-wav.js e2e/tuner.wav
const S = require('./synth.js');
const sr = 48000, R = S.rng(4), buf = new Float32Array(sr * 24);
for (let k = 0; k < 8; k++) {
  const t0 = 0.3 + k * 3;
  S.addPluck(buf, sr, { t0, midi: k % 2 ? 23 : 28.08, dur: 2.6, timbre: 'bassFinger', amp: 0.12 }, R);
}
S.addNoise(buf, sr, R);
S.writeWav(process.argv[2], buf, sr);

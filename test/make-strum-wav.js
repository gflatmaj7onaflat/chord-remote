// For test/pedals_e2e.py's fake microphone: a five-string bass strummed open, each string a little out of
// tune (B +0, E -18, A +9, D -4, G +23 cents), four times, 4 s apart. usage: node test/make-strum-wav.js e2e/strum.wav
const S = require('./synth.js');
const sr = 48000, R = S.rng(8), buf = new Float32Array(sr * 17);
const det = [0, -18, 9, -4, 23];
for (let k = 0; k < 4; k++) S.addChord(buf, sr, { t0: 0.4 + k * 4, midis: [23, 28, 33, 38, 43].map((m, i) => m + det[i] / 100), dur: 3.6, timbre: 'bassFinger', amp: 0.07, strum: 0.03 }, R);
S.addNoise(buf, sr, R);
S.writeWav(process.argv[2], buf, sr);

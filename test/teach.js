// Teach flow: an awkward voicing the built-in recogniser rejects becomes reliable after teaching,
// without adding false triggers to ordinary playing.
const { Engine } = require('../src/engine.js');
const S = require('./synth.js');
const SR = 48000;
function render(midis, seed, timbre = 'bassFinger') {
  const R = S.rng(seed), buf = new Float32Array(SR * 3);
  S.addChord(buf, SR, { t0: 0.8, midis, dur: 1.6, timbre, amp: 0.08, strum: 0.03 }, R);
  S.addNoise(buf, SR, R); return buf;
}
function run(eng, buf) { const out = []; for (let i = 0; i < buf.length; i += 1024) out.push(...eng.process(buf.subarray(i, i + 1024))); return out; }
// A personal "sus" voicing the built-in rule rejects because it has a minor third: G C F Bb
const voicing = [43, 48, 53, 58];
let before = 0; for (let s = 1; s <= 10; s++) { const e = new Engine(SR, { instrument: 'bass' }); before += run(e, render(voicing, 100 + s)).some((x) => x.type === 'gesture' && x.gesture === 'sus'); }
const teacher = new Engine(SR, { instrument: 'bass' });
teacher.learn('sus');
const evs = run(teacher, render(voicing, 7));
const learned = evs.find((x) => x.type === 'learned');
console.log('learned event:', learned ? JSON.stringify(learned) : 'none', evs.filter((x) => x.type === 'gesture').length ? '(fired while teaching!)' : '');
const tpl = teacher.getLearned();
let after = 0, transposed = 0, fp = 0;
for (let s = 1; s <= 10; s++) {
  const e = new Engine(SR, { instrument: 'bass' }); e.setLearned(tpl);
  after += run(e, render(voicing, 100 + s)).some((x) => x.type === 'gesture' && x.gesture === 'sus');
  const e3 = new Engine(SR, { instrument: 'bass' }); e3.setLearned(tpl);
  transposed += run(e3, render(voicing.map((m) => m + 2), 150 + s)).some((x) => x.type === 'gesture' && x.gesture === 'sus');
  for (const dec of [[43, 46, 50, 53], [43, 46, 50], [43, 47, 50, 53], [43, 48, 50], [43, 50, 55], [43, 46, 53]]) {   // Gm7, Gm, G7, Gsus4, G5, G-Bb-F
    const e2 = new Engine(SR, { instrument: 'bass' }); e2.setLearned(tpl);
    fp += run(e2, render(dec, 200 + s)).filter((x) => x.type === 'gesture').length;
  }
}
console.log(`G-C-F-Bb as sus: ${before}/10 before teaching, ${after}/10 after, ${transposed}/10 a whole step up; false fires on 60 ordinary chords after teaching: ${fp}`);

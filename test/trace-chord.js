// Frame-by-frame view of what the chord analyser hears for one synthesized voicing.
// usage: node test/trace-chord.js bass bassFinger 43,45,50 [seed] ['{"threshold":0.8}']
'use strict';
const { Engine, chordName } = require('../src/engine.js');
const S = require('./synth.js');
const SR = 48000;
const [inst, timbre, midisStr, seed] = [process.argv[2], process.argv[3], process.argv[4], +(process.argv[5] || 3)];
const midis = midisStr.split(',').map(Number);
const R = S.rng(seed);
const buf = new Float32Array(SR * 3);
S.addChord(buf, SR, { t0: 0.8, midis, dur: 1.6, timbre, amp: 0.08, strum: inst === 'bass' ? 0.03 : 0.012 }, R);
S.addNoise(buf, SR, R);
const eng = new Engine(SR, Object.assign({ instrument: inst }, JSON.parse(process.argv[6] || '{}')));
const nm = (n) => ['C','C#','D','Eb','E','F','F#','G','Ab','A','Bb','B'][n % 12] + (Math.floor(n / 12) - 1);
for (let i = 0; i < buf.length; i += 1024) {
  const ev = eng.process(buf.subarray(i, i + 1024));
  const m = eng.monitor;
  if (m.t > 0.8 && m.t < 1.6 && m.chord) {
    const c = eng._chroma(m.t);
    console.log(m.t.toFixed(3), (m.candidate || '-').padEnd(8), m.chord.name.padEnd(12), m.chord.score.toFixed(2), 'mg', m.chord.margin.toFixed(2), '|', c.notes.map(n => nm(n.midi) + ':' + n.w.toFixed(2)).join(' '), ev.filter(e=>e.type==='gesture').map(e => '>>> ' + e.gesture).join(''));
  }
}

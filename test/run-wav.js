// Run the engine over a WAV file and print events: node test/run-wav.js file.wav [bass|guitar] [startSec]
const fs = require('fs');
const { Engine } = require('../src/engine.js');
const b = fs.readFileSync(process.argv[2]);
const sr = b.readUInt32LE(24), n = b.readUInt32LE(40) / 2;
const start = Math.round((+process.argv[4] || 0) * sr);
const pad = Math.round((+process.argv[5] || 0) * sr);
const x = new Float32Array(n - start + pad);
for (let i = start; i < n; i++) x[pad + i - start] = b.readInt16LE(44 + i * 2) / 32768;
const eng = new Engine(sr, { instrument: process.argv[3] || 'bass' });
for (let i = 0; i < x.length; i += 1024) for (const e of eng.process(x.subarray(i, i + 1024))) {
  if (e.type === 'gesture') console.log((e.t + (start - pad) / sr).toFixed(2), e.gesture, e.name || e.span || '');
  else if (e.type === 'onset') console.log((e.t + (start - pad) / sr).toFixed(2), '  onset, silence before', e.preQuietMs, 'ms');
}

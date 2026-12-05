// Tuner accuracy on sines and on synthetic bass and guitar plucks, down to a five-string's low B.
// usage: node test/tuner.mjs
import { createRequire } from 'module';
import { Tuner, tuneTo } from '../src/js/tuner.js';
const require = createRequire(import.meta.url);
const { makeFFT } = require('../src/engine.js');
const S = require('./synth.js');

let failures = 0;
function check(ok, label, detail) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== undefined ? ': ' + detail : ''}`);
  if (!ok) failures++;
}
const hzOf = (midi) => 440 * Math.pow(2, (midi - 69) / 12);
const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const nm = (m) => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);

// run a buffer through the tuner in 1024-sample blocks; readings between t0 and t1 seconds
function readings(buf, sr, t0, t1) {
  const tu = new Tuner(sr, { makeFFT });
  const out = [];
  for (let i = 0; i + 1024 <= buf.length; i += 1024) {
    const r = tu.push(buf.subarray(i, i + 1024));
    const t = (i + 1024) / sr;
    if (r && t >= t0 && t <= t1) out.push(r);
  }
  return out;
}

for (const sr of [48000, 44100]) {
  // sines: the method itself
  let worst = 0, missing = 0;
  for (const f of [30.87, 41.2, 55, 73.42, 98, 146.8, 196, 329.6, 659.3, 1318.5]) for (const det of [-31, -7, 0, 12, 44]) {
    const hz = f * Math.pow(2, det / 1200);
    const buf = new Float32Array(Math.round(1.2 * sr));
    for (let i = 0; i < buf.length; i++) buf[i] = 0.1 * Math.sin(2 * Math.PI * hz * i / sr);
    const rs = readings(buf, sr, 0.5, 1.2);
    if (!rs.length) { missing++; continue; }
    const r = rs[rs.length - 1];
    worst = Math.max(worst, Math.abs(1200 * Math.log2(r.hz / hz)));
  }
  check(!missing && worst < 0.3, `${sr} Hz: sines from 31 Hz to 1.3 kHz, worst error`, `${worst.toFixed(3)} cents${missing ? ', ' + missing + ' unread' : ''}`);

  // plucks: bass (B0 to C3) and guitar (E2 to E6), detuned up to ±40 cents, read once the pluck settles.
  // A stiff string's partials run sharp (inharmonicity), so its first partial is the pitch to match.
  const R = S.rng(7);
  for (const [inst, midis, timbres] of [
    ['bass', [23, 26, 28, 31, 33, 36, 38, 40, 43, 45, 48], ['bassFinger', 'bassPick', 'bassNeck']],
    ['guitar', [40, 45, 47, 50, 52, 55, 59, 64, 69, 76, 88], ['gtrBright', 'gtrWarm']],
  ]) {
    let wrongNote = [], worstC = 0, unread = [];
    for (const midi of midis) for (const timbre of timbres) for (let k = 0; k < 2; k++) {
      const det = (R() * 2 - 1) * 40;
      const buf = new Float32Array(Math.round(2.4 * sr));
      S.addPluck(buf, sr, { t0: 0.2, midi: midi + det / 100, dur: 2.0, timbre, amp: 0.08 * Math.pow(10, (R() * 12 - 6) / 20) }, R);
      S.addNoise(buf, sr, R);
      const rs = readings(buf, sr, 0.75, 1.6);
      if (!rs.length) { unread.push(nm(midi) + ' ' + timbre); continue; }
      const r = rs[rs.length - 1];
      const B = S.TIMBRES[timbre].B || 0;
      const first = hzOf(midi + det / 100) * Math.sqrt(1 + B);
      const t = tuneTo(r.hz, 440);
      if (t.note !== midi) wrongNote.push(`${nm(midi)}${det >= 0 ? '+' : ''}${det.toFixed(0)}c ${timbre} read ${nm(t.note)}`);
      else worstC = Math.max(worstC, Math.abs(1200 * Math.log2(r.hz / first)));
    }
    check(!wrongNote.length && !unread.length, `${sr} Hz ${inst}: the right note every time`, [...wrongNote, ...unread.map((u) => u + ' unread')].join('; ') || `${midis.length * timbres.length * 2} plucks`);
    check(worstC < 2, `${sr} Hz ${inst}: within 2 cents of the string`, `worst ${worstC.toFixed(2)} cents`);
  }
}

// one tuner through a run of notes, low to high and back: each note's first reading shown is already
// close (no flash from the pick's attack), and a jump of several octaves still comes through the filter
for (const sr of [48000, 44100]) {
  const R = S.rng(21);
  const notes = [[23, 0, 'bassFinger'], [64, 5, 'gtrBright'], [28, 8, 'bassPick'], [23, -6, 'bassNeck'], [40, 0, 'bassFinger'], [76, -12, 'gtrWarm'], [33, 3, 'bassFinger']];
  const seg = 2.6, buf = new Float32Array(Math.round(seg * notes.length * sr + sr));
  notes.forEach(([m, c, timbre], i) => S.addPluck(buf, sr, { t0: 0.3 + i * seg, midi: m + c / 100, dur: 2.2, timbre, amp: 0.1 }, R));
  S.addNoise(buf, sr, R);
  const tu = new Tuner(sr, { makeFFT });
  const got = notes.map(() => []);
  for (let i = 0; i + 1024 <= buf.length; i += 1024) {
    const r = tu.push(buf.subarray(i, i + 1024)), t = (i + 1024) / sr, k = Math.floor((t - 0.3) / seg);
    if (r && k >= 0 && k < notes.length && r.t > 0.3 + k * seg) got[k].push(r);
  }
  const bad = [];
  notes.forEach(([m, c, timbre], k) => {
    const want = hzOf(m + c / 100) * Math.sqrt(1 + (S.TIMBRES[timbre].B || 0));
    const mine = got[k].filter((r) => tuneTo(r.hz, 440).note === m);
    const err = mine.map((r) => 1200 * Math.log2(r.hz / want));
    // settled: from 0.6 s after the pluck until the string is muted at 2.2 s
    const settled = got[k].filter((r) => r.t > 0.3 + k * seg + 0.6 && r.t < 0.3 + k * seg + 2.1);
    const se = settled.map((r) => 1200 * Math.log2(r.hz / want)).sort((a, b) => a - b), med = se.length ? se[se.length >> 1] : NaN;
    const stray = settled.some((r) => tuneTo(r.hz, 440).note !== m);
    if (!mine.length || Math.abs(err[0]) > 4 || stray || !(Math.abs(med) <= 2))
      bad.push(`${nm(m)}: first ${err.length ? err[0].toFixed(1) : '-'} settled ${se.length ? med.toFixed(1) : '-'} cents${stray ? ', other notes while it rang' : ''}`);
  });
  check(!bad.length, `${sr} Hz: a run of notes from low B to E5 through one tuner: first reading within 4 cents, settled within 2`, bad.join('; ') || notes.map(([m]) => nm(m)).join(' '));
}

// quiet input and hum give no reading
{
  const sr = 48000, R = S.rng(3), buf = new Float32Array(sr * 2);
  S.addNoise(buf, sr, R);
  check(!readings(buf, sr, 0, 2).length, 'hiss and hum alone give no reading');
}
// the reference for A moves the note grid
{
  const a = tuneTo(442, 440), b = tuneTo(442, 442), c = tuneTo(430, 440);
  check(a.note === 69 && Math.abs(a.cents - 7.85) < 0.01 && Math.abs(b.cents) < 1e-9 && c.note === 69 && Math.abs(c.cents + 39.8) < 0.1, 'tuning reference', `${a.cents.toFixed(2)} ${b.cents.toFixed(2)} ${c.cents.toFixed(2)}`);
}
// cost: one analysis of the 170 ms window
{
  const sr = 48000, tu = new Tuner(sr, { makeFFT }), buf = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) buf[i] = 0.1 * Math.sin(i / 7);
  for (let i = 0; i < 20; i++) tu.push(buf);
  const t0 = performance.now();
  for (let i = 0; i < 50; i++) tu.analyse();
  const ms = (performance.now() - t0) / 50;
  check(ms < 12, 'one analysis', `${ms.toFixed(2)} ms, ${(ms * 25 / 10).toFixed(1)}% of a core at 25 a second`);
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);

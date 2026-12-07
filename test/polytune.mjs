// Strum-all tuning on synthetic strums: every string detuned at random by up to ±35 cents, read at once.
// usage: node --no-warnings test/polytune.mjs [--n 16]
import { createRequire } from 'module';
import { PolyTuner, STRING_SETS } from '../src/js/polytune.js';
const require = createRequire(import.meta.url);
const { makeFFT } = require('../src/engine.js');
const S = require('./synth.js');

const args = process.argv.slice(2);
const N = +(args[args.indexOf('--n') + 1] || 16) || 16;
let failures = 0;
function check(ok, label, detail) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== undefined ? ': ' + detail : ''}`);
  if (!ok) failures++;
}
const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const nm = (m) => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);

function read(sr, set, notes, timbre, R, { strum = 0.02, from = 1.7, to = 2.6 } = {}) {
  const buf = new Float32Array(Math.round(2.8 * sr));
  S.addChord(buf, sr, { t0: 0.2, midis: notes, dur: 2.6, timbre, amp: 0.06, strum }, R);
  S.addNoise(buf, sr, R);
  const pt = new PolyTuner(sr, { makeFFT });
  pt.setStrings(set.midis, 440);
  const got = [];
  for (let i = 0; i + 1024 <= buf.length; i += 1024) {
    const r = pt.push(buf.subarray(i, i + 1024)), t = (i + 1024) / sr;
    if (r && t >= from && t <= to) got.push(r);
  }
  return got;
}

// Two cases. Out of tune anywhere: a string with a band of its own must read right; one whose band holds
// a lower string's harmonic (guitar's B and high E, drop D's D3) may be ambiguous, but then it's marked
// shared. Lower strings in tune (how people tune: from the bottom), the rest anywhere: all read right.
for (const sr of [48000, 44100]) {
  for (const [key, timbres] of [['guitar', ['gtrBright', 'gtrWarm']], ['guitarDropD', ['gtrBright']], ['bass4', ['bassFinger', 'bassPick']], ['bass5', ['bassFinger', 'bassNeck', 'bassPick']]]) {
    const set = STRING_SETS[key], R = S.rng(17 + set.midis.length);
    for (const lowTuned of [false, true]) {
      let polyHits = 0, missed = 0, okStrums = 0, unmarked = 0, worst = 0;
      const per = set.midis.map(() => 0);
      for (let n = 0; n < N; n++) {
        const timbre = timbres[n % timbres.length];
        const det = set.midis.map((m, i) => (lowTuned && i < Math.ceil(set.midis.length / 2) ? (R() * 2 - 1) * 2 : (R() * 2 - 1) * 35));
        const got = read(sr, set, set.midis.map((m, i) => m + det[i] / 100), timbre, R);
        const last = got[got.length - 1];
        if (!last) { missed++; continue; }
        if (last.poly) polyHits++;
        const B = S.TIMBRES[timbre].B || 0;
        let ok = true;
        last.strings.forEach((st, i) => {
          if (!st.heard) { ok = false; per[i] = Infinity; return; }
          const e = Math.abs(st.cents - det[i] - 1200 * Math.log2(Math.sqrt(1 + B))); // against the first partial
          per[i] = Math.max(per[i], e);
          // a string sharing its partials with lower ones (guitar's B and high E, drop D's D3) can't be told apart from
          // their harmonics within about 5 cents, even over 1.4 s: 6 cents for those, 3 for the rest
          const tol = st.shared ? 6 : 3;
          if (e > tol) { if (lowTuned || !st.shared) ok = false; if (!st.shared) unmarked++; } else worst = Math.max(worst, e);
        });
        if (ok) okStrums++;
      }
      const detail = set.midis.map((m, i) => `${nm(m)} ${Number.isFinite(per[i]) ? per[i].toFixed(1) : 'missed'}`).join(', ');
      if (!lowTuned) check(polyHits === N && !missed, `${sr} Hz ${set.label}: a strum shows every string`, `${polyHits}/${N}`);
      check(okStrums === N, `${sr} Hz ${set.label}, ${lowTuned ? 'lower strings in tune: every string right (3 cents, 6 where partials are shared)' : 'all out of tune: strings with a band of their own within 3 cents, the rest marked when unsure'}`, `${okStrums}/${N}; worst per string ${detail}`);
    }
  }
}

// one string, or two, is a job for the one-note tuner
{
  const sr = 48000, R = S.rng(5);
  let poly = 0, n = 0;
  for (const [key, timbre] of [['guitar', 'gtrBright'], ['bass5', 'bassFinger']]) {
    const set = STRING_SETS[key];
    for (const m of set.midis) {
      const got = read(sr, set, [m + (R() * 2 - 1) * 0.2], timbre, R);
      n++; if (got.some((r) => r.poly)) poly++;
    }
    for (let i = 0; i + 1 < set.midis.length; i++) {
      const got = read(sr, set, [set.midis[i], set.midis[i + 1]], timbre, R);
      n++; if (got.some((r) => r.poly)) poly++;
    }
  }
  check(poly === 0, 'one or two strings stay with the one-note tuner', `${poly} of ${n} read as a strum`);
}
// a strum of fretted notes away from the open strings isn't taken for the strings
{
  const sr = 48000, R = S.rng(9), set = STRING_SETS.guitar;
  const got = read(sr, set, [43, 47, 50, 55, 59, 67], 'gtrWarm', R); // a G chord
  const last = got[got.length - 1];
  const shown = last ? last.strings.filter((s) => s.heard && Math.abs(s.cents) < 40).length : 0;
  check(!last || !last.poly || shown <= 4, 'a G chord doesn’t pass for six open strings', last ? `${last.poly ? 'strum' : 'one-note'}, ${shown} strings read` : 'nothing');
}
// cost
{
  const sr = 48000, pt = new PolyTuner(sr, { makeFFT }), b = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) b[i] = 0.1 * Math.sin(i / 5);
  for (let i = 0; i < 40; i++) pt.push(b);
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) pt.analyse();
  const ms = (performance.now() - t0) / 20;
  check(ms < 25, 'one analysis', `${ms.toFixed(1)} ms, ${(ms / 100 * 100).toFixed(0)}% of a core at 10 a second`);
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);

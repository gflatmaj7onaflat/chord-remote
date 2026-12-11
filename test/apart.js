// Notes played one after the other must not make a chord gesture: a half step (or a major seventh) plucked as
// two separate notes 130-400 ms apart, across two strings with the first still ringing or twice on one string,
// and the notes of an augmented or diminished triad picked one by one. The same notes struck together still
// must fire. (A strum's strings come within 70 ms of each other, and the first ~40 ms after a pluck count as
// its strum, so two notes more than about 110 ms apart are separate, give or take a hop.)
// usage: node test/apart.js [--n 30] [--seed 5] [--verbose] [--opts '{"strumGapMs":60}']
'use strict';
const { Engine } = require('../src/engine.js');
const S = require('./synth.js');

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => {
  if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]);
  return acc;
}, []));
const SR = 48000, N = +(args.n || 30), SEED = +(args.seed || 5), VERBOSE = !!args.verbose;
const OPTS = args.opts ? JSON.parse(args.opts) : {};
const timbres = (inst) => (inst === 'bass' ? ['bassFinger', 'bassPick', 'bassNeck'] : ['gtrBright', 'gtrWarm']);
const SETS = { half: [0, 1], maj7: [0, 11], aug: [0, 4, 8], dim: [0, 3, 6] };
const CLS = { half: 'cluster', maj7: 'cluster', aug: 'aug', dim: 'dim' };

function run(inst, build, R) {
  const buf = new Float32Array(Math.round(3.4 * SR));
  build(buf, 0.8);
  S.addNoise(buf, SR, R, { humDb: -62 });
  const eng = new Engine(SR, Object.assign({ instrument: inst }, OPTS));
  const ev = [];
  for (let i = 0; i < buf.length; i += 128) for (const e of eng.process(buf.subarray(i, i + 128))) ev.push(e);
  const g = ev.filter((e) => e.type === 'gesture');
  g.blocked = !!(eng.onset && eng.onset.lateAt != null); // the strum was judged to have a note played after it
  return g;
}

// gap: seconds between one note and the next; same: one string (each new note stops the last)
function notes(inst, kind, gap, same, down, R) {
  const timbre = timbres(inst)[Math.floor(R() * timbres(inst).length)];
  const lo = inst === 'bass' ? 38 : 45, hi = inst === 'bass' ? 50 : 57;
  const root = lo + Math.floor(R() * (hi - lo + 1));
  let midis = SETS[kind].map((iv) => root + iv);
  if (down) midis = midis.reverse();                    // the higher note first
  const amp = 0.08 * Math.pow(10, (R() * 10 - 5) / 20);
  const starts = [0];
  for (let k = 1; k < midis.length; k++) starts.push(starts[k - 1] + gap * (0.85 + 0.3 * R()));
  const g = run(inst, (buf, t0) => midis.forEach((m, k) => {
    const end = same && k < midis.length - 1 ? starts[k + 1] + 0.012 : 1.6;
    // a later note anywhere from a little louder to clearly softer than the first
    const a = k ? amp * Math.pow(10, (R() * 11 - 8) / 20) : amp;
    S.addPluck(buf, SR, { t0: t0 + starts[k], midi: m, dur: end - starts[k], timbre, amp: a }, R);
  }), R);
  const fired = g.filter((e) => e.gesture === CLS[kind]);
  if (gap < 0.13 && !fired.length && g.blocked) blockedTogether++;
  if (VERBOSE && (gap >= 0.13) === fired.length > 0) console.log(`    ${inst} ${kind} ${midis.join(',')} ${Math.round(gap * 1000)} ms apart${same ? ' on one string' : ''} ${timbre}: ${g.map((e) => e.gesture + (e.name ? '(' + e.name + ')' : '')).join(', ') || 'nothing'}`);
  return fired.length > 0;
}

let apartFired = 0, togetherMissed = 0, togetherTotal = 0, blockedTogether = 0;
for (const inst of ['bass', 'guitar']) {
  const R = S.rng(SEED + (inst === 'bass' ? 0 : 999));
  console.log(`=== ${inst} (${N} each) ===`);
  for (const kind of ['half', 'maj7', 'aug', 'dim']) {
    const row = [];
    for (const [label, lo, hi, same] of [['apart 130-400 ms', 0.13, 0.4, false], ['apart on one string', 0.13, 0.4, true]]) {
      if (same && kind !== 'half') continue;            // a triad can't be picked on one string and still ring
      let n = 0;
      for (let i = 0; i < N; i++) n += notes(inst, kind, lo + R() * (hi - lo), same, R() < 0.5, R) ? 1 : 0;
      apartFired += n;
      row.push(`${label}: ${n}/${N} fired`);
    }
    let n = 0;
    for (let i = 0; i < N; i++) n += notes(inst, kind, R() * (inst === 'bass' ? 0.04 : 0.025), false, R() < 0.5, R) ? 1 : 0;
    togetherMissed += N - n; togetherTotal += N;
    row.push(`struck together: ${n}/${N} fired`);
    console.log(`${kind.padEnd(5)} ${row.join('   ')}`);
  }
}
console.log(`notes played apart that made a chord: ${apartFired}`);
console.log(`chords struck together that were missed: ${togetherMissed} of ${togetherTotal} (${blockedTogether} of them taken for notes played apart)`);
process.exitCode = apartFired || blockedTogether ? 1 : 0;

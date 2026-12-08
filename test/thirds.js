// Fast thirds must not fire a slide: G then B♭ quickly, as a hammer-on (or pull-off), as two plucks on one string,
// and on two strings with the first still ringing. Real slides of a third must still fire.
// usage: node test/thirds.js [--n 40] [--seed 3] [--verbose] [--opts '{"glissMaxStep":1.4}']
'use strict';
const { Engine } = require('../src/engine.js');
const S = require('./synth.js');

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => {
  if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]);
  return acc;
}, []));
const SR = 48000, N = +(args.n || 40), SEED = +(args.seed || 3), VERBOSE = !!args.verbose;
const OPTS = args.opts ? JSON.parse(args.opts) : {};
const timbres = (inst) => (inst === 'bass' ? ['bassFinger', 'bassPick', 'bassNeck'] : ['gtrBright', 'gtrWarm']);

function run(inst, build, R) {
  const buf = new Float32Array(Math.round(3.2 * SR));
  build(buf, 0.8);
  S.addNoise(buf, SR, R, { humDb: -62 });
  const eng = new Engine(SR, Object.assign({ instrument: inst }, OPTS));
  const ev = [];
  for (let i = 0; i < buf.length; i += 128) for (const e of eng.process(buf.subarray(i, i + 128))) ev.push(e);
  return ev.filter((e) => e.type === 'gesture');
}

// one case: kind of playing, interval in semitones (+ up), how long the first note sounds
function third(inst, kind, iv, R) {
  const timbre = timbres(inst)[Math.floor(R() * timbres(inst).length)];
  const lo = inst === 'bass' ? 31 : 45;
  const start = lo + 3 + Math.floor(R() * 12);
  const first = 0.05 + R() * 0.15;                      // 50-200 ms: really fast to quick
  const amp = 0.1 * Math.pow(10, (R() * 10 - 5) / 20);
  const second = amp * Math.pow(10, (-(R() * 8)) / 20); // the second note no louder, often softer
  const g = run(inst, (buf, t0) => {
    if (kind === 'hammer') S.addPluck(buf, SR, { t0, midi: start, dur: 1.4, timbre, amp, glide: (tr) => (tr < first ? 0 : iv) }, R);
    else if (kind === 'repluck') {                      // same string: the new note stops the old one
      S.addPluck(buf, SR, { t0, midi: start, dur: first + 0.012, timbre, amp }, R);
      S.addPluck(buf, SR, { t0: t0 + first, midi: start + iv, dur: 1.3, timbre, amp: second }, R);
    } else {                                            // across strings: the first keeps ringing a little
      S.addPluck(buf, SR, { t0, midi: start, dur: first + 0.15 + R() * 0.3, timbre, amp }, R);
      S.addPluck(buf, SR, { t0: t0 + first, midi: start + iv, dur: 1.3, timbre, amp: second }, R);
    }
  }, R);
  const slides = g.filter((e) => e.gesture === 'glissUp' || e.gesture === 'glissDown');
  if (VERBOSE && slides.length) console.log(`    ${inst} ${kind} ${iv > 0 ? '+' : ''}${iv} from ${start} after ${Math.round(first * 1000)} ms ${timbre}: ${slides.map((e) => e.gesture + ' ' + e.span + 'st ' + e.ms + 'ms').join(', ')}`);
  return slides.length > 0;
}

function slideCase(inst, dir, span, R) {
  const timbre = timbres(inst)[Math.floor(R() * timbres(inst).length)];
  const lo = inst === 'bass' ? 31 : 45;
  const start = dir > 0 ? lo + Math.floor(R() * 12) : lo + 14 + Math.floor(R() * 10);
  const hold = 0.08 + R() * 0.25;
  const glide = S.slide({ start: hold, dur: span * (0.025 + R() * 0.035), span: dir * span, fretted: R() < 0.7 });
  const amp = 0.1 * Math.pow(10, (R() * 10 - 5) / 20);
  const g = run(inst, (buf, t0) => S.addPluck(buf, SR, { t0, midi: start, dur: 1.6, timbre, amp, glide }, R), R);
  return g.some((e) => e.gesture === (dir > 0 ? 'glissUp' : 'glissDown'));
}

let falseTotal = 0, missed = 0;
for (const inst of ['bass', 'guitar']) {
  const R = S.rng(SEED + (inst === 'bass' ? 0 : 777));
  console.log(`=== ${inst} (${N} each) ===`);
  for (const kind of ['hammer', 'repluck', 'strings']) for (const iv of [3, 4, -3, -4]) {
    let n = 0;
    for (let i = 0; i < N; i++) n += third(inst, kind, iv, R) ? 1 : 0;
    falseTotal += n;
    console.log(`fast ${kind.padEnd(7)} ${(iv > 0 ? '+' : '') + iv}: ${n}/${N} read as a slide`);
  }
  for (const [dir, span] of [[1, 3], [-1, 3], [1, 5], [-1, 5]]) {
    let n = 0;
    for (let i = 0; i < N; i++) n += slideCase(inst, dir, span, R) ? 1 : 0;
    missed += N - n;
    console.log(`real slide ${dir > 0 ? 'up' : 'down'} ${span}: ${n}/${N} caught`);
  }
}
console.log(`fast thirds read as slides: ${falseTotal}`);
console.log(`real slides missed: ${missed}`);
process.exitCode = falseTotal || missed ? 1 : 0;

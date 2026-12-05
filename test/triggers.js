// Switches set off by other chords: any chord kind the recogniser knows can be made a gesture
// (engine option `commands`), and the kinds left out go back to being ordinary chords.
// usage: node test/triggers.js [--n 6]
'use strict';
const { Engine, KINDS } = require('../src/engine.js');
const S = require('./synth.js');

const args = process.argv.slice(2);
const N = +(args[args.indexOf('--n') + 1] || 6) || 6;
const VERBOSE = args.includes('--verbose');
const SR = 48000;
let failures = 0;
function check(ok, label, detail) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== undefined ? ': ' + detail : ''}`);
  if (!ok) failures++;
}

const TIMBRES = { bass: ['bassFinger', 'bassPick', 'bassNeck'], guitar: ['gtrBright', 'gtrWarm'] };
// fire a chord after a moment of silence; returns the gestures the engine reported
function play(set, inst, R, opts) {
  const lo = inst === 'bass' ? 38 : 45, root = lo + Math.floor(R() * 12);
  let midis = set.map((iv) => root + iv);
  if (inst === 'guitar' && set.length >= 3 && R() < 0.5) midis.push(root + 12);
  midis = [...new Set(midis)].sort((a, b) => a - b);
  const timbre = TIMBRES[inst][Math.floor(R() * TIMBRES[inst].length)];
  const buf = new Float32Array(Math.round(3.4 * SR));
  S.addChord(buf, SR, { t0: 0.8, midis, dur: 1.6, timbre, amp: 0.08 * Math.pow(10, (R() * 12 - 6) / 20), strum: inst === 'bass' ? 0.03 : 0.012 }, R);
  S.addNoise(buf, SR, R);
  const eng = new Engine(SR, Object.assign({ instrument: inst }, opts));
  let heard = '';
  if (VERBOSE) { const w = eng._whole.bind(eng); eng._whole = (c, b) => { const r = w(c, b); if (r) heard = c.notes.map((n) => n.midi + ':' + n.w.toFixed(2)).join(' '); return r; }; }
  const out = [];
  for (let i = 0; i < buf.length; i += 128) for (const e of eng.process(buf.subarray(i, i + 128))) if (e.type === 'gesture') {
    out.push(e.gesture);
    if (VERBOSE) console.log(`    ${inst} ${timbre} played ${midis.join(',')} -> ${e.gesture} (${e.name}) score ${e.score} margin ${e.margin}; heard ${heard}`);
  }
  return out;
}
function rate(set, inst, opts, want, seed) {
  const R = S.rng(seed);
  let hit = 0, other = [];
  for (let i = 0; i < N; i++) {
    const g = play(set, inst, R, opts);
    if (want && g.includes(want)) hit++;
    other.push(...g.filter((x) => x !== want));
  }
  return { hit, other };
}

const CASES = [
  // switch 1 set off by a minor 7th instead of the augmented triad
  // A bright guitar's minor triad can still set off a minor 7th trigger now and then (about 1 in 16): its 3rd
  // is heard an octave high, so that note's 3rd harmonic (the 7th) sits a plain fifth above it, as loud as a
  // played note. One stray in a run is allowed there; everyday chords are flagged as such in the app.
  { label: 'minor 7th as a trigger', commands: ['min7', 'sus', 'dim', 'cluster'], fire: [['min7', [0, 3, 7, 10]]], quiet: [['aug', [0, 4, 8]], ['dom7', [0, 4, 7, 10]], ['maj7', [0, 4, 7, 11]], ['min', [0, 3, 7], 1]] },
  { label: 'half-diminished as a trigger', commands: ['aug', 'sus', 'm7b5', 'cluster'], fire: [['m7b5', [0, 3, 6, 10]]], quiet: [['min7', [0, 3, 7, 10]], ['dim7', [0, 3, 6, 9]], ['dim', [0, 3, 6]], ['min', [0, 3, 7]]] },
  { label: 'major triad as a trigger', commands: ['maj', 'sus', 'dim', 'cluster'], fire: [['maj', [0, 4, 7]]], quiet: [['min', [0, 3, 7]], ['aug', [0, 4, 8]], ['sus2', [0, 2, 7]]] },
  { label: 'major third (two notes) as a trigger', commands: ['aug', 'sus', 'dim', 'M3'], fire: [['M3', [0, 4]], ['M3', [0, 16]]], quiet: [['maj', [0, 4, 7]], ['m3', [0, 3]], ['fifth', [0, 7]]] },
  { label: 'tritone (two notes) as a trigger', commands: ['aug', 'sus', 'TT', 'cluster'], fire: [['TT', [0, 6]]], quiet: [['fifth', [0, 7]], ['fourth', [0, 5]], ['dim', [0, 3, 6]]] },
  { label: 'fourth or fifth as a trigger', commands: ['aug', 'sus', 'dim', 'P5'], fire: [['P5', [0, 7]], ['P5', [0, 5]]], quiet: [['maj', [0, 4, 7]], ['TT', [0, 6]]] },
  { label: 'major 7th as a trigger', commands: ['maj7', 'sus', 'dim', 'cluster'], fire: [['maj7', [0, 4, 7, 11]]], quiet: [['maj', [0, 4, 7]], ['M3+5', [0, 4, 7, 12]], ['dom7', [0, 4, 7, 10]], ['min', [0, 3, 7]]] },
  { label: 'augmented 7th next to the augmented triad', commands: ['aug', 'aug7', 'dim', 'cluster'], fire: [['aug7', [0, 4, 8, 10]], ['aug', [0, 4, 8]]], quiet: [['dom7', [0, 4, 7, 10]]] },
];

let seed = 11;
for (const inst of ['bass', 'guitar']) {
  for (const c of CASES) {
    for (const [want, set] of c.fire) {
      const r = rate(set, inst, { commands: c.commands }, want, seed++);
      check(r.hit >= Math.ceil(0.75 * N) && r.other.length === 0, `${inst}: ${c.label}, ${set.join('-')} fires ${want}`, `${r.hit}/${N}${r.other.length ? ', also ' + r.other.join(' ') : ''}`);
    }
    for (const [name, set, allow = 0] of c.quiet) {
      const r = rate(set, inst, { commands: c.commands }, null, seed++);
      check(r.other.length <= allow, `${inst}: ${c.label}, ${name} (${set.join('-')}) fires nothing${allow ? ' (at most ' + allow + ' stray)' : ''}`, r.other.join(' ') || 'nothing');
    }
  }
  // a chord taken off the switches is an ordinary chord again
  let r = rate([0, 4, 8], inst, { commands: ['min7', 'sus', 'dim', 'cluster'] }, null, seed++);
  check(r.other.length === 0, `${inst}: augmented with no switch fires nothing`, r.other.join(' ') || 'nothing');
  r = rate([0, 10, 14, 17], inst, { commands: ['aug', 'dim', 'cluster'] }, null, seed++);
  check(r.other.length === 0, `${inst}: F/G with the sus switch moved fires nothing`, r.other.join(' ') || 'nothing');
  r = rate([0, 10, 14, 17], inst, { commands: ['maj7', 'sus', 'dim', 'cluster'] }, 'sus', seed++);
  check(r.hit >= Math.ceil(0.75 * N), `${inst}: F/G still fires sus next to a moved switch`, `${r.hit}/${N} ${r.other.join(' ')}`);
  // a switch whose action is off doesn't fire
  r = rate([0, 3, 7, 10], inst, { commands: ['min7', 'sus', 'dim', 'cluster'], enabled: { min7: false } }, null, seed++);
  check(r.other.length === 0, `${inst}: a trigger switched off fires nothing`, r.other.join(' ') || 'nothing');
}

// changing the triggers on a running engine rebuilds its chord templates
{
  const eng = new Engine(SR, {});
  const cmdKinds = () => [...new Set(eng.templates.filter((t) => t.cmd).map((t) => t.cls))].sort().join();
  check(cmdKinds() === 'aug,cluster,dim', 'default command chords', cmdKinds());
  eng.setOptions({ commands: ['min7', 'sus', 'dim', 'nonsense'] });
  check(cmdKinds() === 'dim,min7' && eng.opts.commands.join() === 'dim,min7,sus', 'commands can change while running, unknown kinds dropped', cmdKinds() + ' / ' + eng.opts.commands.join());
  eng.setLearned({ min7: Array(12).fill(0).map((_, i) => ([0, 3, 7, 10].includes(i) ? 1 : 0)), bogus: Array(12).fill(1) });
  check(Object.keys(eng.getLearned()).join() === 'min7', 'any chord kind can be taught, other keys are dropped', Object.keys(eng.getLearned()).join());
  let threw = false;
  try { eng.learn('glissUp'); } catch (e) { threw = true; }
  check(threw, 'a gliss cannot be taught');
  check(Object.keys(KINDS).length >= 25, 'every chord kind is exported', Object.keys(KINDS).length);
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);

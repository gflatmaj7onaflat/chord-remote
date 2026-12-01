// Gesture-engine evaluation on synthetic audio.
// usage: node test/run.js [--inst bass|guitar|both] [--n 24] [--seed 1] [--opts '{"threshold":0.8}'] [--verbose]
'use strict';
const { Engine } = require('../src/engine.js');
const S0 = require('./synth.js');
const S = Object.assign({}, S0, {
  addPluck: (b, sr, o, R) => S0.addPluck(b, sr, Object.assign({}, o, { midi: o.midi + DETUNE, amp: o.amp * GAIN }), R),
  addChord: (b, sr, o, R) => S0.addChord(b, sr, Object.assign({}, o, { midis: o.midis.map((m) => m + DETUNE), amp: o.amp * GAIN }), R),
  addNoise: (b, sr, R) => S0.addNoise(b, sr, R, { humDb: HUM }),
});

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => {
  if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]);
  return acc;
}, []));
const SR = +(args.sr || 48000);
const NPER = +(args.n || 24);
const SEED = +(args.seed || 1);
const OPTS = args.opts ? JSON.parse(args.opts) : {};
const VERBOSE = !!args.verbose;
const DETUNE = +(args.detune || 0);            // semitones added to every note (out-of-tune instrument)
const GAIN = Math.pow(10, +(args.gain || 0) / 20); // input level change in dB
const HUM = args.hum !== undefined ? +args.hum : -62;
const INSTS = args.inst === 'both' || !args.inst ? ['bass', 'guitar'] : [args.inst];

const CHORDS = {
  // command chords
  aug: { set: [0, 4, 8], expect: 'aug' },
  F_over_G: { set: [0, 10, 14, 17], expect: 'sus' },      // G | F A C
  sus_quartal: { set: [0, 5, 10], expect: 'sus' },        // G C F
  sus_b7_9: { set: [0, 10, 14], expect: 'sus' },          // G F A
  sus7sus4: { set: [0, 5, 7, 10], expect: 'sus' },        // G C D F
  Dm7_over_G: { set: [0, 7, 10, 14, 17], expect: 'sus' }, // G D F A C
  dim: { set: [0, 3, 6], expect: 'dim' },
  dim7: { set: [0, 3, 6, 9], expect: 'dim' },
  m2: { set: [0, 1], expect: 'cluster' },
  M7dyad: { set: [0, 11], expect: 'cluster' },
  // things people play anyway
  maj: { set: [0, 4, 7] }, min: { set: [0, 3, 7] }, power: { set: [0, 7] }, power8: { set: [0, 7, 12] },
  sus2: { set: [0, 2, 7] }, sus4: { set: [0, 5, 7] }, add9: { set: [0, 4, 7, 14] },   // F(add9) = F/G's notes, F in the bass
  dom7: { set: [0, 4, 7, 10] }, dom9: { set: [0, 4, 7, 10, 14] }, maj7: { set: [0, 4, 7, 11] }, min7: { set: [0, 3, 7, 10] },
  m11: { set: [0, 3, 7, 10, 17] }, m7b5: { set: [0, 3, 6, 10] }, six: { set: [0, 4, 7, 9] },
  note: { set: [0] }, octave: { set: [0, 12] }, tenth: { set: [0, 16] }, m10: { set: [0, 15] }, sixth: { set: [0, 9] },
  b7dyad: { set: [0, 10] }, tritone: { set: [0, 6] }, fifth8: { set: [0, 7, 12] }, M3: { set: [0, 4] }, m3: { set: [0, 3] },
};

function voice(set, root, inst, R) {
  let notes = set.map((iv) => root + iv);
  if (inst === 'guitar' && set.length >= 3) {
    if (R() < 0.6) notes.push(root + 12);
    if (R() < 0.35) notes.push(root + set[1] + 12);
  }
  return [...new Set(notes)].sort((a, b) => a - b);
}

function runAudio(buf, inst, extra) {
  const eng = new Engine(SR, Object.assign({ instrument: inst }, OPTS, extra || {}));
  const ev = [];
  const B = 128;
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < buf.length; i += B) for (const e of eng.process(buf.subarray(i, i + B))) ev.push(e);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { ev, ms };
}

function timbresFor(inst) { return inst === 'bass' ? ['bassFinger', 'bassPick', 'bassNeck'] : ['gtrBright', 'gtrWarm']; }

let cpuMs = 0, audioSec = 0;
function evalCase(inst, build, expect, label, R) {
  const dur = 3.6;
  const buf = new Float32Array(Math.round(dur * SR));
  const t0 = 0.8;
  build(buf, t0);
  S.addNoise(buf, SR, R);
  const { ev, ms } = runAudio(buf, inst);
  cpuMs += ms; audioSec += dur;
  const g = ev.filter((e) => e.type === 'gesture');
  const hit = g.find((e) => e.gesture === expect);
  const wrong = g.filter((e) => e.gesture !== expect);
  if (VERBOSE && ((expect && !hit) || wrong.length)) console.log('   ', label, expect || 'none', '->', g.map((e) => `${e.gesture}${e.name ? '(' + e.name + ')' : ''}@${(e.t - t0).toFixed(2)}`).join(' ') || 'nothing');
  return { hit: !!hit, wrong: wrong.length, latency: hit ? hit.t - t0 : null };
}

function chordCase(inst, kind, R) {
  const c = CHORDS[kind];
  const timbre = timbresFor(inst)[Math.floor(R() * timbresFor(inst).length)];
  const lo = inst === 'bass' ? 38 : 45, hi = inst === 'bass' ? 50 : 57; // bass: D2..D3, guitar: A2..A3
  const root = lo + Math.floor(R() * (hi - lo + 1));
  const midis = voice(c.set, root, inst, R);
  const amp = 0.08 * Math.pow(10, (R() * 12 - 6) / 20);
  return evalCase(inst, (buf, t0) => S.addChord(buf, SR, { t0, midis, dur: 1.6, timbre, amp, strum: inst === 'bass' ? 0.03 : 0.012 }, R), c.expect, `${kind} ${midis.join(',')} ${timbre}`, R);
}

function glissCase(inst, dir, span, fretted, R, legato) {
  const timbre = timbresFor(inst)[Math.floor(R() * timbresFor(inst).length)];
  const lo = inst === 'bass' ? 31 : 45;
  const start = dir > 0 ? lo + Math.floor(R() * 12) : lo + 14 + Math.floor(R() * 10);
  const hold = 0.08 + R() * 0.25;
  let glide;
  if (legato) {
    // stepwise notes, each held 120-200 ms (hammer-ons / pull-offs, no new pluck)
    const steps = []; let acc = 0;
    while (Math.abs(acc) < span) { acc += dir * (R() < 0.5 ? 1 : 2); steps.push(acc); }
    const dwell = 0.12 + R() * 0.08;
    glide = (tr) => { if (tr < hold) return 0; const k = Math.min(steps.length - 1, Math.floor((tr - hold) / dwell)); return steps[k]; };
  } else {
    const sdur = span * (0.025 + R() * 0.035);        // 25-60 ms per semitone
    glide = S.slide({ start: hold, dur: sdur, span: dir * span, fretted });
  }
  const amp = 0.1 * Math.pow(10, (R() * 10 - 5) / 20);
  const expect = legato || span < 3 ? null : dir > 0 ? 'glissUp' : 'glissDown';
  return evalCase(inst, (buf, t0) => S.addPluck(buf, SR, { t0, midi: start, dur: 1.6, timbre, amp, glide }, R), expect, `${legato ? 'legato' : 'slide'} ${dir > 0 ? 'up' : 'down'} ${span} ${fretted ? 'fretted' : 'fretless'} from ${start} ${timbre}`, R);
}

// command chord immediately after other playing (no silence): must NOT fire with the quiet rule on
function noQuietCase(inst, kind, R) {
  const c = CHORDS[kind];
  const timbre = timbresFor(inst)[0];
  const root = inst === 'bass' ? 43 : 50;
  return evalCase(inst, (buf, t0) => {
    S.addChord(buf, SR, { t0: t0 - 0.7, midis: voice([0, 7], root - 5, inst, R), dur: 0.75, timbre, amp: 0.08 }, R);
    S.addChord(buf, SR, { t0, midis: voice(c.set, root, inst, R), dur: 1.4, timbre, amp: 0.08 }, R);
  }, null, `${kind} without silence`, R);
}

// One minute of continuous ordinary playing, with breaths
function practiceStream(inst, R, seconds = 60, maxSlide = 5) {
  const buf = new Float32Array(Math.round(seconds * SR));
  const timbres = timbresFor(inst);
  const pool = ['maj', 'min', 'power', 'dom7', 'min7', 'maj7', 'add9', 'note', 'note', 'note', 'octave', 'tenth', 'fifth8', 'sixth', 'm7b5', 'six', 'sus4', 'tritone', 'b7dyad', 'dom9'];
  let t = 0.3, nEvents = 0; const timeline = [];
  while (t < seconds - 2) {
    const kind = pool[Math.floor(R() * pool.length)];
    const set = CHORDS[kind].set;
    const lo = inst === 'bass' ? 31 : 45;
    const root = lo + Math.floor(R() * 14);
    const d = 0.2 + R() * 0.9;
    const timbre = timbres[Math.floor(R() * timbres.length)];
    const isNote = set.length === 1;
    const glide = isNote && R() < 0.25 ? S.slide({ start: 0.05 + R() * 0.2, dur: 0.06 + R() * 0.2, span: (R() < 0.5 ? -1 : 1) * (1 + Math.floor(R() * maxSlide)), fretted: R() < 0.7 }) : null;
    if (glide) S.addPluck(buf, SR, { t0: t, midi: root, dur: d, timbre, amp: 0.09, glide }, R);
    else S.addChord(buf, SR, { t0: t, midis: inst === 'bass' && set.length > 2 ? voice(set.slice(0, 2), root, inst, R) : voice(set, root, inst, R), dur: d, timbre, amp: 0.07 * Math.pow(10, (R() * 8 - 4) / 20), strum: inst === 'bass' ? 0.03 : 0.012 }, R);
    nEvents++;
    timeline.push({ t, kind, root, d, glide: !!glide });
    t += d + (R() < 0.25 ? 0.15 + R() * 0.6 : 0); // a quarter of the time, a breath long enough to count as silence
  }
  S.addNoise(buf, SR, R);
  if (process.env.DUMP) S0.writeWav(`${process.env.DUMP}-${inst}-${maxSlide}.wav`, buf, SR);
  const { ev, ms } = runAudio(buf, inst);
  cpuMs += ms; audioSec += seconds;
  const g = ev.filter((e) => e.type === 'gesture');
  if (VERBOSE) for (const f of g) {
    const ctx = timeline.filter((x) => x.t > f.t - 1.6 && x.t <= f.t).map((x) => `${x.t.toFixed(2)} ${x.kind}@${x.root}${x.glide ? '+slide' : ''} (${x.d.toFixed(2)}s)`);
    console.log(`    stream fire ${f.gesture}${f.name ? '(' + f.name + ')' : ''}@${f.t.toFixed(2)} after: ${ctx.join(' | ')}`);
  }
  return { events: nEvents, fires: g };
}

if (args.streams) {   // only the practice streams, several seeds: hunting for false triggers
  for (const inst of INSTS) for (let k = 0; k < +args.streams; k++) {
    const R = S.rng(SEED * 100 + k + (inst === 'bass' ? 0 : 5000));
    for (const maxSlide of [2, 5]) {
      const ps = practiceStream(inst, R, 120, maxSlide);
      console.log(`${inst} stream ${k} slides<=${maxSlide}: ${ps.events} events -> ${ps.fires.length} fires ${ps.fires.map((e) => `${e.gesture}${e.name ? '(' + e.name + ')' : ''}@${e.t.toFixed(1)}`).join(' ')}`);
    }
  }
  process.exit(0);
}
for (const inst of INSTS) {
  const R = S.rng(SEED + (inst === 'bass' ? 0 : 1000));
  console.log(`\n=== ${inst.toUpperCase()} (${NPER} trials per row) ===`);
  console.log('case            expect     hit%   wrong  latency(ms)');
  const rows = [];
  for (const kind of Object.keys(CHORDS)) {
    let hit = 0, wrong = 0, lat = [];
    for (let i = 0; i < NPER; i++) { const r = chordCase(inst, kind, R); hit += r.hit; wrong += r.wrong; if (r.latency != null) lat.push(r.latency); }
    const e = CHORDS[kind].expect || '-';
    rows.push({ kind, e, hit, wrong, lat });
    console.log(`${kind.padEnd(15)} ${e.padEnd(9)} ${CHORDS[kind].expect ? ((100 * hit / NPER).toFixed(0) + '%').padStart(5) : '    -'}   ${String(wrong).padStart(4)}   ${lat.length ? (1000 * lat.reduce((a, b) => a + b, 0) / lat.length).toFixed(0) : '-'}`);
  }
  for (const [label, dir, span, fretted, legato] of [
    ['slide up 3 fr', 1, 3, true], ['slide up 4 fl', 1, 4, false], ['slide up 7 fr', 1, 7, true], ['slide up 12 fr', 1, 12, true],
    ['slide dn 3 fr', -1, 3, true], ['slide dn 4 fl', -1, 4, false], ['slide dn 7 fr', -1, 7, true], ['slide dn 12 fr', -1, 12, true],
    ['slide up 2', 1, 2, true], ['slide dn 1', -1, 1, true], ['legato up 5', 1, 5, true, true], ['legato dn 5', -1, 5, true, true],
  ]) {
    let hit = 0, wrong = 0, lat = [];
    for (let i = 0; i < NPER; i++) { const r = glissCase(inst, dir, span, fretted, R, legato); hit += r.hit; wrong += r.wrong; if (r.latency != null) lat.push(r.latency); }
    const expect = legato || span < 3 ? '-' : dir > 0 ? 'glissUp' : 'glissDown';
    console.log(`${label.padEnd(15)} ${expect.padEnd(9)} ${expect !== '-' ? ((100 * hit / NPER).toFixed(0) + '%').padStart(5) : '    -'}   ${String(wrong).padStart(4)}   ${lat.length ? (1000 * lat.reduce((a, b) => a + b, 0) / lat.length).toFixed(0) : '-'}`);
  }
  let nq = 0;
  for (const kind of ['aug', 'sus4', 'dim7']) for (let i = 0; i < 8; i++) nq += noQuietCase(inst, kind, R).wrong;
  console.log(`commands with no silence before (24 trials): ${nq} fired (should be 0)`);
  const ps = practiceStream(inst, R, 120, 2);
  console.log(`practice stream, slides of 1-2 semitones: 2 min, ${ps.events} chords/notes -> ${ps.fires.length} false fires ${ps.fires.map((e) => `${e.gesture}${e.name ? '(' + e.name + ')' : ''}@${e.t.toFixed(1)}`).join(' ')}`);
  const ps5 = practiceStream(inst, R, 120, 5);
  console.log(`practice stream, slides of 1-5 semitones: 2 min, ${ps5.events} chords/notes -> ${ps5.fires.length} fires ${ps5.fires.map((e) => `${e.gesture}${e.name ? '(' + e.name + ')' : ''}@${e.t.toFixed(1)}`).join(' ')}`);
}
console.log(`\nengine CPU: ${(cpuMs / audioSec / 10).toFixed(2)}% of one core (${cpuMs.toFixed(0)} ms for ${audioSec.toFixed(0)} s of audio)`);

// Your voicings, jump notes and capturing, on synthetic bass and guitar.
// usage: node test/voicings.js [--n 12] [--seed 3]
'use strict';
const { Engine } = require('../src/engine.js');
const S = require('./synth.js');

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => {
  if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]);
  return acc;
}, []));
const SR = 48000, N = +(args.n || 12), R = S.rng(+(args.seed || 3));
const TIMBRES = { bass: ['bassFinger', 'bassPick', 'bassNeck'], guitar: ['gtrBright', 'gtrWarm'] };
const pick = (a) => a[Math.floor(R() * a.length)];

// voicings as intervals above the bass, with other ways of stacking the same chord that must NOT count
const SHAPES = {
  bass: [
    { id: 'r5_10', iv: [0, 7, 16], lo: 28, hi: 43, others: [[0, 4, 7], [0, 3, 8], [0, 5, 9], [0, 16, 19]] },
    { id: 'shell', iv: [0, 10, 16], lo: 28, hi: 43, others: [[0, 4, 10], [0, 6, 16], [0, 4, 7, 10]] },
    { id: 'aug', iv: [0, 4, 8], lo: 30, hi: 48, others: [[0, 8, 16], [0, 16, 20], [0, 4, 7]] },
    { id: 'fifth9', iv: [0, 7, 14], lo: 28, hi: 45, others: [[0, 2, 7], [0, 14, 19], [0, 7, 12]] },
  ],
  guitar: [
    { id: 'drop2', iv: [0, 7, 11, 16], lo: 40, hi: 55, others: [[0, 4, 7, 11], [0, 11, 16, 19], [0, 4, 11, 19]] },
    { id: 'shell9', iv: [0, 10, 14, 16], lo: 40, hi: 55, others: [[0, 4, 10, 14], [0, 2, 4, 10], [0, 10, 16]] },
    { id: 'aug', iv: [0, 4, 8], lo: 45, hi: 64, others: [[0, 8, 16], [0, 16, 20], [0, 4, 7]] },
    { id: 'quartal', iv: [0, 5, 10, 15], lo: 40, hi: 58, others: [[0, 3, 5, 10], [0, 10, 15, 17], [0, 5, 7, 10]] },
  ],
};

function play(inst, chunks, setup) {
  const dur = chunks.reduce((d, c) => Math.max(d, c.t0 + (c.dur || 1.6)), 0) + 0.8;
  const buf = new Float32Array(Math.round(dur * SR));
  const timbre = pick(TIMBRES[inst]);
  for (const c of chunks) S.addChord(buf, SR, { t0: c.t0, midis: c.notes, dur: c.dur || 1.6, timbre, amp: 0.3 }, R);
  S.addNoise(buf, SR, R);
  const eng = new Engine(SR, { instrument: inst });
  const ev = [];
  let k = 0;
  for (let i = 0; i < buf.length; i += 128) {
    const t = i / SR;
    if (setup && setup[k] && t >= setup[k].at) setup[k++].run(eng);
    for (const e of eng.process(buf.subarray(i, i + 128))) ev.push(e);
  }
  return ev;
}
const fired = (ev) => ev.filter((e) => e.type === 'gesture').map((e) => e.gesture);

let fails = 0;
const row = (label, ok, total, extra) => {
  const pct = Math.round((100 * ok) / total);
  console.log(`  ${label.padEnd(46)} ${String(ok).padStart(3)}/${total} ${String(pct).padStart(3)}%${extra ? '  ' + extra : ''}`);
};

for (const inst of ['bass', 'guitar']) {
  console.log(`\n${inst}`);
  const shapes = SHAPES[inst];
  const all = shapes.map((v) => ({ id: v.id, notes: v.iv.map((i) => 60 + i) }));
  let hitT = 0, hitN = 0, wrongT = 0, wrongN = 0;
  for (const v of shapes) {
    // the voicing itself, in random keys: fires as that voicing and nothing else
    let hit = 0, wrong = 0;
    for (let k = 0; k < N; k++) {
      const root = v.lo + Math.floor(R() * (v.hi - v.lo + 1));
      const g = fired(play(inst, [{ t0: 0.8, notes: v.iv.map((i) => root + i) }], [{ at: 0, run: (e) => e.setVoicings(all) }]));
      if (g.includes('v:' + v.id)) hit++;
      else if (args.verbose) console.log(`    missed [${v.iv}] on ${root}:`, g.join(' ') || 'nothing');
      if (g.some((x) => x.startsWith('v:') && x !== 'v:' + v.id)) wrong++;
    }
    row(`${v.id} [${v.iv}] in any key`, hit, N, wrong ? `${wrong} fired another voicing` : '');
    hitT += hit; hitN += N; fails += wrong;
    // the same chord stacked differently: must not fire this voicing
    let f = 0, n = 0;
    for (const o of v.others) for (let k = 0; k < Math.ceil(N / 2); k++) {
      const root = v.lo + Math.floor(R() * (v.hi - v.lo + 1));
      n++;
      const ev = play(inst, [{ t0: 0.8, notes: o.map((i) => root + i) }], [{ at: 0, run: (e) => e.setVoicings(all) }]);
      if (fired(ev).includes('v:' + v.id)) { f++; if (args.verbose) console.log(`    [${o}] on ${root} fired ${v.id}`); }
    }
    row(`  same chord, other stackings`, n - f, n, f ? `${f} false` : '');
    wrongT += f; wrongN += n;
  }
  // only at these pitches
  const v = shapes[0], root = v.lo + 3, exact = v.iv.map((i) => root + i);
  let fx = 0, ft = 0;
  for (let k = 0; k < N; k++) {
    const vs = [{ id: 'fixed', notes: exact, fixed: true }];
    const g = fired(play(inst, [{ t0: 0.8, notes: exact }], [{ at: 0, run: (e) => e.setVoicings(vs) }]));
    if (g.includes('v:fixed')) fx++;
    else if (args.verbose) console.log(`    missed exact ${exact}:`, g.join(' ') || 'nothing');
    const shifted = exact.map((m) => m + (R() < 0.5 ? 2 : -2));
    if (fired(play(inst, [{ t0: 0.8, notes: shifted }], [{ at: 0, run: (e) => e.setVoicings(vs) }])).includes('v:fixed')) ft++;
  }
  row('only at these pitches: exact', fx, N);
  row('  a whole tone away (must not fire)', N - ft, N, ft ? `${ft} false` : '');
  fails += ft;
  if (hitT < 0.8 * hitN) fails++;
  if (wrongT > 0.05 * wrongN) fails++;

  // jump notes: arm, then pluck a single note
  const range = inst === 'bass' ? [28, 55] : [40, 76];
  let right = 0, none = 0;
  for (let k = 0; k < 2 * N; k++) {
    const m = range[0] + Math.floor(R() * (range[1] - range[0] + 1));
    const ev = play(inst, [{ t0: 1.1, notes: [m], dur: 1.0 }], [{ at: 0.6, run: (e) => e.armNote(2) }]);
    const nt = ev.find((e) => e.type === 'note');
    if (!nt) none++; else if (nt.pc === m % 12) right++;
  }
  row('jump note: pitch class of the next pluck', right, 2 * N, none ? `${none} not heard` : '');
  if (right < 0.9 * 2 * N) fails++;
  // arming with nothing played times out; a chord played while armed cancels it
  const quiet = play(inst, [{ t0: 3.5, notes: [range[0] + 5], dur: 0.6 }], [{ at: 0.3, run: (e) => e.armNote(2) }]);
  const to = quiet.some((e) => e.type === 'noteTimeout') && !quiet.some((e) => e.type === 'note');
  row('jump note: times out after 2 s of nothing', to ? 1 : 0, 1);
  if (!to) fails++;

  // capture: strum a voicing, get its notes back
  let cap = 0;
  for (let k = 0; k < N; k++) {
    const v2 = pick(shapes), root = v2.lo + Math.floor(R() * (v2.hi - v2.lo + 1)), notes = v2.iv.map((i) => root + i);
    const ev = play(inst, [{ t0: 1.0, notes }], [{ at: 0.4, run: (e) => e.capture() }]);
    const c = ev.find((e) => e.type === 'captured');
    if (c && c.notes.join() === notes.join()) cap++;
    else if (args.verbose) console.log('    capture', notes.join(' '), '->', c ? c.notes.join(' ') : 'failed', fired(ev).join(' '));
    if (fired(ev).length) fails++; // capturing must not trigger anything
  }
  row('capture: the strummed notes come back exactly', cap, N);
  if (cap < 0.75 * N) fails++;
}
console.log(fails ? `\n${fails} check(s) failed` : '\nall checks passed');
process.exit(fails ? 1 : 0);

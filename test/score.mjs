// Notation from timed notes (js/score.js), without the browser: rhythm read off a drifting tempo, bars that
// add up, triplets, ties across bar lines, pickups, compound time, spelling and keys, MusicXML that parses,
// and MIDI whose notes land where they were played once its tempo map is applied.
// usage: node --no-warnings test/score.mjs [--verbose]
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
const SC = await import('../src/js/score.js');
const { TPB } = SC;
const verbose = process.argv.includes('--verbose');
let failed = 0;
const check = (name, ok, what = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${what ? ': ' + what : ''}`); if (!ok) failed++; };

// a drifting 4/4 grid: 100 BPM slowing by 0.15 % a beat, first bar at 1.2 s
function bars(n, { bpm = 100, drift = 0.0015, start = 1.2, beats = 4 } = {}) {
  const out = [];
  let t = start, spb = 60 / bpm;
  for (let i = 0; i < n; i++) {
    const bt = [t];
    for (let k = 0; k < beats; k++) { t += spb; spb *= 1 + drift; bt.push(t); }
    out.push({ bt });
  }
  return out;
}
let seed = 11;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
/** notes from [beat, beats, pitch] on a grid, with timing jitter (ms) */
function play(grid, spec, jitter = 15) {
  return spec.map(([b, len, p]) => ({ t0: SC.timeAt(grid, b) + (rnd() * jitter) / 1000, t1: SC.timeAt(grid, b + len) + (rnd() * jitter) / 1000 - 0.02, p, a: 0.6 }));
}
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
function barsAddUp(sc) {
  const bad = [];
  sc.bars.forEach((bar, i) => bar.staves.forEach((atoms, st) => {
    const want = (bar.beats - (i === 0 ? sc.pickup : 0)) * TPB, got = sum(atoms.map((a) => a.d));
    if (want !== got) bad.push(`bar ${i} staff ${st}: ${got}/${want}`);
    for (const a of atoms) if (a.beams && !(a.beams[0])) bad.push('beam');
  }));
  return bad;
}
function wellFormed(xml) {
  const f = path.join(os.tmpdir(), 'cf-score-test.musicxml');
  fs.writeFileSync(f, xml);
  try { execFileSync('xmllint', ['--noout', f], { stdio: 'pipe' }); return true; } catch (e) { console.log(String(e.stderr).slice(0, 400)); return false; }
}

// 1. the grid
{
  const g = SC.makeGrid(bars(8));
  let worst = 0;
  for (let p = 0; p <= 32; p += 0.37) worst = Math.max(worst, Math.abs(SC.beatPos(g, SC.timeAt(g, p)) - p));
  check('beat positions and times agree', worst < 1e-9, `worst ${worst.toExponential(1)} beats`);
}

// 2. a rhythm with everything: quarters, eighths, sixteenths, dotted, triplets, a tie over the bar line, rests
{
  const spec = [
    [0, 1, 60], [1, 0.5, 62], [1.5, 0.5, 64], [2, 0.25, 65], [2.25, 0.25, 67], [2.5, 0.5, 69], [3, 0.75, 71], [3.75, 0.25, 72],
    [4, 1 / 3, 74], [4 + 1 / 3, 1 / 3, 72], [4 + 2 / 3, 1 / 3, 71], [5, 1, 69], [6, 2.5, 67], // tied into bar 3
    [8.5, 0.5, 65], [9, 0.5, 64], [10, 2, 62], // rests at 8 and 9.5
    [12, 4, 60],
  ];
  const g0 = SC.makeGrid(bars(5));
  const notes = play(g0, spec);
  const sc = SC.buildScore(notes, bars(5), { instrument: 'treble', key: { fifths: 0, mode: 'major' } });
  const want = spec.map(([b, l, p]) => [Math.round(b * TPB), Math.round((b + l) * TPB), p]);
  const z = sc.grid.bars[sc.start].b0 * TPB; // the first marked bar (a copy may come before it)
  const got = sc.played.map((n) => [n.on - z, n.off - z, n.p]);
  const same = want.filter((w, i) => got[i] && w.join() === got[i].join()).length;
  if (verbose || same !== want.length) console.log(' want', JSON.stringify(want), '\n got ', JSON.stringify(got));
  check('rhythm read from a drifting tempo with 15 ms jitter', same === want.length, `${same}/${want.length} notes exact`);
  check('every bar adds up', !barsAddUp(sc).length, barsAddUp(sc).join(', '));
  const b2 = sc.bars[1].staves[0];
  check('triplet beat is one bracketed group', b2.filter((a) => a.tuplet).length === 3 && b2[0].tupletStart && b2[2].tupletStop);
  const b3 = sc.bars[1].staves[0], b4 = sc.bars[2].staves[0];
  check('note over the bar line is tied', b3[b3.length - 1].tieOut && b4[0].tieIn && b4[0].ps[0] === 67);
  check('rest where nothing plays', b4.some((a) => !a.ps.length && a.s === 18));
  check('last bar is a whole note', sc.bars.length === 4 && sc.bars[3].staves[0].length === 1 && sc.bars[3].staves[0][0].type === 'whole');
  const xml = SC.toMusicXML(sc);
  check('MusicXML is well formed', wellFormed(xml));
  check('MusicXML has the triplets and ties', (xml.match(/<tuplet type="start"/g) || []).length === 1 && (xml.match(/<tie type="start"\/>/g) || []).length >= 1);
  if (verbose) fs.writeFileSync('/tmp/cf-test.musicxml', xml);
}

// 3. sixteenth-note runs stay sixteenths (not triplets) and beam in fours with secondary beams
{
  const spec = [];
  for (let i = 0; i < 16; i++) spec.push([i * 0.25, 0.25, 60 + (i % 5)]);
  const g0 = SC.makeGrid(bars(2));
  const sc = SC.buildScore(play(g0, spec, 12), bars(2), { instrument: 'treble' });
  const at = sc.bars[0].staves[0];
  check('sixteenths read as sixteenths', at.length === 16 && at.every((a) => a.type === '16th' && !a.tuplet));
  check('sixteenths beamed by beat, two levels', at[0].beams.join() === 'begin,begin' && at[3].beams.join() === 'end,end' && at[4].beams[0] === 'begin');
}

// 4. a pickup: one beat before the first marked bar
{
  const bs = bars(3, { start: 2 });
  const g0 = SC.makeGrid(bs, 0);
  const spec = [[-1, 1, 67], [0, 1, 72], [1, 1, 71], [2, 2, 72], [4, 4, 74]];
  const sc = SC.buildScore(play(g0, spec, 5), bs, { instrument: 'treble' });
  check('pickup bar of one beat', sc.implicit && sc.pickup === 3 && sum(sc.bars[0].staves[0].map((a) => a.d)) === TPB, `pickup ${sc.pickup}`);
  const xml = SC.toMusicXML(sc);
  check('pickup written as measure 0', /<measure number="0" implicit="yes">/.test(xml) && /<measure number="1">/.test(xml));
  check('pickup bars add up', !barsAddUp(sc).length, barsAddUp(sc).join(', '));
}

// 5. swing: eighths played long-short are written as plain eighths under a Swing marking; told to keep them
// straight, the same notes read as 12/8 as before
{
  const spec = [];
  for (let b = 0; b < 16; b++) { spec.push([b, 2 / 3, 60 + (b % 4)]); spec.push([b + 2 / 3, 1 / 3, 64]); }
  const g0 = SC.makeGrid(bars(4));
  const sc = SC.buildScore(play(g0, spec, 10), bars(4), { instrument: 'treble', meter: 'auto' });
  const xml = SC.toMusicXML(sc);
  const types = sc.bars[0].staves[0].map((a) => a.type + (a.tuplet ? '3' : '')).join();
  check('a shuffle reads as 4/4 with a Swing marking', !sc.compound && /<beats>4<\/beats>/.test(xml) && /<words[^>]*>Swing<\/words>/.test(xml) && /<swing><first>2<\/first><second>1<\/second><swing-type>eighth<\/swing-type><\/swing>/.test(xml), types);
  check('swung eighths written as plain eighths', types === 'eighth,eighth,eighth,eighth,eighth,eighth,eighth,eighth', types);
  check('swung bars add up, MusicXML well formed', !barsAddUp(sc).length && wellFormed(xml), barsAddUp(sc).join(', '));
  // MIDI as written plays them swung again: the off-beat note at two thirds of the beat
  const mid = SC.toMidi(sc, null, { quantized: true });
  const ons = [];
  for (let i = 22, t = 0; i < mid.length - 3;) {
    let d = 0, c; do { c = mid[i++]; d = (d << 7) | (c & 127); } while (c & 128);
    t += d;
    const st = mid[i];
    if (st === 0xff) { i += 3 + mid[i + 2]; continue; }
    if ((st & 0xf0) === 0x90 && mid[i + 2] > 0) ons.push(t);
    i += (st & 0xf0) === 0xc0 ? 2 : 3;
  }
  // the lead-in: a quarter for each second before the first beat (at 1.2 s: two, 960 ticks)
  const first = ons.filter((x) => x >= 960).slice(0, 2).map((x) => x - 960);
  check('MIDI as written swings them again', first.length === 2 && first[0] === 0 && Math.abs(first[1] - 320) <= 2, first.join());
  const st = SC.buildScore(play(g0, spec, 10), bars(4), { instrument: 'treble', meter: 'auto', swing: 'straight' });
  check('kept straight, a shuffle reads as 12/8', st.compound && /<beats>12<\/beats><beat-type>8<\/beat-type>/.test(SC.toMusicXML(st)));
  check('12/8: quarter then eighth per beat', st.bars[0].staves[0].slice(0, 2).map((a) => a.type).join() === 'quarter,eighth' && !barsAddUp(st).length);
}
// 5b. how hard it swings, from straight to a hard shuffle, with the timing a player has (±12 ms)
{
  const bs = bars(8, { bpm: 140, drift: 0 }), g0 = SC.makeGrid(bs);
  const groove = (r) => {
    const out = []; let k = 0;
    for (let b = 0; b < 32; b++) for (const f of [0, r]) {
      const j = 0.012 * Math.sin(2.3 * k++);
      out.push({ t0: SC.timeAt(g0, b + f) + j, t1: SC.timeAt(g0, b + f + (f ? 1 - r : r)) - 0.03, p: 64 + (k % 5), a: 0.8 });
    }
    return out;
  };
  const rows = [];
  for (const r of [0.5, 0.55, 0.6, 2 / 3, 0.7, 0.75]) {
    const sc = SC.buildScore(groove(r), bs, { instrument: 'treble', meter: 'auto' });
    const atoms = sc.bars.slice(1, 7).flatMap((b) => b.staves[0]).filter((a) => a.ps.length);
    const plain = atoms.every((a) => a.type === 'eighth' && !a.tuplet && !a.dots);
    const marked = /<words[^>]*>Swing<\/words>/.test(SC.toMusicXML(sc));
    rows.push(`${r.toFixed(2)}: ${plain ? 'eighths' : 'other'}${marked ? ' + Swing' : ''}`);
    if (r < SC.SWING_FROM) check(`straight-ish ${r.toFixed(2)}: plain eighths, no marking`, plain && !marked, rows[rows.length - 1]);
    else check(`swung ${r.toFixed(2)}: plain eighths under Swing, ${SC.swingRatio(r).join(':')}`, plain && marked && !sc.compound, rows[rows.length - 1]);
  }
}
// 5c. a triplet fill in a swung tune stays a triplet; sixteenths stay sixteenths; straight bars after
// swung ones get a Straight marking
{
  const g0 = SC.makeGrid(bars(16));
  const spec = [];
  for (let b = 0; b < 32; b++) {
    if (b === 9) { spec.push([b, 1 / 3, 70], [b + 1 / 3, 1 / 3, 71], [b + 2 / 3, 1 / 3, 72]); continue; } // a triplet
    if (b === 14) { for (const f of [0, 0.25, 0.5, 0.75]) spec.push([b + f, 0.25, 65]); continue; } // sixteenths
    spec.push([b, 2 / 3, 60 + (b % 5)], [b + 2 / 3, 1 / 3, 67]);
  }
  for (let b = 32; b < 64; b++) spec.push([b, 0.5, 60 + (b % 5)], [b + 0.5, 0.5, 67]); // straight from bar 9
  const sc = SC.buildScore(play(g0, spec, 30), bars(16), { instrument: 'treble', meter: 'auto' });
  const beat9 = sc.bars[2].staves[0].filter((a) => a.ps.length && a.tuplet).length;
  check('a triplet in a swung tune stays a triplet', beat9 === 3, beat9);
  const b14 = sc.bars[3].staves[0].filter((a) => a.ps.length && a.type === '16th').length;
  check('sixteenths in a swung tune stay sixteenths', b14 === 4, b14);
  const xml = SC.toMusicXML(sc);
  const marks = [...xml.matchAll(/<measure number="(\d+)"[^>]*>(?:(?!<\/measure>)[\s\S])*?<words[^>]*>(Swing|Straight)<\/words>/g)].map((m) => `${m[2]}@${m[1]}`);
  check('Swing at the start, Straight where it stops', marks.join() === 'Swing@1,Straight@9', marks.join());
  check('and those bars add up', !barsAddUp(sc).length && wellFormed(xml), barsAddUp(sc).join(', '));
  const forced = SC.buildScore(play(g0, spec, 30), bars(16), { instrument: 'treble', meter: 'auto', swing: 'straight' });
  check('Straight: no markings', !/<words[^>]*>(Swing|Straight)<\/words>/.test(SC.toMusicXML(forced)));
}
// 5d. a slow blues: swung, but full of real triplets → 12/8
{
  const g0 = SC.makeGrid(bars(4));
  const spec = [];
  for (let b = 0; b < 16; b++) {
    if (b % 2) spec.push([b, 1 / 3, 60], [b + 1 / 3, 1 / 3, 62], [b + 2 / 3, 1 / 3, 64]);
    else spec.push([b, 2 / 3, 60], [b + 2 / 3, 1 / 3, 67]);
  }
  const notes = play(g0, spec, 10);
  const sc = SC.buildScore(notes, bars(4), { instrument: 'treble', meter: 'auto' });
  check('swung with real triplets half the time: 12/8', sc.compound && !barsAddUp(sc).length);
  // told it swings: 4/4 under Swing, the triplets as triplets
  const told = SC.buildScore(notes, bars(4), { instrument: 'treble', meter: 'auto', swing: 'swing' });
  const xml = SC.toMusicXML(told), trip = told.bars.slice(0, 4).flatMap((b) => b.staves[0]).filter((a) => a.tuplet).length;
  check('told it swings, the same blues reads as 4/4 under Swing, with its triplets', !told.compound && /<beats>4<\/beats>/.test(xml) && />Swing</.test(xml) && trip >= 6 && !barsAddUp(told).length, trip);
}
// 5f. a straight tune with dotted rhythms here and there: no swing
{
  const g0 = SC.makeGrid(bars(12));
  const spec = [];
  for (let b = 0; b < 48; b++) {
    const k = b % 8;
    if (k === 3 || (k === 6 && b > 20 && b < 36)) spec.push([b, 0.75, 67], [b + 0.75, 0.25, 69]); // dotted eighth, sixteenth
    else if (k === 5) spec.push([b, 0.25, 72], [b + 0.25, 0.25, 71], [b + 0.5, 0.25, 69], [b + 0.75, 0.25, 67]);
    else spec.push([b, 0.5, 64 + (b % 3)], [b + 0.5, 0.5, 65]);
  }
  const sc = SC.buildScore(play(g0, spec, 15), bars(12), { instrument: 'treble', meter: 'auto' });
  const types = sc.bars.flatMap((b) => b.staves[0]).map((a) => a.type);
  check('straight with dotted rhythms: no Swing marking, dotted eighths written', !/>Swing</.test(SC.toMusicXML(sc)) && !sc.compound && types.filter((t) => t === 'eighth').length > 40, types.filter((t) => t === 'eighth').length);
}
// 5e. told it swings when it is played nearly straight: Swing, at the usual 2:1
{
  const g0 = SC.makeGrid(bars(4));
  const spec = [];
  for (let b = 0; b < 16; b++) spec.push([b, 0.5, 60 + (b % 5)], [b + 0.53, 0.47, 64]);
  const notes = play(g0, spec, 8);
  const auto = SC.buildScore(notes, bars(4), { instrument: 'treble', meter: 'auto' });
  const told = SC.buildScore(notes, bars(4), { instrument: 'treble', meter: 'auto', swing: 'swing' });
  const xml = SC.toMusicXML(told);
  check('nearly straight: no marking by itself', !/>Swing</.test(SC.toMusicXML(auto)));
  check('told it swings: eighths under Swing, 2:1', />Swing</.test(xml) && /<first>2<\/first><second>1<\/second>/.test(xml) && told.bars[0].staves[0].every((a) => a.type === 'eighth'), told.bars[0].staves[0].map((a) => a.type).join());
}

// 6. keys and spelling
{
  const mk = (ps, len = 0.5) => ps.map((p, i) => ({ t0: i * len, t1: (i + 1) * len, p }));
  const kC = SC.estimateKey(mk([60, 62, 64, 65, 67, 69, 71, 72, 67, 64, 60, 55, 60]));
  const kAm = SC.estimateKey(mk([57, 59, 60, 62, 64, 65, 68, 69, 64, 60, 57, 52, 57, 68, 69]));
  const kEb = SC.estimateKey(mk([63, 65, 67, 68, 70, 72, 74, 75, 70, 67, 63, 58, 63]));
  check('keys', kC.fifths === 0 && kC.mode === 'major' && kAm.fifths === 0 && kAm.mode === 'minor' && kEb.fifths === -3 && kEb.mode === 'major',
    `${SC.keyName(kC.fifths, kC.mode)}, ${SC.keyName(kAm.fifths, kAm.mode)}, ${SC.keyName(kEb.fifths, kEb.mode)}`);
  const nm = (s) => s.step + (s.alter > 0 ? '#' : s.alter < 0 ? 'b' : '') + s.octave;
  const c = [61, 63, 66, 68, 70].map((p) => nm(SC.spell(p, 0, 'major'))).join(' ');
  check('spelling in C', c === 'C#4 Eb4 F#4 Ab4 Bb4', c);
  check('spelling in A minor', nm(SC.spell(68, 0, 'minor')) === 'G#4');
  check('spelling in E♭ and in E', nm(SC.spell(68, -3)) === 'Ab4' && nm(SC.spell(68, 4)) === 'G#4' && nm(SC.spell(59, -6)) === 'Cb4');
  check('a chromatic note leans toward the next', nm(SC.spell(70, 0, 'major', 1)) === 'A#4' && nm(SC.spell(66, 0, 'major', -1)) === 'Gb4' && nm(SC.spell(64, 0, 'major', 1)) === 'E4');
}

// 7. transposing instruments: B♭ tenor sax reads a major ninth up, in its own key
{
  const g0 = SC.makeGrid(bars(2));
  const sc = SC.buildScore(play(g0, [[0, 1, 58], [1, 1, 60], [2, 2, 62]], 5), bars(2), { instrument: 'tenor', key: { fifths: -2, mode: 'major' } });
  const sp = sc.bars[0].staves[0].filter((a) => a.ps.length).map((a) => a.spelled[0]);
  check('tenor sax: concert B♭3 is written C5, in C major', sc.written.fifths === 0 && sp[0].step === 'C' && sp[0].octave === 5 && !sp[0].alter);
  const xml = SC.toMusicXML(sc);
  check('tenor sax transposition in MusicXML', xml.includes('<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic><octave-change>-1</octave-change></transpose>'));
}

// 8. MIDI: notes as played land where they were played; the score's land on the grid
{
  const bs = bars(6, { start: 3.1, drift: 0.004 });
  const g0 = SC.makeGrid(bs);
  const spec = [];
  for (let i = 0; i < 40; i++) spec.push([i * 0.5, 0.5, 48 + ((i * 7) % 24)]);
  const notes = play(g0, spec, 20);
  const sc = SC.buildScore(notes, bs, { instrument: 'piano' });
  const read = (bytes) => {
    let i = 14 + 8, tick = 0, us = 500000, sec = 0, lastTick = 0;
    const ppq = (bytes[12] << 8) | bytes[13], ons = [];
    const vlq = () => { let v = 0, b; do { b = bytes[i++]; v = (v << 7) | (b & 127); } while (b & 128); return v; };
    while (i < bytes.length) {
      tick += vlq();
      sec += ((tick - lastTick) / ppq) * (us / 1e6); lastTick = tick;
      const st = bytes[i++];
      if (st === 0xff) { const type = bytes[i++], len = vlq(); if (type === 0x51) us = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]; i += len; }
      else if ((st & 0xf0) === 0x90) { ons.push({ p: bytes[i], t: sec }); i += 2; }
      else if ((st & 0xf0) === 0x80) i += 2;
      else if ((st & 0xf0) === 0xc0) i += 1;
    }
    return ons;
  };
  const played = read(SC.toMidi(sc, notes, { quantized: false }));
  const order = notes.slice().sort((a, b) => a.t0 - b.t0 || a.p - b.p);
  const worst = Math.max(...played.map((n, i) => Math.abs(n.t - order[i].t0)));
  check('MIDI as played lines up with the recording', played.length === notes.length && worst < 0.002, `${played.length} notes, worst ${(worst * 1000).toFixed(2)} ms`);
  const q = read(SC.toMidi(sc, notes, { quantized: true }));
  const worstQ = Math.max(...q.map((n, i) => Math.abs(n.t - SC.timeAt(sc.grid, sc.played[i].on / TPB))));
  check('MIDI of the score lines up with the bars', q.length === sc.played.length && worstQ < 0.002, `worst ${(worstQ * 1000).toFixed(2)} ms`);
}

// 9. a grand staff splits at middle C; an empty bar is one whole-bar rest per staff
{
  const g0 = SC.makeGrid(bars(3));
  const spec = [[0, 1, [48, 52, 55]], [0, 0.5, 72], [0.5, 0.5, 74], [1, 1, 76], [8, 4, [43, 79]]].flatMap(([b, l, ps]) => [].concat(ps).map((p) => [b, l, p]));
  const sc = SC.buildScore(play(g0, spec, 5), bars(3), { instrument: 'piano' });
  check('grand staff', sc.clefs.join() === 'G,F' && sc.bars[0].staves[1][0].ps.join() === '48,52,55' && sc.bars[0].staves[0][0].ps[0] === 72);
  check('empty bar is a whole-bar rest on both staves', sc.bars[1].staves.every((at) => at.length === 1 && at[0].measureRest));
  check('grand staff bars add up', !barsAddUp(sc).length, barsAddUp(sc).join(', '));
  check('grand staff MusicXML is well formed', wellFormed(SC.toMusicXML(sc)));
}

// 10. a horn and piano duo: two parts on the same bars, each with its own staves, clefs and transposition
{
  const g0 = SC.makeGrid(bars(4));
  const horn = play(g0, [[0, 1, 65], [1, 1, 67], [2, 2, 69], [4, 1.5, 72], [5.5, 0.5, 70], [6, 2, 69], [8, 4, 65], [12, 4, 67]], 8);
  const piano = play(g0, [[0, 2, 53], [0, 2, 57], [0, 2, 60], [2, 2, 48], [4, 4, 46], [4, 4, 53], [4, 4, 62], [8, 4, 53], [8, 4, 57], [12, 4, 48], [12, 4, 55], [12, 4, 64]], 8);
  const sc = SC.buildScore(null, bars(4), { key: 'auto', meter: 'auto', parts: [
    { name: 'Horn in F', instrument: 'horn', program: 60, notes: horn },
    { name: 'Piano', instrument: 'piano', program: 0, notes: piano },
  ] });
  check('two parts', sc.parts.length === 2 && sc.parts[0].clefs.join() === 'G' && sc.parts[1].clefs.join() === 'G,F');
  check('they share the bars', sc.parts.every((pt) => pt.bars.length === sc.bars.length) && sc.parts[0].bars.map((b) => b.beats).join() === sc.parts[1].bars.map((b) => b.beats).join());
  const both = (fn) => sc.parts.every((pt) => !barsAddUp({ bars: pt.bars, pickup: sc.pickup }).length && fn(pt));
  check('every bar of both parts adds up', both(() => true));
  const first = sc.parts[0].bars[0].staves[0].find((a) => a.ps.length);
  check('the horn is written a fifth above how it sounds', first && first.ps[0] === 65 && first.spelled[0].step === 'C' && first.spelled[0].octave === 5, first && JSON.stringify(first.spelled));
  check('the piano keeps concert pitch on a grand staff, split at middle C', sc.parts[1].bars[0].staves[1].some((a) => a.ps.join() === '53,57') && sc.parts[1].bars[0].staves[0].some((a) => a.ps.join() === '60'));
  const xml = SC.toMusicXML(sc);
  check('duo MusicXML: two parts, the horn transposed, well formed', (xml.match(/<score-part /g) || []).length === 2 && /<part id="P2">/.test(xml) && /<transpose><diatonic>-4<\/diatonic><chromatic>-7<\/chromatic><\/transpose>/.test(xml) && wellFormed(xml));
  const mid = SC.toMidi(sc, null, { quantized: true });
  let progs = [], chans = new Set();
  for (let i = 0; i + 1 < mid.length; i++) { if ((mid[i] & 0xf0) === 0xc0 && mid[i - 1] === 0) progs.push([mid[i] & 15, mid[i + 1]]); }
  check('duo MIDI: a channel and a sound for each', progs.length === 2 && progs[0][1] === 60 && progs[1][1] === 0 && progs[0][0] !== progs[1][0], JSON.stringify(progs));
  const slice = SC.toMusicXML(sc, { from: 1, to: 2 });
  check('a stretch of a duo is a duo', (slice.match(/<measure /g) || []).length === 4 && wellFormed(slice));
}

console.log(failed ? `${failed} check(s) failed` : 'all score checks passed');
process.exit(failed ? 1 : 0);

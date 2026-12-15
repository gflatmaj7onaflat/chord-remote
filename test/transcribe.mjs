// Note transcription end to end in Node: synthesized pieces with known notes go through Basic Pitch
// (src/models/basic-pitch.onnx on ONNX Runtime's WebAssembly build, as in the app) and js/basicpitch.js.
// Checks, per piece: notes found (right pitch, start within 50 ms) and notes invented, how far starts are
// off on average, and that a long recording doesn't drift (the last minute is as tight as the first).
// usage: node --no-warnings test/transcribe.mjs [--verbose]
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ort = require('onnxruntime-web');
const BP = await import('../src/js/basicpitch.js');
const S = require('./notesynth.js');
const verbose = process.argv.includes('--verbose');
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';
const sess = await ort.InferenceSession.create(path.join(here, '../src/models/basic-pitch.onnx'), { executionProviders: ['wasm'] });

async function transcribe(audio, opts = {}, tidy = {}) {
  const act = await BP.activations(sess, ort.Tensor, audio);
  return BP.notesInSeconds(BP.tidyNotes(BP.decodeNotes(act.note, act.onset, act.frames, opts), tidy));
}

/** Match found notes to played ones: same pitch, start within tol; each used once. */
function score(played, found, tol = 0.05) {
  const used = new Set(), errs = [];
  let hit = 0;
  for (const p of played) {
    let best = -1, bd = tol;
    found.forEach((f, i) => { if (!used.has(i) && f.p === p.p && Math.abs(f.t0 - p.t0) <= bd) { bd = Math.abs(f.t0 - p.t0); best = i; } });
    if (best >= 0) { used.add(best); hit++; errs.push(found[best].t0 - p.t0); }
  }
  const recall = hit / played.length, precision = found.length ? hit / found.length : 0;
  const mean = errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : NaN;
  const abs = errs.length ? errs.reduce((a, b) => a + Math.abs(b), 0) / errs.length : NaN;
  return { recall, precision, f1: (2 * recall * precision) / (recall + precision || 1), mean, abs, hit, played: played.length, found: found.length };
}

const fmt = (r) => `recall ${(100 * r.recall).toFixed(1)} %, precision ${(100 * r.precision).toFixed(1)} %, starts ${(1000 * r.mean).toFixed(1)} ms late on average (±${(1000 * r.abs).toFixed(1)} ms)`;
let failed = 0;
const check = (name, ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${what}`); if (!ok) failed++; };

// 1. piano: a melody in eighths over half-note chords
{
  const ev = [], prog = [[50, 54, 57], [53, 57, 60], [55, 59, 62], [48, 52, 55]], mel = [72, 74, 76, 77, 79, 77, 76, 74];
  for (let bar = 0; bar < 12; bar++) {
    ev.push([bar * 4, 2, prog[bar % 4]], [bar * 4 + 2, 2, prog[bar % 4]]);
    for (let k = 0; k < 8; k++) ev.push([bar * 4 + k * 0.5, 0.45, mel[(k + bar) % 8]]);
  }
  const { notes } = S.tune(ev, { bpm: 96 });
  // what's left over is mostly held chord notes split where the melody moves (the network hears an onset)
  const r = score(notes, await transcribe(S.render(notes, { voice: 'piano' })));
  check('piano, melody over chords', r.recall > 0.97 && r.precision > 0.62 && Math.abs(r.mean) < 0.02, fmt(r));
}

// 2. bass in eighths, with repeated notes, octave jumps and low E (the network hears E1 ~50 ms late; it
// can't do the low B string's bottom notes reliably)
{
  const line = [35, 35, 47, 35, 40, 40, 52, 43, 28, 28, 40, 31, 33, 45, 33, 36];
  const ev = [];
  for (let i = 0; i < 128; i++) ev.push([i * 0.5, 0.45, line[i % 16]]);
  const { notes } = S.tune(ev, { bpm: 110 });
  const found = await transcribe(S.render(notes, { voice: 'pluck' }), { lo: 23, hi: 67 }, { single: true });
  const r = score(notes, found, 0.07);
  if (verbose) console.log(found.slice(0, 24).map((n) => `${n.p}@${n.t0.toFixed(2)}`).join(' '));
  check('bass line, one note at a time', r.recall > 0.97 && r.precision > 0.85, fmt(r));
}

// 3. a long take: four minutes of organ-ish melody; the last minute must be as tight as the first
{
  const ev = [], mel = [60, 62, 64, 65, 67, 69, 71, 72, 71, 69, 67, 65, 64, 62];
  for (let b = 0; b < 400; b++) ev.push([b, 0.8, mel[b % mel.length]]);
  const { notes } = S.tune(ev, { bpm: 100 });
  const found = await transcribe(S.render(notes, { voice: 'organ' }), {}, { single: true });
  const first = score(notes.filter((n) => n.t0 < 60), found.filter((n) => n.t0 < 60.5));
  const last = score(notes.filter((n) => n.t0 > 180), found.filter((n) => n.t0 > 179.5));
  check('long take, first minute', first.f1 > 0.95, fmt(first));
  check('long take, last minute', last.f1 > 0.95 && Math.abs(last.mean - first.mean) < 0.006, fmt(last));
}

console.log(failed ? `${failed} check(s) failed` : 'all transcription checks passed');
process.exit(failed ? 1 : 0);

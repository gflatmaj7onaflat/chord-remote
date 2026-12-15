// Note transcription with Basic Pitch (Bittner, Bosch, Rubinstein, Meseguer-Brocal & Ewert, ICASSP 2022;
// Spotify, Apache-2.0): a small network that hears any pitched instrument and gives, for each of 88 keys
// and every 11.6 ms, how sure it is that a note is sounding there ("note") and starting there ("onset").
// This file is the part around the network, ported from basic_pitch/inference.py and note_creation.py:
// cutting the audio into the 2-second windows the network takes, joining its answers back together, and
// turning the two activation maps into notes. It follows the Python reference rather than the official
// TypeScript port, which pads the audio by a different amount.

export const SR = 22050; // the network's sample rate
export const HOP = 256; // samples per activation frame
export const WIN = 43844; // samples per window (2 s plus the network's receptive field)
const OVERLAP_FRAMES = 30; // consecutive windows overlap by 30 frames…
const OVERLAP = OVERLAP_FRAMES * HOP; // …7680 samples
const STEP = WIN - OVERLAP; // 36164 samples between window starts
const WIN_FRAMES = 172; // frames out of each window
const KEEP = WIN_FRAMES - OVERLAP_FRAMES; // 142 kept from each, 15 dropped at either end
export const PITCHES = 88;
export const MIDI0 = 21; // A0
export const INPUT = 'serving_default_input_2:0';
export const OUT_NOTE = 'StatefulPartitionedCall:1';
export const OUT_ONSET = 'StatefulPartitionedCall:2';

/** How many windows a recording of n samples (at 22,050 Hz) needs. */
export function windowCount(n) { return Math.ceil((n + OVERLAP / 2) / STEP); }

/** Window i of the recording, as the network takes it: half an overlap of silence first, zeros past the end. */
export function fillWindow(audio, i, out = new Float32Array(WIN)) {
  const start = i * STEP - OVERLAP / 2;
  out.fill(0);
  const a = Math.max(0, start), b = Math.min(audio.length, start + WIN);
  if (b > a) out.set(audio.subarray(a, b), a - start);
  return out;
}

/** Activation frames for n samples once the windows are joined (the reference trims to this many). */
export function frameCount(n) { return Math.floor((n / STEP) * KEEP); }

/** Copy window i's middle 142 frames (88 values each) into the joined map, up to `frames` frames. */
export function placeWindow(map, i, out, frames) {
  const f0 = i * KEEP;
  const n = Math.min(KEEP, frames - f0);
  if (n <= 0) return;
  map.set(out.subarray((OVERLAP_FRAMES / 2) * PITCHES, (OVERLAP_FRAMES / 2 + n) * PITCHES), f0 * PITCHES);
}

/**
 * The time of joined frame f, in seconds. Frame 15 of window i lines up with sample i·36164 of the
 * recording, so each window's kept frames start 188 samples (8.5 ms) earlier than a plain f·256 count
 * says. The reference approximates this with a correction every 172 frames plus a fixed 1.8 ms; this is
 * the exact form, which keeps long recordings from drifting by up to a frame.
 */
export function frameTime(f) { return (f * HOP - Math.floor(f / KEEP) * (KEEP * HOP - STEP)) / SR; }

export const DEFAULTS = { onset: 0.5, frame: 0.3, minLenMs: 127.7, energyTol: 11, inferOnsets: true, melodia: true };

/**
 * Notes from the two activation maps (frames × 88, row-major; any array type with values 0…1), as the
 * reference's output_to_notes_polyphonic: onsets (the network's own, plus big jumps in the note map), each
 * followed until its key stays quiet for energyTol frames; then the "melodia trick" picks up notes the
 * onsets missed, strongest first. opts.lo/hi limit the keys (MIDI numbers, inclusive) like min_freq/max_freq.
 * Returns [{ s, e, p, a, o }]: start and end frames, MIDI pitch, mean activation, and where the note
 * began: o = 2 at an onset the network heard, 1 at one inferred from the note map rising, 0 for a note
 * the melodia trick found.
 */
export function decodeNotes(note, onset, nF, opts = {}) {
  const o = Object.assign({}, DEFAULTS, opts);
  const P = PITCHES, onT = o.onset, frT = o.frame, tol = o.energyTol;
  const minLen = Math.round((o.minLenMs / 1000) * (SR / HOP));
  const lo = Math.max(0, (o.lo == null ? MIDI0 : o.lo) - MIDI0), hi = Math.min(P, (o.hi == null ? MIDI0 + P - 1 : o.hi) - MIDI0 + 1);
  const N = nF * P;
  const frames = new Float32Array(N), ons = new Float64Array(N);
  for (let t = 0; t < nF; t++) {
    for (let k = lo; k < hi; k++) { frames[t * P + k] = note[t * P + k]; ons[t * P + k] = onset[t * P + k]; }
  }
  if (o.inferOnsets) inferOnsets(ons, frames, nF);

  const rem = Float32Array.from(frames);
  const notes = [];
  const follow = (start, k) => {
    let i = start + 1, q = 0;
    while (i < nF - 1 && q < tol) { q = rem[i * P + k] < frT ? q + 1 : 0; i++; }
    return i - q;
  };
  const clear = (t0, t1, k) => {
    for (let t = t0; t < t1; t++) {
      const r = t * P;
      rem[r + k] = 0;
      if (k < P - 1) rem[r + k + 1] = 0;
      if (k > 0) rem[r + k - 1] = 0;
    }
  };
  const mean = (t0, t1, k) => { let s = 0; for (let t = t0; t < t1; t++) s += frames[t * P + k]; return s / (t1 - t0); };

  // onsets: strict local maxima in time at or above the threshold, latest first (as np.where(...)[::-1])
  for (let t = nF - 2; t >= 1; t--) {
    for (let k = P - 1; k >= 0; k--) {
      const v = ons[t * P + k];
      if (!(v >= onT) || !(v > ons[(t - 1) * P + k]) || !(v > ons[(t + 1) * P + k])) continue;
      const end = follow(t, k);
      if (end - t <= minLen) continue;
      clear(t, end, k);
      notes.push({ s: t, e: end, p: k + MIDI0, a: mean(t, end, k), o: onset[t * P + k] >= v ? 2 : 1 });
    }
  }

  if (o.melodia) {
    // Repeatedly taking the loudest remaining cell, as the reference does with argmax, is the same as one
    // pass over the cells sorted loudest first (ties: earliest, then lowest key), skipping cells already
    // cleared: cells only ever change by being cleared.
    let count = 0;
    for (let i = 0; i < N; i++) if (rem[i] > frT) count++;
    const order = new Uint32Array(count);
    for (let i = 0, j = 0; i < N; i++) if (rem[i] > frT) order[j++] = i;
    order.sort((a, b) => rem[b] - rem[a] || a - b);
    for (let j = 0; j < count; j++) {
      const idx = order[j];
      if (!(rem[idx] > frT)) continue;
      const mid = (idx / P) | 0, k = idx - mid * P;
      rem[idx] = 0;
      let i = mid + 1, q = 0;
      while (i < nF - 1 && q < tol) {
        q = rem[i * P + k] < frT ? q + 1 : 0;
        clearCell(rem, i, k);
        i++;
      }
      const end = i - 1 - q;
      i = mid - 1; q = 0;
      while (i > 0 && q < tol) {
        q = rem[i * P + k] < frT ? q + 1 : 0;
        clearCell(rem, i, k);
        i--;
      }
      const start = i + 1 + q;
      if (end - start <= minLen) continue;
      notes.push({ s: start, e: end, p: k + MIDI0, a: mean(start, end, k), o: 0 });
    }
  }
  return notes;
}

function clearCell(rem, t, k) {
  const r = t * PITCHES;
  rem[r + k] = 0;
  if (k < PITCHES - 1) rem[r + k + 1] = 0;
  if (k > 0) rem[r + k - 1] = 0;
}

/** get_infered_onsets: onsets also where the note map rises over one and two frames, scaled to the onsets' peak. */
function inferOnsets(ons, frames, nF) {
  const P = PITCHES, N = nF * P;
  const diff = new Float64Array(N);
  let maxDiff = 0, maxOn = 0;
  for (let i = 0; i < N; i++) if (ons[i] > maxOn) maxOn = ons[i];
  for (let t = 2; t < nF; t++) {
    for (let k = 0; k < P; k++) {
      const i = t * P + k, v = frames[i];
      const d = Math.min(v - frames[i - P], v - frames[i - 2 * P]);
      if (d > 0) { diff[i] = d; if (d > maxDiff) maxDiff = d; }
    }
  }
  if (!(maxDiff > 0)) return; // flat note map (silence): the reference would divide by zero
  const scale = maxOn / maxDiff;
  for (let i = 0; i < N; i++) { const d = diff[i] * scale; if (d > ons[i]) ons[i] = d; }
}

/**
 * Run the network over a recording (mono, 22,050 Hz) and join its answers: { note, onset, frames }, each
 * map frames × 88. session is an ONNX Runtime session of basic-pitch.onnx, Tensor its tensor class.
 * Windows go through a few at a time, which the network allows and which is a little quicker.
 */
export async function activations(session, Tensor, audio, { batch = 4, onProgress, signal } = {}) {
  const nW = windowCount(audio.length), nF = frameCount(audio.length);
  const note = new Float32Array(nF * PITCHES), onset = new Float32Array(nF * PITCHES);
  const per = WIN_FRAMES * PITCHES;
  for (let w0 = 0; w0 < nW; w0 += batch) {
    if (signal && signal.aborted) throw new Error('stopped');
    const b = Math.min(batch, nW - w0);
    const input = new Float32Array(b * WIN);
    for (let j = 0; j < b; j++) fillWindow(audio, w0 + j, input.subarray(j * WIN, (j + 1) * WIN));
    const x = new Tensor('float32', input, [b, WIN, 1]);
    const r = await session.run({ [INPUT]: x }, [OUT_NOTE, OUT_ONSET]);
    const nd = r[OUT_NOTE].data, od = r[OUT_ONSET].data;
    if (nd.length !== b * per || od.length !== b * per) throw new Error('the note model gave an unexpected answer');
    for (let j = 0; j < b; j++) {
      placeWindow(note, w0 + j, nd.subarray(j * per, (j + 1) * per), nF);
      placeWindow(onset, w0 + j, od.subarray(j * per, (j + 1) * per), nF);
    }
    for (const t of [x, r[OUT_NOTE], r[OUT_ONSET]]) if (t.dispose) t.dispose();
    if (onProgress) onProgress(Math.min(nW, w0 + b), nW);
  }
  return { note, onset, frames: nF };
}

/**
 * Clean-ups that make a better score than the raw decoding (all in frames; returns new notes):
 *  - join: a note without an onset the network heard (only a rise in the note map, or none) that comes
 *    right after the same key's note stopped (within `join` frames) is that note ringing on, not a new one;
 *  - overtones: a note an octave, an octave and a fifth or two octaves above a note that starts with it
 *    (within 60 ms) and sounds much weaker than it is taken for its overtone, and a much weaker note an
 *    octave below one for a ghost of it;
 *  - single: for instruments that play one note at a time, notes starting together keep the strongest,
 *    a weak note heard inside a stronger one without an onset of its own is dropped, and each note ends
 *    where the next begins.
 */
export function tidyNotes(notes, { join = 9, overtones = true, single = false, prefer = 'strong', near = 5 } = {}) {
  const ns = notes.map((n) => Object.assign({}, n)).sort((x, y) => x.s - y.s || x.p - y.p);
  let out = [];
  const last = new Map();
  for (const n of ns) {
    const prev = last.get(n.p);
    if (prev && n.o < 2 && n.s >= prev.s && n.s - prev.e <= join) {
      const l0 = prev.e - prev.s, l1 = n.e - n.s;
      prev.a = (prev.a * l0 + n.a * l1) / (l0 + l1);
      prev.e = Math.max(prev.e, n.e);
      continue;
    }
    out.push(n);
    last.set(n.p, n);
  }
  out.sort((x, y) => x.s - y.s || x.p - y.p);
  if (overtones) {
    const dead = new Set();
    for (let i = 0; i < out.length; i++) {
      const n = out[i];
      for (let j = i - 1; j >= 0 && n.s - out[j].s <= near; j--) if (masks(out[j], n)) { dead.add(n); break; }
      if (dead.has(n)) continue;
      for (let j = i + 1; j < out.length && out[j].s - n.s <= near; j++) if (masks(out[j], n)) { dead.add(n); break; }
    }
    out = out.filter((n) => !dead.has(n));
  }
  if (single) {
    // prefer: 'strong' (an instrument on its own: its own note is the loudest), 'low' (a bass line out of a
    // band: the lowest note that's clearly there) or 'high' (a melody: the highest)
    const line = [];
    for (let i = 0; i < out.length;) {
      let j = i, loud = 0;
      while (j < out.length && out[j].s - out[i].s <= near) loud = Math.max(loud, out[j++].a);
      let best = null;
      for (let k = i; k < j; k++) {
        const m = out[k];
        if (prefer !== 'strong' && m.a < 0.5 * loud) continue;
        if (!best) best = m;
        else if (prefer === 'low' ? m.p < best.p : prefer === 'high' ? m.p > best.p : m.a > best.a * 1.1 || (m.a > best.a / 1.1 && m.p < best.p)) best = m;
      }
      const cur = line[line.length - 1];
      // heard while the line's note still sounds: a weak note without an onset of its own, or one on the
      // wrong side of it (above a bass note, below a melody note), isn't the line moving on
      const inside = cur && cur.e > best.s;
      const early = inside && best.s - cur.s < 0.75 * (cur.e - cur.s);
      const skip = inside && ((best.o < 2 && best.a < 0.6 * cur.a) || (early && prefer === 'low' && best.p > cur.p) || (early && prefer === 'high' && best.p < cur.p));
      if (!skip) line.push(best);
      i = j;
    }
    for (let i = 0; i + 1 < line.length; i++) if (line[i].e > line[i + 1].s) line[i].e = line[i + 1].s;
    out = line.filter((n) => n.e - n.s >= 2);
  }
  return out;
}

/** Whether loud note m makes n look like its overtone (n above) or a ghost of it (n an octave below). */
function masks(m, n) {
  const d = n.p - m.p;
  if (d !== 12 && d !== 19 && d !== 24 && d !== -12) return false;
  const overlap = Math.min(n.e, m.e) - Math.max(n.s, m.s);
  if (overlap < 0.5 * (n.e - n.s)) return false;
  // a false octave sounds well under half as strong as the note it comes from; a real one about as strong
  return d === 12 ? n.a < 0.75 * m.a : d > 0 ? n.a < 0.6 * m.a : n.a < 0.6 * m.a;
}

/** Notes in seconds, sorted by start then pitch. */
export function notesInSeconds(notes) {
  return notes.map((n) => ({ t0: frameTime(n.s), t1: frameTime(n.e), p: n.p, a: n.a }))
    .sort((x, y) => x.t0 - y.t0 || x.p - y.p);
}

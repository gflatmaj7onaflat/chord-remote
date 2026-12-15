// MuScriptor (Mirelo × Kyutai × IRCAM, 2026): every instrument of a recording, as notes. Runs the ONNX
// conversion (fpp-ableton/muscriptor-onnx: a conditioner and an INT8 decoder) on ONNX Runtime's native CPU
// code, the way muscriptor's own transcribe() does: the audio in 5-second chunks at 16 kHz; for each, the
// conditioner turns the chunk (and the instruments asked for) into a prefix, and the decoder writes MT3
// tokens one at a time, greedily, until EOS; from the second chunk on, its tie prologue (the notes still
// sounding) is forced from what the chunk before left open. With instruments asked for, every other
// instrument's tokens are ruled out, as muscriptor does. Tokens become notes with desktop/mt3.mjs.
//
// Greedy decoding can get stuck writing one event again and again at the same moment (a hi-hat, hundreds
// of times). Two things the token language never means are ruled out step by step, as the training data
// never has them: the same event twice at one moment, and a time shift that doesn't move time forward.
// Each chunk then has a finite number of distinct things it can say, and gets to the end of it.
//
// The decoder takes its key/value cache in and gives it back one position longer each step. The cache
// lives in two buffers sized for a whole chunk that take turns as input and output, so a step allocates
// nothing and ONNX Runtime writes the grown cache straight into place.
import * as M from './mt3.mjs';

export const SEGMENT = 80000; // 5 s at 16 kHz
export const RATE = 16000;
const MAX_GEN = 2000; // tokens a chunk may take, prologue included (muscriptor's max_gen_len)

export const MODELS = {
  medium: { dim: 1024, heads: 16, layers: 24, card: 1395 },
  small: { dim: 768, heads: 12, layers: 14, card: 1393 },
};

/**
 * Transcribe 16 kHz mono audio. opts: { ort, cond, lm (InferenceSessions), size ('medium' | 'small'), groups (MT3
 * group ids to write, or null for whatever's heard), onChunk(done, total, notes, drums), shouldStop() }.
 * Returns { notes: [{ program, pitch, t0, t1 }], drums: [{ pitch, t }], tokens, seconds }.
 */
export async function transcribe(audio, { ort, cond, lm, size = 'medium', groups = null, onChunk, onToken, shouldStop } = {}) {
  const cfg = MODELS[size];
  const { dim, heads, layers } = cfg;
  const perPos = layers * heads * 64; // floats per position, for K or V
  const chunks = Math.max(1, Math.ceil(audio.length / SEGMENT));
  const tracker = new M.Tracker(), out = M.collect();
  const mask = groups && groups.length ? M.forbidden(groups) : null;
  const instrument = groups && groups.length ? BigInt64Array.from(groups.map((g) => BigInt(g))) : BigInt64Array.of(-1n);
  const t0 = Date.now();
  let tokens = 0;
  // the cache: two buffers that take turns, each long enough for a chunk's prefix and every token it may write
  let cap = 0, bufA = null, bufB = null;
  const room = (positions) => {
    if (positions <= cap) return;
    cap = positions + 256;
    bufA = { k: new Float32Array(cap * perPos), v: new Float32Array(cap * perPos) };
    bufB = { k: new Float32Array(cap * perPos), v: new Float32Array(cap * perPos) };
  };
  const cacheT = (buf, T) => ({
    k: new ort.Tensor('float32', buf.k.subarray(0, T * perPos), [layers, 1, T, heads, 64]),
    v: new ort.Tensor('float32', buf.v.subarray(0, T * perPos), [layers, 1, T, heads, 64]),
  });
  const emptyPrefix = new ort.Tensor('float32', new Float32Array(0), [1, 0, dim]);
  // what can't follow: repeats at this moment, and shifts that don't move forward
  const step = { shift: -1, program: null, velocity: null, prologue: true, said: new Set() };
  const resetStep = () => { step.shift = -1; step.program = null; step.velocity = null; step.prologue = true; step.said.clear(); };
  const keyOf = (ev) => (ev.type === 'drum' ? `d${ev.value}` : ev.type === 'pitch' ? `p${step.program},${step.velocity},${ev.value}` : null);
  const saw = (tok) => {
    const ev = M.eventOf(tok);
    if (step.prologue) { if (ev.type === 'tie') { step.prologue = false; step.velocity = null; } return; }
    if (ev.type === 'shift') { if (ev.value > step.shift) { step.shift = ev.value; step.said.clear(); } }
    else if (ev.type === 'program') step.program = ev.value;
    else if (ev.type === 'velocity') step.velocity = ev.value;
    else { const k = keyOf(ev); if (k) step.said.add(k); }
  };
  const ruledOut = (i) => {
    if (mask && mask[i]) return true;
    if (step.prologue) return false;
    if (i >= M.T_SHIFT && i < M.T_PITCH) return i - M.T_SHIFT <= step.shift;
    if (i >= M.T_DRUM) return step.said.has(`d${i - M.T_DRUM}`);
    if (i >= M.T_PITCH && i < M.T_VEL) return step.said.has(`p${step.program},${step.velocity},${i - M.T_PITCH}`);
    return false;
  };
  const argmax = (logits) => {
    let best = M.EOS, bv = -Infinity;
    for (let i = 0; i < M.VOCAB; i++) { const v = logits[i]; if (v > bv && !ruledOut(i)) { bv = v; best = i; } }
    return best;
  };

  for (let c = 0; c < chunks; c++) {
    if (shouldStop && shouldStop()) throw new Error('stopped');
    const seg = new Float32Array(SEGMENT);
    seg.set(audio.subarray(c * SEGMENT, Math.min(audio.length, (c + 1) * SEGMENT)));
    const condOut = await cond.run({
      audio: new ort.Tensor('float32', seg, [1, SEGMENT]),
      instrument: new ort.Tensor('int64', instrument, [1, instrument.length]),
      dataset: new ort.Tensor('int64', BigInt64Array.of(-1n), [1, 1]),
    });
    const prefix = condOut.prefix, P = prefix.dims[1];
    out.add(tracker.feed({ seek: c * 5, next: c + 1 < chunks ? (c + 1) * 5 : null }));
    // the tie prologue: forced from the notes the chunk before left open
    const prologue = c ? M.tieSection(tracker.openKeys()) : [];
    resetStep();
    for (const t of prologue) { out.add(tracker.feed(t)); saw(t); }
    const first = [cfg.card, ...prologue]; // the start token (the decoder's card), then the prologue
    room(P + MAX_GEN + 2);
    let past = bufA, present = bufB, T = 0;
    let feeds = {
      tokens: new ort.Tensor('int64', BigInt64Array.from(first.map((x) => BigInt(x))), [1, first.length]),
      prefix, past_k: cacheT(past, 0).k, past_v: cacheT(past, 0).v,
    };
    let newT = P + first.length;
    for (let n = prologue.length; n < MAX_GEN; n++) {
      const dst = cacheT(present, newT);
      const r = await lm.run(feeds, { logits: null, present_k: dst.k, present_v: dst.v });
      const tok = argmax(r.logits.data);
      tokens++;
      if (onToken) onToken(tok, c);
      if (tok === M.EOS) break;
      saw(tok);
      out.add(tracker.feed(tok));
      // the grown cache becomes the next step's input, and the other buffer takes the next output
      T = newT;
      [past, present] = [present, past];
      const src = cacheT(past, T);
      feeds = { tokens: new ort.Tensor('int64', BigInt64Array.of(BigInt(tok)), [1, 1]), prefix: emptyPrefix, past_k: src.k, past_v: src.v };
      newT = T + 1;
      if (shouldStop && n % 32 === 0 && shouldStop()) throw new Error('stopped');
    }
    if (onChunk) onChunk(c + 1, chunks, out.notes, out.drums);
  }
  out.add(tracker.finish());
  return { notes: out.notes.filter((x) => x.t1 != null && x.t1 > x.t0), drums: out.drums, tokens, seconds: (Date.now() - t0) / 1000 };
}

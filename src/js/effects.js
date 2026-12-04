// The effects after the speed/pitch stage: stereo mix (Transcribe!'s Mono/Karaoke) and a 31-band
// graphic EQ. The same chain is built for playback and for exporting audio.

export const EQ_FREQS = [20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];
export const EQ_MIN = -30, EQ_MAX = 12;
export const flatEq = () => EQ_FREQS.map(() => 0);

// Presets: gains by frequency band. "Isolate" ones cut hard outside the range, like Transcribe!'s EQ use.
const shape = (fn) => EQ_FREQS.map((f) => Math.max(EQ_MIN, Math.min(EQ_MAX, Math.round(fn(f)))));
export const EQ_PRESETS = [
  { id: 'flat', label: 'Flat', gains: flatEq },
  { id: 'bass', label: 'Bring out the bass', gains: () => shape((f) => (f >= 40 && f <= 250 ? 8 : f < 40 ? 2 : f <= 500 ? -6 : -14)) },
  { id: 'isoBass', label: 'Bass alone (cut above 300 Hz)', gains: () => shape((f) => (f <= 250 ? 4 : f <= 400 ? -12 : EQ_MIN)) },
  { id: 'noBass', label: 'Take the bass out', gains: () => shape((f) => (f <= 200 ? EQ_MIN : f <= 315 ? -12 : 0)) },
  { id: 'mid', label: 'Melody and guitar (300 Hz–4 kHz)', gains: () => shape((f) => (f < 200 ? -18 : f < 315 ? -6 : f <= 4000 ? 4 : -10)) },
  { id: 'high', label: 'Highs only (cymbals, hi-hat)', gains: () => shape((f) => (f < 4000 ? EQ_MIN : 4)) },
];

export function buildEffects(ctx, input, output) {
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
  const g = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; };
  const ll = g(1), rl = g(0), lr = g(0), rr = g(1); // outL = ll*L + rl*R, outR = lr*L + rr*R
  input.connect(split);
  split.connect(ll, 0); split.connect(rl, 1); split.connect(lr, 0); split.connect(rr, 1);
  ll.connect(merge, 0, 0); rl.connect(merge, 0, 0); lr.connect(merge, 0, 1); rr.connect(merge, 0, 1);
  // karaoke can keep the lows (where the bass and kick usually sit in the centre too)
  const lowL = g(0.5), lowR = g(0.5), low = ctx.createBiquadFilter(), lowOut = g(0);
  low.type = 'lowpass'; low.frequency.value = 160; low.Q.value = 0.7;
  split.connect(lowL, 0); split.connect(lowR, 1); lowL.connect(low); lowR.connect(low); low.connect(lowOut);
  lowOut.connect(merge, 0, 0); lowOut.connect(merge, 0, 1);

  let node = merge;
  const bands = EQ_FREQS.map((f) => {
    const b = ctx.createBiquadFilter();
    b.type = 'peaking'; b.frequency.value = f; b.Q.value = 4.32; b.gain.value = 0;
    node.connect(b); node = b;
    return b;
  });
  node.connect(output);

  function set(st, instant) {
    const now = ctx.currentTime, to = (param, v) => (instant ? (param.value = v) : param.setTargetAtTime(v, now, 0.03));
    const mix = (st && st.mix) || {};
    let m = [1, 0, 0, 1], keep = 0;
    if (mix.mode === 'mono') {
      const p = Math.max(-1, Math.min(1, +mix.pan || 0)), a = (1 - p) / 2, b = (1 + p) / 2;
      m = [a, b, a, b];
    } else if (mix.mode === 'karaoke') {
      m = [0.7, -0.7, 0.7, -0.7];
      keep = mix.keepLow ? 1 : 0;
    }
    to(ll.gain, m[0]); to(rl.gain, m[1]); to(lr.gain, m[2]); to(rr.gain, m[3]);
    to(lowOut.gain, keep);
    const eq = (st && st.eq) || {};
    bands.forEach((b, i) => to(b.gain, eq.on !== false && eq.gains ? eq.gains[i] || 0 : 0));
  }
  return { set };
}

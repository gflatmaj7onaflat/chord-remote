// Test recordings with known notes: simple additive instruments (a plucked string, a piano-ish tone, an
// organ-ish sustained tone) played from a note list, so the transcription and the score can be checked
// against what was actually played. Deterministic: the same arguments give the same samples.

const midiHz = (p) => 440 * Math.pow(2, (p - 69) / 12);

const VOICES = {
  // fast attack, exponential decay, bright: a picked string
  pluck: { harm: [1, 0.55, 0.35, 0.22, 0.14, 0.09, 0.05], decay: 1.4, attack: 0.004, release: 0.04 },
  // softer upper partials, slower decay
  piano: { harm: [1, 0.4, 0.22, 0.12, 0.07, 0.04], decay: 0.9, attack: 0.003, release: 0.08 },
  // steady tone, held at level until released
  organ: { harm: [1, 0.5, 0.3, 0.15], decay: 0, attack: 0.015, release: 0.03 },
};

/**
 * notes: [{ t0, t1, p, v? }] in seconds and MIDI pitch. Returns a Float32Array at sr.
 * A small seeded noise floor keeps the signal from being unrealistically clean.
 */
function render(notes, { sr = 22050, voice = 'pluck', length, noise = 0.002, seed = 7 } = {}) {
  const V = VOICES[voice];
  const end = length != null ? length : Math.max(0, ...notes.map((n) => n.t1)) + 1;
  const out = new Float32Array(Math.ceil(end * sr));
  for (const n of notes) {
    const f0 = midiHz(n.p), v = n.v == null ? 0.25 : n.v;
    const i0 = Math.round(n.t0 * sr), i1 = Math.min(out.length, Math.round((n.t1 + V.release) * sr));
    const hold = (n.t1 - n.t0) * sr;
    for (let h = 0; h < V.harm.length; h++) {
      const f = f0 * (h + 1);
      if (f > sr / 2 - 500) break;
      const w = (2 * Math.PI * f) / sr, amp = v * V.harm[h];
      const dec = V.decay ? V.decay * (1 + h * 0.6) : 0; // upper partials die away faster
      for (let i = i0; i < i1; i++) {
        const k = i - i0, t = k / sr;
        let env = Math.min(1, t / V.attack);
        if (dec) env *= Math.exp(-dec * t);
        if (k > hold) env *= Math.max(0, 1 - (k - hold) / (V.release * sr));
        out[i] += amp * env * Math.sin(w * k);
      }
    }
  }
  let s = seed >>> 0;
  for (let i = 0; i < out.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] += noise * ((s / 4294967296) * 2 - 1);
  }
  return out;
}

/** A tune on a tempo grid: events [beat, lengthInBeats, pitch or [pitches]] → notes in seconds. */
function tune(events, { bpm = 100, start = 0.5, drift = 0 } = {}) {
  // drift: tempo change per beat as a fraction (0.002 = 0.2 % slower each beat), to test following tempo
  const beatAt = (b) => {
    if (!drift) return start + (b * 60) / bpm;
    let t = start, spb = 60 / bpm;
    const whole = Math.floor(b);
    for (let i = 0; i < whole; i++) { t += spb; spb *= 1 + drift; }
    return t + (b - whole) * spb;
  };
  const notes = [];
  for (const [b, len, ps] of events) {
    for (const p of [].concat(ps)) notes.push({ t0: beatAt(b), t1: beatAt(b + len), p });
  }
  return { notes, beatAt };
}

module.exports = { render, tune, midiHz, VOICES };

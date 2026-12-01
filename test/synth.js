// Plucked-string synthesizer for exercising the gesture engine.
// Additive model: harmonic amplitudes from pluck position x pickup position comb,
// per-harmonic decay, stiffness inharmonicity, pick noise, mains hum and hiss.
'use strict';
const fs = require('fs');

function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TIMBRES = {
  // pick: pluck point (fraction of string), pickup: pickup position, slope: spectral rolloff exponent
  bassFinger: { pick: 0.22, pickup: 0.16, slope: 1.6, decay: 2.2, B: 1.5e-4, maxF: 4000 },
  bassPick:   { pick: 0.10, pickup: 0.10, slope: 1.1, decay: 1.8, B: 1.5e-4, maxF: 6000 },
  bassNeck:   { pick: 0.25, pickup: 0.28, slope: 1.9, decay: 2.5, B: 1.2e-4, maxF: 3000 },
  gtrBright:  { pick: 0.09, pickup: 0.08, slope: 1.0, decay: 1.6, B: 4e-5, maxF: 8000 },
  gtrWarm:    { pick: 0.18, pickup: 0.25, slope: 1.5, decay: 1.9, B: 4e-5, maxF: 6000 },
};

// glide(tRel) -> semitone offset; makes slides
function slide({ start, dur, span, fretted }) {
  return (tr) => {
    if (tr <= start) return 0;
    const u = Math.min(1, (tr - start) / dur);
    if (!fretted) return span * u;
    const s = Math.abs(span), sign = Math.sign(span);
    const pos = u * s, k = Math.floor(pos), frac = pos - k;
    const ramp = Math.min(1, frac / 0.25); // each fret crossing takes ~a quarter of the step time
    return sign * Math.min(s, k + ramp);
  };
}

function addPluck(buf, sr, o, R) {
  const tb = TIMBRES[o.timbre] || TIMBRES.bassFinger;
  const start = Math.round(o.t0 * sr);
  const muteAt = Math.round(o.dur * sr), len = muteAt + Math.round(0.05 * sr);
  const f0 = 440 * Math.pow(2, (o.midi - 69) / 12);
  const maxSemis = o.glide ? 14 : 0;
  const H = Math.max(1, Math.min(40, Math.floor(tb.maxF / (f0 * Math.pow(2, maxSemis / 12)))));
  const amps = new Float64Array(H + 1), taus = new Float64Array(H + 1), ph = new Float64Array(H + 1), st = new Float64Array(H + 1);
  const pick = tb.pick * (0.85 + 0.3 * R()), pickup = tb.pickup;
  let mx = 0;
  for (let h = 1; h <= H; h++) {
    amps[h] = Math.abs(Math.sin(Math.PI * h * pick) * Math.sin(Math.PI * h * pickup)) / Math.pow(h, tb.slope) * (0.8 + 0.4 * R());
    if (amps[h] > mx) mx = amps[h];
    taus[h] = tb.decay * (0.8 + 0.4 * R()) / (1 + 0.12 * (h - 1));
    ph[h] = 2 * Math.PI * R();
    st[h] = h * Math.sqrt(1 + tb.B * h * h);
  }
  for (let h = 1; h <= H; h++) amps[h] /= mx;
  const amp = o.amp;
  let lastNoise = 0;
  for (let n = 0; n < len; n++) {
    const i = start + n;
    if (i >= buf.length) break;
    const tr = n / sr;
    const semis = o.glide ? o.glide(tr) : 0;
    const f = f0 * Math.pow(2, semis / 12);
    let s = 0;
    for (let h = 1; h <= H; h++) {
      ph[h] += 2 * Math.PI * f * st[h] / sr;
      if (f * st[h] > sr * 0.45) continue;
      s += amps[h] * Math.exp(-tr / taus[h]) * Math.sin(ph[h]);
    }
    // pick transient: short low-passed noise
    if (tr < 0.012) { lastNoise = 0.6 * lastNoise + 0.4 * (R() * 2 - 1); s += 0.35 * lastNoise * Math.exp(-tr / 0.003); }
    let env = Math.min(1, tr / 0.0015);
    if (n > muteAt) env *= Math.max(0, 1 - (n - muteAt) / (0.04 * sr));
    buf[i] += amp * env * s;
  }
}

function addNoise(buf, sr, R, { hissDb = -72, humDb = -62, mains = 60 } = {}) {
  const hiss = Math.pow(10, hissDb / 20) * Math.sqrt(3);
  const hum = Math.pow(10, humDb / 20) * Math.SQRT2;
  for (let i = 0; i < buf.length; i++) {
    const t = i / sr;
    buf[i] += hiss * (R() * 2 - 1)
      + hum * (0.7 * Math.sin(2 * Math.PI * mains * t) + 0.25 * Math.sin(2 * Math.PI * 3 * mains * t + 1) + 0.1 * Math.sin(2 * Math.PI * 5 * mains * t + 2));
  }
}

// chord: midis[], strum spacing in s
function addChord(buf, sr, { t0, midis, dur, timbre, amp, strum = 0.015, down = true }, R) {
  const order = down ? midis.slice() : midis.slice().reverse();
  order.forEach((m, k) => {
    const dt = k * strum * (0.6 + 0.8 * R());
    addPluck(buf, sr, { t0: t0 + dt, midi: m, dur: dur - dt, timbre, amp: amp * Math.pow(10, (R() * 6 - 3) / 20) }, R);
  });
}

function writeWav(path, data, sr) {
  const n = data.length, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(data[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(path, b);
}

module.exports = { rng, TIMBRES, slide, addPluck, addChord, addNoise, writeWav };

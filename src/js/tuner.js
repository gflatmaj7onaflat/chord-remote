// Chromatic tuner: McLeod's pitch method (McLeod & Wyvill, "A smarter way to find pitch", 2005).
// The normalised square difference of the last 170 ms is worked out through an FFT autocorrelation;
// the first of its key maxima within 90% of the highest gives the period, refined by a parabola.
// Low enough for a five-string bass's low B (31 Hz), high enough for a guitar's 24th fret (1.3 kHz).
// A stiff string's upper partials run sharp of whole multiples, which would pull the reading sharp by
// several cents on a bright low B; once a note is heard, a low-pass that follows it (about 4.5 times its
// pitch, two biquads) leaves the first few partials, which is what the ear goes by, and only readings
// through it are shown.

export const TUNER_RANGE = [25, 1400]; // Hz

export class Tuner {
  /** makeFFT: the engine's FFT factory (CR.makeFFT), so the bundle carries one FFT. */
  constructor(sampleRate, { makeFFT, windowSec = 0.17, hopSec = 0.04, k = 0.9, gateDb = -62 } = {}) {
    this.sr = sampleRate;
    let n = 1;
    while (n < windowSec * sampleRate) n <<= 1;
    this.N = n;                                   // 8192 at 44.1 or 48 kHz
    this.fft = makeFFT(2 * n);
    this.re = new Float64Array(2 * n);
    this.im = new Float64Array(2 * n);
    this.nsdf = new Float64Array(n);
    this.buf = new Float32Array(n);
    this.lp = new Float32Array(n);          // the same window through the low-pass
    this.lpState = new Float64Array(8);     // two biquads: x1 x2 y1 y2 each
    this.lpHz = 0;                          // cutoff in use; 0 = off
    this.lpWarm = 0;                        // samples through the low-pass since its cutoff was set
    this.lpCo = null;
    this.filled = 0;
    this.samples = 0;
    this.hop = Math.round(hopSec * sampleRate);
    this.since = 0;
    this.k = k;
    this.gateDb = gateDb;
    this.tauMin = Math.max(2, Math.floor(sampleRate / TUNER_RANGE[1]));
    this.tauMax = Math.min(n - 2, Math.ceil(sampleRate / TUNER_RANGE[0]));
    this.hist = [];        // recent readings in MIDI note numbers, for a steady display
    this.reading = null;   // { hz, midi, clarity, t }
  }

  /** Feed a block of mono samples. Analyses every hopSec (40 ms); returns the latest reading or null. */
  push(x) {
    const N = this.N, b = this.buf, lp = this.lp;
    if (x.length >= N) b.set(x.subarray(x.length - N));
    else { b.copyWithin(0, x.length); b.set(x, N - x.length); }
    // the low-pass runs on every sample as it arrives, so its start-up never lands inside the window
    const y = this._filter(x);
    if (y.length >= N) lp.set(y.subarray(y.length - N));
    else { lp.copyWithin(0, y.length); lp.set(y, N - y.length); }
    this.filled = Math.min(N, this.filled + x.length);
    this.samples += x.length;
    this.since += x.length;
    if (this.filled < N || this.since < this.hop) return this.reading;
    this.since = 0;
    const t = this.samples / this.sr;
    // The raw window says which note is ringing, and moves the low-pass when the note is far from it.
    // Only readings through the warmed-up low-pass are shown, and only when they agree with the raw one
    // on the note (a note well above the cutoff can come through it as the wrong one until it moves).
    const raw = this.analyse(this.buf);
    let r = null;
    if (raw) {
      if (!this.lpHz || Math.abs(Math.log2((4.5 * raw.hz) / this.lpHz)) > 0.75) { this._cutoff(4.5 * raw.hz); this.hist = []; }
      if (this.lpWarm >= N) {
        const f = this.analyse(this.lp);
        if (f && Math.abs(f.midi - raw.midi) < 0.5) r = f;
      }
      if (!r && this.reading) this.reading.t = t; // something is ringing: keep the last reading up meanwhile
    }
    if (r) {
      this.hist.push(r.midi);
      if (this.hist.length > 5) this.hist.shift();
      // a pluck starts a little sharp and settles; the median of the last few readings keeps the
      // display from jumping on one odd frame, and a new note (a semitone away) clears the history
      const last = this.hist[this.hist.length - 1];
      this.hist = this.hist.filter((m) => Math.abs(m - last) < 0.6);
      const s = this.hist.slice().sort((a, c) => a - c);
      const midi = s[s.length >> 1];
      // a new note shows once three readings agree: the first windows hold the pick's attack
      if (this.hist.length >= 3) this.reading = { hz: 440 * Math.pow(2, (midi - 69) / 12), midi, clarity: r.clarity, levelDb: r.levelDb, t };
      else if (this.reading) this.reading.t = t;
    } else if (!raw && this.reading && t - this.reading.t > 1.5) { this.reading = null; this.hist = []; }
    return this.reading;
  }

  // The filter stays tuned between notes (you tend to pluck the same string again) and moves when the
  // note is more than three quarters of an octave from where it would put it: closer than that, the
  // partials it passes are still the first two to six. A new cutoff needs a window of warm-up.
  _cutoff(hz) {
    hz = hz ? Math.min(0.4 * this.sr, Math.max(120, hz)) : 0;
    if (!hz && !this.lpHz) return;
    this.lpHz = hz; this.lpWarm = 0;
    if (!hz) return;
    const w = 2 * Math.PI * hz / this.sr, q = Math.SQRT1_2, al = Math.sin(w) / (2 * q), cw = Math.cos(w);
    const a0 = 1 + al;
    this.lpCo = [(1 - cw) / 2 / a0, (1 - cw) / a0, (1 - cw) / 2 / a0, -2 * cw / a0, (1 - al) / a0];
  }
  _filter(x) {
    const y = new Float32Array(x.length);
    if (!this.lpHz) return y;
    const [b0, b1, b2, a1, a2] = this.lpCo, st = this.lpState;
    for (let i = 0; i < x.length; i++) {
      let v = x[i];
      for (let s = 0; s < 8; s += 4) {
        const o = b0 * v + b1 * st[s] + b2 * st[s + 1] - a1 * st[s + 2] - a2 * st[s + 3];
        st[s + 1] = st[s]; st[s] = v; st[s + 3] = st[s + 2]; st[s + 2] = o; v = o;
      }
      y[i] = v;
    }
    this.lpWarm += x.length;
    return y;
  }

  /** One analysis of a window (the raw one by default): { hz, midi, clarity, levelDb } or null when quiet or
   *  unclear. The gate always looks at the raw input, so hum the low-pass lets through stays out. */
  analyse(x = this.buf) {
    const N = this.N, re = this.re, im = this.im, nsdf = this.nsdf, raw = this.buf;
    let rm = 0, re2 = 0;
    for (let i = 0; i < N; i++) rm += raw[i];
    rm /= N;
    for (let i = 0; i < N; i++) { const v = raw[i] - rm; re2 += v * v; }
    const levelDb = 10 * Math.log10(re2 / N + 1e-20);
    if (levelDb < this.gateDb) return null;
    let mean = 0;
    for (let i = 0; i < N; i++) mean += x[i];
    mean /= N;
    let e = 0;
    for (let i = 0; i < N; i++) { const v = x[i] - mean; re[i] = v; e += v * v; }
    if (e <= 1e-12) return null;
    re.fill(0, N); im.fill(0);
    this.fft.forward(re, im);
    for (let i = 0; i < 2 * N; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
    this.fft.inverse(re, im); // re[tau] = sum x[j] x[j + tau]
    // m(tau) = sum over the overlap of x[j]^2 + x[j + tau]^2, shrinking by one sample at each end
    let m = 2 * e;
    nsdf[0] = 1;
    for (let tau = 1; tau <= this.tauMax + 1; tau++) {
      const a = x[tau - 1] - mean, c = x[N - tau] - mean;
      m -= a * a + c * c;
      nsdf[tau] = m > 1e-12 ? (2 * re[tau]) / m : 0;
    }
    // key maxima: the highest point of each positive stretch after the first zero crossing
    const keys = [];
    let tau = 1;
    while (tau < this.tauMax && nsdf[tau] > 0) tau++;              // leave the lobe around zero lag
    while (tau < this.tauMax) {
      while (tau < this.tauMax && nsdf[tau] <= 0) tau++;
      let best = -1, at = -1;
      while (tau < this.tauMax && nsdf[tau] > 0) { if (nsdf[tau] > best) { best = nsdf[tau]; at = tau; } tau++; }
      if (at >= this.tauMin) keys.push(at);
    }
    if (!keys.length) return null;
    let top = 0;
    for (const t of keys) if (nsdf[t] > top) top = nsdf[t];
    const pick = keys.find((t) => nsdf[t] >= this.k * top);
    if (pick === undefined || nsdf[pick] < 0.6) return null;
    const a = nsdf[pick - 1], b = nsdf[pick], c = nsdf[pick + 1];
    const den = a - 2 * b + c;
    const d = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
    const period = pick + d;
    const clarity = b - 0.25 * (a - c) * d;
    const hz = this.sr / period;
    if (hz < TUNER_RANGE[0] || hz > TUNER_RANGE[1]) return null;
    return { hz, midi: 69 + 12 * Math.log2(hz / 440), clarity, levelDb };
  }

  reset() { this.filled = 0; this.since = 0; this.hist = []; this.reading = null; this.buf.fill(0); this.lp.fill(0); this.lpState.fill(0); this.lpHz = 0; }
}

/** Nearest note and how far off it is, against a reference for A4. */
export function tuneTo(hz, refA4) {
  const m = 69 + 12 * Math.log2(hz / refA4);
  const note = Math.round(m);
  return { note, cents: (m - note) * 100 };
}

// Strum-all tuning, like a polyphonic tuner pedal: strum the open strings and every one is read at once.
// Each string is looked for in narrow bands around its fundamental and its next harmonic or two (± 70
// cents) of a 1.4 s spectrum (Hann window, peaks refined on the log magnitude). A peak sitting where a
// lower string's harmonic falls (guitar's open B is the low E's third harmonic, give or take 2 cents) is
// only used when the band has nothing else, and is marked as shared. With three or more strings sounding
// on their own, the display shows every string; otherwise the one-note tuner is the better read.

export const STRING_SETS = {
  guitar: { label: 'Guitar', midis: [40, 45, 50, 55, 59, 64] },
  guitarDropD: { label: 'Guitar, drop D', midis: [38, 45, 50, 55, 59, 64] },
  bass4: { label: 'Bass, 4 strings', midis: [28, 33, 38, 43] },
  bass5: { label: 'Bass, 5 strings', midis: [23, 28, 33, 38, 43] },
  bass6: { label: 'Bass, 6 strings', midis: [23, 28, 33, 38, 43, 48] },
};

const BAND = 70;      // cents either side of where a string's harmonic should be
const SHARED = 8;     // cents: a peak this close to a lower string's harmonic may be that harmonic

export class PolyTuner {
  constructor(sampleRate, { makeFFT, hopSec = 0.1, gateDb = -62 } = {}) {
    this.sr = sampleRate;
    let n = 1;
    while (n < 1.3 * sampleRate) n <<= 1; // 65536 at 44.1 or 48 kHz: two partials 5 cents apart at the high E still part
    this.N = n; this.df = sampleRate / n;
    this.fft = makeFFT(n);
    this.re = new Float64Array(n); this.im = new Float64Array(n);
    this.mag = new Float64Array(n >> 1); this.db = new Float64Array(n >> 1);
    this.win = new Float64Array(n);
    for (let i = 0; i < n; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    this.buf = new Float32Array(n); this.filled = 0;
    this.follow = -120; this.sinceOnset = Infinity; // a new strum: the window starts at it
    this.hop = Math.round(hopSec * sampleRate); this.since = 0;
    this.gateDb = gateDb;
    this.midis = STRING_SETS.guitar.midis; this.refA4 = 440;
    this.hist = []; this.result = null;
  }
  setStrings(midis, refA4) {
    if (midis.join() !== this.midis.join() || refA4 !== this.refA4) { this.hist = []; this.result = null; }
    this.midis = midis.slice(); this.refA4 = refA4;
  }
  reset() { this.filled = 0; this.since = 0; this.hist = []; this.result = null; this.buf.fill(0); this.follow = -120; this.sinceOnset = Infinity; }

  /** Feed mono samples; analyses every hopSec. Returns the latest result: { poly, strings: [{ midi, cents, heard, shared }] }. */
  push(x) {
    const N = this.N, b = this.buf;
    if (x.length >= N) b.set(x.subarray(x.length - N));
    else { b.copyWithin(0, x.length); b.set(x, N - x.length); }
    this.filled = Math.min(N, this.filled + x.length);
    this.since += x.length;
    // a new strum (the level jumps 9 dB over its recent run): the last one's ringing would mix into the long
    // window, so the window starts at the new strum, and readings wait until 0.8 s of it is in (shorter reads
    // the low strings a few cents out)
    let e = 0;
    for (let i = 0; i < x.length; i++) e += x[i] * x[i];
    const db = 10 * Math.log10(e / x.length + 1e-20);
    if (db > this.follow + 9 && db > this.gateDb + 6) { this.sinceOnset = 0; this.hist = []; }
    else this.sinceOnset += x.length;
    this.follow = db > this.follow ? db : this.follow + (db - this.follow) * 0.08;
    if (this.sinceOnset < N) b.fill(0, 0, N - this.sinceOnset - x.length > 0 ? N - this.sinceOnset - x.length : 0);
    if (this.filled < N || this.since < this.hop || this.sinceOnset < 0.8 * this.sr) return this.result;
    this.since = 0;
    const r = this.analyse();
    // the median of the last three readings per string steadies the display; a string that stops ringing drops out
    this.hist.push(r);
    if (this.hist.length > 3) this.hist.shift();
    const strings = r.strings.map((s, i) => {
      const seen = this.hist.map((h) => h.strings[i]).filter((q) => q && q.heard);
      if (!s.heard || !seen.length) return s;
      const c = seen.map((q) => q.cents).sort((a, z) => a - z);
      return Object.assign({}, s, { cents: c[c.length >> 1] });
    });
    this.result = { poly: r.poly, levelDb: r.levelDb, strings };
    return this.result;
  }

  analyse() {
    const N = this.N, re = this.re, im = this.im, mag = this.mag, db = this.db, half = N >> 1, df = this.df;
    let mean = 0, e = 0;
    for (let i = 0; i < N; i++) mean += this.buf[i];
    mean /= N;
    for (let i = 0; i < N; i++) { const v = this.buf[i] - mean; e += v * v; re[i] = v * this.win[i]; im[i] = 0; }
    const levelDb = 10 * Math.log10(e / N + 1e-20);
    const blank = { poly: false, levelDb, strings: this.midis.map((m) => ({ midi: m, cents: 0, heard: false, shared: false })) };
    if (levelDb < this.gateDb) return blank;
    this.fft.forward(re, im);
    for (let k = 0; k < half; k++) { mag[k] = Math.hypot(re[k], im[k]); db[k] = 20 * Math.log10(mag[k] + 1e-12); }
    // noise floor: the median level from 25 Hz to 2 kHz
    const lo = Math.max(1, Math.floor(25 / df)), hi = Math.min(half - 2, Math.ceil(2000 / df));
    const floor = Array.from(db.subarray(lo, hi)).sort((a, z) => a - z)[(hi - lo) >> 1];
    const harmonics = this.midis[0] < 36 ? [1, 2, 3] : [1, 2];
    const hz = (m) => this.refA4 * Math.pow(2, (m - 69) / 12);
    const found = [];
    for (let s = 0; s < this.midis.length; s++) {
      const f0 = hz(this.midis[s]);
      const reads = [];
      for (const h of harmonics) {
        const t = h * f0, a = Math.max(2, Math.floor((t * Math.pow(2, -BAND / 1200)) / df) - 1), z = Math.min(half - 3, Math.ceil((t * Math.pow(2, BAND / 1200)) / df) + 1);
        const peaks = [];
        for (let k = a; k <= z; k++) {
          if (!(db[k] > db[k - 1] && db[k] >= db[k + 1])) continue;
          const A = db[k - 1], B = db[k], C = db[k + 1], den = A - 2 * B + C;
          const d = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (A - C)) / den)) : 0;
          const f = (k + d) * df, cents = 1200 * Math.log2(f / t);
          if (Math.abs(cents) > BAND) continue;
          const level = B - 0.25 * (A - C) * d;
          if (level < floor + 12) continue;
          // could this be a lower string's harmonic? If so, how loud would that harmonic be on its own
          // (about 20 log10 n below that string's fundamental, for a plucked string)
          let shared = false, expect = -Infinity;
          for (let j = 0; j < s; j++) {
            const fj = found[j] && found[j].heard ? found[j].f0 : hz(this.midis[j]);
            const n = Math.round(f / fj);
            if (n >= 2 && Math.abs(f - n * fj) < Math.max(1.3 * df, f * (Math.pow(2, SHARED / 1200) - 1))) {
              shared = true;
              if (found[j] && found[j].heard) expect = Math.max(expect, found[j].l1 - 20 * Math.log10(n));
            }
          }
          peaks.push({ f, cents, level, shared, excess: level - expect });
        }
        // the string's own peak, unless it's only a ripple next to a shared one (its partial merged into it);
        // among shared peaks, the one standing furthest above the lower string's harmonic holds this string
        const any = peaks.sort((x, y) => y.level - x.level)[0];
        const own = peaks.filter((p) => !p.shared)[0];
        const merged = peaks.filter((p) => p.shared && p.level >= (any ? any.level : 0) - 20).sort((x, y) => y.excess - x.excess)[0];
        const p = own && own.level >= any.level - 20 ? own : merged || any;
        if (p) reads.push({ h, cents: p.cents, level: p.level, shared: p.shared });
      }
      // harmonics of the string's own count first; agreeing ones are averaged by strength, and if they
      // disagree the strongest one decides
      let cents = 0, level = -Infinity, shared = false, heard = false;
      if (reads.length) {
        // a clean, strong fundamental is the surest read (two strings never share one, while a higher string
        // can sit on a lower one's harmonic, drop D's D3 on D2's octave); harmonics only refine it
        const loud = Math.max(...reads.map((q) => q.level));
        const h1 = reads.find((q) => q.h === 1);
        let use;
        if (h1 && !h1.shared && h1.level >= loud - 20) use = [h1, ...reads.filter((q) => q.h > 1 && !q.shared && Math.abs(q.cents - h1.cents) < 5)];
        else { const mine = reads.filter((q) => !q.shared && q.level >= loud - 20); use = mine.length ? mine : reads; }
        const best = use.slice().sort((x, y) => y.level - x.level)[0];
        const agree = use.filter((q) => Math.abs(q.cents - best.cents) < 10);
        let w = 0;
        for (const q of agree) { const g = Math.pow(10, q.level / 20); cents += g * q.cents; w += g; }
        cents /= w; level = loud; shared = agree.every((q) => q.shared);
        heard = true;
      }
      const r1 = reads.find((q) => q.h === 1);
      found.push({ midi: this.midis[s], cents, level, heard, shared, f0: f0 * Math.pow(2, cents / 1200), l1: r1 ? r1.level : level - 6 });
    }
    const top = Math.max(...found.map((s) => s.level));
    for (const s of found) if (s.heard && s.level < Math.max(top - 25, floor + 15)) s.heard = false;
    const own = found.filter((s) => s.heard && !s.shared).length;
    return { poly: own >= 3, levelDb, strings: found.map(({ midi, cents, heard, shared }) => ({ midi, cents, heard, shared })) };
  }
}

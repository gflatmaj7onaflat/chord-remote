// Bars from what the bar finder heard. Beat This! marks the beats and which of them start a bar, but the
// downbeats it hears come and go with the music: a loud hit in the middle of a bar reads as a new bar, so
// the time signature it implies changes now and then (a 4/4 bar heard as two of 2/4). With one time
// signature throughout, the bars are laid again at a fixed number of beats: the downbeats are chosen to
// agree best with what was heard while each bar keeps that length in time, and a bar the beat finder gave a
// beat too many or too few gets its beats spaced evenly. Half and double time redo the beats at half or
// twice the pace when the finder locked onto the wrong one. Pure functions: test/bars.mjs runs them.
//
// found: { t: beat times, d: how much each beat sounded like a bar's first (a logit: above 0 yes),
//          f: indices of the beats heard as downbeats }

const clampN = (n) => Math.max(1, Math.min(12, Math.round(n)));

/** found as plain arrays, f sorted and in range. */
export function normalise(found) {
  if (!found || !found.t || found.t.length < 2) return null;
  const t = Array.from(found.t, Number), n = t.length;
  const d = found.d && found.d.length === n ? Array.from(found.d, Number) : null;
  const f = [...new Set(Array.from(found.f || [], (i) => i | 0))].filter((i) => i >= 0 && i < n).sort((a, b) => a - b);
  const flags = new Set(f);
  return { t, d: d || t.map((_, i) => (flags.has(i) ? 3 : -3)), f };
}

/** The beats and downbeats of bars already marked (when nothing heard is kept): each bar's start counts as heard. */
export function foundFromBars(bars) {
  const t = [], f = [];
  for (const b of bars || []) {
    if (!b.bt || b.bt.length < 2) continue;
    for (let k = 0; k < b.bt.length - 1; k++) {
      const x = b.bt[k];
      if (t.length && Math.abs(t[t.length - 1] - x) < 1e-4) { if (k === 0) f.push(t.length - 1); continue; }
      if (k === 0) f.push(t.length);
      t.push(x);
    }
    const end = b.bt[b.bt.length - 1];
    if (!t.length || end > t[t.length - 1] + 1e-4) t.push(end);
  }
  return normalise({ t, f: [...new Set(f)] });
}

/** Beats per bar that cover the most time in what was heard (4 when nothing says otherwise). */
export function typicalCount(found) {
  const F = normalise(found);
  if (!F || F.f.length < 2) return 4;
  const w = new Map();
  for (let k = 0; k + 1 < F.f.length; k++) {
    const c = F.f[k + 1] - F.f[k];
    if (c >= 1 && c <= 12) w.set(c, (w.get(c) || 0) + (F.t[F.f[k + 1]] - F.t[F.f[k]]));
  }
  let best = 4, bw = -1;
  for (const [c, x] of w) if (x > bw + 1e-9 || (Math.abs(x - bw) <= 1e-9 && c === 4)) { best = c; bw = x; }
  return best;
}

/** The bars as heard: the beats, and the downbeats where they were heard. */
export function heardBars(found) {
  const F = normalise(found);
  if (!F) return { beats: [], downbeats: [] };
  return { beats: F.t.slice(), downbeats: F.f.map((i) => F.t[i]) };
}

/**
 * Bars of n beats throughout. Dynamic programming over the beats: a path of downbeats, each bar ideally
 * n beats later, scored by how strongly its downbeats were heard, less a cost for a bar that holds more or
 * fewer beats than n and a larger one for a bar whose length in time isn't n beats at the local pace. A
 * pickup of up to n − 1 beats may come first. Bars that hold the wrong number of beats get n even ones.
 */
export function constantBars(found, n) {
  const F = normalise(found);
  if (!F) return { beats: [], downbeats: [] };
  const N = clampN(n), t = F.t, len = t.length;
  if (len < N + 1) return heardBars(F);
  const flags = new Set(F.f);
  const e = t.map((_, i) => Math.max(-4, Math.min(4, F.d[i])) + (flags.has(i) ? 1.5 : 0));
  // the local beat: the median of the nearest eight intervals
  const iv = [];
  for (let i = 0; i + 1 < len; i++) iv.push(t[i + 1] - t[i]);
  const tau = t.map((_, i) => {
    const w = iv.slice(Math.max(0, i - 4), Math.min(iv.length, i + 4)).sort((a, b) => a - b);
    return w[w.length >> 1] || 0.5;
  });
  const A = 3, B = 8; // a beat too many or too few; a bar's length off by a factor of e
  const score = new Float64Array(len).fill(-Infinity), from = new Int32Array(len).fill(-1);
  for (let i = 0; i < Math.min(len, N); i++) score[i] = e[i];
  const lo = Math.max(1, N - 2), hi = N + 2;
  for (let i = 1; i < len; i++) {
    for (let c = lo; c <= hi; c++) {
      const j = i - c;
      if (j < 0 || score[j] === -Infinity) continue;
      const dur = t[i] - t[j], want = (N * (tau[j] + tau[i])) / 2;
      if (!(dur > 0) || !(want > 0)) continue;
      const v = score[j] + e[i] - A * Math.abs(c - N) - B * Math.abs(Math.log(dur / want));
      if (v > score[i]) { score[i] = v; from[i] = j; }
    }
  }
  // the last downbeat: within a bar and a bit of the end
  let end = -1;
  for (let i = Math.max(0, len - 1 - (N + 1)); i < len; i++) if (score[i] > -Infinity && (end < 0 || score[i] > score[end])) end = i;
  if (end < 0) return heardBars(F);
  const D = [];
  for (let i = end; i >= 0; i = from[i]) D.push(i);
  D.reverse();
  const beats = t.slice(0, D[0]);
  for (let k = 0; k + 1 < D.length; k++) {
    const j = D[k], i = D[k + 1];
    if (i - j === N) for (let x = j; x < i; x++) beats.push(t[x]);
    else for (let x = 0; x < N; x++) beats.push(t[j] + ((t[i] - t[j]) * x) / N);
  }
  for (let x = D[D.length - 1]; x < len; x++) beats.push(t[x]);
  return { beats, downbeats: D.map((i) => t[i]) };
}

/**
 * mode: 'same' (one time signature, the beats per bar heard most), 'heard' (the bars as heard), or a
 * number of beats per bar. Returns { beats, downbeats, count } (count: beats per bar, or null as heard).
 */
export function layBars(found, mode = 'same') {
  const F = normalise(found);
  if (!F) return { beats: [], downbeats: [], count: null };
  if (mode === 'heard') return { ...heardBars(F), count: null };
  const N = typeof mode === 'number' ? clampN(mode) : typicalCount(F);
  return { ...constantBars(F, N), count: N };
}

/**
 * Half time: every other beat (the ones the downbeats fall on). Bars of up to five beats were half bars at
 * the doubled pace, so every other downbeat goes too; longer bars (eight beats: the right bars at a doubled
 * beat) keep theirs. n: the beats per bar shown now.
 */
export function halfTime(found, n) {
  const F = normalise(found);
  if (!F || F.t.length < 4) return F;
  const { t, d } = F, len = t.length, flags = new Set(F.f);
  const s = [0, 0];
  for (let i = 0; i < len; i++) s[i & 1] += Math.max(0, d[i]) + (flags.has(i) ? 3 : 0);
  const p = s[1] > s[0] ? 1 : 0;
  const keep = [];
  for (let i = p; i < len; i += 2) keep.push(i);
  const at = new Map(keep.map((i, k) => [i, k]));
  const t2 = keep.map((i) => t[i]), d2 = keep.map((i) => d[i]);
  const f2 = new Set();
  for (const i of F.f) {
    if (at.has(i)) { f2.add(at.get(i)); continue; }
    const a = i - 1, b = i + 1, ok = (x) => at.has(x);
    const c = ok(b) && (!ok(a) || d[b] >= d[a]) ? b : a;
    if (ok(c)) { f2.add(at.get(c)); d2[at.get(c)] = Math.max(d2[at.get(c)], d[i]); }
  }
  let f = [...f2].sort((a, b) => a - b);
  const N = n || typicalCount(F);
  if (N <= 5 && f.length > 1) {
    // pairs of bars become one: keep the half of the downbeats heard more strongly
    const q = [0, 0];
    f.forEach((i, k) => { q[k & 1] += d2[i]; });
    const side = q[1] > q[0] ? 1 : 0;
    const drop = f.filter((_, k) => (k & 1) !== side);
    for (const i of drop) d2[i] = Math.min(d2[i], -1);
    f = f.filter((_, k) => (k & 1) === side);
  }
  return { t: t2, d: d2, f };
}

/**
 * Double time: a beat half way between each two. Bars of three beats or more become two bars each (a
 * downbeat half way through), so the time signature stays; shorter bars keep theirs (2/4 at a halved beat
 * was 4/4). n: the beats per bar shown now.
 */
export function doubleTime(found, n) {
  const F = normalise(found);
  if (!F) return F;
  const { t, d } = F, len = t.length;
  const t2 = [], d2 = [];
  for (let i = 0; i < len; i++) {
    t2.push(t[i]); d2.push(d[i]);
    if (i + 1 < len) { t2.push((t[i] + t[i + 1]) / 2); d2.push(-4); }
  }
  let f = F.f.map((i) => 2 * i);
  const N = n || typicalCount(F);
  if (N >= 3) {
    const add = [];
    for (let k = 0; k + 1 < f.length; k++) {
      const a = f[k], c = f[k + 1] - a;
      if (c >= 4 && c % 2 === 0) { add.push(a + c / 2); d2[a + c / 2] = Math.max(d2[a + c / 2], d2[a]); }
    }
    // the last bar, when it has its beats
    const last = f[f.length - 1];
    if (last != null && last + N < t2.length) { add.push(last + N); d2[last + N] = Math.max(d2[last + N], d2[last]); }
    f = [...new Set([...f, ...add])].sort((a, b) => a - b);
  }
  return { t: t2, d: d2, f };
}

/** found, rounded for keeping in a project file. */
export function compact(found) {
  const F = normalise(found);
  if (!F) return null;
  return { t: F.t.map((x) => +x.toFixed(3)), d: F.d.map((x) => +Math.max(-9, Math.min(9, x)).toFixed(1)), f: F.f.slice() };
}

// Reading a recording: decode the audio track of an audio or video file, and precompute what the
// waveform needs (min/max peaks at several zoom levels) and what analysis needs (a mono copy).

export async function decodeAudio(file, ctx) {
  const bytes = await file.arrayBuffer();
  const ab = await ctx.decodeAudioData(bytes);
  const L = new Float32Array(ab.getChannelData(0));
  let R = ab.numberOfChannels > 1 ? new Float32Array(ab.getChannelData(1)) : null;
  const stereo = !!R && !isDualMono(L, R);
  return { sr: ab.sampleRate, length: ab.length, duration: ab.length / ab.sampleRate, L, R: R || L, stereo };
}

/** True when the right channel is (nearly) the left one, so one waveform lane is enough. */
export function isDualMono(L, R) {
  const n = L.length, step = Math.max(1, Math.floor(n / 200000));
  let d = 0, e = 0;
  for (let i = 0; i < n; i += step) { const a = L[i], b = R[i]; d += (a - b) * (a - b); e += a * a + b * b; }
  return e === 0 || d / e < 1e-4;
}

/** Min/max per bucket of `base` samples, then coarser levels by factors of 4. */
export function buildPeaks(chans, base = 32) {
  const n = chans[0].length;
  let nb = Math.ceil(n / base);
  let cur = chans.map((x) => {
    const mn = new Float32Array(nb), mx = new Float32Array(nb);
    for (let b = 0, i = 0; b < nb; b++) {
      let lo = 1e9, hi = -1e9;
      const end = Math.min(n, i + base);
      for (; i < end; i++) { const v = x[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
      mn[b] = lo; mx[b] = hi;
    }
    return { mn, mx };
  });
  let bucket = base;
  const levels = [{ bucket, n: nb, ch: cur }];
  while (nb > 600) {
    const nb2 = Math.ceil(nb / 4);
    cur = cur.map(({ mn, mx }) => {
      const mn2 = new Float32Array(nb2), mx2 = new Float32Array(nb2);
      for (let b = 0; b < nb2; b++) {
        let lo = 1e9, hi = -1e9;
        const end = Math.min(nb, b * 4 + 4);
        for (let i = b * 4; i < end; i++) { if (mn[i] < lo) lo = mn[i]; if (mx[i] > hi) hi = mx[i]; }
        mn2[b] = lo; mx2[b] = hi;
      }
      return { mn: mn2, mx: mx2 };
    });
    bucket *= 4; nb = nb2;
    levels.push({ bucket, n: nb, ch: cur });
  }
  return { levels, length: n };
}

/** Mono copy at half rate (enough for note analysis below ~10 kHz) to keep memory down. */
export function analysisCopy(L, R, sr) {
  const half = sr >= 32000;
  const f = half ? 2 : 1;
  const n = Math.floor(L.length / f);
  const out = new Float32Array(n);
  if (half) for (let i = 0, j = 0; i < n; i++, j += 2) out[i] = 0.25 * (L[j] + L[j + 1] + R[j] + R[j + 1]);
  else for (let i = 0; i < n; i++) out[i] = 0.5 * (L[i] + R[i]);
  return { data: out, sr: sr / f };
}

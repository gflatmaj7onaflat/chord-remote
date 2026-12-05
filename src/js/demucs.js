// Stem separation with Demucs v4 (htdemucs_ft): everything around the neural network, written to
// match the reference implementation (demucs 4.1, apply.py / htdemucs.py / spec.py) step for step:
//   the whole track is normalised, shifted by a quarter second, cut into 7.8 s chunks that overlap by
//   a quarter, each chunk goes through the STFT and the network, the network's spectrogram output goes
//   back through the inverse STFT and is added to its waveform output, and the chunks are cross-faded
//   with triangular weights. The network itself (htdemucs.onnx) is run by the caller.
// Also here: reading the official .safetensors weights and laying them out for the network.

export const SR = 44100;
export const SEGMENT = 343980; // int(39/5 s * 44100), the length the models were trained on
const NFFT = 4096, HOP = 1024, BINS = 2048, FRAMES = 336; // FRAMES = ceil(SEGMENT / HOP)
const PAD = (HOP / 2) * 3; // 1536: _spec pads by this before torch.stft's own centring pad of NFFT / 2
const OVERLAP = 0.25;
const MAX_SHIFT = Math.floor(0.5 * SR);
export const SHIFT = 11025; // the "shift trick" offset; demucs draws it at random from [0, MAX_SHIFT]

// ---------------------------------------------------------------- FFT
// Radix-2 complex FFT of size NFFT in place on (re, im). Sign -1 forward, +1 inverse, unscaled.
const LOG2 = Math.log2(NFFT);
const REV = new Uint16Array(NFFT);
for (let i = 0; i < NFFT; i++) { let r = 0; for (let b = 0; b < LOG2; b++) r |= ((i >> b) & 1) << (LOG2 - 1 - b); REV[i] = r; }
const COS = new Float64Array(NFFT / 2), SIN = new Float64Array(NFFT / 2);
for (let i = 0; i < NFFT / 2; i++) { COS[i] = Math.cos((2 * Math.PI * i) / NFFT); SIN[i] = Math.sin((2 * Math.PI * i) / NFFT); }
function fft(re, im, sign) {
  for (let i = 0; i < NFFT; i++) {
    const j = REV[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= NFFT; size <<= 1) {
    const half = size >> 1, step = NFFT / size;
    for (let start = 0; start < NFFT; start += size) {
      for (let k = 0, tw = 0; k < half; k++, tw += step) {
        const c = COS[tw], s = sign * SIN[tw];
        const a = start + k, b = a + half;
        const xr = re[b] * c - im[b] * s, xi = re[b] * s + im[b] * c;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
}
const WIN = new Float64Array(NFFT); // periodic Hann, torch.hann_window's default
for (let n = 0; n < NFFT; n++) WIN[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / NFFT);
const NORM = 1 / Math.sqrt(NFFT); // torch.stft / istft with normalized=True

/** torch's reflect padding (the edge sample itself isn't repeated). */
function reflectPad(x, left, right) {
  const n = x.length, out = new Float64Array(n + left + right);
  for (let i = 0; i < left; i++) out[i] = x[left - i];
  for (let i = 0; i < n; i++) out[left + i] = x[i];
  for (let j = 0; j < right; j++) out[left + n + j] = x[n - 2 - j];
  return out;
}

/**
 * HTDemucs._spec + _magnitude for one SEGMENT-long stereo chunk: the complex spectrogram with real
 * and imaginary parts as channels [L.re, L.im, R.re, R.im], shape (1, 4, 2048, 336), into `out`.
 */
export function spec(L, R, out) {
  const right = PAD + FRAMES * HOP - SEGMENT;
  const xl = reflectPad(reflectPad(L, PAD, right), NFFT / 2, NFFT / 2);
  const xr = reflectPad(reflectPad(R, PAD, right), NFFT / 2, NFFT / 2);
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT);
  const plane = BINS * FRAMES;
  for (let t = 0; t < FRAMES; t++) {
    const o = (t + 2) * HOP; // _spec keeps frames 2 .. 2 + 336 of torch.stft's output
    for (let n = 0; n < NFFT; n++) { re[n] = xl[o + n] * WIN[n]; im[n] = xr[o + n] * WIN[n]; }
    fft(re, im, -1);
    // two real transforms from one complex one: L = (Z[k] + conj Z[N-k]) / 2, R = (Z[k] - conj Z[N-k]) / 2i
    for (let k = 0; k < BINS; k++) {
      const nk = (NFFT - k) & (NFFT - 1);
      const ar = re[k], ai = im[k], br = re[nk], bi = im[nk];
      const i = k * FRAMES + t;
      out[i] = 0.5 * (ar + br) * NORM;
      out[plane + i] = 0.5 * (ai - bi) * NORM;
      out[2 * plane + i] = 0.5 * (ai + bi) * NORM;
      out[3 * plane + i] = 0.5 * (br - ar) * NORM;
    }
  }
}

// iSTFT window envelope over the chunk: torch.istft divides by the overlap-added squared window of
// all 340 frames, including the zero frames _ispec pads with.
const ENV = (() => {
  const total = (FRAMES + 4 - 1) * HOP + NFFT, env = new Float64Array(total);
  for (let f = 0; f < FRAMES + 4; f++) for (let n = 0; n < NFFT; n++) env[f * HOP + n] += WIN[n] * WIN[n];
  const out = new Float64Array(SEGMENT), lead = PAD + NFFT / 2;
  for (let i = 0; i < SEGMENT; i++) out[i] = env[i + lead];
  return out;
})();

/**
 * HTDemucs._mask + _ispec for one source: `freq` holds the network's spectrogram output for it,
 * (4, 2048, 336) laid out like spec()'s output. Adds the resulting waveform into outL / outR.
 */
export function ispecAdd(freq, outL, outR) {
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT);
  const plane = BINS * FRAMES, lead = PAD + NFFT / 2;
  const accL = new Float64Array(SEGMENT), accR = new Float64Array(SEGMENT);
  for (let t = 0; t < FRAMES; t++) {
    // full Hermitian spectra of both channels packed as Y = XL + i XR; the Nyquist bin is zero and
    // the imaginary part of the DC bin is dropped, as irfft does
    re.fill(0); im.fill(0);
    for (let k = 0; k < BINS; k++) {
      const i = k * FRAMES + t;
      const lr = freq[i], li = k ? freq[plane + i] : 0, rr = freq[2 * plane + i], ri = k ? freq[3 * plane + i] : 0;
      re[k] = lr - ri; im[k] = li + rr;
      if (k) { const nk = NFFT - k; re[nk] = lr + ri; im[nk] = rr - li; }
    }
    fft(re, im, 1);
    const o = (t + 2) * HOP - lead; // where this frame's first sample lands in the chunk
    const n0 = Math.max(0, -o), n1 = Math.min(NFFT, SEGMENT - o);
    for (let n = n0; n < n1; n++) { const w = WIN[n] * NORM; accL[o + n] += re[n] * w; accR[o + n] += im[n] * w; }
  }
  for (let i = 0; i < SEGMENT; i++) { outL[i] += accL[i] / ENV[i]; outR[i] += accR[i] / ENV[i]; }
}

// ------------------------------------------------------------ chunking
const TRI = (() => { // apply_model's transition weight: a triangle peaking mid-segment, max 1
  const w = new Float32Array(SEGMENT), half = SEGMENT >> 1;
  for (let i = 0; i < half; i++) w[i] = (i + 1) / half;
  for (let i = half; i < SEGMENT; i++) w[i] = (SEGMENT - i) / half;
  return w;
})();

/** The chunks apply_model (shifts=1, split=True, overlap=0.25) would process for `length` samples. */
export function plan(length) {
  const base = MAX_SHIFT - SHIFT, Ls = length + base, stride = Math.floor((1 - OVERLAP) * SEGMENT);
  const chunks = [];
  for (let o = 0; o < Ls; o += stride) {
    const len = Math.min(Ls - o, SEGMENT), lead = (SEGMENT - len) >> 1;
    chunks.push({ o, len, lead, start: o - lead - base }); // start: track sample at the chunk's first sample
  }
  return { base, chunks };
}

/** Mean and standard deviation of the mono mix, as demucs normalises the whole track. */
export function trackStats(L, R) {
  const n = L.length;
  let s = 0;
  for (let i = 0; i < n; i++) s += (L[i] + R[i]) * 0.5;
  const mean = s / n;
  let v = 0;
  for (let i = 0; i < n; i++) { const d = (L[i] + R[i]) * 0.5 - mean; v += d * d; }
  return { mean, std: Math.sqrt(v / Math.max(1, n - 1)) + 1e-8 };
}

/**
 * Separate one source with one model. `run(mix, spec)` runs the network on a chunk and resolves to
 * { freq, time }: the source's spectrogram (4 x 2048 x 336) and waveform (2 x SEGMENT) outputs.
 * Returns [L, R] for the source, at the track's level. `onChunk(i, n)` reports progress; it may
 * return a promise (to let the caller yield or cancel).
 */
export async function separateSource(L, R, run, onChunk) {
  const length = L.length, { mean, std } = trackStats(L, R), { base, chunks } = plan(length);
  const outL = new Float32Array(length), outR = new Float32Array(length), sumw = new Float32Array(length);
  const mix = new Float32Array(2 * SEGMENT), specBuf = new Float32Array(4 * BINS * FRAMES);
  const cl = new Float64Array(SEGMENT), cr = new Float64Array(SEGMENT);
  for (let ci = 0; ci < chunks.length; ci++) {
    const c = chunks[ci];
    for (let t = 0; t < SEGMENT; t++) {
      const n = c.start + t, ok = n >= 0 && n < length;
      cl[t] = ok ? (L[n] - mean) / std : 0; cr[t] = ok ? (R[n] - mean) / std : 0;
      mix[t] = cl[t]; mix[SEGMENT + t] = cr[t];
    }
    spec(cl, cr, specBuf);
    const { freq, time } = await run(mix, specBuf);
    const yl = new Float64Array(SEGMENT), yr = new Float64Array(SEGMENT);
    for (let t = 0; t < SEGMENT; t++) { yl[t] = time[t]; yr[t] = time[SEGMENT + t]; }
    ispecAdd(freq, yl, yr);
    for (let u = 0; u < c.len; u++) {
      const n = c.o + u - base;
      if (n < 0 || n >= length) continue;
      const w = TRI[u];
      outL[n] += w * yl[c.lead + u]; outR[n] += w * yr[c.lead + u]; sumw[n] += w;
    }
    if (onChunk) await onChunk(ci + 1, chunks.length);
  }
  for (let n = 0; n < length; n++) { outL[n] = (outL[n] / sumw[n]) * std + mean; outR[n] = (outR[n] / sumw[n]) * std + mean; }
  return [outL, outR];
}

// ------------------------------------------------------------- weights
/** Parse a .safetensors file: its metadata and where each tensor's bytes are. */
export function readSafetensors(buf) {
  const u8 = new Uint8Array(buf);
  if (u8.length < 16) throw new Error('weights file is truncated');
  const dv = new DataView(buf);
  const n = Number(dv.getBigUint64(0, true));
  if (n <= 0 || 8 + n > u8.length) throw new Error('weights file is not a safetensors file');
  const head = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + n)));
  const meta = head.__metadata__ || {};
  delete head.__metadata__;
  const start = 8 + n, tensors = {};
  for (const [name, t] of Object.entries(head)) {
    const [a, b] = t.data_offsets;
    if (start + b > u8.length) throw new Error('weights file is truncated');
    tensors[name] = { dtype: t.dtype, shape: t.shape, begin: start + a, end: start + b };
  }
  return { meta, tensors };
}

const F16 = (() => { // every half-precision bit pattern as a float
  const t = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) {
    const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
    t[h] = e === 0 ? s * f * 2 ** -24 : e === 31 ? (f ? NaN : s * Infinity) : s * (1 + f / 1024) * 2 ** (e - 15);
  }
  return t;
})();

/** Model settings that change what the network computes (the rest only matter for training). */
const ARCH_KEYS = ['sources', 'audio_channels', 'samplerate', 'segment', 'channels', 'channels_time', 'growth', 'nfft', 'cac', 'depth', 'rewrite',
  'multi_freqs', 'freq_emb', 'emb_scale', 'kernel_size', 'stride', 'time_stride', 'context', 'context_enc', 'norm_starts', 'norm_groups',
  'dconv_mode', 'dconv_depth', 'dconv_comp', 'bottom_channels', 't_layers', 't_hidden_scale', 't_heads', 't_layer_scale', 't_gelu', 't_emb',
  't_max_positions', 't_max_period', 't_weight_pos_embed', 't_norm_in', 't_norm_in_group', 't_group_norm', 't_norm_first', 't_norm_out',
  't_sparse_self_attn', 't_sparse_cross_attn', 't_cross_first', 'wiener_iters'];

const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x));

/**
 * Lay the weights of one model out as the network's external data. `manifest` comes with the
 * network (htdemucs.json): where each state-dict tensor goes and the settings it was exported with.
 * Throws when the file doesn't fit the network, rather than separating with the wrong weights.
 */
export function layoutWeights(buf, manifest) {
  const { meta, tensors } = readSafetensors(buf);
  if (meta.kwargs) {
    let kw;
    try { kw = JSON.parse(meta.kwargs); } catch (e) { throw new Error('weights file has unreadable settings'); }
    for (const k of ARCH_KEYS) {
      if (canon(kw[k]) !== canon(manifest.kwargs[k])) throw new Error(`these weights are for a different model (${k})`);
    }
  }
  const out = new Uint8Array(manifest.bytes), f32 = new Float32Array(out.buffer);
  const seen = new Set();
  for (const e of manifest.tensors) {
    const t = tensors[e.key];
    if (!t) throw new Error('weights file lacks ' + e.key);
    const n = e.shape.reduce((a, b) => a * b, 1);
    if (t.shape.length !== e.shape.length || t.shape.some((d, i) => d !== e.shape[i])) throw new Error('wrong shape for ' + e.key);
    const dst = e.offset / 4;
    if (t.dtype === 'F16' || t.dtype === 'BF16') {
      if (t.end - t.begin !== n * 2) throw new Error('wrong size for ' + e.key);
      const src = t.begin % 2 ? new Uint16Array(buf.slice(t.begin, t.end)) : new Uint16Array(buf, t.begin, n);
      if (t.dtype === 'F16') for (let i = 0; i < n; i++) f32[dst + i] = F16[src[i]];
      else { const u32 = new Uint32Array(out.buffer, e.offset, n); for (let i = 0; i < n; i++) u32[i] = src[i] << 16; }
    } else if (t.dtype === 'F32') {
      if (t.end - t.begin !== n * 4) throw new Error('wrong size for ' + e.key);
      out.set(new Uint8Array(buf, t.begin, n * 4), e.offset);
    } else throw new Error(`unsupported weight type ${t.dtype} for ${e.key}`);
    seen.add(e.key);
  }
  return out;
}

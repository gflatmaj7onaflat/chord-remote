// Unit checks for src/js/demucs.js (no network, no ONNX Runtime): the STFT pair, the chunk plan,
// reading safetensors and laying weights out. The full comparison with PyTorch is test/stems_ref.mjs.
//   node test/stems.mjs
import * as D from '../src/js/demucs.js';

let fails = 0;
const check = (ok, what, detail = '') => { console.log((ok ? '  ok   ' : '  FAIL ') + what + (detail !== '' ? `  [${detail}]` : '')); if (!ok) fails++; };
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };

// ---- STFT then inverse STFT gives the chunk back (away from the edges, where demucs drops frames;
// demucs also drops the Nyquist bin, so the test signal has nothing there)
{
  const n = D.SEGMENT, L = new Float64Array(n), R = new Float64Array(n);
  const parts = [[0.013, 0.5, 0.3], [0.71, 0.2, 1.1], [1.9, 0.1, 2.0], [2.7, 0.15, 0.4], [3.05, 0.05, 2.9]]; // radians per sample, amp, phase
  for (let i = 0; i < n; i++) for (const [w, a, ph] of parts) { L[i] += a * Math.sin(w * i + ph); R[i] += a * Math.cos(0.9 * w * i + ph); }
  const spec = new Float32Array(4 * 2048 * 336);
  D.spec(L, R, spec);
  const oL = new Float64Array(n), oR = new Float64Array(n);
  D.ispecAdd(spec, oL, oR);
  let e = 0;
  for (let i = 4096; i < n - 4096; i++) e = Math.max(e, Math.abs(oL[i] - L[i]), Math.abs(oR[i] - R[i]));
  check(e < 1e-5, 'STFT round trip restores the chunk', e.toExponential(1));
  // a pure tone lands in the right bin with the right level (normalized=True: amplitude * sqrt(N) / 4 for Hann)
  const tone = new Float64Array(n), zero = new Float64Array(n), k = 100;
  for (let i = 0; i < n; i++) tone[i] = Math.cos((2 * Math.PI * k * i) / 4096);
  D.spec(tone, zero, spec);
  const t = 150, at = (c, bin) => spec[c * 2048 * 336 + bin * 336 + t];
  const mag = Math.hypot(at(0, k), at(1, k)), off = Math.hypot(at(0, k + 3), at(1, k + 3));
  check(Math.abs(mag - 16) < 1e-3 && off < 1e-6, 'a tone lands in its bin at the expected level', `${mag.toFixed(4)} / ${off.toExponential(1)}`);
  check(Math.abs(at(2, k)) < 1e-6 && Math.abs(at(3, k)) < 1e-6, 'left and right stay apart');
}

// ---- the chunk plan covers every sample, like apply_model with shifts=1 and 25 % overlap
for (const secs of [1, 7.8, 20, 240]) {
  const len = Math.round(secs * D.SR), { base, chunks } = D.plan(len);
  const cover = new Uint8Array(len);
  for (const c of chunks) for (let u = 0; u < c.len; u++) { const s = c.o + u - base; if (s >= 0 && s < len) cover[s] = 1; }
  const all = cover.every((x) => x === 1);
  const inside = chunks.every((c) => c.lead >= 0 && c.len <= D.SEGMENT && c.len > 0);
  check(all && inside, `${secs} s: ${chunks.length} chunk(s) cover the whole track`);
}
check(D.plan(240 * D.SR).chunks.length === 42, 'a 4-minute song is 42 chunks per model');

// ---- safetensors: header, half floats, bfloat16, and refusing files that don't fit
function safetensors(tensors, metadata) {
  const head = { __metadata__: metadata };
  let off = 0;
  const parts = [];
  for (const [name, { dtype, shape, bytes }] of Object.entries(tensors)) {
    head[name] = { dtype, shape, data_offsets: [off, off + bytes.length] };
    parts.push(bytes); off += bytes.length;
  }
  let json = JSON.stringify(head);
  while ((8 + json.length) % 8) json += ' ';
  const buf = new Uint8Array(8 + json.length + off);
  new DataView(buf.buffer).setBigUint64(0, BigInt(json.length), true);
  buf.set(new TextEncoder().encode(json), 8);
  let o = 8 + json.length;
  for (const p of parts) { buf.set(p, o); o += p.length; }
  return buf.buffer;
}
const u8 = (ta) => new Uint8Array(ta.buffer);
const kwargs = { sources: ['a', 'b'], segment: { _type: 'fraction', numerator: 39, denominator: 5 }, channels: 4 };
const manifest = {
  bytes: 64 + 64, kwargs,
  tensors: [{ key: 'w', shape: [2, 2], offset: 0 }, { key: 'b', shape: [3], offset: 64 }],
};
{
  const half = new Uint16Array([0x3c00, 0xc000, 0x3800, 0x0001]); // 1, -2, 0.5, 2^-24
  const bf = new Uint16Array([0x3f80, 0xc040, 0x0000]); // 1, -3, 0
  const meta = { klass: 'demucs.htdemucs.HTDemucs', args: '[]', kwargs: JSON.stringify({ channels: 4, segment: { denominator: 5, numerator: 39, _type: 'fraction' }, sources: ['a', 'b'], t_dropout: 0.5 }) };
  const file = safetensors({ w: { dtype: 'F16', shape: [2, 2], bytes: u8(half) }, b: { dtype: 'BF16', shape: [3], bytes: u8(bf) } }, meta);
  const r = D.readSafetensors(file);
  check(r.meta.klass === 'demucs.htdemucs.HTDemucs' && r.tensors.w.dtype === 'F16', 'reads the header and metadata');
  const w = D.layoutWeights(file, manifest), f = new Float32Array(w.buffer);
  check(f[0] === 1 && f[1] === -2 && f[2] === 0.5 && f[3] === 2 ** -24, 'half floats convert exactly', [...f.slice(0, 4)].join(' '));
  check(f[16] === 1 && f[17] === -3 && f[18] === 0, 'bfloat16 converts exactly');
  check(w.length === manifest.bytes, 'weights land where the manifest says');
  // settings that only matter for training (t_dropout) may differ; key order doesn't matter
  const other = safetensors({ w: { dtype: 'F16', shape: [2, 2], bytes: u8(half) }, b: { dtype: 'F32', shape: [3], bytes: u8(new Float32Array([4, 5, 6])) } }, { kwargs: JSON.stringify({ channels: 4, sources: ['a', 'b'], segment: kwargs.segment }) });
  check(new Float32Array(D.layoutWeights(other, manifest).buffer)[17] === 5, 'float32 tensors copy straight in');
  const wrongModel = safetensors({ w: { dtype: 'F16', shape: [2, 2], bytes: u8(half) }, b: { dtype: 'F16', shape: [3], bytes: u8(bf) } }, { kwargs: JSON.stringify({ channels: 8, sources: ['a', 'b'], segment: kwargs.segment }) });
  check(throws(() => D.layoutWeights(wrongModel, manifest), /different model \(channels\)/), 'refuses weights for another architecture');
  const wrongShape = safetensors({ w: { dtype: 'F16', shape: [4], bytes: u8(half) }, b: { dtype: 'F16', shape: [3], bytes: u8(bf) } }, {});
  check(throws(() => D.layoutWeights(wrongShape, manifest), /wrong shape for w/), 'refuses a tensor of the wrong shape');
  const missing = safetensors({ w: { dtype: 'F16', shape: [2, 2], bytes: u8(half) } }, {});
  check(throws(() => D.layoutWeights(missing, manifest), /lacks b/), 'refuses a file without every tensor');
  check(throws(() => D.readSafetensors(file.slice(0, file.byteLength - 2)), /truncated/), 'notices a cut-short download');
  check(throws(() => D.readSafetensors(new ArrayBuffer(4)), /truncated/), 'refuses a file that is too small');
}

// ---- normalisation as demucs does it: mean and unbiased std of the mono mix
{
  const L = new Float32Array([1, 2, 3, 4]), R = new Float32Array([3, 2, 1, 0]);
  const s = D.trackStats(L, R);
  check(Math.abs(s.mean - 2) < 1e-12 && Math.abs(s.std - 1e-8) < 1e-12, 'track statistics (mono mix, unbiased std)');
}

console.log(fails ? `\n${fails} check(s) failed` : '\nall stems checks passed');
process.exit(fails ? 1 : 0);

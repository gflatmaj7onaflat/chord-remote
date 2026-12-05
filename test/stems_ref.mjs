// The app's separation (src/js/demucs.js + src/stems/htdemucs.onnx, run by onnxruntime-web) against
// Demucs itself in PyTorch, on the material tools/demucs/reference.py makes:
//   python tools/demucs/reference.py weights /tmp/fakehf/hf
//   python tools/demucs/reference.py stems 20 /tmp/ref/s20 /tmp/fakehf/hf
//   node --no-warnings test/stems_ref.mjs /tmp/ref/s20 /tmp/fakehf/hf
// ONNX Runtime's WebAssembly kernels round differently from PyTorch (about 60 dB apart for one
// network run, 50-55 dB over a 20 s track; the native runtime gets 75-90 dB with the same code), so
// the bar is 45 dB: a mistake in the STFT, the chunking or the weights shows as far less than that.
import * as ort from 'onnxruntime-web';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import * as D from '../src/js/demucs.js';

const [prefix, wdir] = process.argv.slice(2);
if (!prefix || !wdir) { console.error('usage: node test/stems_ref.mjs PREFIX WEIGHTS_DIR'); process.exit(2); }
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
ort.env.wasm.numThreads = Math.max(1, os.cpus().length);
const f32 = (p) => { const b = fs.readFileSync(p); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const man = JSON.parse(fs.readFileSync(path.join(root, 'src/stems/htdemucs.json'), 'utf8'));
const graph = new Uint8Array(fs.readFileSync(path.join(root, 'src/stems/htdemucs.onnx')));
const mixAll = f32(prefix + '_mix.f32'), n = mixAll.length / 2, ref = f32(prefix + '_stems.f32');
const L = mixAll.subarray(0, n), R = mixAll.subarray(n);
const sigs = ['f7e0c4bc', 'd12395a8', '92cfc3b6', '04573f0d'];
let fails = 0;
const t0 = performance.now();
for (let k = 0; k < 4; k++) {
  const b = fs.readFileSync(path.join(wdir, sigs[k] + '.safetensors'));
  const weights = D.layoutWeights(b.buffer.slice(b.byteOffset, b.byteOffset + b.length), man);
  const sess = await ort.InferenceSession.create(graph, { executionProviders: ['wasm'], externalData: [{ path: man.file, data: weights }] });
  const pick = new ort.Tensor('int64', BigInt64Array.from([BigInt(k)]), [1]);
  const run = async (mix, spec) => {
    const r = await sess.run({ mix: new ort.Tensor('float32', mix, [1, 2, D.SEGMENT]), spec: new ort.Tensor('float32', spec, [1, 4, 2048, 336]), pick });
    return { freq: r.freq.data, time: r.time.data };
  };
  const [sl, sr] = await D.separateSource(L, R, run);
  await sess.release();
  let e2 = 0, s2 = 0;
  for (let c = 0; c < 2; c++) {
    const got = c ? sr : sl, rf = ref.subarray((k * 2 + c) * n, (k * 2 + c + 1) * n);
    for (let i = 0; i < n; i++) { const d = got[i] - rf[i]; e2 += d * d; s2 += rf[i] * rf[i]; }
  }
  const snr = 10 * Math.log10(s2 / e2), ok = snr > 45;
  if (!ok) fails++;
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${man.kwargs.sources[k]}: ${snr.toFixed(1)} dB from PyTorch's`);
}
console.log(`${((performance.now() - t0) / 1000).toFixed(0)} s; ${fails ? fails + ' stem(s) off' : 'the separation matches Demucs'}`);
process.exit(fails ? 1 : 0);

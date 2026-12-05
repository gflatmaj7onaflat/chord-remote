// Separates a recording into drums, bass, other and vocals in the background with htdemucs_ft: four
// networks, each trained for one of the stems. Runs ONNX Runtime on the graphics card through WebGPU
// when there is one, otherwise on the processor (WebAssembly, several threads where allowed).
// The weights come from the Demucs author's Hugging Face repository the first time, and are kept in
// the browser's cache storage after that.
import { SEGMENT, separateSource, layoutWeights, readSafetensors, plan } from './demucs.js';

const CACHE = 'chord-remote-models-v1';
const post = (m, transfer) => self.postMessage(m, transfer || []);

self.onmessage = (e) => {
  const job = e.data;
  if (job.type !== 'separate') return;
  separate(job).catch((err) => post({ type: 'error', message: String((err && err.message) || err) }));
};

async function separate(job) {
  const { models, assets } = job;
  // 1. the weights: from the cache, or downloaded once
  const urls = models.sigs.map((s) => models.base + s + '.safetensors');
  await download(urls, models.bytes);
  const graph = new Uint8Array(await (await fetch(assets.graph)).arrayBuffer());
  const manifest = await (await fetch(assets.manifest)).json();

  // 2. where to run it
  const gpu = job.device === 'cpu' ? null : await findGpu(job.allowSoftwareGpu);
  const threads = Math.max(1, job.threads | 0);
  const useGpu = !!gpu && job.gpuVerdicts[gpu.key] !== false;
  const ort = await import(assets.ort + (useGpu ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs'));
  ort.env.wasm.numThreads = threads;
  ort.env.wasm.wasmPaths = assets.ort;
  ort.env.logLevel = 'error';
  if (useGpu) ort.env.webgpu.adapter = gpu.adapter;
  let device = useGpu ? 'gpu' : 'cpu';
  post({ type: 'device', device, name: useGpu ? gpu.name : '', threads });

  const { L, R } = job;
  const n = plan(L.length).chunks.length, total = n * models.sigs.length;
  let done = 0;
  for (let k = 0; k < models.sigs.length; k++) {
    const cache = await caches.open(CACHE), res = await cache.match(urls[k]);
    if (!res) throw new Error('the downloaded model went missing; try again');
    let weights;
    try { weights = layoutWeights(await res.arrayBuffer(), manifest); } catch (err) {
      await cache.delete(urls[k]); // a bad copy: the next try downloads it again
      throw new Error(`${err.message}. The downloaded copy was removed; separate again to download it fresh.`);
    }
    // ONNX Runtime copies the weights in; this copy is only kept while a processor fallback may need it
    const create = (ep) => ort.InferenceSession.create(graph, { executionProviders: [ep], graphOptimizationLevel: 'all', externalData: [{ path: manifest.file, data: weights }] });
    let sess = await create(device === 'gpu' ? 'webgpu' : 'wasm');
    if (device === 'cpu') weights = null;
    const source = models.picks[k];
    const pick = new ort.Tensor('int64', BigInt64Array.from([BigInt(source)]), [1]);
    const run = async (mix, spec) => {
      const feeds = { mix: new ort.Tensor('float32', mix, [1, 2, SEGMENT]), spec: new ort.Tensor('float32', spec, [1, 4, 2048, 336]), pick };
      const r = await sess.run(feeds);
      return { freq: r.freq.data, time: r.time.data };
    };
    let check = device === 'gpu' && job.gpuVerdicts[gpu.key] == null && k === 0;
    const toCpu = async (reason) => {
      try { await sess.release(); } catch (e) { /* the device may be gone */ }
      device = 'cpu';
      post({ type: 'device', device, name: '', threads, reason });
      sess = await create('wasm');
    };
    const runChecked = async (mix, spec) => {
      let out;
      try { out = await run(mix, spec); } catch (err) {
        if (device !== 'gpu') throw err;
        // the graphics card failed (driver trouble, out of memory, device lost): finish on the processor
        post({ type: 'gpuVerdict', key: gpu.key, ok: false, error: String((err && err.message) || err).slice(0, 200) });
        check = false;
        await toCpu('The graphics card couldn’t run the model, so this continues on the processor.');
        return run(mix, spec);
      }
      if (!check) return out;
      // a graphics card nobody has checked yet: compare its first chunk with the processor's
      check = false;
      const cpu = await create('wasm');
      const ref = await cpu.run({ mix: new ort.Tensor('float32', mix, [1, 2, SEGMENT]), spec: new ort.Tensor('float32', spec, [1, 4, 2048, 336]), pick });
      await cpu.release();
      const snr = Math.min(snrDb(out.freq, ref.freq.data), snrDb(out.time, ref.time.data));
      const ok = snr > 40;
      post({ type: 'gpuVerdict', key: gpu.key, ok, snr: Math.round(snr) });
      if (ok) return out;
      await toCpu('The graphics card gave wrong results, so this runs on the processor.');
      return { freq: ref.freq.data, time: ref.time.data };
    };
    const [sl, sr] = await separateSource(L, R, runChecked, () => { done++; post({ type: 'progress', done, total }); });
    await sess.release();
    post({ type: 'stem', name: models.sources[source], L: sl, R: sr }, [sl.buffer, sr.buffer]);
  }
  post({ type: 'done' });
}

function snrDb(got, ref) {
  let e = 0, s = 0;
  for (let i = 0; i < ref.length; i++) {
    const d = got[i] - ref[i];
    if (!Number.isFinite(got[i])) return -Infinity;
    e += d * d; s += ref[i] * ref[i];
  }
  return e ? 10 * Math.log10(s / e) : 200;
}

/** A real graphics card through WebGPU, or null. Software renderers are slower than the processor. */
async function findGpu(allowSoftware) {
  if (!self.navigator.gpu) return null;
  let ad = null;
  try { ad = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); } catch (e) { return null; }
  if (!ad) return null;
  const info = ad.info || {};
  const text = [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ');
  const soft = ad.isFallbackAdapter || info.isFallbackAdapter || /swiftshader|llvmpipe|lavapipe|softpipe|software|microsoft basic/i.test(text);
  if (soft && !allowSoftware) return null;
  const name = info.description || [info.vendor, info.architecture].filter(Boolean).join(' ') || 'graphics card';
  return { adapter: ad, name, key: text || 'gpu' };
}

/** Bring the model files into the cache, reporting progress over all of them. */
async function download(urls, size) {
  const cache = await caches.open(CACHE);
  const missing = [];
  for (const u of urls) if (!(await cache.match(u))) missing.push(u);
  if (!missing.length) return;
  const sizes = size ? [] : await Promise.all(missing.map(async (u) => {
    try { const r = await fetch(u, { method: 'HEAD' }); return +r.headers.get('content-length') || 0; } catch (e) { return 0; }
  }));
  let total = size ? missing.length * size : sizes.reduce((a, b) => a + b, 0) || missing.length * 84e6, loaded = 0;
  post({ type: 'download', loaded, total });
  for (const u of missing) {
    let res;
    // no-store: the cache storage keeps the one copy; the browser's own HTTP cache would keep a second
    try { res = await fetch(u, { cache: 'no-store' }); } catch (e) { throw new Error('couldn’t reach Hugging Face to download the model. Check the internet connection.'); }
    if (!res.ok) throw new Error(`the model download failed (HTTP ${res.status})`);
    const reader = res.body.getReader(), parts = [];
    let got = 0, last = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); got += value.length; loaded += value.length;
      if (loaded > total) total = loaded;
      const now = performance.now();
      if (now - last > 150) { last = now; post({ type: 'download', loaded, total }); }
    }
    if (size && got !== size) throw new Error(got < size ? 'the model download was cut short. Try again.' : 'the model file isn’t the expected one.');
    const bytes = new Uint8Array(got);
    let o = 0;
    for (const p of parts) { bytes.set(p, o); o += p.length; }
    readSafetensors(bytes.buffer); // a damaged file fails here instead of being kept
    await cache.put(u, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
  }
  post({ type: 'download', loaded: total, total });
}

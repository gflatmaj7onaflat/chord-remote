// Finds the bars and the notes in the background. Bars: Beat This! (CPJKU, ISMIR 2024), a transformer
// that marks beats and downbeats from a log-mel spectrogram, 30 seconds at a time; it runs on the graphics
// card through WebGPU when there is one that gives right answers, otherwise on the processor. Notes:
// Basic Pitch (Spotify, ICASSP 2022), a small network that runs quickly on the processor. Both take mono
// audio at 22,050 Hz. Beat This!'s weights (83 MB) are downloaded once: in the desktop app through the
// app itself, which keeps them; in a browser from Hugging Face into the cache storage.
import { extractFeatures, HOP_SIZE, BANDS } from './beatthis/dsp.js';
import { inferBeatThis } from './beatthis/inference.js';
import * as BP from './basicpitch.js';

const CACHE = 'chord-remote-models-v1';
const post = (m, transfer) => self.postMessage(m, transfer || []);

self.onmessage = (e) => {
  const job = e.data;
  const run = { beats: findBeats, notes: findNotes }[job.type];
  if (!run) return;
  run(job).catch((err) => post({ type: 'error', message: String((err && err.message) || err) }));
};

async function loadOrt(assets, gpu, threads) {
  const ort = await import(assets.ort + (gpu ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs'));
  ort.env.wasm.numThreads = Math.max(1, threads | 0);
  ort.env.wasm.wasmPaths = assets.ort;
  ort.env.logLevel = 'error';
  if (gpu) ort.env.webgpu.adapter = gpu.adapter;
  return ort;
}

// ------------------------------------------------------------------ notes
async function findNotes(job) {
  const ort = await loadOrt(job.assets, null, job.threads);
  post({ type: 'device', device: 'cpu', threads: job.threads });
  const model = new Uint8Array(await (await fetch(job.assets.notesModel)).arrayBuffer());
  const sess = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  const act = await BP.activations(sess, ort.Tensor, job.audio, { onProgress: (done, total) => post({ type: 'progress', done, total }) });
  await sess.release();
  // kept as bytes (0…255): a quarter of the size, and finer than any threshold anyone sets
  const q = (a) => { const out = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) out[i] = Math.round(Math.min(1, Math.max(0, a[i])) * 255); return out; };
  const note = q(act.note), onset = q(act.onset);
  post({ type: 'notes', frames: act.frames, note, onset }, [note.buffer, onset.buffer]);
}

// ------------------------------------------------------------------ bars
async function findBeats(job) {
  const bytes = await getModel(job.model);
  const gpu = job.device === 'cpu' ? null : await findGpu(job.allowSoftwareGpu);
  const useGpu = !!gpu && job.gpuVerdicts[gpu.key] !== false;
  const ort = await loadOrt(job.assets, useGpu ? gpu : null, job.threads);
  const audio = job.audio, frames = Math.floor(audio.length / HOP_SIZE) + 1;
  const features = async (first, count) => {
    const begin = Math.max(0, first * HOP_SIZE - 1024), end = Math.min(audio.length, (first + count) * HOP_SIZE + 1024);
    return extractFeatures(audio.subarray(begin, end), first, count, audio.length, begin);
  };
  const create = (ep) => ort.InferenceSession.create(bytes, { executionProviders: [ep], graphOptimizationLevel: 'all' });
  let device = useGpu ? 'gpu' : 'cpu';
  let sess = await create(device === 'gpu' ? 'webgpu' : 'wasm');
  if (device === 'gpu' && job.gpuVerdicts[gpu.key] == null) {
    // a graphics card nobody has checked yet: a short stretch on it and on the processor must agree
    const n = Math.min(frames, 400), x = await features(0, n);
    let ok = false, snr = -Infinity;
    try {
      const cpu = await create('wasm');
      const feed = () => ({ spect: new ort.Tensor('float32', x, [1, n, BANDS]) });
      const [a, b] = [await sess.run(feed()), await cpu.run(feed())];
      await cpu.release();
      snr = Math.min(snrDb(a.beat.data, b.beat.data), snrDb(a.downbeat.data, b.downbeat.data));
      ok = snr > 30;
    } catch (err) { snr = -Infinity; }
    post({ type: 'gpuVerdict', key: gpu.key, ok, snr: Math.round(snr) });
    if (!ok) { try { await sess.release(); } catch (e) { /* gone */ } device = 'cpu'; sess = await create('wasm'); }
  }
  post({ type: 'device', device, name: device === 'gpu' ? gpu.name : '', threads: job.threads });
  // a copy whose network gives probabilities instead of the reference's logits is read the same way
  const fixed = fixedFrames(sess);
  const runner = {
    async run(feeds) {
      let r;
      try { r = await sess.run(feeds); } catch (err) {
        if (device !== 'gpu') throw err;
        post({ type: 'gpuVerdict', key: gpu.key, ok: false });
        try { await sess.release(); } catch (e) { /* gone */ }
        device = 'cpu'; sess = await create('wasm');
        post({ type: 'device', device, name: '', threads: job.threads, reason: 'The graphics card couldn’t run the model, so this continues on the processor.' });
        r = await sess.run(feeds);
      }
      for (const k of ['beat', 'downbeat']) {
        const d = r[k].data;
        let probs = true;
        for (let i = 0; i < d.length && probs; i++) if (d[i] < 0 || d[i] > 1) probs = false;
        if (probs) for (let i = 0; i < d.length; i++) { const p = Math.min(1 - 1e-6, Math.max(1e-6, d[i])); d[i] = Math.log(p / (1 - p)); }
      }
      return r;
    },
  };
  const result = await inferBeatThis(runner, frames, features, (stage, done, total) => post({ type: 'progress', done, total }), null, ort.Tensor, fixed);
  await sess.release();
  const duration = audio.length / 22050;
  const beats = result.beats.filter((t) => t < duration), downbeats = result.downbeats.filter((t) => t < duration);
  // how much each beat sounded like a bar's first: the downbeat score around it (50 frames a second),
  // so the bars can be laid again with one time signature, or at half or double time
  const sc = result.scores, nf = sc.length / 2;
  const strength = beats.map((t) => {
    const c = Math.round(t * 50);
    let m = -Infinity;
    for (let i = Math.max(0, c - 2); i <= Math.min(nf - 1, c + 2); i++) m = Math.max(m, sc[2 * i + 1]);
    return Number.isFinite(m) ? m : -9;
  });
  post({ type: 'beats', beats, downbeats, strength });
}

function fixedFrames(sess) {
  try {
    const m = (sess.inputMetadata || []).find((x) => x.name === 'spect');
    const n = m && m.shape && m.shape[1];
    return typeof n === 'number' && n > 0 ? n : 0;
  } catch (e) { return 0; }
}

function snrDb(got, ref) {
  let e = 0, s = 0;
  for (let i = 0; i < ref.length; i++) {
    if (!Number.isFinite(got[i])) return -Infinity;
    const d = got[i] - ref[i];
    e += d * d; s += ref[i] * ref[i];
  }
  return e ? 10 * Math.log10(s / e) : 200;
}

/** A real graphics card through WebGPU, or null (software renderers are slower than the processor). */
async function findGpu(allowSoftware) {
  if (!self.navigator.gpu) return null;
  let ad = null;
  try { ad = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); } catch (e) { return null; }
  if (!ad) return null;
  const info = ad.info || {};
  const text = [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ');
  const soft = ad.isFallbackAdapter || info.isFallbackAdapter || /swiftshader|llvmpipe|lavapipe|softpipe|software|microsoft basic/i.test(text);
  if (soft && !allowSoftware) return null;
  return { adapter: ad, name: info.description || [info.vendor, info.architecture].filter(Boolean).join(' ') || 'graphics card', key: 'beats:' + (text || 'gpu') };
}

/** The model's bytes: from the cache storage, or downloaded (with progress) and checked. */
async function getModel(m) {
  if (m.cache) {
    const c = await caches.open(CACHE), hit = await c.match(m.url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
  }
  let res;
  try { res = await fetch(m.url, { cache: 'no-store' }); } catch (e) { throw new Error(`couldn’t reach ${m.host} to download the bar finder. Check the internet connection.`); }
  if (!res.ok) throw new Error(res.status === 502 ? `the download from ${m.host} failed. Try again later.` : `the bar finder’s download failed (HTTP ${res.status})`);
  const total = +res.headers.get('content-length') || m.size;
  const reader = res.body.getReader(), parts = [];
  let got = 0, last = 0;
  post({ type: 'download', loaded: 0, total });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    const now = performance.now();
    if (now - last > 150) { last = now; post({ type: 'download', loaded: got, total }); }
  }
  const bytes = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  if (m.size && got !== m.size) throw new Error(got < m.size ? 'the bar finder’s download was cut short. Try again.' : 'the downloaded bar finder isn’t the expected file.');
  if (m.sha256) {
    const h = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
    if (h !== m.sha256) throw new Error('the downloaded bar finder isn’t the expected file (its checksum differs).');
  }
  post({ type: 'download', loaded: total, total });
  if (m.cache) await (await caches.open(CACHE)).put(m.url, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
  return bytes;
}

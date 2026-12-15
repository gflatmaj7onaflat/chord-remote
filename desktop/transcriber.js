// MuScriptor in the desktop app: its two ONNX files (the conditioner and the INT8 decoder) are downloaded
// once from Hugging Face (pinned to one revision, checked for size and SHA-256) and kept with the app's
// data; a transcription runs in a worker thread (desktop/transcriber-worker.mjs) on ONNX Runtime's native
// CPU code, on all but one of the processor's threads, and the page hears how far along it is.
'use strict';
const { ipcMain, net } = require('electron');
const { Worker } = require('worker_threads');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REVISION = 'bedfc1d1bdca5fa55219ba68f04a5bca296c2a37';
const hf = (f) => `https://huggingface.co/fpp-ableton/muscriptor-onnx/resolve/${REVISION}/${f}`;
const FILES = {
  medium: [
    { key: 'cond', name: 'muscriptor-medium-cond.onnx', remote: 'medium/cond.onnx', size: 25121019, sha256: '27a26d8339ab971558f2402d303a1c9533a310678d34834f9aefe13fb6484c3f' },
    { key: 'lm', name: 'muscriptor-medium-lm-int8.onnx', remote: 'medium/lm-int8.onnx', size: 315231060, sha256: '514409bb224d02850b8ce4f14336c58a8c6dc38470417ec7fb29c80951c1c104' },
  ],
  small: [
    { key: 'cond', name: 'muscriptor-small-cond.onnx', remote: 'small/cond.onnx', size: 23565559, sha256: '566d51d0460bb521af32891f75a7a052e4c21d2b3ee2540b851873de3b4fcd3b' },
    { key: 'lm', name: 'muscriptor-small-lm-int8.onnx', remote: 'small/lm-int8.onnx', size: 108492863, sha256: 'a81e10580de32d45f88fc280c36107e507c89164aee6d1e87b7e74d43e880926' },
  ],
};
// tests: CHORD_FEATURE_MUSCRIPTOR_URL fetches the files from another address (a stand-in for Hugging Face)
const urlOf = (f) => (process.env.CHORD_FEATURE_MUSCRIPTOR_URL ? process.env.CHORD_FEATURE_MUSCRIPTOR_URL.replace(/\/?$/, '/') + f.remote : hf(f.remote));
// in the packaged app the worker and the native runtime live outside the archive (asarUnpack)
const unpacked = (p) => p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');

function init({ fromApp, modelDir }) {
  let job = null; // { worker, sender, cancelled }
  const sizeOf = (s) => (FILES[s] ? s : 'medium');
  const have = async (s) => {
    for (const f of FILES[sizeOf(s)]) {
      try { if ((await fs.promises.stat(path.join(modelDir(), f.name))).size !== f.size) return false; } catch (e) { return false; }
    }
    return true;
  };

  async function download(f, progress) {
    const dest = path.join(modelDir(), f.name), tmp = dest + '.part';
    try { if ((await fs.promises.stat(dest)).size === f.size) return dest; } catch (e) { /* not kept yet */ }
    const res = await net.fetch(urlOf(f), { cache: 'no-store' }); // follows Hugging Face's redirect to its CDN; the system's proxy settings apply
    if (!res.ok || !res.body) throw new Error(`Hugging Face answered ${res.status}`);
    await fs.promises.mkdir(modelDir(), { recursive: true });
    const out = fs.createWriteStream(tmp), hash = crypto.createHash('sha256'), reader = res.body.getReader();
    let got = 0;
    try {
      for (;;) {
        if (job && job.cancelled) throw new Error('stopped');
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length; hash.update(value);
        if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
        progress(got);
      }
      await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
      if (got !== f.size || hash.digest('hex') !== f.sha256) throw new Error('the downloaded model isn’t the expected file. Try again.');
      await fs.promises.rename(tmp, dest);
      return dest;
    } catch (e) {
      out.destroy();
      fs.promises.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
  }

  ipcMain.handle('muscriptor:state', async (e, size) => {
    if (!fromApp(e)) return null;
    const s = sizeOf(size);
    return { size: s, have: await have(s), bytes: FILES[s].reduce((a, f) => a + f.size, 0), threads: threads() };
  });

  const threads = () => Math.max(1, (os.availableParallelism ? os.availableParallelism() : os.cpus().length) - 1);

  /** Transcribe 16 kHz mono audio: { notes, drums, tokens, seconds }. Progress goes to 'muscriptor:progress'. */
  ipcMain.handle('muscriptor:run', async (e, audio, opts = {}) => {
    if (!fromApp(e)) throw new Error('not allowed');
    if (job) throw new Error('a transcription is already running');
    const s = sizeOf(opts.size);
    const me = job = { worker: null, sender: e.sender, cancelled: false };
    const send = (m) => { if (!e.sender.isDestroyed()) e.sender.send('muscriptor:progress', m); };
    try {
      // the model, once
      const files = {}, total = FILES[s].reduce((a, f) => a + f.size, 0);
      let before = 0;
      for (const f of FILES[s]) {
        const dest = path.join(modelDir(), f.name);
        let kept = false;
        try { kept = (await fs.promises.stat(dest)).size === f.size; } catch (err) { kept = false; }
        if (!kept) {
          let last = 0;
          files[f.key] = await download(f, (got) => { const now = Date.now(); if (now - last > 200) { last = now; send({ stage: 'download', loaded: before + got, total }); } });
        } else files[f.key] = dest;
        before += f.size;
      }
      if (me.cancelled) throw new Error('stopped');
      send({ stage: 'load' });
      const data = audio instanceof Float32Array ? audio : new Float32Array(audio);
      return await new Promise((resolve, reject) => {
        const w = me.worker = new Worker(unpacked(path.join(__dirname, 'transcriber-worker.mjs')));
        w.on('message', (m) => {
          if (m.type === 'progress') send({ stage: 'run', done: m.done, total: m.total, notes: m.notes });
          else if (m.type === 'ready') send({ stage: 'run', done: 0, total: m.chunks, threads: m.threads });
          else if (m.type === 'done') resolve(m.result);
          else if (m.type === 'error') reject(new Error(m.message));
        });
        w.on('error', reject);
        w.on('exit', (code) => { if (code !== 0) reject(new Error(me.cancelled ? 'stopped' : `the transcriber stopped (${code})`)); });
        w.postMessage({ audio: data, size: s, cond: files.cond, lm: files.lm, groups: Array.isArray(opts.groups) && opts.groups.length ? opts.groups.map((g) => g | 0) : null, threads: threads() }, [data.buffer]);
      });
    } finally {
      if (me.worker) me.worker.terminate().catch(() => {});
      if (job === me) job = null;
    }
  });

  ipcMain.handle('muscriptor:stop', (e) => {
    if (!fromApp(e) || !job) return false;
    job.cancelled = true;
    if (job.worker) job.worker.terminate().catch(() => {});
    return true;
  });
  return { busy: () => !!job };
}

module.exports = { init, FILES };

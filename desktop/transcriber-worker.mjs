// The worker thread that runs MuScriptor (desktop/muscriptor.mjs) for desktop/transcriber.js.
import { parentPort } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { transcribe, SEGMENT } from './muscriptor.mjs';

const require = createRequire(import.meta.url);

parentPort.once('message', async (job) => {
  try {
    const ort = require('onnxruntime-node');
    const opts = { intraOpNumThreads: job.threads, interOpNumThreads: 1, graphOptimizationLevel: 'all', executionMode: 'sequential' };
    const cond = await ort.InferenceSession.create(job.cond, opts);
    const lm = await ort.InferenceSession.create(job.lm, opts);
    const chunks = Math.max(1, Math.ceil(job.audio.length / SEGMENT));
    parentPort.postMessage({ type: 'ready', chunks, threads: job.threads });
    const r = await transcribe(job.audio, {
      ort, cond, lm, size: job.size, groups: job.groups,
      onChunk: (done, total, notes) => parentPort.postMessage({ type: 'progress', done, total, notes: notes.length }),
    });
    await cond.release(); await lm.release();
    parentPort.postMessage({ type: 'done', result: r });
  } catch (e) {
    parentPort.postMessage({ type: 'error', message: String((e && e.message) || e) });
  }
});

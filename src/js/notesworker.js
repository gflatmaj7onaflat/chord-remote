// Runs in a Web Worker: guessed notes for the whole recording, for the piano roll.
import { noteFrames } from './analysis.js';

self.onmessage = (e) => {
  const { data, sr, ref, hop, id } = e.data;
  const res = noteFrames(data, sr, ref, hop, (p) => self.postMessage({ id, progress: p }));
  self.postMessage({ id, done: true, frames: res.frames, hop: res.hop, offset: res.offset });
};

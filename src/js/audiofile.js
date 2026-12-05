// Writing audio: rendering the current selection or track with speed, pitch, mix and EQ applied,
// and turning samples into a WAV file.
import { buildEffects } from './effects.js';

export function encodeWav(channels, sr) {
  const n = channels[0].length, ch = channels.length;
  let peak = 0;
  for (const c of channels) for (let i = 0; i < n; i++) { const v = Math.abs(c[i]); if (v > peak) peak = v; }
  const k = peak > 0.99 ? 0.99 / peak : 1; // never clip: turn it down a little if EQ pushed it over
  const buf = new ArrayBuffer(44 + n * ch * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * ch * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * ch * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const s = Math.max(-1, Math.min(1, channels[c][i] * k)); v.setInt16(o, s < 0 ? s * 32768 : s * 32767, true); o += 2; }
  return buf;
}

/** The file's audio at 44.1 kHz as [L, R] (R is L for mono files). */
export async function decode44(file) {
  const sr = 44100;
  const dec = await new OfflineAudioContext(2, sr, sr).decodeAudioData(await file.arrayBuffer());
  const L = dec.getChannelData(0);
  return [L, dec.numberOfChannels > 1 ? dec.getChannelData(1) : L];
}

/**
 * Render [a, b] of `file` at `rate` and `semitones` through the effects in `fx`. `input`, when given,
 * supplies the audio instead of the file: an async function returning [L, R] at 44.1 kHz.
 */
export async function renderAudio(file, { a, b, rate, semitones, fx, input }, onProgress) {
  const sr = 44100;
  const full = input ? await input() : await decode44(file);
  const pad = 0.3;
  const s0 = Math.max(0, Math.floor((a - pad) * sr)), s1 = Math.min(full[0].length, Math.ceil((b + pad) * sr));
  const L = full[0].slice(s0, s1);
  const R = full[1].slice(s0, s1);
  const dur = (b - a) / rate;
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(dur * sr)), sr);
  const out = ctx.createGain();
  out.connect(ctx.destination);
  if (Math.abs(rate - 1) < 1e-6 && Math.abs(semitones) < 1e-6) {
    // nothing to stretch or shift: the samples as they are (exact, and aligned with the original)
    const buf = ctx.createBuffer(2, L.length, sr);
    buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    buildEffects(ctx, src, out).set(fx, true);
    src.start(0, a - s0 / sr);
  } else {
    const node = await window.SignalsmithStretch(ctx, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    buildEffects(ctx, node, out).set(fx, true);
    await node.addBuffers([L, R], [L.buffer, R.buffer]);
    await node.schedule({ active: true, output: 0, input: a - s0 / sr, rate, semitones });
  }
  const step = Math.max(1, Math.round(dur / 40));
  for (let t = step; t < dur; t += step) ctx.suspend(t).then(() => { if (onProgress) onProgress(t / dur); ctx.resume(); });
  const res = await ctx.startRendering();
  return encodeWav([res.getChannelData(0), res.getChannelData(1)], sr);
}

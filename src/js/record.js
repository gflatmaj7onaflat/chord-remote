// Recording from an input (Transcribe!'s Record): raw samples from the interface, kept in memory
// until stopped, then opened as a new track.

const TAP = `
class ChordRemoteRec extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0];
    if (ch && ch.length) this.port.postMessage({ l: ch[0].slice(), r: (ch[1] || ch[0]).slice() });
    return true;
  }
}
registerProcessor('chord-remote-rec', ChordRemoteRec);`;

export class Recorder {
  constructor() { this.ctx = null; this.stream = null; this.on = false; this.level = -120; this.L = []; this.R = []; this.n = 0; }
  get open() { return !!this.ctx; }
  get seconds() { return this.ctx ? this.n / this.ctx.sampleRate : 0; }
  async openInput(deviceId) {
    this.close();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 },
    } });
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state !== 'running') await ctx.resume();
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([TAP], { type: 'application/javascript' })));
    const node = new AudioWorkletNode(ctx, 'chord-remote-rec', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'discrete' });
    const mute = ctx.createGain(); mute.gain.value = 0;
    ctx.createMediaStreamSource(this.stream).connect(node); node.connect(mute); mute.connect(ctx.destination);
    node.port.onmessage = (e) => {
      const { l, r } = e.data;
      let pk = 0;
      for (let i = 0; i < l.length; i++) pk = Math.max(pk, Math.abs(l[i]), Math.abs(r[i]));
      this.level = Math.max(20 * Math.log10(pk + 1e-9), this.level - 1.5);
      if (this.on) { this.L.push(l); this.R.push(r); this.n += l.length; }
    };
    this.ctx = ctx;
    const t = this.stream.getAudioTracks()[0];
    return t ? t.getSettings().deviceId : '';
  }
  start() { this.L = []; this.R = []; this.n = 0; this.on = true; }
  stop() {
    this.on = false;
    const join = (parts) => { const out = new Float32Array(this.n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
    const res = { L: join(this.L), R: join(this.R), sr: this.ctx ? this.ctx.sampleRate : 48000 };
    this.L = []; this.R = [];
    return res;
  }
  close() {
    this.on = false;
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    if (this.ctx) this.ctx.close().catch(() => {});
    this.ctx = null; this.stream = null; this.level = -120;
  }
}

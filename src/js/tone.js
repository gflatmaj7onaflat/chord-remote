// Reference tone for tuning: a soft organ-like note that sustains until stopped.

export class RefTone {
  constructor() { this.ctx = null; this.nodes = null; this.freq = 0; }
  get playing() { return !!this.nodes; }
  play(freq) {
    this.stop();
    if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    const ctx = this.ctx, now = ctx.currentTime;
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    const out = ctx.createGain();
    out.gain.setValueAtTime(0, now);
    out.gain.linearRampToValueAtTime(0.18, now + 0.03);
    out.connect(ctx.destination);
    const oscs = [[1, 1], [2, 0.35], [3, 0.15], [4, 0.06]].map(([h, a]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = freq * h; g.gain.value = a;
      o.connect(g); g.connect(out); o.start(now);
      return o;
    });
    this.nodes = { out, oscs }; this.freq = freq;
  }
  /** A short decaying note, for the keyboard under the spectrum. */
  pluck(freq) {
    if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    const ctx = this.ctx, now = ctx.currentTime;
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    const out = ctx.createGain();
    out.gain.setValueAtTime(0, now);
    out.gain.linearRampToValueAtTime(0.22, now + 0.008);
    out.gain.exponentialRampToValueAtTime(0.0008, now + 1.4);
    out.connect(ctx.destination);
    for (const [h, a] of [[1, 1], [2, 0.5], [3, 0.25], [4, 0.12], [5, 0.06]]) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = freq * h; g.gain.value = a;
      o.connect(g); g.connect(out); o.start(now); o.stop(now + 1.5);
    }
  }
  stop() {
    if (!this.nodes) return;
    const { out, oscs } = this.nodes, ctx = this.ctx, now = ctx.currentTime;
    out.gain.cancelScheduledValues(now);
    out.gain.setValueAtTime(out.gain.value, now);
    out.gain.linearRampToValueAtTime(0, now + 0.05);
    for (const o of oscs) o.stop(now + 0.06);
    this.nodes = null;
  }
}

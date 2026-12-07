// The looper pedal: one footswitch, one Loop Level knob, worked like TC Electronic's small Ditto Looper.
// Tap to record, tap to play, tap to overdub, tap to play again; double-tap stops; press and hold (1.5 s)
// while playing undoes the last overdub and does it again; press and hold while stopped, or double-tap and
// hold, clears the loop. Up to five minutes, overdubs without limit, mono, and the loop is kept when the
// app closes (like the pedal's memory).
//
// Timing. Presses are turned into the moment they were made, in the audio clock (real frames: the frame
// that was coming out of the speakers at that moment). Input frame f holds what was played at real frame
// f - R, where R is the round trip (input + processing + output latency), so recording and overdubs are
// written R frames back: an overdub lands where the loop was heard while it was played. Input is handled
// D frames behind (from a short history), so a press that reaches the audio thread a little late still
// starts or stops exactly where it was made. Playback reads the loop by real frame, in phase with the press
// that ended the first recording.

export const LOOP_MAX_SEC = 300;
export const HOLD_MS = 1500;
export const DOUBLE_MS = 450;

/** The processor class, built on whatever base the scope has (AudioWorkletProcessor in the worklet, a
 *  stand-in in tests). Self-contained: it's stringified into the worklet. */
export function defineLooper(Base) {
  return class LooperProc extends Base {
    constructor(options) {
      super(options);
      const o = (options && options.processorOptions) || {};
      this.sr = o.sr || 48000;
      this.max = Math.round(o.maxSec * this.sr);
      this.H = 1 << 17;                          // input history: 2.7 s at 48 kHz
      this.hist = new Float32Array(this.H);
      this.R = Math.max(0, Math.round(o.latency || 0));
      this.D = Math.round(0.12 * this.sr);        // how far behind the input is handled
      this.X = Math.round(0.006 * this.sr);       // crossfade at the loop point
      this.ch = o.channel || 'L';
      this.f = 0;                                 // frames seen, when there's no currentFrame
      this.done = null;                           // real frames handled so far (exclusive)
      this.mode = 'empty';
      this.buf = null; this.len = 0;              // the loop (buf may hold a little post-roll past len)
      this.recFrom = 0; this.recTo = Infinity; this.recEnded = false; this.xfaded = true;
      this.phase0 = 0; this.playFrom = Infinity; this.stopAt = Infinity;
      this.layer = null; this.layerOn = false;    // the last overdub, for undo / redo
      this.prev = null; this.prevOn = false;      // the one before, while a new overdub might be cancelled
      this.dubFrom = Infinity; this.dubTo = Infinity;
      this.level = o.level == null ? 1 : o.level; this.g = this.level;
      this.env = 0;                               // playback fade, 0..1
      this.lastCycle = -1;
      this.port.onmessage = (e) => this.cmd(e.data);
    }
    now() { return typeof currentFrame === 'number' ? currentFrame : this.f; }
    idx(r) { return ((r - this.phase0) % this.len + this.len) % this.len; }
    inp(r) { return this.hist[(r + this.R) & (this.H - 1)]; }
    // a command for a moment the input handling has already passed: redo those frames from the history
    late(k) { return this.done == null || k >= this.done ? null : Math.max(k, this.now() - this.H + 512 - this.R); }
    post(m, t) { this.port.postMessage(m, t || []); }
    sendLoop() {
      if (!this.buf || !this.len) { this.post({ t: 'loop', len: 0 }); return; }
      const copy = this.buf.slice(0, this.len);
      this.post({ t: 'loop', len: this.len, data: copy }, [copy.buffer]);
    }
    state() { this.post({ t: 'state', mode: this.mode, len: this.len, layer: !!this.layer, layerOn: this.layerOn }); }
    cmd(m) {
      const k = Math.round(m.k == null ? this.now() : m.k);
      switch (m.t) {
        case 'rec':
          if (this.mode !== 'empty') return;
          this.buf = new Float32Array(this.max + this.X + 128); this.len = 0;
          this.recFrom = k; this.recTo = Infinity; this.recEnded = false; this.xfaded = false;
          this.layer = this.prev = null; this.layerOn = this.prevOn = false;
          this.mode = 'rec';
          { const from = this.late(k); if (from != null) for (let r = from; r < this.done; r++) this.buf[r - k] = this.inp(r); }
          break;
        case 'recEnd': {
          if (this.mode !== 'rec') return;
          const len = k - this.recFrom;
          if (len < 0.3 * this.sr) { this.clear(); break; } // too short to loop
          this.len = Math.min(len, this.max); this.recTo = this.recFrom + this.len; this.recEnded = true;
          this.phase0 = this.recTo; this.playFrom = this.recTo; this.stopAt = Infinity; this.lastCycle = -1;
          this.mode = 'play'; break;
        }
        case 'dub':
          if (this.mode !== 'play' || !this.len) return;
          this.prev = this.layer; this.prevOn = this.layerOn;
          this.layer = new Float32Array(this.len); this.layerOn = true;
          this.dubFrom = k; this.dubTo = Infinity; this.mode = 'dub';
          { const from = this.late(k); if (from != null) for (let r = from; r < this.done; r++) { const j = this.idx(r), x = this.inp(r); this.buf[j] += x; this.layer[j] += x; } }
          break;
        case 'dubEnd':
          if (this.mode !== 'dub') return;
          this.dubTo = Math.max(k, this.dubFrom);
          { const from = this.late(this.dubTo); if (from != null) for (let r = from; r < this.done; r++) { const j = this.idx(r), x = this.inp(r); this.buf[j] -= x; this.layer[j] -= x; } }
          this.prev = null; // the take before is now part of the loop; this one is what undo takes off
          this.mode = 'play'; break;
        case 'dubCancel': { // a double tap's first tap had started an overdub: take it back out
          if (this.mode !== 'dub' && !(this.mode === 'play' && this.dubTo !== Infinity)) return;
          this.dubTo = this.dubFrom; this.finishDub(true);
          if (this.layer) for (let i = 0; i < this.len; i++) this.buf[i] -= this.layer[i];
          this.layer = this.prev; this.layerOn = this.prevOn; this.prev = null;
          this.mode = 'play'; this.sendLoop(); break;
        }
        case 'stop':
          if (this.mode === 'rec') { this.cmd({ t: 'recEnd', k }); if (this.mode !== 'play') break; }
          if (this.mode === 'dub') this.cmd({ t: 'dubEnd', k });
          if (this.mode !== 'play') return;
          this.stopAt = k; this.mode = 'stop'; break;
        case 'play':
          if (this.mode !== 'stop' || !this.len) return;
          this.phase0 = k; this.playFrom = k; this.stopAt = Infinity; this.lastCycle = -1;
          this.mode = 'play'; break;
        case 'undo':
          if (this.mode !== 'play' || !this.layer) return;
          if (this.layerOn) for (let i = 0; i < this.len; i++) this.buf[i] -= this.layer[i];
          else for (let i = 0; i < this.len; i++) this.buf[i] += this.layer[i];
          this.layerOn = !this.layerOn;
          this.post({ t: this.layerOn ? 'redone' : 'undone' });
          this.sendLoop(); break;
        case 'clear': this.clear(); break;
        case 'level': this.level = Math.max(0, Math.min(1, +m.v || 0)); break;
        case 'latency': this.R = Math.max(0, Math.round(+m.v || 0)); break;
        case 'channel': this.ch = m.v; break;
        case 'load': // a loop kept from last time: in memory and stopped, like the pedal at power-up
          if (!(m.data instanceof Float32Array) || m.data.length < 0.3 * this.sr) return;
          this.clear(true);
          this.len = Math.min(m.data.length, this.max);
          this.buf = new Float32Array(this.len + this.X + 128); this.buf.set(m.data.subarray(0, this.len));
          this.recEnded = true; this.xfaded = true; this.recTo = -Infinity;
          this.mode = 'stop'; this.stopAt = -Infinity; break;
        default: return;
      }
      this.state();
    }
    clear(quiet) {
      this.mode = 'empty'; this.buf = null; this.len = 0; this.layer = this.prev = null; this.layerOn = this.prevOn = false;
      this.recTo = Infinity; this.recEnded = false; this.dubFrom = this.dubTo = Infinity; this.stopAt = this.now();
      if (!quiet) this.sendLoop();
    }
    // an overdub is complete once the input up to its end has been handled
    finishDub(cancelled) {
      this.dubFrom = this.dubTo = Infinity;
      if (!cancelled) this.sendLoop();
    }
    // input for one real frame r (sample x): recording, post-roll, overdub
    take(r, x) {
      if (this.mode === 'rec' || (this.recEnded && !this.xfaded)) {
        const i = r - this.recFrom;
        if (i >= 0 && i < this.buf.length) this.buf[i] = x;
        if (this.mode === 'rec' && i + 1 >= this.max) { // five minutes: it ends the take itself
          this.cmd({ t: 'recEnd', k: r + 1 }); this.post({ t: 'auto' });
        }
        if (this.recEnded && !this.xfaded && r + 1 >= this.recTo + this.X) {
          // the post-roll fades into the loop's start, so the end runs into the start without a click
          const b = this.buf, L = this.len, X = this.X;
          for (let j = 0; j < X; j++) { const w = j / X; b[j] = b[L + j] * (1 - w) + b[j] * w; }
          this.xfaded = true; this.sendLoop();
        }
      }
      if (this.layer && r >= this.dubFrom) {
        if (r < this.dubTo) { const j = ((r - this.phase0) % this.len + this.len) % this.len; this.buf[j] += x; this.layer[j] += x; }
        else this.finishDub(false);
      }
    }
    process(inputs, outputs) {
      const now = this.now(), inp = inputs[0], out = outputs[0], n = out[0].length;
      // 1. input into the history
      if (inp && inp.length) {
        const l = inp[0], rr = inp[1] || inp[0];
        for (let i = 0; i < n; i++) {
          const x = this.ch === 'R' ? rr[i] : this.ch === 'mix' ? 0.5 * (l[i] + rr[i]) : l[i];
          this.hist[(now + i) & (this.H - 1)] = x;
        }
      } else for (let i = 0; i < n; i++) this.hist[(now + i) & (this.H - 1)] = 0;
      // 2. handle input D frames behind, R frames back: input frame r + R holds what was played at real frame r
      const upto = now + n - this.R - this.D;
      if (this.done == null) this.done = upto;
      for (let r = this.done; r < upto; r++) this.take(r, this.hist[(r + this.R) & (this.H - 1)]);
      this.done = Math.max(this.done, upto);
      // 3. playback by real frame
      for (let i = 0; i < n; i++) {
        const f = now + i;
        const on = this.len > 0 && f >= this.playFrom && f < this.stopAt && (this.mode === 'play' || this.mode === 'dub');
        this.env += ((on ? 1 : 0) - this.env) * 0.02;              // about 1 ms either way
        this.g += (this.level - this.g) * 0.001;
        let y = 0;
        if (this.env > 1e-4 && this.buf && this.len) {
          const j = ((f - this.phase0) % this.len + this.len) % this.len;
          y = this.buf[j] * this.g * this.env;
          if (on && j < this.lastCycle) this.post({ t: 'cycle' });  // back at the loop's start
          this.lastCycle = on ? j : -1;
        }
        for (let c = 0; c < out.length; c++) out[c][i] = y;
      }
      this.f = now + n;
      return true;
    }
  };
}

const WORKLET = `const LooperProc = (${defineLooper.toString()})(AudioWorkletProcessor);
registerProcessor('chord-feature-looper', class extends LooperProc {});`;

// ---------------------------------------------------------------- keeping the loop
async function dir() { return (await navigator.storage.getDirectory()).getDirectoryHandle('looper', { create: true }); }
async function storeLoop(sr, data) {
  const d = await dir();
  if (!data || !data.length) { await d.removeEntry('loop.f32').catch(() => {}); return; }
  const fh = await d.getFileHandle('loop.f32', { create: true });
  const w = await fh.createWritable();
  const head = new Float32Array([sr, data.length]);
  await w.write(new Blob([head, data])); await w.close();
}
async function readLoop() {
  try {
    const d = await dir();
    const f = await (await d.getFileHandle('loop.f32')).getFile();
    const buf = new Float32Array(await f.arrayBuffer());
    const sr = buf[0], len = buf[1];
    if (!(sr > 8000) || !(len > 0) || buf.length < 2 + len) return null;
    return { sr, data: buf.slice(2, 2 + len) };
  } catch (e) { return null; }
}
function resample(data, from, to) {
  if (from === to) return data;
  const n = Math.round(data.length * to / from), out = new Float32Array(n), k = from / to;
  for (let i = 0; i < n; i++) { const x = i * k, a = Math.floor(x), f = x - a; out[i] = (data[a] || 0) * (1 - f) + (data[a + 1] || 0) * f; }
  return out;
}

// ---------------------------------------------------------- the controller
/** Owns the footswitch logic (taps, double taps, holds) and the worklet; tells the UI through onChange. */
export class Looper {
  constructor({ level = 1, channel = 'L', offsetMs = 0, onChange = () => {}, onBlink = () => {} } = {}) {
    this.level = level; this.channel = channel; this.offsetMs = offsetMs;
    this.onChange = onChange; this.onBlink = onBlink;
    this.mode = 'empty'; this.len = 0; this.sr = 48000; this.layer = false; this.layerOn = false;
    this.node = null; this.ctx = null; this.kept = null; // { sr, data }
    this.lastDown = -1e9; this.firstTap = null; this.hold = null; this.down = false;
    this.saveTimer = 0;
  }
  get attached() { return !!this.node; }
  get seconds() { return this.len / this.sr; }
  latencyFrames(track) {
    const c = this.ctx; if (!c) return 0;
    let inLat = 0.01;
    try { const s = track && track.getSettings ? track.getSettings() : null; if (s && s.latency > 0 && s.latency < 0.5) inLat = s.latency; } catch (e) { /* not reported */ }
    const sec = (c.baseLatency || 0) + (c.outputLatency || 0) + inLat + this.offsetMs / 1000;
    return Math.max(0, Math.round(sec * c.sampleRate));
  }
  async attach(ctx, src, track) {
    this.detach(true);
    this.ctx = ctx; this.sr = ctx.sampleRate; this.track = track;
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    await ctx.audioWorklet.addModule(url);
    const node = new AudioWorkletNode(ctx, 'chord-feature-looper', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'discrete',
      processorOptions: { sr: ctx.sampleRate, maxSec: LOOP_MAX_SEC, latency: this.latencyFrames(track), channel: this.channel, level: this.level },
    });
    node.port.onmessage = (e) => this.onMessage(e.data);
    src.connect(node); node.connect(ctx.destination);
    this.node = node; this.src = src;
    if (!this.kept) this.kept = await readLoop();
    if (this.kept && this.node === node) {
      const data = resample(this.kept.data, this.kept.sr, ctx.sampleRate);
      this.kept = { sr: ctx.sampleRate, data };
      node.port.postMessage({ t: 'load', data: data.slice() });
    }
  }
  detach(quiet) {
    if (!this.node) return;
    try { this.src.disconnect(this.node); } catch (e) { /* already */ }
    try { this.node.disconnect(); } catch (e) { /* already */ }
    this.node.port.onmessage = null; this.node = null; this.ctx = null;
    clearTimeout(this.hold && this.hold.timer); this.hold = null; this.down = false;
    if (!quiet) this.onChange();
  }
  onMessage(m) {
    if (m.t === 'state') {
      this.mode = m.mode; this.len = m.len; this.layer = m.layer; this.layerOn = m.layerOn; this.onChange();
    } else if (m.t === 'loop') {
      this.kept = m.len ? { sr: this.sr, data: m.data } : null;
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => storeLoop(this.sr, this.kept && this.kept.data).catch(() => {}), 1500);
    } else if (m.t === 'cycle') this.onBlink('cycle');
    else if (m.t === 'undone' || m.t === 'redone') this.onBlink(m.t);
    else if (m.t === 'auto') this.onChange();
  }
  send(t, k, extra) { if (this.node) this.node.port.postMessage(Object.assign({ t, k }, extra || {})); }
  /** The real frame (audio clock, at the speakers) for a moment in performance.now() time. */
  frameAt(ms) {
    const c = this.ctx;
    let ts = null;
    try { ts = c.getOutputTimestamp(); } catch (e) { /* older browsers */ }
    const t = ts && ts.performanceTime > 0 ? ts.contextTime + (ms - ts.performanceTime) / 1000
      : c.currentTime + (ms - performance.now()) / 1000 - (c.outputLatency || c.baseLatency || 0);
    return Math.round(t * c.sampleRate);
  }
  setLevel(v) { this.level = Math.max(0, Math.min(1, v)); this.send('level', null, { v: this.level }); }
  setChannel(ch) { this.channel = ch; this.send('channel', null, { v: ch }); }
  setOffset(ms) { this.offsetMs = ms; if (this.node) this.send('latency', null, { v: this.latencyFrames(this.track) }); }

  // ------------------------------------------------------- the footswitch
  press(ms) {
    if (!this.node || this.down) return;
    this.down = true;
    const k = this.frameAt(ms), was = this.mode;
    clearTimeout(this.hold && this.hold.timer);
    // a second press soon after the first is a double tap: stop (taking back what the first tap began)
    if (this.firstTap && ms - this.firstTap.ms < DOUBLE_MS && was !== 'empty') {
      const first = this.firstTap; this.firstTap = null;
      if (first.from === 'play' && was === 'dub') this.send('dubCancel', k);
      if (first.from === 'empty' && was === 'rec') this.send('clear', k);
      else this.send('stop', k);
      this.mode = first.from === 'empty' ? 'empty' : 'stop';
      this.hold = { kind: 'clear', timer: setTimeout(() => this.held(), HOLD_MS) }; // double-tap and hold: clear
      this.onChange();
      return;
    }
    const next = { empty: 'rec', rec: 'play', play: 'dub', dub: 'play', stop: 'play' }[was];
    this.send({ empty: 'rec', rec: 'recEnd', play: 'dub', dub: 'dubEnd', stop: 'play' }[was], k);
    this.firstTap = { ms, from: was };
    this.mode = next; // the worklet's state follows; this keeps the LED quick
    this.hold = { kind: was === 'play' ? 'undo-dub' : was === 'dub' ? 'undo' : was === 'stop' ? 'clear' : 'none', timer: setTimeout(() => this.held(), HOLD_MS) };
    this.onChange();
  }
  release() {
    this.down = false;
    if (this.hold) { clearTimeout(this.hold.timer); this.hold = null; }
  }
  held() {
    const h = this.hold; this.hold = null; this.firstTap = null;
    if (!h || !this.down || !this.node) return;
    if (h.kind === 'undo-dub') { this.send('dubCancel'); this.send('undo'); this.mode = 'play'; this.onChange(); } // the press began an overdub: drop it, then undo
    else if (h.kind === 'undo') this.send('undo');
    else if (h.kind === 'clear') { this.send('clear'); this.mode = 'empty'; this.onBlink('cleared'); this.onChange(); }
  }
  /** Stop and forget everything (the menu's Clear, or putting the pedal away while recording). */
  clear() { this.send('clear'); this.mode = 'empty'; this.onChange(); }
}

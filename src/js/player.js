// One player interface over three backends:
//   audio  decoded file played through Signalsmith Stretch: any speed 5-200 % with pitch kept,
//          pitch/tuning shift, seamless loops; a video file's picture follows along, muted
//   media  plain <video> element, for files the browser can play but not decode up front
//   yt     the YouTube IFrame player: speed limited to YouTube's steps, no pitch shift
import { Emitter, clamp } from './util.js';
import { buildEffects } from './effects.js';

export class Player extends Emitter {
  constructor() {
    super();
    this.b = null;
    this.rate = 1; this.semis = 0; this.cents = 0; this.vol = 1;
    this.loop = null;
  }
  get kind() { return this.b ? this.b.kind : null; }
  has() { return !!this.b && this.b.ready(); }
  canPitch() { return !!this.b && this.b.canPitch; }
  playing() { return this.has() && this.b.playing(); }
  duration() { return this.has() ? this.b.duration() || 0 : 0; }
  time() { if (!this.has()) return 0; const d = this.duration(); return clamp(this.b.time(), 0, d || 1e9); }

  attach(backend) {
    this.detach();
    this.b = backend;
    backend.setRate(this.rate = backend.snapRate ? backend.snapRate(this.rate) : this.rate);
    if (backend.canPitch) backend.setPitch(this.semis + this.cents / 100);
    backend.setVolume(this.vol);
    backend.setLoop(this.loop);
    this.emit('media');
  }
  detach() {
    if (this.b) { try { this.b.destroy(); } catch (e) { /* ignore */ } }
    this.b = null; this.loop = null;
    this.emit('media');
  }

  play() {
    if (!this.has() || this.playing()) return; // already playing: nothing moves
    const d = this.duration(), t = this.time();
    if (this.loop && (t < this.loop.a - 0.02 || t >= this.loop.b - 0.02)) this.b.seek(this.loop.a);
    else if (d && t >= d - 0.05) this.b.seek(0);
    this.b.play();
    this.emit('state');
  }
  pause() { if (this.has()) { this.b.pause(); this.emit('state'); } }
  toggle() { if (this.playing()) this.pause(); else this.play(); }
  seek(t) {
    if (!this.has()) return;
    const d = this.duration();
    t = clamp(t, 0, d ? Math.max(0, d - 0.01) : t);
    this.b.seek(t);
    this.emit('seek', t);
  }
  setRate(r) {
    r = clamp(+r || 1, 0.05, 2);
    if (this.b && this.b.snapRate) r = this.b.snapRate(r);
    this.rate = r;
    if (this.b) this.b.setRate(r);
    this.emit('fx');
    return r;
  }
  allowedRates() { return this.b && this.b.rates ? this.b.rates() : null; }
  setPitch(semis, cents) {
    this.semis = clamp(Math.round(semis), -36, 36);
    this.cents = clamp(Math.round(cents), -50, 50);
    if (this.b && this.b.canPitch) this.b.setPitch(this.semis + this.cents / 100);
    this.emit('fx');
  }
  setVolume(v) { this.vol = clamp(v, 0, 1.5); if (this.b) this.b.setVolume(this.vol); }
  setLoop(a, b) {
    this.loop = a != null && b != null && b - a > 0.02 ? { a, b } : null;
    if (this.b) this.b.setLoop(this.loop);
  }
  tick(now) { if (this.b && this.b.ready()) this.b.tick(now); }
}

// ------------------------------------------------------------------- audio
/**
 * The output graph is made once: stretch node -> bus -> stereo mix -> EQ -> volume -> speakers.
 * Separated stems get a second stretch node (8 channels: four stereo stems) that is driven exactly
 * like the first and feeds the same bus through a gain per stem; the recording itself plays while
 * every stem is at full level, and the stems take over as soon as one is changed.
 */
export async function createOutput() {
  const ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  if (typeof window.SignalsmithStretch !== 'function') throw new Error('stretch library missing');
  const node = await window.SignalsmithStretch(ctx, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
  const gain = ctx.createGain(), bus = ctx.createGain(), orig = ctx.createGain();
  node.connect(orig); orig.connect(bus);
  const effects = buildEffects(ctx, bus, gain);
  gain.connect(ctx.destination);
  const out = { ctx, node, gain, bus, orig, effects, stems: null, onTime: null };
  node.setUpdateInterval(0.03, (t) => { if (out.onTime) out.onTime(t); });
  return out;
}

export const STEM_ORDER = ['drums', 'bass', 'other', 'vocals']; // the network's order, and the stem node's channels

/** Load stems ({ name: [L, R] } at the context's rate) into the stem node, making it if needed. */
export function loadStems(out, stems) { return queue(out, () => loadNow(out, stems)); }
export function unloadStems(out) { return queue(out, () => unloadNow(out)); }
// loading and unloading take a few messages to the audio thread each: one at a time, in order
const queue = (out, op) => (out.stemsQueue = (out.stemsQueue || Promise.resolve()).then(op, op));

async function loadNow(out, stems) {
  const ctx = out.ctx;
  if (!out.stems) {
    const node = await window.SignalsmithStretch(ctx, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [8] });
    const split = ctx.createChannelSplitter(8), merge = ctx.createChannelMerger(2), gains = [];
    node.connect(split);
    for (let c = 0; c < 8; c++) {
      const g = ctx.createGain(); g.gain.value = 0;
      split.connect(g, c); g.connect(merge, 0, c % 2);
      gains.push(g);
    }
    merge.connect(out.bus);
    out.stems = { node, gains, loaded: false };
  }
  const st = out.stems;
  st.loaded = false;
  st.node.schedule({ active: false });
  await st.node.dropBuffers();
  const chans = [];
  for (const name of STEM_ORDER) chans.push(stems[name][0], stems[name][1]);
  await st.node.addBuffers(chans, chans.map((c) => c.buffer));
  st.loaded = true;
}

async function unloadNow(out) {
  const st = out.stems;
  if (!st) return;
  st.loaded = false;
  st.node.schedule({ active: false });
  setStemGains(out, null, true);
  await st.node.dropBuffers();
}

/** gains: { drums, bass, other, vocals } (0 = silent), or null for the recording itself. */
export function setStemGains(out, gains, instant) {
  const now = out.ctx.currentTime, to = (param, v) => (instant ? (param.value = v) : param.setTargetAtTime(v, now, 0.012));
  const use = !!(gains && out.stems && out.stems.loaded);
  to(out.orig.gain, use ? 0 : 1);
  if (out.stems) STEM_ORDER.forEach((name, i) => { const v = use ? gains[name] || 0 : 0; to(out.stems.gains[2 * i].gain, v); to(out.stems.gains[2 * i + 1].gain, v); });
}

export class AudioBackend {
  constructor(out, media, video) {
    this.kind = 'audio'; this.canPitch = true; this.hasWave = true;
    this.out = out; this.dur = media.duration; this.video = video || null;
    this.pos = 0; this.on = false; this.rate = 1; this.pitch = 0; this.loop = null;
    // what is heard at audio-context time C: anchorPos + (C - anchorAt) * rate
    this.anchorPos = 0; this.anchorAt = 0; this.lastVSeek = 0;
    out.onTime = (t) => {
      if (!this.on) return;
      const c = this.out.ctx.currentTime;
      if (c < this.anchorAt) return; // still waiting for a seek or start to become audible
      this.anchorPos = t - this.latency() * this.rate; this.anchorAt = c;
    };
    if (this.video) { this.video.muted = true; this.video.pause(); }
  }
  /** Hand the samples to the stretch node (transferred, so the caller's arrays become unusable). */
  static async load(out, L, R) {
    const node = out.node;
    node.schedule({ active: false });
    await node.dropBuffers();
    if (R === L) R = L.slice();
    await node.addBuffers([L, R], [L.buffer, R.buffer]);
  }
  ready() { return true; }
  playing() { return this.on; }
  duration() { return this.dur; }
  /** The same instruction to the recording's stretch node and, when stems are loaded, theirs. */
  sched(p) {
    this.out.node.schedule(p);
    const st = this.out.stems;
    if (st && st.loaded) st.node.schedule(p);
  }
  /** Stems were just loaded: start them where the recording is, by moving both to the same place. */
  syncStems() {
    const st = this.out.stems;
    if (!st || !st.loaded) return;
    const L = this.loop;
    if (this.on) {
      const t = this.time();
      this.pos = t;
      this.sched({ active: true, input: t, rate: this.rate, semitones: this.pitch, loopStart: L ? L.a : 0, loopEnd: L ? L.b : 0 });
      this._anchor(t, true);
    } else st.node.schedule({ active: false, rate: this.rate, semitones: this.pitch, loopStart: L ? L.a : 0, loopEnd: L ? L.b : 0 });
  }
  latency() { const c = this.out.ctx; return (c.outputLatency || c.baseLatency || 0); }
  time() {
    if (!this.on) return this.pos;
    let t = this.anchorPos + Math.max(0, this.out.ctx.currentTime - this.anchorAt) * this.rate;
    const L = this.loop;
    if (L && t >= L.b) t = L.a + ((t - L.a) % (L.b - L.a));
    return clamp(t, 0, this.dur);
  }
  _anchor(pos, delayed) {
    const c = this.out.ctx.currentTime;
    this.anchorPos = pos; this.anchorAt = c + (delayed ? this.latency() : 0);
  }
  play() {
    const ctx = this.out.ctx;
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    const L = this.loop;
    this.sched({ active: true, input: this.pos, rate: this.rate, semitones: this.pitch, loopStart: L ? L.a : 0, loopEnd: L ? L.b : 0 });
    this._anchor(this.pos, true);
    this.on = true;
  }
  pause() {
    if (!this.on) return;
    this.pos = this.time();
    this.on = false;
    this.sched({ active: false });
  }
  seek(t) {
    this.pos = t;
    if (this.on) { this.sched({ input: t }); this._anchor(t, true); }
    if (this.video) { try { this.video.currentTime = t; this.lastVSeek = performance.now(); } catch (e) { /* not seekable yet */ } }
  }
  setRate(r) {
    if (this.on) this._anchor(this.time(), false);
    this.rate = r;
    this.sched({ rate: r });
  }
  setPitch(semitones) { this.pitch = semitones; this.sched({ semitones }); }
  setVolume(v) { this.out.gain.gain.setTargetAtTime(v, this.out.ctx.currentTime, 0.02); }
  setLoop(L) {
    this.loop = L;
    this.sched({ loopStart: L ? L.a : 0, loopEnd: L ? L.b : 0 });
  }
  tick(now) {
    if (this.on && !this.loop && this.time() >= this.dur - 0.003) { this.pause(); this.pos = this.dur; }
    const v = this.video;
    if (!v || v.readyState < 1) return;
    const t = this.time();
    if (this.on) {
      if (this.rate >= 0.0625) {
        if (Math.abs(v.playbackRate - this.rate) > 1e-3) v.playbackRate = this.rate;
        if (v.paused) v.play().catch(() => {});
        if (Math.abs(v.currentTime - t) > 0.15 && now - this.lastVSeek > 400) { v.currentTime = t; this.lastVSeek = now; }
      } else {
        // slower than browsers play video: step the picture along
        if (!v.paused) v.pause();
        if (Math.abs(v.currentTime - t) > 0.04 && now - this.lastVSeek > 90 && !v.seeking) { v.currentTime = t; this.lastVSeek = now; }
      }
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(v.currentTime - t) > 0.04 && !v.seeking && now - this.lastVSeek > 60) { v.currentTime = t; this.lastVSeek = now; }
    }
  }
  destroy() {
    this.on = false;
    this.out.onTime = null;
    this.sched({ active: false });
    if (this.video) this.video.pause();
  }
}

// ------------------------------------------------------------------- media
export class MediaBackend {
  constructor(el) {
    this.kind = 'media'; this.canPitch = false; this.hasWave = false;
    this.v = el; this.loop = null;
    el.muted = false;
  }
  ready() { return this.v.readyState >= 1; }
  playing() { return !this.v.paused && !this.v.ended; }
  duration() { return isFinite(this.v.duration) ? this.v.duration : 0; }
  time() { return this.v.currentTime || 0; }
  play() { this.v.play().catch(() => {}); }
  pause() { this.v.pause(); }
  seek(t) { this.v.currentTime = t; }
  setRate(r) { this.v.preservesPitch = true; this.v.playbackRate = Math.max(0.0625, r); }
  snapRate(r) { return Math.max(0.0625, r); }
  setPitch() {}
  setVolume(x) { this.v.volume = Math.min(1, x); }
  setLoop(L) { this.loop = L; }
  tick() { if (this.loop && this.playing() && this.time() >= this.loop.b) this.seek(this.loop.a); }
  destroy() { this.v.pause(); this.v.muted = true; }
}

// --------------------------------------------------------------------- yt
let ytApi = null;
export function loadYouTubeApi() {
  if (ytApi) return ytApi;
  ytApi = new Promise((resolve, reject) => {
    if (window.YT && window.YT.Player) return resolve();
    const timer = setTimeout(() => { ytApi = null; reject(new Error('timeout')); }, 15000);
    window.onYouTubeIframeAPIReady = () => { clearTimeout(timer); resolve(); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { clearTimeout(timer); ytApi = null; reject(new Error('blocked')); };
    document.head.appendChild(s);
  });
  return ytApi;
}

export function parseYouTube(text) {
  const t = String(text || '').trim();
  if (/^[\w-]{11}$/.test(t)) return { id: t, start: 0 };
  let u;
  try { u = new URL(/^https?:\/\//i.test(t) ? t : 'https://' + t); } catch (e) { return null; }
  if (!/(^|\.)youtube\.com$|(^|\.)youtu\.be$|(^|\.)youtube-nocookie\.com$/i.test(u.hostname)) return null;
  let id = null;
  if (/youtu\.be$/i.test(u.hostname)) id = u.pathname.slice(1, 12);
  else if (u.searchParams.get('v')) id = u.searchParams.get('v');
  else { const m = u.pathname.match(/\/(embed|shorts|live|v)\/([\w-]{11})/); if (m) id = m[2]; }
  if (!id || !/^[\w-]{11}$/.test(id)) return null;
  let start = 0;
  const tt = u.searchParams.get('t') || u.searchParams.get('start');
  if (tt) {
    const m = tt.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
    if (m) start = (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
  }
  return { id, start };
}

export class YouTubeBackend {
  constructor(hostId, video, onError, onReady) {
    this.kind = 'yt'; this.canPitch = false; this.hasWave = false;
    this.ok = false; this.loop = null; this.wantRate = 1;
    this.yt = new window.YT.Player(hostId, {
      width: '100%', height: '100%', videoId: video.id,
      playerVars: { playsinline: 1, rel: 0, start: video.start || 0, origin: location.origin },
      events: {
        onReady: () => { this.ok = true; this.yt.setPlaybackRate(this.wantRate); if (onReady) onReady(); },
        onError: (e) => onError && onError(e.data),
      },
    });
  }
  ready() { return this.ok; }
  playing() { if (!this.ok) return false; const st = this.yt.getPlayerState(); return st === 1 || st === 3; }
  duration() { return this.ok ? this.yt.getDuration() || 0 : 0; }
  time() { return this.ok ? this.yt.getCurrentTime() || 0 : 0; }
  play() { if (this.ok) this.yt.playVideo(); }
  pause() { if (this.ok) this.yt.pauseVideo(); }
  seek(t) { if (this.ok) this.yt.seekTo(t, true); }
  rates() { return this.ok ? this.yt.getAvailablePlaybackRates() : [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]; }
  snapRate(r) { const rs = this.rates(); return rs.reduce((b, x) => (Math.abs(x - r) < Math.abs(b - r) ? x : b), rs[0]); }
  setRate(r) { this.wantRate = r; if (this.ok) this.yt.setPlaybackRate(r); }
  setPitch() {}
  setVolume(v) { if (this.ok) this.yt.setVolume(Math.round(Math.min(1, v) * 100)); }
  setLoop(L) { this.loop = L; }
  tick() { if (this.loop && this.playing() && this.time() >= this.loop.b) this.seek(this.loop.a); }
  destroy() { try { this.yt.destroy(); } catch (e) { /* ignore */ } }
}

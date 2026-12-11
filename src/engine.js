/*!
 * Chord Feature gesture engine
 *
 * Listens to one instrument signal and turns it into discrete gestures:
 *   chord classes  aug (augmented triad), dim (diminished triad or dim7), cluster (semitone double stop)
 *   dominant sus   sus: the bass note plus its b7 and 4th and/or 9th, no 3rd (F/G, C/D, G7sus4, Dm7/G)
 *   glissandos     glissUp, glissDown
 *   your voicings  exact voicings picked by the player: the same notes stacked the same way from the bass
 *                  up (intervals and spacing), in any key or only at the picked pitches
 *   jump notes     after armNote(), the next single note plucked (its pitch class) is reported
 *
 * Pipeline per hop (~21 ms):
 *   level + onset  -> RMS in dBFS, adaptive noise gate, energy-rise onsets
 *   new notes      -> spectral bins that rise well above anything they held in the last quarter second: a
 *                     note struck after the strum is over, however softly, so it can't make a chord with it
 *   pitch          -> YIN (FFT-based difference function) for the glissando tracker
 *   chroma         -> Hann-windowed FFT, peak picking with parabolic interpolation,
 *                     dB-weighted pitch-class profile
 *   chord          -> Pearson correlation against harmonic-aware templates for the
 *                     command chords AND for ordinary "decoy" chords, so a command only
 *                     fires when it beats everything a player normally plays. Which chord
 *                     kinds are commands is an option (opts.commands); any of the decoys
 *                     can be made one, and the rest stay decoys
 *   gating         -> one command per pick/strum, its notes struck together, optional silence before it,
 *                     chord must hold, global cooldown
 *
 * No dependencies. Browser: window.ChordRemoteEngine. Node: require('./engine.js').
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ChordRemoteEngine = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const PC = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

  // ------------------------------------------------------------------ FFT
  function makeFFT(n) {
    const levels = Math.round(Math.log2(n));
    if (1 << levels !== n) throw new Error('FFT size must be a power of two');
    const rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let x = i, r = 0;
      for (let b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>>= 1; }
      rev[i] = r;
    }
    const cosT = new Float64Array(n >> 1), sinT = new Float64Array(n >> 1);
    for (let i = 0; i < n >> 1; i++) {
      cosT[i] = Math.cos(2 * Math.PI * i / n);
      sinT[i] = Math.sin(2 * Math.PI * i / n);
    }
    function run(re, im, inverse) {
      for (let i = 0; i < n; i++) {
        const j = rev[i];
        if (j > i) {
          let t = re[i]; re[i] = re[j]; re[j] = t;
          t = im[i]; im[i] = im[j]; im[j] = t;
        }
      }
      const sgn = inverse ? 1 : -1;
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1, step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let j = 0, k = 0; j < half; j++, k += step) {
            const a = i + j, b = a + half;
            const wr = cosT[k], wi = sgn * sinT[k];
            const tr = re[b] * wr - im[b] * wi;
            const ti = re[b] * wi + im[b] * wr;
            re[b] = re[a] - tr; im[b] = im[a] - ti;
            re[a] += tr; im[a] += ti;
          }
        }
      }
      if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
    }
    return { n, forward: (re, im) => run(re, im, false), inverse: (re, im) => run(re, im, true) };
  }

  function hann(n) {
    const w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
    return w;
  }

  // Mean-centre and L2-normalise a 12-bin vector (Pearson correlation via dot product).
  function centerNorm(v) {
    let m = 0;
    for (let i = 0; i < 12; i++) m += v[i];
    m /= 12;
    const out = new Float64Array(12);
    let s = 0;
    for (let i = 0; i < 12; i++) { out[i] = v[i] - m; s += out[i] * out[i]; }
    s = Math.sqrt(s);
    if (s < 1e-9) return null;
    for (let i = 0; i < 12; i++) out[i] /= s;
    return out;
  }
  function dot12(a, b) { let s = 0; for (let i = 0; i < 12; i++) s += a[i] * b[i]; return s; }

  // ------------------------------------------------------------ vocabulary
  // Pitch-class sets are transposition-free; every root is tried.
  const COMMANDS = {
    aug:     { name: 'Augmented triad', sets: [[0, 4, 8]] },
    dim:     { name: 'Diminished', sets: [[0, 3, 6], [0, 3, 6, 9]] },
    cluster: { name: 'Semitone cluster', sets: [[0, 1]] },
  };
  // The sus gesture is a dominant sus chord heard from the bass up (F/G = G F A C, C/D, G7sus4, Dm7/G).
  // It is checked on the notes themselves (_susCheck): F/G and F(add9) are the same pitch classes,
  // and only the bass note tells them apart.
  const CHORD_GESTURES = ['aug', 'sus', 'dim', 'cluster']; // the default command chords
  // What people play the rest of the time. A command must out-score all of these.
  const DECOYS = {
    note: [[0]], M2: [[0, 2]], m3: [[0, 3]], M3: [[0, 4]], P5: [[0, 5]], TT: [[0, 6]],
    maj: [[0, 4, 7]], min: [[0, 3, 7]], sus3: [[0, 2, 7]], // plain sus2 / sus4 triads
    dom7: [[0, 4, 7, 10]], maj7: [[0, 4, 7, 11]], min7: [[0, 3, 7, 10]], m7b5: [[0, 3, 6, 10]],
    sus7: [[0, 5, 7, 10]], add9: [[0, 2, 4, 7]], madd9: [[0, 2, 3, 7]],
    sus2b7: [[0, 2, 7, 10]], sus2_6: [[0, 2, 7, 9]], sus24: [[0, 2, 5, 7]], // pentatonic / quartal 4-note sets
    aug7: [[0, 4, 8, 10]], augM7: [[0, 4, 8, 11]], mM7: [[0, 3, 7, 11]],
  };
  const GESTURES = {
    aug: 'Augmented triad', sus: 'Sus chord (like F/G)', dim: 'Diminished chord', cluster: 'Semitone cluster',
    glissUp: 'Gliss up', glissDown: 'Gliss down',
  };
  // every chord kind the recogniser knows, command or not, and the ones that can be learned
  const KINDS = Object.assign({}, Object.fromEntries(Object.entries(COMMANDS).map(([k, d]) => [k, d.sets])), DECOYS);
  const isChordKind = (k) => k === 'sus' || Object.prototype.hasOwnProperty.call(KINDS, k);

  // Chroma of one note including its harmonics, weighted the same way the analyser weights peaks.
  function noteProfile(o) {
    const p = new Float64Array(12);
    for (let h = 1; h <= o.nHarmonics; h++) {
      const st = 12 * Math.log2(h), k = Math.round(st), dev = st - k;
      const w = Math.max(0, o.dynRangeDb - o.harmonicDecayDb * (h - 1)) * Math.max(0, 1 - 4 * dev * dev);
      p[k % 12] += w;
    }
    return p;
  }
  function buildTemplates(o) {
    const prof = noteProfile(o);
    const make = (set, root) => {
      const v = new Float64Array(12);
      for (const iv of set) for (let k = 0; k < 12; k++) v[(root + iv + k) % 12] += prof[k];
      return centerNorm(v);
    };
    const cmds = new Set(o.commands || CHORD_GESTURES);
    const out = [];
    for (const [cls, sets] of Object.entries(KINDS))
      for (const set of sets) for (let r = 0; r < 12; r++) out.push({ cls, cmd: cmds.has(cls), root: r, set, v: make(set, r) });
    return out;
  }

  function chordName(b, lowest) {
    if (!b) return '';
    const inSet = (pc) => b.set.some((iv) => (b.root + iv) % 12 === pc);
    const bassPc = lowest != null ? ((lowest % 12) + 12) % 12 : null;
    const r = b.root;
    switch (b.cls) {
      case 'aug': return PC[bassPc != null && inSet(bassPc) ? bassPc : r] + '+';
      case 'sus3':
        if (bassPc === r) return PC[r] + 'sus2';
        return PC[(r + 7) % 12] + 'sus4';
      case 'dim': return PC[bassPc != null && inSet(bassPc) ? bassPc : r] + (b.set.length === 4 ? '°7' : '°');
      case 'cluster': return PC[r] + '–' + PC[(r + 1) % 12] + ' cluster';
      case 'note': return PC[r];
      case 'M2': return PC[r] + '+' + PC[(r + 2) % 12];
      case 'm3': return PC[r] + '+' + PC[(r + 3) % 12];
      case 'M3': return PC[r] + '+' + PC[(r + 4) % 12];
      case 'P5': return PC[r] + '+' + PC[(r + 5) % 12];
      case 'TT': return PC[r] + '+' + PC[(r + 6) % 12];
      case 'maj': return PC[r];
      case 'min': return PC[r] + 'm';
      case 'dom7': return PC[r] + '7';
      case 'maj7': return PC[r] + 'maj7';
      case 'min7': return PC[r] + 'm7';
      case 'm7b5': return PC[r] + 'm7♭5';
      case 'sus7': return PC[r] + '7sus4';
      case 'add9': return PC[r] + 'add9';
      case 'madd9': return PC[r] + 'm(add9)';
      case 'aug7': return PC[r] + '7♯5';
      case 'augM7': return PC[r] + 'maj7♯5';
      case 'mM7': return PC[r] + 'm(maj7)';
      case 'sus2b7': return PC[r] + '7sus2';
      case 'sus2_6': return PC[r] + '6sus2';
      case 'sus24': return PC[r] + 'sus2sus4';
      default: return b.cls;
    }
  }

  // --------------------------------------------------------------- engine
  const DEFAULTS = {
    instrument: 'bass',     // 'bass' | 'guitar' (window sizes and frequency ranges)
    refA4: 440,
    threshold: 0.80,        // minimum correlation for a chord command
    margin: 0.05,           // lead it needs over the best non-command chord
    holdMs: 100,            // chord must stay recognised this long
    quietMs: 150,           // silence required right before a gesture (0 = off)
    cooldownMs: 300,
    strumGapMs: 70,         // a strum's strings follow each other within this long; a note struck later was played on its own
    newNoteDb: 9,           // a spectral bin this far above anything it held in the last 250 ms is a new note's...
    newNoteBins: 3,         // ...and it takes this many such bins at once
    glissSpan: 3,           // semitones a glissando must cover (3 = a minor third)
    glissMaxMs: 500,        // ...within this time
    glissMaxDwellMs: 80,    // stopping longer than this mid-slide = separate notes, not a gliss
    glissMaxStep: 1.2,      // semitones the pitch may move in one 21 ms frame: a slide glides (a fret every 20 ms is about the limit), a new note a third away blurs across in two frames of 1.3 or more
    gateDb: null,           // null = automatic noise gate
    noiseRefDb: null,       // measured hands-off noise level (see calibrate); the auto gate stays above it
    enabled: { aug: true, sus: true, dim: true, cluster: true, glissUp: true, glissDown: true },
    commands: CHORD_GESTURES.slice(), // chord kinds that are gestures; 'sus' is the dominant-sus check
    dynRangeDb: 45,         // spectral peaks considered, below the loudest
    noteFloor: 0.3,         // a further note needs this fraction of the strongest note's salience
    cancelMin: 0.7,         // share of a found note's partial removed before looking for the next
    harmonicDecayDb: 0, nHarmonics: 1, // templates over notes, so no harmonic model needed
  };
  const STRUCTURAL = ['instrument', 'refA4', 'harmonicDecayDb', 'nHarmonics', 'dynRangeDb'];

  class Engine {
    constructor(sampleRate, options) {
      this.sr = sampleRate;
      this.opts = JSON.parse(JSON.stringify(DEFAULTS));
      this.learned = {};
      this.voicings = [];
      this._ready = false;
      this.setOptions(options || {});
    }

    setOptions(o) {
      let rebuild = !this._ready, retemplate = false;
      for (const [k, v] of Object.entries(o || {})) {
        if (v === undefined) continue;
        if (k === 'enabled') { Object.assign(this.opts.enabled, v); continue; }
        if (k === 'commands') {
          const next = [...new Set(v)].filter(isChordKind).sort();
          if (next.join() !== (this.opts.commands || []).slice().sort().join()) retemplate = true;
          this.opts.commands = next;
          continue;
        }
        if (STRUCTURAL.includes(k) && this.opts[k] !== v) rebuild = true;
        this.opts[k] = v;
      }
      if (rebuild) this._configure();
      else if (retemplate) this.templates = buildTemplates(this.opts);
    }

    getLearned() {
      const out = {};
      for (const [k, v] of Object.entries(this.learned)) if (v) out[k] = Array.from(v, (x) => +x.toFixed(4));
      return out;
    }
    setLearned(obj) {
      this.learned = {};
      for (const [k, v] of Object.entries(obj || {})) {
        if (isChordKind(k) && Array.isArray(v) && v.length === 12) this.learned[k] = centerNorm(Float64Array.from(v));
      }
    }
    forget(cls) { delete this.learned[cls]; }
    learn(cls) {
      if (!isChordKind(cls)) throw new Error('Only chords can be learned');
      this.learning = { cls, startT: this.samples / this.sr, onsetId: null, acc: new Float64Array(12), n: 0 };
    }
    cancelLearn() { this.learning = null; }
    /** Your voicings: [{ id, notes: [midi…] (2 or more), fixed: only at these pitches, name, enabled }]. */
    setVoicings(list) {
      this.voicings = [];
      for (const v of list || []) {
        const notes = [...new Set((v.notes || []).map((n) => Math.round(+n)).filter(Number.isFinite))].sort((a, b) => a - b);
        if (notes.length < 2) continue;
        this.voicings.push({ id: String(v.id), name: String(v.name || ''), notes, iv: notes.map((n) => n - notes[0]), fixed: !!v.fixed, enabled: v.enabled !== false });
      }
    }
    /** Listen to the next strum and report the notes that ring through it ('captured' or 'captureFailed'). */
    capture() { this.capturing = { startT: this.samples / this.sr, onsetId: null, frames: 0, counts: new Map() }; }
    cancelCapture() { this.capturing = null; }
    /** Report the next single note plucked within `sec` seconds ('note', or 'noteTimeout'). */
    armNote(sec) { this.noteArm = { armT: this.samples / this.sr, until: this.samples / this.sr + (sec || 2), startOnset: this.onset ? this.onset.id : 0, onsetId: null, midis: [] }; }
    cancelNote() { this.noteArm = null; }
    // Measure the hands-off noise level for `sec` seconds; emits 'calibrated' or 'calibrateFailed'.
    calibrate(sec) { this.calib = { until: this.samples / this.sr + (sec || 1.5), levels: [], onsets: this.onsetCount }; }

    _configure() {
      const sr = this.sr, bass = this.opts.instrument === 'bass';
      const sc = sr > 64000 ? 2 : 1;
      this.hop = 1024 * sc;
      this.hopSec = this.hop / sr;
      this.chordN = 16384 * sc;   // ~340 ms: resolves semitones down to the low register (window starts short after a strum)
      this.minChordN = Math.round((bass ? 0.10 : 0.08) * sr);   // shortest post-attack window worth classifying
      this.pitchN = (bass ? 4096 : 2048) * sc;          // YIN buffer
      this.pitchWin = (bass ? 1536 : 1024) * sc;        // YIN integration window (newest samples)
      this.pitchRange = bass ? [28, 650] : [70, 1400];
      this.chromaRange = bass ? [30, 2500] : [70, 5000];
      this.noteRange = bass ? [23, 67] : [38, 88];      // candidate fundamentals (MIDI)
      this.ringN = Math.max(this.chordN, this.pitchN, 2048 * sc);
      this.ring = new Float32Array(this.ringN);
      this.w = 0;
      this.sinceHop = 0;
      this.samples = 0;

      this.fftC = makeFFT(this.chordN);
      this.cRe = new Float64Array(this.chordN);
      this.cIm = new Float64Array(this.chordN);
      this.win = hann(this.chordN);
      this.magDb = new Float64Array(this.chordN / 2 + 1);
      this.pkF = new Float64Array(400); this.pkA = new Float64Array(400); this.pkR = new Float64Array(400);

      // new-note detector: a short spectrum every hop, 150 Hz to 5 kHz, against its last 12 hops (~250 ms)
      this.nvN = 2048 * sc;
      this.fftN = makeFFT(this.nvN);
      this.nvWin = hann(this.nvN);
      this.nvRe = new Float64Array(this.nvN); this.nvIm = new Float64Array(this.nvN);
      this.nvK0 = Math.floor(150 * this.nvN / sr); this.nvK1 = Math.ceil(5000 * this.nvN / sr);
      this.nvHist = Array.from({ length: 12 }, () => new Float64Array(this.nvK1 - this.nvK0 + 1).fill(-200));
      this.nvCur = new Float64Array(this.nvK1 - this.nvK0 + 1);

      const N = this.pitchN;
      this.fftP = makeFFT(N);
      this.pX = new Float64Array(N);
      this.aRe = new Float64Array(N); this.aIm = new Float64Array(N);
      this.bRe = new Float64Array(N); this.bIm = new Float64Array(N);
      this.prefix = new Float64Array(N + 1);
      this.cmnd = new Float64Array(N + 2);

      this.templates = buildTemplates(this.opts);
      this.noiseRef = this.opts.noiseRefDb;
      this.floorIdx = 0;
      this._resetState();
      this._ready = true;
    }

    _resetState() {
      this.levelDb = -120; this.noiseDb = -120; this.gate = -60; this.calib = null; this.noiseTrack = null;
      this.dbHist = [-120, -120, -120]; this.eHist = []; this.hfHist = [-120, -120, -120];
      this.quietRun = 0;
      this.onset = null; this.lastOnsetT = -10; this.onsetCount = 0;
      this.lastFireT = -10;
      this.votes = [];
      this.learning = null;
      this.capturing = null;
      this.noteArm = null;
      this.lastChord = null;
      this.motion = [];
      if (this.nvHist) { for (const h of this.nvHist) h.fill(-200); this.nvAt = 0; }
      this._resetGliss();
      this.monitor = { t: 0, levelDb: -120, gateDb: -60, midi: null, chroma: null, chord: null, cmdScores: {}, candidate: null, holdFrac: 0, hint: null };
    }
    _resetGliss() {
      this.ph = []; this.lastMidi = null; this.prevM = null; this.unvoiced = 0; this.curMidi = null;
      const fresh = () => ({ anchorY: null, anchorT: 0, peakY: 0, dwellY: 0, dwellT: 0, done: false });
      this.trk = { glissUp: fresh(), glissDown: fresh() };
    }

    // Feed mono samples (any block length). Returns the events produced.
    process(x) {
      const events = [];
      const ring = this.ring, N = this.ringN, hop = this.hop;
      for (let i = 0; i < x.length; i++) {
        ring[this.w] = x[i];
        if (++this.w === N) this.w = 0;
        if (++this.sinceHop === hop) {
          this.sinceHop = 0;
          this.samples += hop;
          this._hop(events);
        }
      }
      return events;
    }

    _latest(dst, n, win) {
      let r = this.w - n; if (r < 0) r += this.ringN;
      const ring = this.ring, N = this.ringN;
      if (win) for (let i = 0; i < n; i++) { dst[i] = ring[r] * win[i]; if (++r === N) r = 0; }
      else for (let i = 0; i < n; i++) { dst[i] = ring[r]; if (++r === N) r = 0; }
    }

    _hop(events) {
      const o = this.opts, t = this.samples / this.sr, hopN = this.hop;

      // ---- level, adaptive gate (3-second minimum statistics) ----
      let e = 0, d = 0, r = this.w - hopN; if (r < 0) r += this.ringN;
      let prev = this.ring[r === 0 ? this.ringN - 1 : r - 1];
      for (let i = 0; i < hopN; i++) { const s = this.ring[r]; e += s * s; d += (s - prev) * (s - prev); prev = s; if (++r === this.ringN) r = 0; }
      const db = Math.max(-120, 10 * Math.log10(e / hopN + 1e-15));
      const hfDb = Math.max(-120, 10 * Math.log10(d / hopN + 1e-15));
      const attack = hfDb - Math.max(this.hfHist[0], this.hfHist[1], this.hfHist[2]) >= 6;
      this.hfHist[0] = this.hfHist[1]; this.hfHist[1] = this.hfHist[2]; this.hfHist[2] = hfDb;
      // Noise floor: drops at once to any quieter moment, creeps up by at most 0.25 dB/s, so minutes of
      // nonstop playing can't drag it into the music. Digital silence (start-up, muted input) is ignored.
      if (db > -100) {
        if (this.noiseTrack === null || db < this.noiseTrack) this.noiseTrack = db;
        else this.noiseTrack += 0.25 * this.hopSec;
      }
      const floorDb = this.noiseTrack === null ? -90 : this.noiseTrack;
      this.noiseDb = floorDb;
      // That floor is what you hear while touching the strings; a passive bass hums louder with hands off,
      // so the measured hands-off level (calibrate) keeps the gate above that hum as well.
      let auto = floorDb + 10;
      if (this.noiseRef != null) auto = Math.max(auto, this.noiseRef + 6);
      const gate = o.gateDb != null ? o.gateDb : Math.min(-25, Math.max(-72, auto));
      this.gate = gate; this.levelDb = db;
      const loud = db > gate;
      if (this.calib) this._calibFrame(t, db, events);

      // ---- onset: energy jump. Strings struck within 200 ms of an unused onset join it (a strum). ----
      // measured against the loudest of the last three hops: low chords beat, and their hop levels wobble
      // by a few dB without anything being struck
      const prevMax = Math.max(this.dbHist[0], this.dbHist[1], this.dbHist[2]);
      if (loud && (db - prevMax >= 4.5 || attack) && t - this.lastOnsetT > 0.08) {
        const prev = this.onset;
        if (!(prev && !prev.fired && t - prev.t < 0.2)) {
          this.onset = { t, preQuiet: this.quietRun, fired: false, id: ++this.onsetCount, lastNew: t, lateAt: null };
          this._resetGliss();
          this.motion = [];
          events.push({ type: 'onset', t, preQuietMs: Math.round(this.quietRun * 1000) });
        }
        this.lastOnsetT = t;
      }
      // a note struck after the strum: the strings of a strum follow each other within strumGapMs, so a note that
      // turns up later than that after the last of them was played on its own, and can't make a chord with what's
      // ringing. While the window still holds the pluck's click nothing can be told apart: that much counts as
      // the strum, and its strings are judged from there.
      const on1 = this.onset, clickSec = this.nvN / this.sr - 1e-6;
      const click = !!on1 && t - on1.t < clickSec;
      const fresh = this._newNotes(loud, click);
      if (on1 && !on1.fired && on1.lateAt == null && !click && fresh >= o.newNoteBins) {
        if (t - Math.max(on1.lastNew, on1.t + clickSec) <= o.strumGapMs / 1000) on1.lastNew = t;
        else on1.lateAt = t;
      }
      this.monitor.newBins = fresh;

      // energy trend over 2-hop blocks (~43 ms): a single hop holds only about one cycle of a low bass note,
      // so hop-to-hop levels wobble by a few dB even while a note simply decays
      const eh = this.eHist; eh.unshift(e / hopN + 1e-15); eh.length = 4;
      const rise = eh[3] === undefined ? 0 : 10 * Math.log10((eh[0] + eh[1]) / (eh[2] + eh[3]));
      this.dbHist[0] = this.dbHist[1]; this.dbHist[1] = this.dbHist[2]; this.dbHist[2] = db;
      this.quietRun = loud ? 0 : this.quietRun + this.hopSec;

      // ---- detectors ----
      const pitch = loud ? this._pitch() : null;
      this._glissFrame(t, pitch, events, attack ? 99 : rise);
      if (this.noteArm) this._noteFrame(t, pitch, events);
      this._chordFrame(t, loud ? this._chroma(t) : null, events);

      const m = this.monitor;
      m.t = t; m.levelDb = db; m.gateDb = gate; m.midi = this.curMidi;
      m.onsetAgeMs = this.onset ? Math.round((t - this.onset.t) * 1000) : null;
      m.learning = this.learning ? this.learning.cls : null;
      m.capturing = !!this.capturing;
      m.noteArmed = this.noteArm ? Math.max(0, this.noteArm.until - t) : 0;
    }

    _calibFrame(t, db, events) {
      const c = this.calib;
      if (db > -100) c.levels.push(db);
      if (t < c.until) return;
      this.calib = null;
      if (c.levels.length < 10) { events.push({ type: 'calibrateFailed', reason: 'silent', t }); return; }
      const L = c.levels.slice().sort((a, b) => a - b);
      const p10 = L[Math.floor(0.1 * (L.length - 1))], p90 = L[Math.floor(0.9 * (L.length - 1))];
      if (this.onsetCount > c.onsets || p90 - p10 > 15) { events.push({ type: 'calibrateFailed', reason: 'playing', t }); return; }
      this.noiseRef = p90;
      this.opts.noiseRefDb = p90;
      events.push({ type: 'calibrated', t, noiseDb: +p90.toFixed(1) });
    }

    // --------------------------------------------------------- new notes
    // How many spectral bins (150 Hz-5 kHz) just rose newNoteDb above anything they held in the last 12 hops:
    // the partials of a note that has only now been struck. A ringing note only fades, and two close notes
    // beating rise and fall within what the bins have already held.
    _newNotes(loud, keepOut) {
      const N = this.nvN, re = this.nvRe, im = this.nvIm, cur = this.nvCur, k0 = this.nvK0, n = cur.length;
      this._latest(re, N, this.nvWin);
      im.fill(0);
      this.fftN.forward(re, im);
      let mx = -200;
      for (let j = 0; j < n; j++) { const k = k0 + j, v = 10 * Math.log10(re[k] * re[k] + im[k] * im[k] + 1e-20); cur[j] = v; if (v > mx) mx = v; }
      let cnt = 0;
      if (loud) {
        const H = this.nvHist, floor = mx - 45, need = this.opts.newNoteDb;
        for (let j = 0; j < n; j++) {
          const v = cur[j];
          if (v < floor) continue;
          let past = -200;
          for (let h = 0; h < H.length; h++) if (H[h][j] > past) past = H[h][j];
          if (v > past + need) cnt++;
        }
      }
      // while the window still holds the pluck's click (broadband noise) it isn't remembered: it would hide
      // the partials of a soft note struck soon after
      if (!keepOut) { this.nvHist[this.nvAt].set(cur); this.nvAt = (this.nvAt + 1) % this.nvHist.length; }
      return cnt;
    }

    // ------------------------------------------------------------- pitch
    _pitch() {
      const N = this.pitchN, W = this.pitchWin, sr = this.sr;
      const x = this.pX;
      // newest sample first, so the integration window covers the most recent audio
      let r = this.w - 1;
      for (let i = 0; i < N; i++) { if (r < 0) r += this.ringN; x[i] = this.ring[r]; r--; }
      let mean = 0; for (let i = 0; i < N; i++) mean += x[i];
      mean /= N; for (let i = 0; i < N; i++) x[i] -= mean;

      // r(tau) = sum_{j<W} x[j] x[j+tau] via FFT cross-correlation (valid for tau <= N - W)
      const aRe = this.aRe, aIm = this.aIm, bRe = this.bRe, bIm = this.bIm;
      for (let i = 0; i < N; i++) { aRe[i] = i < W ? x[i] : 0; aIm[i] = 0; bRe[i] = x[i]; bIm[i] = 0; }
      this.fftP.forward(aRe, aIm);
      this.fftP.forward(bRe, bIm);
      for (let k = 0; k < N; k++) {
        const re = aRe[k] * bRe[k] + aIm[k] * bIm[k];
        const im = aRe[k] * bIm[k] - aIm[k] * bRe[k];
        aRe[k] = re; aIm[k] = im;
      }
      this.fftP.inverse(aRe, aIm);

      const P = this.prefix; P[0] = 0;
      for (let i = 0; i < N; i++) P[i + 1] = P[i] + x[i] * x[i];
      const E0 = P[W];
      if (E0 < 1e-10) return null;
      const tauMin = Math.max(2, Math.floor(sr / this.pitchRange[1]));
      const tauMax = Math.min(N - W - 2, Math.ceil(sr / this.pitchRange[0]));
      const d = this.cmnd;
      d[0] = 1;
      let run = 0;
      for (let tau = 1; tau <= tauMax + 1; tau++) {
        const diff = Math.max(0, E0 + (P[tau + W] - P[tau]) - 2 * aRe[tau]);
        run += diff;
        d[tau] = run > 0 ? diff * tau / run : 1;
      }
      let tau = -1;
      for (let k = tauMin; k <= tauMax; k++) {
        if (d[k] < 0.15) {
          while (k + 1 <= tauMax && d[k + 1] < d[k]) k++;
          tau = k; break;
        }
      }
      if (tau < 0) {
        let mi = tauMin;
        for (let k = tauMin; k <= tauMax; k++) if (d[k] < d[mi]) mi = k;
        if (d[mi] > 0.45) return null;
        tau = mi;
      }
      const a = d[tau - 1], b = d[tau], c = d[tau + 1];
      const den = a - 2 * b + c;
      const shift = den > 1e-12 ? Math.max(-1, Math.min(1, 0.5 * (a - c) / den)) : 0;
      const f = sr / (tau + shift);
      return { f, midi: 69 + 12 * Math.log2(f / this.opts.refA4), conf: 1 - b };
    }

    // ------------------------------------------------------------ chroma
    // Spectrum -> peaks -> notes (harmonic sieve with iterative cancellation) -> note-based chroma.
    // Working from notes instead of raw partials is what separates G-A-D (sus2) from a G+A double stop,
    // whose third harmonic of G also lands on D.
    _chroma(t) {
      const N = this.chordN, sr = this.sr, o = this.opts;
      const re = this.cRe, im = this.cIm;
      // Onset-aware window: after a strum, analyse only what follows the pick attack
      // (the click is broadband and invents notes), growing back to the full window.
      let L = N;
      if (this.onset) {
        const since = Math.round((t - this.onset.t - 0.025) * sr);
        if (since < N) L = since;
      }
      if (L < this.minChordN) return null;
      if (L === N) this._latest(re, N, this.win);
      else {
        this._latest(re, L, null);
        for (let i = 0; i < L; i++) re[i] *= 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (L - 1));
        re.fill(0, L);
      }
      im.fill(0);
      this.fftC.forward(re, im);
      const kLo = Math.max(6, Math.floor(this.chromaRange[0] * N / sr));
      const kHi = Math.min(N / 2 - 6, Math.ceil(this.chromaRange[1] * N / sr));
      const mag = this.magDb;
      let maxDb = -Infinity;
      for (let k = kLo - 4; k <= kHi + 4; k++) {
        const v = 10 * Math.log10(re[k] * re[k] + im[k] * im[k] + 1e-20);
        mag[k] = v;
        if (k >= kLo && k <= kHi && v > maxDb) maxDb = v;
      }
      const floor = maxDb - o.dynRangeDb;
      const pf = this.pkF, pa = this.pkA;
      let np = 0;
      for (let k = kLo; k <= kHi && np < pf.length; k++) {
        const v = mag[k];
        if (v <= floor || v <= mag[k - 1] || v < mag[k + 1]) continue;
        let side = false; // Hann side lobe of a much louder neighbour?
        for (let j = 2; j <= 4; j++) if (mag[k - j] > v + 22 || mag[k + j] > v + 22) { side = true; break; }
        if (side) continue;
        const a = mag[k - 1], c = mag[k + 1], den = a - 2 * v + c;
        const p = den < 0 ? 0.5 * (a - c) / den : 0;
        const peakDb = v - 0.25 * (a - c) * p;
        pf[np] = (k + p) * sr / N;
        pa[np] = Math.pow(10, (peakDb - maxDb) / 40); // square-root compressed amplitude, loudest = 1
        np++;
      }
      this.lastNp = np; // the peaks stay in pkF/pkA until the next hop (the voicing matcher looks at them)
      const notes = this._estimateNotes(np);
      const chroma = new Float64Array(12);
      let lowest = null;
      for (const nt of notes) {
        const pc = nt.midi % 12;
        if (nt.w > chroma[pc]) chroma[pc] = nt.w;
        if (lowest === null || nt.midi < lowest) lowest = nt.midi;
      }
      return { chroma, notes, lowest, L };
    }

    // strongest remaining peak within +/- tol cents of f, or -1
    _match(np, f, tol) {
      const pf = this.pkF, rem = this.pkR;
      const lo = f * Math.pow(2, -tol / 1200), hi = f * Math.pow(2, tol / 1200);
      let a = 0, b = np;
      while (a < b) { const m = (a + b) >> 1; if (pf[m] < lo) a = m + 1; else b = m; }
      let best = -1, bw = 0;
      for (let i = a; i < np && pf[i] <= hi; i++) if (rem[i] > bw) { bw = rem[i]; best = i; }
      return best;
    }

    _estimateNotes(np) {
      const rem = this.pkR;
      for (let i = 0; i < np; i++) rem[i] = this.pkA[i];
      const ref = this.opts.refA4, fMax = this.chromaRange[1], H = 12;
      const [nLo, nHi] = this.noteRange;
      const idx = new Int32Array(H + 1), amp = new Float64Array(H + 1);
      const tolFor = (h) => Math.min(45, 30 + 2 * h);
      const notes = [];
      let first = 0;
      for (let iter = 0; iter < 6; iter++) {
        let best = null;
        for (let n = nLo; n <= nHi; n++) {
          const f0 = ref * Math.pow(2, (n - 69) / 12);
          const i1 = this._match(np, f0, 40);
          if (i1 < 0) continue; // a real fundamental peak, or subharmonics "explain" whole chords
          const i2 = this._match(np, 2 * f0, 40);
          let s = 0, top = 0;
          for (let h = 1; h <= H; h++) {
            const fh = h * f0; if (fh > fMax) break;
            const i = h === 1 ? i1 : h === 2 ? i2 : this._match(np, fh, tolFor(h));
            if (i < 0) continue;
            s += rem[i] / Math.sqrt(h);
            if (h <= 4 && rem[i] > top) top = rem[i];
          }
          // fundamental far too weak next to its own partials: a stray peak, not a note. Kept loose, because a
          // low root's partials include louder notes above it (an octave or a fifth up) in most voicings.
          if (rem[i1] < 0.15 * top) continue;
          if (!best || s > best.s) best = { midi: n, s, f0, cents: 1200 * Math.log2(this.pkF[i1] / f0) };
        }
        if (!best || best.s <= 1e-6) break;
        if (iter === 0) first = best.s;
        else if (best.s < this.opts.noteFloor * first) break;
        let nh = 0;
        for (let h = 1; h <= H; h++) {
          const fh = h * best.f0; if (fh > fMax) break;
          const i = this._match(np, fh, tolFor(h));
          idx[h] = i; amp[h] = i >= 0 ? rem[i] : 0; nh = h;
        }
        for (let h = 1; h <= nh; h++) {
          const i = idx[h]; if (i < 0) continue;
          let sum = amp[h], cnt = 1;
          if (h > 1) { sum += amp[h - 1]; cnt++; }
          if (h < nh) { sum += amp[h + 1]; cnt++; }
          const take = Math.max(sum / cnt, this.opts.cancelMin * amp[h]);
          rem[i] = Math.max(0, rem[i] - take);
        }
        notes.push({ midi: best.midi, w: Math.sqrt(best.s / first), cents: best.cents });
      }
      // A peak below the lowest note found can't be a partial of any note found (partials only go up).
      // With its own octave partial present, it is a quieter bass note: bright pickups and picks leave the
      // lowest string's fundamental weak, and its upper partials were already credited to the notes above.
      if (notes.length) {
        let lowF = Infinity;
        for (const nt of notes) lowF = Math.min(lowF, ref * Math.pow(2, (nt.midi - 69) / 12));
        const pf = this.pkF, pa = this.pkA;
        for (let i = 0; i < np && pf[i] < lowF * 0.97; i++) {
          if (pa[i] < 0.15) continue;
          const midi = 69 + 12 * Math.log2(pf[i] / ref), n = Math.round(midi);
          if (Math.abs(midi - n) > 0.35 || n < nLo) continue;
          const f0 = ref * Math.pow(2, (n - 69) / 12);
          let oct = 0;
          for (let j = i + 1; j < np && pf[j] <= 2 * f0 * 1.025; j++) if (pf[j] >= 2 * f0 / 1.025) oct = Math.max(oct, pa[j]);
          if (oct < 0.2) continue;
          notes.push({ midi: n, w: 0.65, cents: 100 * (midi - n) });
          lowF = f0;
        }
      }
      return notes;
    }

    // Dominant sus heard from the bass up: the lowest note is the root, the chord has its b7 and its 4th
    // and/or 9th, and no 3rd. F/G (G F A C), C/D, G7sus4 (G C D F), Dm7/G and a G-C-F quartal stack all pass;
    // F(add9) (same pitch classes as F/G, F in the bass), plain sus2/sus4 triads and G9 (has B) do not.
    // A chord made a trigger in place of a built-in one has to be played whole: each of its notes heard as a
    // note at least half as loud as the loudest. Overtones can stand in for a missing note well enough to win
    // the correlation (B D F's D rings an A, so it looks like B D F A), and a trigger chord would then fire on
    // a smaller chord inside it; so a note exactly where a lower note's 3rd, 5th, 6th or 7th harmonic falls
    // counts only when it rings as loud as a played note. The built-in chords keep their own tuning, and a
    // taught shape is trusted.
    _whole(c, b) {
      if (CHORD_GESTURES.includes(b.cls) || b.learned) return true;
      const ns = c.notes;
      const real = (n) => n.w >= 0.75 || !ns.some((d) => [19, 28, 31, 34].includes(n.midi - d.midi));
      for (const iv of b.set) {
        const pc = (b.root + iv) % 12;
        if (!ns.some((n) => ((n.midi % 12) + 12) % 12 === pc && n.w >= 0.5 && real(n))) return false;
      }
      return true;
    }
    _susCheck(c) {
      const notes = c.notes;
      if (!notes.length) return null;
      let bass = notes[0];
      for (const n of notes) if (n.midi < bass.midi) bass = n;
      const R = ((bass.midi % 12) + 12) % 12;
      // Everything hangs on the bass note, and a note a whole step below it (an open Csus2's C under its D)
      // merges into it until the window is long enough to separate them; wait for that (at most 200 ms).
      const fb = this.opts.refA4 * Math.pow(2, (bass.midi - 69) / 12);
      if (c.L / this.sr < Math.min(0.2, 2.2 / (fb * 0.109))) return null;
      let b7 = 0, p4 = 0, n9 = 0, third = 0, other = 0;
      for (const n of notes) {
        const rel = (((n.midi - bass.midi) % 12) + 12) % 12;
        // the bass's own 7th harmonic sits 2 octaves + a flat-ish b7 above it (about -31 cents): not a played b7
        const partial7 = rel === 10 && n.midi - bass.midi >= 34 && n.cents - bass.cents < -18;
        if (rel === 10 && !partial7 && n.w >= 0.6) b7 = Math.max(b7, n.w);
        else if (rel === 5) p4 = Math.max(p4, n.w);
        else if (rel === 2) n9 = Math.max(n9, n.w);
        else if (rel === 3 || rel === 4) third = Math.max(third, n.w);
        else if (rel === 1 || rel === 6 || rel === 8 || rel === 11) other = Math.max(other, n.w);
      }
      // weak stray notes (leftover partials) are tolerated; a real 3rd is as loud as the other tones
      let ok = notes.length >= 3 && b7 > 0 && (p4 > 0 || n9 > 0) && third < 0.65 && other < 0.75;
      let learned = false;
      const T = this.learned.sus;
      if (!ok && T) {
        const v = centerNorm(c.chroma);
        if (v) {
          const rel = new Float64Array(12);
          for (let k = 0; k < 12; k++) rel[k] = v[(k + R) % 12];
          if (dot12(rel, T) >= 0.9) { ok = true; learned = true; }
        }
      }
      if (!ok) return null;
      const name = b7 && n9 && p4 ? PC[(R + 10) % 12] + '/' + PC[R] : b7 && p4 ? PC[R] + '7sus4' : b7 && n9 ? PC[R] + '9sus' : PC[R] + 'sus';
      return { root: R, name, learned };
    }

    // One of your voicings, played exactly: every picked note at its interval above the bass and nothing
    // else that is clearly played. Leftover partials of the voicing's own notes (an octave, a twelfth or two
    // octaves up) may show up weakly. The same chord voiced differently (another inversion, spread or
    // doubling) doesn't match.
    _voicingMatch(c) {
      if (!this.voicings.length || !c || !c.notes.length) return null;
      const ns = c.notes.filter((n) => n.w >= 0.3);
      if (ns.length < 2) return null;
      let bass = ns[0].midi;
      for (const n of ns) if (n.midi < bass) bass = n.midi;
      const rel = new Map();
      for (const n of ns) { const i = n.midi - bass; rel.set(i, Math.max(rel.get(i) || 0, n.w)); }
      let best = null;
      for (const v of this.voicings) {
        if (v.fixed && bass !== v.notes[0]) continue;
        if (!v.iv.every((i) => rel.has(i))) continue;
        let ok = true;
        for (const [i, w] of rel) {
          if (v.iv.includes(i)) continue;
          const partial = v.iv.some((j) => i - j === 12 || i - j === 19 || i - j === 24);
          if (w >= (partial ? 0.85 : 0.6)) { ok = false; break; }
        }
        if (ok && this._octaveDoubt(bass, v, ns)) ok = false;
        if (ok && (!best || v.iv.length > best.iv.length)) best = v;
      }
      if (!best) return null;
      // Low notes a step or two apart only separate once the window is long enough; until then one can show
      // up an octave high and fake another voicing (E♭ F B♭ read as E♭ B♭ F). Wait for that window, and
      // meanwhile don't let a built-in chord gesture fire on this strum either.
      const fb = this.opts.refA4 * Math.pow(2, (bass - 69) / 12);
      return { v: best, sure: c.L / this.sr >= Math.min(0.25, 2.2 / (fb * 0.109)) };
    }
    // A note whose fundamental is weak next to its own partials is reported an octave high, so B♭ D F A can
    // read as B♭ F A D. If a voicing note has an unexplained spectral peak an octave below it (not a voicing
    // note, not a partial of a lower note), it may really be that lower note: don't trust the match.
    _octaveDoubt(bass, v, ns) {
      const ref = this.opts.refA4, pf = this.pkF, np = this.lastNp || 0;
      for (const i of v.iv) {
        if (i < 12 || v.iv.includes(i - 12)) continue;
        const m = bass + i - 12;
        if (ns.some((d) => [12, 19, 24, 28, 31, 34, 36].includes(m - d.midi))) continue;
        const f = ref * Math.pow(2, (m - 69) / 12), lo = f * Math.pow(2, -40 / 1200), hi = f * Math.pow(2, 40 / 1200);
        for (let k = 0; k < np; k++) if (pf[k] >= lo && pf[k] <= hi) return true;
      }
      return false;
    }

    // After armNote(): the next pluck's pitch class, from frames where the pitch tracker is sure of it.
    _noteFrame(t, p, events) {
      const a = this.noteArm, on = this.onset;
      if (on && on.id !== a.startOnset && on.t >= a.armT - 0.01) {
        if (a.onsetId !== on.id) { a.onsetId = on.id; a.midis = []; }
        const age = t - on.t;
        if (age >= 0.03 && age <= 0.4 && p && p.conf >= 0.75) a.midis.push(p.midi);
        if (a.midis.length >= 4) {
          const pcs = a.midis.map((m) => ((Math.round(m) % 12) + 12) % 12), cnt = new Array(12).fill(0);
          for (const pc of pcs) cnt[pc]++;
          let pc = 0;
          for (let k = 1; k < 12; k++) if (cnt[k] > cnt[pc]) pc = k;
          if (cnt[pc] >= 0.75 * pcs.length) {
            const ms = a.midis.filter((m, i) => pcs[i] === pc).sort((x, y) => x - y);
            this.noteArm = null;
            on.fired = true; on.firedGesture = 'note'; // this pluck does nothing else
            events.push({ type: 'note', t, pc, midi: Math.round(ms[ms.length >> 1]) });
            return;
          }
          if (a.midis.length > 10) a.midis = a.midis.slice(-6);
        }
        if (age <= 0.4) return; // still deciding on this pluck
      }
      if (t > a.until) { this.noteArm = null; events.push({ type: 'noteTimeout', t }); }
    }

    _captureFrame(t, c, events) {
      const C = this.capturing, on = this.onset;
      if (!on || on.t < C.startT) return;
      if (C.onsetId === null) C.onsetId = on.id;
      if (on.id !== C.onsetId) { C.onsetId = on.id; C.frames = 0; C.counts.clear(); } // restruck: start over
      if (t - on.t < 0.12) return;
      if (c && c.notes.length) {
        C.frames++;
        for (const n of c.notes) if (n.w >= 0.3) {
          const k = C.counts.get(n.midi) || { n: 0, w: 0 };
          k.n++; k.w += n.w; C.counts.set(n.midi, k);
        }
      }
      if (!(t - on.t > 1.2 || C.frames >= 40 || (!c && C.frames >= 8))) return;
      this.capturing = null;
      on.fired = true; // capturing must not also trigger an action
      let notes = [...C.counts].filter(([, k]) => k.n >= 0.5 * C.frames).sort((a, b) => a[0] - b[0]);
      // an octave, twelfth or two octaves above a lower note is usually its partial; keep it only if it rang loud
      notes = notes.filter(([m, k]) => !notes.some(([d]) => [12, 19, 24].includes(m - d)) || k.w / k.n >= 0.6).map(([m]) => m);
      if (C.frames < 5 || notes.length < 1) events.push({ type: 'captureFailed', t });
      else events.push({ type: 'captured', t, notes });
    }

    _classify(raw) {
      const v = centerNorm(raw);
      if (!v) return null;
      const by = {};
      for (const T of this.templates) {
        const s = dot12(v, T.v);
        const b = by[T.cls];
        if (!b || s > b.score) by[T.cls] = { cls: T.cls, cmd: T.cmd, score: s, root: T.root, set: T.set };
      }
      for (const [cls, L] of Object.entries(this.learned)) {
        if (!L || !by[cls]) continue;
        const s = dot12(v, L);
        if (s > by[cls].score) by[cls] = Object.assign({}, by[cls], { score: s, learned: true });
      }
      let best = null;
      for (const b of Object.values(by)) if (!best || b.score > best.score) best = b;
      let second = -1;
      for (const b of Object.values(by)) if (b !== best && b.score > second) second = b.score;
      return { v, best, margin: best.score - second, by };
    }

    // ------------------------------------------------------------- chords
    _chordFrame(t, c, events) {
      const o = this.opts, m = this.monitor;
      let cls = null, info = null;
      // a confidently tracked pitch that moved inside the analysis window means a slide or a melodic
      // step, and the window then holds two neighbouring notes that were never played together
      let moving = false;
      if (this.motion.length > 1) {
        let lo = Infinity, hi = -Infinity;
        for (const q of this.motion) { if (q.t < t - this.chordN / this.sr) continue; if (q.m < lo) lo = q.m; if (q.m > hi) hi = q.m; }
        moving = hi - lo > 0.7;
      }
      let sus = null, mine = null;
      if (c && c.notes.length) {
        info = this._classify(c.chroma);
        sus = this.opts.commands.includes('sus') ? this._susCheck(c) : null;
        const vm = this._voicingMatch(c);
        mine = vm && vm.v;
        if (!moving) {
          if (vm) cls = vm.sure ? 'v:' + mine.id : null; // one of your voicings: more specific than any built-in chord
          else if (sus) cls = 'sus';
          else if (info && info.best.cmd && info.best.score >= o.threshold && info.margin >= o.margin && this._whole(c, info.best)) cls = info.best.cls;
        }
      }
      this.monitor.moving = moving;
      // monitor
      if (info) {
        let mx = 0; for (let i = 0; i < 12; i++) if (c.chroma[i] > mx) mx = c.chroma[i];
        m.chroma = Array.from(c.chroma, (x) => (mx > 0 ? x / mx : 0));
        m.chord = mine
          ? { cls: 'v:' + mine.id, cmd: true, name: mine.name || 'your voicing', score: 1, margin: 1, learned: false, voicing: mine.id }
          : sus
          ? { cls: 'sus', cmd: true, name: sus.name, score: 1, margin: 1, learned: sus.learned }
          : { cls: info.best.cls, cmd: info.best.cmd, name: chordName(info.best, c.lowest), score: info.best.score, margin: info.margin, learned: !!info.best.learned };
        m.notes = c.notes.map((nt) => nt.midi).sort((a, b) => a - b);
        m.cmdScores = {};
        for (const k of this.opts.commands) if (k !== 'sus') m.cmdScores[k] = info.by[k] ? info.by[k].score : 0;
        m.cmdScores.sus = sus ? 1 : 0;
      } else {
        m.chroma = null; m.chord = null; m.cmdScores = {}; m.notes = null;
      }
      m.candidate = cls;

      this.votes.push({ t, cls });
      while (this.votes.length && this.votes[0].t < t - 2) this.votes.shift();

      if (this.learning) { this._learnFrame(t, c, info, events); m.holdFrac = 0; return; }
      if (this.capturing) { this._captureFrame(t, c, events); m.holdFrac = 0; return; }

      const on = this.onset;
      // What a pluck sounds like is settled in its first 150 ms of analysis. Two or more new pitch classes
      // after that mean another chord was strummed into it (without a clear energy jump): a stale pluck.
      if (on && c && c.notes.length && !moving) {
        const strong = c.notes.filter((nt) => nt.w >= 0.65);
        const pcs = strong.map((nt) => nt.midi % 12);
        const low = c.lowest;
        if (on.seenUntil === undefined) { on.seen = new Set(pcs); on.seenUntil = t + 0.15; on.seenLow = low; }
        else if (t <= on.seenUntil) { pcs.forEach((pc) => on.seen.add(pc)); if (low < on.seenLow) on.seenLow = low; }
        else if (!on.stale) {
          const fresh = pcs.filter((pc) => !on.seen.has(pc)).length;
          // ...or a new, lower bass note: a different chord struck as the old one was cut off
          const newBass = low < on.seenLow && !on.seen.has(low % 12);
          if (fresh >= 2 || newBass) on.stale = true;
        }
      }
      m.hint = null; m.holdFrac = 0;
      if (!cls) return;
      if (mine ? !mine.enabled : o.enabled[cls] === false) { m.hint = 'unmapped'; return; }
      if (on && on.fired) { m.hint = on.firedGesture === cls ? 'sent' : 'not a fresh strum'; return; }
      // recognised long after its pluck = probably a later chord strummed into the ringing one, without
      // a clear energy jump; don't let it inherit the first pluck's silence
      if (!on || on.stale || t - on.t > 0.65) { m.hint = 'not a fresh strum'; return; }
      if (on.preQuiet * 1000 < o.quietMs) { m.hint = 'mute the strings first'; return; }
      if (on.lateAt != null) { m.hint = 'not struck together'; return; }
      const hold = o.holdMs / 1000;
      let n = 0, k = 0;
      for (const v of this.votes) if (v.t > t - hold) { n++; if (v.cls === cls) k++; }
      m.holdFrac = Math.min(1, (t - on.t) / hold) * (n ? k / n : 0);
      if (t - on.t < hold) return;
      if (n >= 3 && k >= 0.75 * n) {
        this._fire(cls, t, events, { name: m.chord.name, score: +m.chord.score.toFixed(3), margin: +m.chord.margin.toFixed(3), learned: !!m.chord.learned, voicing: mine ? mine.id : undefined });
      }
    }

    _learnFrame(t, c, info, events) {
      const L = this.learning, on = this.onset;
      if (!on || on.t < L.startT) return;
      if (L.onsetId === null) L.onsetId = on.id;
      if (t - on.t < 0.12) return;
      if (c && info) {
        if (L.cls === 'sus') {                    // stored relative to the bass, so it works in any key
          const R = ((c.lowest % 12) + 12) % 12;
          for (let i = 0; i < 12; i++) L.acc[i] += info.v[(i + R) % 12];
        } else for (let i = 0; i < 12; i++) L.acc[i] += info.v[i];
        L.n++;
      }
      const done = t - on.t > 1.3 || L.n >= 45 || (!c && L.n >= 8);
      if (!done) return;
      const cls = L.cls;
      this.learning = null;
      if (this.onset) this.onset.fired = true; // the teaching strum must not also trigger the action
      const v = L.n >= 6 ? centerNorm(L.acc) : null;
      if (!v) { events.push({ type: 'learnFailed', cls, t }); return; }
      if (cls === 'sus') { this.learned.sus = v; events.push({ type: 'learned', cls, t, frames: L.n, generic: null, rival: null, rivalCls: null }); return; }
      let generic = -1;
      for (const T of this.templates) if (T.cls === cls) generic = Math.max(generic, dot12(v, T.v));
      let rival = -1, rivalCls = null;
      for (const T of this.templates) if (T.cls !== cls) { const s = dot12(v, T.v); if (s > rival) { rival = s; rivalCls = T.cls; } }
      this.learned[cls] = v;
      events.push({ type: 'learned', cls, t, frames: L.n, generic: +generic.toFixed(3), rival: +rival.toFixed(3), rivalCls });
    }

    // ---------------------------------------------------------- glissando
    _glissFrame(t, p, events, rise) {
      const o = this.opts;
      if (!p || p.conf < 0.6) {
        this.unvoiced += this.hopSec;
        if (this.unvoiced > 0.12) this._resetGliss();  // bridge short dropouts mid-slide
        this.curMidi = null;
        return;
      }
      const gap = this.unvoiced;
      this.unvoiced = 0;
      let m = p.midi;
      if (this.lastMidi != null) {
        const d = m - this.lastMidi;
        if (Math.abs(d - 12) < 1.5) m -= 12; else if (Math.abs(d + 12) < 1.5) m += 12; // octave slip
        if (Math.abs(m - this.lastMidi) > 3 + 25 * gap) this._resetGliss();            // a different note
      }
      this.ph.push(m); if (this.ph.length > 3) this.ph.shift();
      const h = this.ph;
      const sm = h.length < 3 ? m : Math.max(Math.min(h[0], h[1]), Math.min(Math.max(h[0], h[1]), h[2]));
      this.prevM = this.lastMidi;
      this.lastMidi = m; this.curMidi = sm;
      // a very confident pitch, or one held steady for two frames, is a real single note (chord garbage jumps
      // around at lower confidence); remember it, so a slide or melodic step inside the chord window vetoes chords
      if (p.conf >= 0.9 || (p.conf >= 0.72 && this.prevM != null && Math.abs(m - this.prevM) < 0.3)) {
        this.motion.push({ t, m: sm });
        while (this.motion.length && this.motion[0].t < t - this.chordN / this.sr) this.motion.shift();
      }
      if (this.learning) return;
      const on = this.onset;
      const armed = on && !on.fired && on.preQuiet * 1000 >= o.quietMs && t - on.t < 2.5;
      // energy going up means another string was struck (a strum climbing in thirds looks like a slide
      // to a single-pitch tracker); a slide only ever loses energy
      const fresh = rise > 2.5;
      for (const [dir, name] of [[1, 'glissUp'], [-1, 'glissDown']]) {
        if (fresh) this.trk[name].anchorY = null;
        const hit = this._track(this.trk[name], dir * sm, t, p.conf);
        if (hit && armed && o.enabled[name] !== false) this._fire(name, t, events, { span: +hit.span.toFixed(1), ms: Math.round(hit.ms) });
      }
    }

    // Works in "upward" coordinates: y = +midi for glissUp, -midi for glissDown.
    _track(s, y, t, conf) {
      const o = this.opts;
      const rebase = () => { s.anchorY = y; s.anchorT = t; s.peakY = y; s.dwellY = y; s.dwellT = t; s.lastY = y; s.n = 0; s.conf = 0; s.maxStep = 0; };
      if (s.anchorY === null) { rebase(); s.done = false; return null; }
      const step = Math.abs(y - s.lastY);
      s.lastY = y;
      if (step > 2.4) { rebase(); return null; }                                // jumped: separate notes, not a slide
      if (y <= s.anchorY + 0.35) {              // sitting on (or below) the starting note
        if (y < s.anchorY) s.anchorY = y;
        s.anchorT = t; s.peakY = y; s.dwellY = y; s.dwellT = t; s.n = 0; s.conf = 0; s.maxStep = 0;
        return null;
      }
      s.n++; s.conf += conf; s.maxStep = Math.max(s.maxStep, step);
      if (y > s.peakY) s.peakY = y;
      if (s.peakY - y > 1.2) { rebase(); return null; }                       // turned around
      if (Math.abs(y - s.dwellY) >= 0.6) { s.dwellY = y; s.dwellT = t; }
      else if (t - s.dwellT > o.glissMaxDwellMs / 1000) { rebase(); return null; }   // parked on a note
      const span = y - s.anchorY, dt = t - s.anchorT;
      // a real slide passes through the pitches in between, over several confident frames, a fret or so a frame
      // (a fast hammer-on, or a new note plucked a third away, is smeared by the pitch window across two frames
      // of 1.3 semitones or more, and that once passed for a slide)
      // ...and starts within 0.8 s of its pluck (a later pitch change is a new note struck over the old one)
      const on = this.onset;
      const freshStart = on && s.anchorT - on.t <= 0.8;
      const glides = s.maxStep <= o.glissMaxStep;
      if (!s.done && freshStart && glides && span >= o.glissSpan - 0.4 && dt <= o.glissMaxMs / 1000 && s.n >= 2 && s.conf / s.n >= 0.78) {
        s.done = true; return { span, ms: dt * 1000 };
      }
      return null;
    }

    _fire(gesture, t, events, detail) {
      if (t - this.lastFireT < this.opts.cooldownMs / 1000) return;
      this.lastFireT = t;
      if (this.noteArm) { this.noteArm = null; events.push({ type: 'noteCancelled', t }); }
      if (this.onset) { this.onset.fired = true; this.onset.firedGesture = gesture; }
      events.push(Object.assign({ type: 'gesture', gesture, t }, detail));
    }
  }

  return { Engine, DEFAULTS, COMMANDS, CHORD_GESTURES, DECOYS, KINDS, GESTURES, PC, chordName, makeFFT, centerNorm };
});

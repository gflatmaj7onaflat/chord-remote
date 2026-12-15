// MuScriptor's token language (MT3's, as in muscriptor/tokenizer: MIT) and the state machine that turns
// its tokens into notes, ported from muscriptor/events.py (OpenNoteTracker) rule for rule: test/mt3.mjs
// checks the port against the Python original on the same token streams.
//
// Tokens: PAD, EOS, UNK; shift 0…1000 (10 ms steps from the chunk's start); pitch 0…127; velocity 0…1 (off,
// on); tie; program 0…129; drum 0…127. Each 5 s chunk starts with a tie prologue (the notes still sounding
// from the chunk before, as program/pitch pairs) closed by the tie token.

export const EOS = 1;
export const SHIFTS = 1001;
export const T_SHIFT = 3, T_PITCH = T_SHIFT + SHIFTS, T_VEL = T_PITCH + 128, T_TIE = T_VEL + 2, T_PROG = T_TIE + 1, T_DRUM = T_PROG + 130;
export const VOCAB = T_DRUM + 128; // 1393
export const FRAME_RATE = 100;
export const MIN_DURATION = 0.01;
export const DRUM_PROGRAM = 128;

/** A token's event: { type, value }. */
export function eventOf(tok) {
  if (tok < T_SHIFT) return { type: ['PAD', 'EOS', 'UNK'][tok] || 'UNK', value: 0 };
  if (tok < T_PITCH) return { type: 'shift', value: tok - T_SHIFT };
  if (tok < T_VEL) return { type: 'pitch', value: tok - T_PITCH };
  if (tok < T_TIE) return { type: 'velocity', value: tok - T_VEL };
  if (tok < T_PROG) return { type: 'tie', value: 0 };
  if (tok < T_DRUM) return { type: 'program', value: tok - T_PROG };
  if (tok < VOCAB) return { type: 'drum', value: tok - T_DRUM };
  return { type: 'UNK', value: 0 };
}

// MT3_FULL_PLUS: the 36 instrument groups the model conditions on and writes (as each group's first program)
export const GROUPS = [
  [0, 'acoustic_piano', [0, 1, 3, 6, 7]], [1, 'electric_piano', [2, 4, 5]], [2, 'chromatic_percussion', [8, 9, 10, 11, 12, 13, 14, 15]],
  [3, 'organ', [16, 17, 18, 19, 20, 21, 22, 23]], [4, 'acoustic_guitar', [24, 25]], [5, 'clean_electric_guitar', [26, 27, 28]],
  [6, 'distorted_electric_guitar', [29, 30, 31]], [7, 'acoustic_bass', [32, 35]], [8, 'electric_bass', [33, 34, 36, 37, 38, 39]],
  [9, 'violin', [40]], [10, 'viola', [41]], [11, 'cello', [42]], [12, 'contrabass', [43]], [13, 'orchestral_harp', [46]],
  [14, 'timpani', [47]], [15, 'string_ensemble', [48, 49, 44, 45]], [16, 'synth_strings', [50, 51]], [17, 'voice', [52, 53, 54]],
  [18, 'orchestra_hit', [55]], [19, 'trumpet', [56, 59]], [20, 'trombone', [57]], [21, 'tuba', [58]], [22, 'french_horn', [60]],
  [23, 'brass_section', [61, 62, 63]], [24, 'soprano_and_alto_sax', [64, 65]], [25, 'tenor_sax', [66]], [26, 'baritone_sax', [67]],
  [27, 'oboe', [68]], [28, 'english_horn', [69]], [29, 'bassoon', [70]], [30, 'clarinet', [71]], [31, 'flutes', [72, 73, 74, 75, 76, 77, 78, 79]],
  [32, 'synth_lead', [80, 81, 82, 83, 84, 85, 86, 87]], [33, 'synth_pad', [88, 89, 90, 91, 92, 93, 94, 95]],
  [34, 'singing_voice', [100]], [35, 'singing_voice_chorus', [101]], [36, 'drums', []],
].map(([id, name, programs]) => ({ id, name, programs, program: id === 36 ? DRUM_PROGRAM : programs[0] }));
export const DRUMS_GROUP = 36;
const BY_PROGRAM = new Map(GROUPS.filter((g) => g.programs.length).map((g) => [g.program, g]));
/** The group a decoded program belongs to (the model writes each group's first program). */
export const groupOfProgram = (p) => (p === DRUM_PROGRAM ? GROUPS[GROUPS.length - 1] : BY_PROGRAM.get(p) || null);

/** The tie prologue that declares the (program, pitch) pairs still sounding: sorted, each program once, then tie. */
export function tieSection(keys) {
  const out = [];
  let prog = null;
  for (const [program, pitch] of [...keys].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (program !== prog) { out.push(T_PROG + program); prog = program; }
    out.push(T_PITCH + pitch);
  }
  out.push(T_TIE);
  return out;
}

/** Tokens the model may not write when only these groups may appear (programs of other groups; drums unless listed). */
export function forbidden(groupIds) {
  const allow = new Set(groupIds.filter((g) => g !== DRUMS_GROUP).map((g) => GROUPS[g] && GROUPS[g].program).filter((p) => p != null));
  const drums = groupIds.includes(DRUMS_GROUP);
  const mask = new Uint8Array(VOCAB);
  for (let p = 0; p < 130; p++) if (!allow.has(p)) mask[T_PROG + p] = 1;
  if (!drums) for (let d = 0; d < 128; d++) mask[T_DRUM + d] = 1;
  return mask;
}

/**
 * The decode state machine (muscriptor's OpenNoteTracker). feed(boundary | token) returns note actions:
 * { kind: 'start' | 'end', program, pitch, time } and { kind: 'drum', pitch, time }; finish() closes the rest.
 * A boundary is { seek, next } (the chunk's start and the next chunk's, or null for the last).
 */
export class Tracker {
  constructor(frameRate = FRAME_RATE) {
    this.fr = frameRate;
    this.open = new Map(); // "program,pitch" → onset (insertion-ordered)
    this.seek = 0; this.next = null; this.startTick = 0; this.tick = 0;
    this.program = null; this.velocity = null; this.inPrologue = true; this.skipRest = false; this.tieSet = new Set(); this.started = false;
  }
  feed(item) {
    if (typeof item === 'object') {
      let actions = [];
      if (this.started && this.inPrologue) actions = this.endAll(this.seek);
      this.seek = item.seek; this.next = item.next;
      this.startTick = Math.round(item.seek * this.fr); this.tick = this.startTick;
      this.program = null; this.velocity = null; this.inPrologue = true; this.skipRest = false; this.tieSet = new Set(); this.started = true;
      return actions;
    }
    const ev = eventOf(item);
    if (this.inPrologue) {
      if (ev.type === 'tie') {
        this.inPrologue = false; this.velocity = null;
        const ended = [...this.open.keys()].filter((k) => !this.tieSet.has(k));
        for (const k of ended) this.open.delete(k);
        return ended.map((k) => end(k, this.seek));
      }
      if (ev.type === 'shift') { this.inPrologue = false; this.skipRest = true; return this.endAll(this.seek); }
      if (ev.type === 'program') this.program = ev.value;
      else if (ev.type === 'pitch' && this.program != null) this.tieSet.add(`${this.program},${ev.value}`);
      return [];
    }
    if (this.skipRest) return [];
    if (ev.type === 'shift') { if (ev.value > 0) this.tick = this.startTick + ev.value; }
    else if (ev.type === 'program') this.program = ev.value;
    else if (ev.type === 'velocity') this.velocity = ev.value;
    else if (ev.type === 'drum') {
      const time = this.tick / this.fr;
      if (this.next == null || time < this.next) return [{ kind: 'drum', pitch: ev.value, time }];
    } else if (ev.type === 'pitch') {
      if (this.program == null || this.velocity == null) return [];
      const time = this.tick / this.fr;
      if (this.next != null && time >= this.next) return [];
      const k = `${this.program},${ev.value}`, actions = [];
      if (this.open.has(k)) { this.open.delete(k); actions.push(end(k, time)); }
      if (this.velocity > 0) { this.open.set(k, time); actions.push({ kind: 'start', program: this.program, pitch: ev.value, time }); }
      return actions;
    }
    return [];
  }
  finish() {
    if (this.started && this.inPrologue) return this.endAll(this.seek);
    const out = [...this.open].map(([k, onset]) => end(k, onset + MIN_DURATION));
    this.open.clear();
    return out;
  }
  endAll(time) { const out = [...this.open.keys()].map((k) => end(k, time)); this.open.clear(); return out; }
  /** Sorted [program, pitch] pairs held open: what the next chunk's tie prologue declares. */
  openKeys() { return [...this.open.keys()].map((k) => k.split(',').map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1]); }
}
const end = (k, time) => { const [program, pitch] = k.split(',').map(Number); return { kind: 'end', program, pitch, time }; };

/** Notes from a run of actions: [{ program, pitch, t0, t1 }] and drum hits [{ pitch, t }]. */
export function collect() {
  const open = new Map(), notes = [], drums = [];
  return {
    add(actions) {
      for (const a of actions) {
        if (a.kind === 'drum') { drums.push({ pitch: a.pitch, t: a.time }); continue; }
        const k = `${a.program},${a.pitch}`;
        if (a.kind === 'end') { const n = open.get(k); if (n) { n.t1 = a.time; open.delete(k); } }
        else { const n = { program: a.program, pitch: a.pitch, t0: a.time, t1: null }; open.set(k, n); notes.push(n); }
      }
    },
    notes, drums,
  };
}

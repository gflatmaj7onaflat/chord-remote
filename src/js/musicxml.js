// Reading a score back in: MusicXML (.musicxml, .xml) or compressed MusicXML (.mxl), as MuseScore, Dorico,
// Sibelius and Finale save it. The score's measures are laid on the recording's bars in order (a pickup on
// the pickup bar, or just before the first bar), so it follows playback like a transcription does, its notes
// show in the piano roll, and it exports again as MIDI in time with the recording. The strip draws the
// file itself, a stretch of measures at a time. Needs a DOMParser (the page's; xmldom in the tests).
import { makeGrid, timeAt, TPB } from './score.js';

// ------------------------------------------------------------------ file
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** The entries of a zip archive: name → { method, data (compressed bytes), size }. */
export function zipEntries(bytes) {
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('this isn’t a readable .mxl file (no zip directory)');
  const count = u16(bytes, eocd + 10), dir = u32(bytes, eocd + 16);
  const out = new Map(), dec = new TextDecoder();
  let o = dir;
  for (let k = 0; k < count; k++) {
    if (u32(bytes, o) !== 0x02014b50) throw new Error('this .mxl file is damaged');
    const method = u16(bytes, o + 10), csize = u32(bytes, o + 20), size = u32(bytes, o + 24);
    const nl = u16(bytes, o + 28), xl = u16(bytes, o + 30), cl = u16(bytes, o + 32), local = u32(bytes, o + 42);
    const name = dec.decode(bytes.subarray(o + 46, o + 46 + nl));
    if (u32(bytes, local) === 0x04034b50) {
      const start = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
      out.set(name, { method, data: bytes.subarray(start, start + csize), size });
    }
    o += 46 + nl + xl + cl;
  }
  return out;
}
async function inflate(entry) {
  if (entry.method === 0) return entry.data;
  if (entry.method !== 8) throw new Error('this .mxl file uses a compression this app can’t read');
  const ds = new DecompressionStream('deflate-raw');
  const buf = await new Response(new Blob([entry.data]).stream().pipeThrough(ds)).arrayBuffer();
  return new Uint8Array(buf);
}
/** Text of an XML file: by its byte-order mark, else the encoding its declaration names, else UTF-8. */
export function decodeText(b) {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder('utf-8').decode(b.subarray(3));
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  const head = new TextDecoder('latin1').decode(b.subarray(0, 200));
  const m = /encoding=["']([\w.-]+)["']/i.exec(head);
  try { return new TextDecoder(m ? m[1] : 'utf-8').decode(b); } catch (e) { return new TextDecoder('utf-8').decode(b); }
}
/** The score's XML text from a .musicxml / .xml / .mxl file's bytes. */
export async function scoreText(bytes) {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4) {
    const files = zipEntries(bytes);
    let root = null;
    const c = files.get('META-INF/container.xml');
    if (c) { const m = /full-path\s*=\s*["']([^"']+)["']/.exec(decodeText(await inflate(c))); if (m) root = m[1]; }
    if (!root || !files.has(root)) root = [...files.keys()].find((n) => !/^META-INF\//i.test(n) && /\.(musicxml|xml)$/i.test(n));
    if (!root) throw new Error('this .mxl file holds no score');
    return decodeText(await inflate(files.get(root)));
  }
  return decodeText(bytes);
}

// ------------------------------------------------------------------ reading
const kids = (el, name) => { const out = []; for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 1 && (!name || c.nodeName === name)) out.push(c); return out; };
const kid = (el, name) => { for (let c = el && el.firstChild; c; c = c.nextSibling) if (c.nodeType === 1 && c.nodeName === name) return c; return null; };
const txt = (el, name) => { const k = kid(el, name); return k ? k.textContent.trim() : null; };
const num = (s, d = 0) => { const x = parseFloat(s); return Number.isFinite(x) ? x : d; };
const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Parse MusicXML text into a document (throws with a readable reason). */
export function parseXML(text, DOMParserImpl = globalThis.DOMParser) {
  const doc = new DOMParserImpl().parseFromString(text, 'application/xml');
  const err = doc.getElementsByTagName('parsererror')[0];
  if (err) throw new Error('the file isn’t well-formed MusicXML');
  const root = doc.documentElement;
  if (!root || root.nodeName === 'score-timewise') throw new Error('this score is “timewise” MusicXML: save it again as ordinary (partwise) MusicXML');
  if (root.nodeName !== 'score-partwise') throw new Error('this file isn’t a MusicXML score');
  return doc;
}

/**
 * What the score holds: { title, parts: [{ id, name, program, measures: [{ number, implicit, len (quarters the
 * time signature gives), filled (quarters the notes take), beats, beatType, notes: [{ q, dq, p (sounding
 * MIDI), tieStart, tieStop, staff, voice }] }] }], count }. Grace and cue notes don't sound and are left out.
 */
export function readScore(doc) {
  const root = doc.documentElement;
  const title = txt(kid(root, 'work'), 'work-title') || txt(root, 'movement-title') || '';
  const info = new Map();
  const pl = kid(root, 'part-list');
  for (const sp of pl ? kids(pl, 'score-part') : []) {
    const mi = kid(sp, 'midi-instrument');
    info.set(sp.getAttribute('id'), { name: txt(sp, 'part-name') || '', program: mi && txt(mi, 'midi-program') ? Math.max(0, Math.min(127, num(txt(mi, 'midi-program'), 1) - 1)) : null, drums: mi && txt(mi, 'midi-channel') === '10' });
  }
  const parts = [];
  for (const part of kids(root, 'part')) {
    const id = part.getAttribute('id'), pi = info.get(id) || { name: '', program: null };
    let divisions = 1, beats = 4, beatType = 4, transpose = 0;
    const measures = [];
    for (const m of kids(part, 'measure')) {
      let pos = 0, maxPos = 0, last = 0;
      const notes = [];
      for (const el of kids(m)) {
        const tag = el.nodeName;
        if (tag === 'attributes') {
          const dv = txt(el, 'divisions'); if (dv) divisions = Math.max(1e-6, num(dv, 1));
          const tm = kid(el, 'time');
          if (tm && txt(tm, 'beats')) { beats = String(txt(tm, 'beats')).split('+').reduce((a, x) => a + num(x, 0), 0) || 4; beatType = num(txt(tm, 'beat-type'), 4) || 4; }
          const tr = kid(el, 'transpose');
          if (tr) transpose = num(txt(tr, 'chromatic'), 0) + 12 * num(txt(tr, 'octave-change'), 0);
        } else if (tag === 'backup') pos = Math.max(0, pos - num(txt(el, 'duration'), 0));
        else if (tag === 'forward') { pos += num(txt(el, 'duration'), 0); maxPos = Math.max(maxPos, pos); }
        else if (tag === 'note') {
          const grace = !!kid(el, 'grace'), cue = !!kid(el, 'cue'), chord = !!kid(el, 'chord');
          const dur = grace ? 0 : num(txt(el, 'duration'), 0);
          const at = chord ? last : pos;
          if (!chord) { last = pos; pos += dur; maxPos = Math.max(maxPos, pos); }
          const pitch = kid(el, 'pitch');
          if (grace || cue || !pitch || kid(el, 'rest')) continue;
          const step = STEP[(txt(pitch, 'step') || 'C').toUpperCase()] ?? 0;
          const written = 12 * (num(txt(pitch, 'octave'), 4) + 1) + step + Math.round(num(txt(pitch, 'alter'), 0));
          const ties = kids(el, 'tie').map((t) => t.getAttribute('type'));
          const nots = kid(el, 'notations');
          if (nots) for (const t of kids(nots, 'tied')) ties.push(t.getAttribute('type'));
          notes.push({ q: at / divisions, dq: dur / divisions, p: written + transpose, tieStart: ties.includes('start'), tieStop: ties.includes('stop'), staff: num(txt(el, 'staff'), 1), voice: txt(el, 'voice') || '1' });
        }
      }
      measures.push({ number: m.getAttribute('number') || '', implicit: m.getAttribute('implicit') === 'yes', len: (beats * 4) / beatType, filled: maxPos / divisions, beats, beatType, notes });
    }
    parts.push({ id, name: pi.name, program: pi.program, drums: !!pi.drums, measures });
  }
  if (!parts.length) throw new Error('the score has no parts');
  return { title, parts, count: Math.max(...parts.map((p) => p.measures.length)) };
}

// ------------------------------------------------------------------ on the bars
/**
 * Lay the score's measures on the recording's bars (doc.barGrid): measure k on bar k, after a pickup that
 * goes on the recording's pickup bar when it has one, else on a bar before the first. Measures past the
 * last bar go on copies of it. Returns { grid, spans: [{ pos0, len, whole }] (where each measure's written
 * music lies, in beats on the grid, and its length in whole notes), notes: [{ t0, t1, p, part }] in
 * seconds and sounding pitch, parts: [{ name, program, notes: [{ s, e, p }] in grid beats }] }.
 */
export function layOnBars(score, bars) {
  const grid = makeGrid(bars);
  if (!grid) return null;
  const m0 = score.parts[0].measures;
  const lenOf = (k) => { const m = m0[k] || m0[m0.length - 1]; return m.len || m.filled || 4; };
  const first = m0[0];
  const pickupQ = first && (first.implicit || (first.filled > 0 && first.filled < first.len - 1e-6)) && m0.length > 1 ? Math.max(first.filled, 0.25) : 0;
  // the recording's own pickup: a first bar shorter than the next
  const gb = grid.bars;
  const docPickup = gb.length > 1 && gb[0].beats < gb[1].beats;
  if (pickupQ && !docPickup) {
    // a bar before the first, as long as the first
    const b = gb[0], L = b.t1 - b.t0;
    gb.unshift({ bt: b.bt.map((t) => t - L), lead: true });
  } else if (!pickupQ && docPickup) gb.shift();
  while (gb.length < score.count) { const l = gb[gb.length - 1], L = l.bt[l.bt.length - 1] - l.bt[0]; gb.push({ bt: l.bt.map((t) => t + L), tail: true }); }
  let b0 = 0;
  for (const b of gb) { b.beats = b.bt.length - 1; b.b0 = b0; b0 += b.beats; b.t0 = b.bt[0]; b.t1 = b.bt[b.beats]; }
  grid.beats = b0;
  const spans = [];
  for (let k = 0; k < score.count; k++) {
    const b = gb[k];
    if (k === 0 && pickupQ) {
      // the pickup's notes end the bar it's on
      const frac = docPickup ? 1 : Math.min(1, pickupQ / lenOf(1));
      spans.push({ pos0: b.b0 + b.beats * (1 - frac), len: b.beats * frac, whole: pickupQ / 4 });
    } else spans.push({ pos0: b.b0, len: b.beats, whole: lenOf(k) / 4 });
  }
  const posOf = (k, q) => { const s = spans[k]; return s.pos0 + (q / 4 / s.whole) * s.len; };
  const parts = [], notes = [];
  score.parts.forEach((part, pi) => {
    const out = [], open = new Map(); // pitch|staff|voice → note still tied on
    part.measures.forEach((m, k) => {
      if (k >= spans.length) return;
      for (const n of m.notes) {
        const s = posOf(k, n.q), e = posOf(k, n.q + n.dq), key = `${n.p}|${n.staff}|${n.voice}`;
        const held = n.tieStop ? open.get(key) : null;
        if (held && Math.abs(held.e - s) < 0.05) { held.e = e; if (!n.tieStart) open.delete(key); continue; }
        const x = { s, e, p: n.p };
        out.push(x);
        if (n.tieStart) open.set(key, x); else open.delete(key);
      }
    });
    out.sort((a, b) => a.s - b.s || a.p - b.p);
    parts.push({ name: part.name, program: part.program, drums: part.drums, notes: out });
    if (!part.drums) for (const x of out) notes.push({ t0: timeAt(grid, x.s), t1: timeAt(grid, x.e), p: x.p, part: pi });
  });
  notes.sort((a, b) => a.t0 - b.t0 || a.p - b.p);
  return { grid, spans, notes, parts };
}

// ------------------------------------------------------------------ stretches
const ATTR_ORDER = ['footnote', 'level', 'divisions', 'key', 'time', 'staves', 'part-symbol', 'instruments', 'clef', 'staff-details', 'transpose', 'directive', 'measure-style'];

/**
 * Measures from…to (indices) of a parsed score as a score of their own: earlier measures go, and the first
 * kept one gets the divisions, key, time, staves, clefs and transposition in force there. Layout hints
 * (system and page breaks) and credits go too: the strip is one line.
 */
export function sliceXML(doc, from, to, XMLSerializerImpl = globalThis.XMLSerializer) {
  const d = doc.cloneNode(true), root = d.documentElement;
  for (const c of kids(root, 'credit')) root.removeChild(c);
  const dl = kid(root, 'defaults');
  if (dl) for (const c of kids(dl, 'page-layout').concat(kids(dl, 'system-layout'))) dl.removeChild(c);
  for (const part of kids(root, 'part')) {
    const ms = kids(part, 'measure');
    const state = new Map(); // element name (clef by number) → latest element
    for (let k = 0; k < Math.min(from, ms.length); k++) {
      for (const a of kids(ms[k], 'attributes')) for (const el of kids(a)) {
        const key = el.nodeName === 'clef' || el.nodeName === 'staff-details' ? `${el.nodeName}#${el.getAttribute('number') || 1}` : el.nodeName;
        if (ATTR_ORDER.includes(el.nodeName)) state.set(key, el);
      }
    }
    ms.forEach((m, k) => { if (k < from || k > to) part.removeChild(m); });
    const firstM = ms[from];
    if (!firstM) continue;
    for (const p of kids(firstM, 'print')) firstM.removeChild(p);
    for (let k = from + 1; k <= Math.min(to, ms.length - 1); k++) for (const p of kids(ms[k], 'print')) ms[k].removeChild(p);
    if (from > 0 && state.size) {
      const have = new Set();
      const a0 = kids(firstM).find((el) => el.nodeName === 'attributes' || el.nodeName === 'note');
      if (a0 && a0.nodeName === 'attributes') for (const el of kids(a0)) have.add(el.nodeName === 'clef' ? `clef#${el.getAttribute('number') || 1}` : el.nodeName);
      const attrs = d.createElement('attributes');
      const items = [...state.entries()].filter(([key]) => !have.has(key) && !key.startsWith('directive')).map(([, el]) => el);
      items.sort((a, b) => ATTR_ORDER.indexOf(a.nodeName) - ATTR_ORDER.indexOf(b.nodeName));
      for (const el of items) attrs.appendChild(el.cloneNode(true));
      if (attrs.firstChild) firstM.insertBefore(attrs, firstM.firstChild);
    }
    // the first stretch keeps a pickup's own numbering; a later one doesn't start as a pickup
    if (from > 0) firstM.removeAttribute('implicit');
  }
  return new XMLSerializerImpl().serializeToString(d);
}

/** Notes in grid beats as ticks of the score's own (for MIDI): { on, off, p } with TPB ticks a beat. */
export const toTicks = (notes) => notes.map((n) => ({ on: Math.round(n.s * TPB), off: Math.round(n.e * TPB), p: n.p }));

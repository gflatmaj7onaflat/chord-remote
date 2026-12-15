// MuScriptor's instrument groups as parts of a score: what each is called, how it's written (the staves,
// clefs and transposition of js/score.js's presets) and where it goes in the score, voices and winds on
// top, the bass at the bottom.
import { GROUPS, DRUMS_GROUP } from '../../desktop/mt3.mjs';
import { instrument } from './score.js';

const preset = (id, over) => ({ ...instrument(id), ...over });
// written = sounding + chromatic; viola in the alto clef; the English horn in F like the horn
const VIOLA = { id: 'viola', label: 'Viola', clefs: ['C3'], range: [48, 88], single: false, program: 41 };
const EHORN = preset('horn', { id: 'ehorn', label: 'English horn', program: 69 });
const VOICE = { id: 'voice', label: 'Voice', clefs: null, oneStaff: true, range: [36, 84], single: true, program: 52 };
const AUTO = { id: 'parts-auto', label: 'Automatic', single: false, program: 0 };

// group id → [name, short name, preset]
const STYLE = {
  0: ['Piano', 'Pno.', 'piano'], 1: ['Electric piano', 'E. Pno.', 'piano'], 2: ['Mallets', 'Mal.', AUTO], 3: ['Organ', 'Org.', 'piano'],
  4: ['Acoustic guitar', 'Gtr.', 'guitar'], 5: ['Electric guitar', 'E. Gtr.', 'guitar'], 6: ['Distorted guitar', 'Dist. Gtr.', 'guitar'],
  7: ['Double bass', 'Db.', 'bass'], 8: ['Bass', 'Bass', 'bass'], 9: ['Violin', 'Vln.', 'treble'], 10: ['Viola', 'Vla.', VIOLA],
  11: ['Cello', 'Vc.', 'lowclef'], 12: ['Contrabass', 'Cb.', 'bass'], 13: ['Harp', 'Hp.', 'piano'], 14: ['Timpani', 'Timp.', 'lowclef'],
  15: ['Strings', 'Str.', 'piano'], 16: ['Synth strings', 'Syn. Str.', 'piano'], 17: ['Choir', 'Ch.', 'piano'], 18: ['Orchestra hit', 'Hit', 'treble'],
  19: ['Trumpet in B♭', 'Tpt.', 'bb'], 20: ['Trombone', 'Tbn.', 'lowclef'], 21: ['Tuba', 'Tba.', 'lowclef'], 22: ['Horn in F', 'Hn.', 'horn'],
  23: ['Brass', 'Brs.', 'piano'], 24: ['Alto sax', 'A. Sax', 'alto'], 25: ['Tenor sax', 'T. Sax', 'tenor'], 26: ['Baritone sax', 'B. Sax', 'bari'],
  27: ['Oboe', 'Ob.', 'treble'], 28: ['English horn', 'E. Hn.', EHORN], 29: ['Bassoon', 'Bsn.', 'lowclef'], 30: ['Clarinet in B♭', 'Cl.', 'bb'],
  31: ['Flute', 'Fl.', 'treble'], 32: ['Synth lead', 'Lead', 'treble'], 33: ['Synth pad', 'Pad', 'piano'], 34: ['Voice', 'Vo.', VOICE],
  35: ['Voices', 'Vo.', 'piano'], 36: ['Drums', 'Dr.', null],
};
// the order of parts in the score, top to bottom
const ORDER = [34, 35, 17, 31, 27, 28, 30, 24, 25, 26, 29, 22, 19, 20, 21, 23, 32, 4, 5, 6, 2, 13, 0, 1, 3, 33, 18, 14, 9, 10, 11, 15, 16, 12, 7, 8];

/** The groups to offer when choosing instruments: [{ id, name }] (drums aside: they aren't written). */
export const CHOICES = ORDER.filter((g) => g < 34 || g === 34).map((g) => ({ id: g, name: STYLE[g][0] }))
  .sort((a, b) => a.name.localeCompare(b.name));
export const nameOf = (g) => (STYLE[g] ? STYLE[g][0] : `Program ${g}`);
export const groupName = (g) => (GROUPS[g] ? GROUPS[g].name : '');
export { DRUMS_GROUP };

/**
 * Parts from notes that each carry a group (g): one per group with enough notes to be more than a stray
 * (8, or 2 % of all), in score order. Returns [{ g, name, abbr, instrument, program, notes }].
 */
export function partsOf(notes, { only = null } = {}) {
  const by = new Map();
  for (const n of notes) {
    if (n.g == null || n.g === DRUMS_GROUP || (only && !only.includes(n.g))) continue;
    if (!by.has(n.g)) by.set(n.g, []);
    by.get(n.g).push(n);
  }
  const total = [...by.values()].reduce((a, ns) => a + ns.length, 0);
  const min = Math.min(8, Math.max(1, Math.round(total * 0.02)));
  const out = [];
  for (const g of ORDER) {
    const ns = by.get(g);
    if (!ns || (ns.length < min && by.size > 1)) continue;
    const st = STYLE[g];
    const ins = typeof st[2] === 'string' ? instrument(st[2]) : st[2];
    out.push({ g, name: st[0], abbr: st[1], instrument: ins, program: GROUPS[g] ? GROUPS[g].program : ins.program, notes: ns });
  }
  return out;
}

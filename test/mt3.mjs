// MuScriptor's token decoding (desktop/mt3.mjs) against muscriptor's own Python decoder (events.py), on 300
// random token streams with well-formed and malformed chunks (test/mt3-cases.json, made by test/mt3_ref.py
// from a clone of github.com/muscriptor/muscriptor). Also the tie prologue and the forbidden tokens.
// node test/mt3.mjs
import fs from 'node:fs';
import * as M from '../desktop/mt3.mjs';

let failed = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) failed++; };
const cases = JSON.parse(fs.readFileSync(new URL('./mt3-cases.json', import.meta.url)));
let same = 0, events = 0, firstBad = null;
for (const [n, c] of cases.entries()) {
  const tr = new M.Tracker(), out = [], open = new Map();
  let next = 0;
  const take = (acts) => {
    for (const a of acts) {
      if (a.kind === 'drum') { out.push(['s', next, 'drums', a.pitch, +a.time.toFixed(6)], ['e', next, +(a.time + M.MIN_DURATION).toFixed(6)]); next++; continue; }
      const k = `${a.program},${a.pitch}`;
      if (a.kind === 'end') { const i = open.get(k); open.delete(k); out.push(['e', i, +a.time.toFixed(6)]); }
      else { open.set(k, next); out.push(['s', next, String(a.program), a.pitch, +a.time.toFixed(6)]); next++; }
    }
  };
  for (const item of c.stream) take(tr.feed(item));
  take(tr.finish());
  events += c.events.length;
  const eq = JSON.stringify(out) === JSON.stringify(c.events);
  if (eq) same++; else if (!firstBad) firstBad = { n, want: c.events.slice(0, 8), got: out.slice(0, 8) };
}
ok(same === cases.length, `decodes exactly as muscriptor does: ${same}/${cases.length} streams, ${events} note events`);
if (firstBad) console.log(JSON.stringify(firstBad));
// the tie prologue: sorted by program then pitch, each program once, then tie
const tie = M.tieSection([[60, 67], [0, 48], [60, 62], [0, 40]]);
ok(JSON.stringify(tie.map((t) => M.eventOf(t))) === JSON.stringify([{ type: 'program', value: 0 }, { type: 'pitch', value: 40 }, { type: 'pitch', value: 48 }, { type: 'program', value: 60 }, { type: 'pitch', value: 62 }, { type: 'pitch', value: 67 }, { type: 'tie', value: 0 }]), 'the tie prologue');
// a prologue decoded by the tracker keeps those notes open across the boundary
const tr = new M.Tracker();
tr.feed({ seek: 0, next: 5 }); tr.feed(M.T_TIE); tr.feed(M.T_PROG + 60); tr.feed(M.T_VEL + 1); tr.feed(M.T_PITCH + 67);
tr.feed({ seek: 5, next: null });
const acts = [...M.tieSection(tr.openKeys())].flatMap((t) => tr.feed(t));
ok(acts.length === 0 && tr.openKeys().length === 1, 'a note declared in the next chunk’s prologue stays open');
// forbidden tokens: piano and horn only
const f = M.forbidden([0, 22]);
ok(!f[M.T_PROG + 0] && !f[M.T_PROG + 60] && f[M.T_PROG + 33] && f[M.T_DRUM + 36] && !f[M.T_PITCH + 60] && !f[M.EOS], 'only piano and horn programs may be written, no drums');
ok(!M.forbidden([36])[M.T_DRUM + 38], 'drums when asked for');
ok(M.VOCAB === 1393 && M.groupOfProgram(60).name === 'french_horn' && M.groupOfProgram(33).name === 'electric_bass', 'vocabulary and groups');
console.log(failed ? `\n${failed} failed` : '\nall mt3 checks passed');
process.exit(failed ? 1 : 0);

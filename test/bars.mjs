// Bars from what the bar finder heard: one time signature throughout, half and double time.
// node test/bars.mjs
import * as B from '../src/js/bars.js';

let failed = 0;
const ok = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) failed++; };
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

/** A song's beats: bars of `meter` beats at `bpm`, with a pickup, slight timing wobble, and the true downbeats. */
function song({ bars = 40, meter = 4, bpm = 120, pickup = 0, start = 1 } = {}) {
  const spb = 60 / bpm, t = [], down = [];
  let x = start - pickup * spb, k = 0;
  for (let i = 0; i < pickup; i++) t.push(x + i * spb);
  x = start;
  for (let b = 0; b < bars; b++) for (let i = 0; i < meter; i++) {
    const wob = 0.008 * Math.sin(1.7 * k++);
    if (i === 0) down.push(t.length);
    t.push(x + (b * meter + i) * spb + wob);
  }
  return { t, down, spb };
}
/** What a finder hears: downbeat logits, strong on the true downbeats, with misheard bars. */
function heard(s, { extra = [], missed = [] } = {}) {
  const d = s.t.map(() => -3);
  for (const i of s.down) d[i] = 3;
  const f = new Set(s.down);
  for (const i of extra) { f.add(i); d[i] = 1.2; } // a loud hit mid-bar, heard (less surely) as a downbeat
  for (const i of missed) { f.delete(i); d[i] = -0.5; }
  return { t: s.t.slice(), d, f: [...f].sort((a, b) => a - b) };
}
const countsOf = (r) => r.downbeats.map((t0, i) => (i + 1 < r.downbeats.length ? r.beats.filter((b) => b >= t0 - 1e-6 && b < r.downbeats[i + 1] - 1e-6).length : null)).filter((c) => c != null);

// --- one time signature: misheard bars come out whole again
{
  const s = song({ bars: 40, meter: 4, pickup: 1 });
  const h = heard(s, { extra: [s.down[10] + 2, s.down[20] + 2, s.down[21] + 2], missed: [s.down[30]] });
  const as = B.heardBars(h);
  ok(countsOf(as).some((c) => c === 2) && countsOf(as).some((c) => c === 8), 'as heard: 2/4 bars and an 8/4 one');
  const r = B.layBars(h, 'same');
  ok(r.count === 4, 'the beats per bar heard most: 4');
  ok(countsOf(r).every((c) => c === 4), 'one time signature: every bar has 4 beats');
  ok(r.downbeats.length === 40 && r.downbeats.every((t0, i) => near(t0, s.t[s.down[i]])), 'the downbeats are the true ones');
  ok(near(r.beats[0], s.t[0]) && r.beats.filter((b) => b < r.downbeats[0] - 1e-6).length === 1, 'the pickup beat stays');
}
// --- a beat the finder missed, and one it added: the bar keeps its length and gets even beats
{
  const s = song({ bars: 30, meter: 4 });
  const miss = s.down[12] + 2, extraAt = s.down[22] + 1;
  const t = s.t.slice(), down = s.down.slice();
  t.splice(miss, 1);
  for (let k = 13; k < down.length; k++) down[k] -= 1;
  t.splice(extraAt - 1 + 1, 0, (t[extraAt - 1] + t[extraAt]) / 2);
  for (let k = 23; k < down.length; k++) down[k] += 1;
  const h = heard({ t, down });
  const r = B.layBars(h, 'same');
  ok(countsOf(r).every((c) => c === 4), 'missed and extra beats: still 4 beats in every bar');
  ok(r.downbeats.length === 30, 'and 30 bars');
  const bar12 = r.beats.filter((b) => b >= r.downbeats[12] - 1e-6 && b < r.downbeats[13] - 1e-6);
  const gaps = bar12.slice(1).map((b, i) => b - bar12[i]);
  ok(gaps.every((g) => near(g, gaps[0], 1e-6)) && near(gaps[0], s.spb, 0.02), 'the bar with the missed beat gets four even beats');
}
// --- 3/4 found as such, and a chosen count
{
  const s = song({ bars: 24, meter: 3, bpm: 150 });
  const h = heard(s, { extra: [s.down[5] + 1] });
  const r = B.layBars(h, 'same');
  ok(r.count === 3 && countsOf(r).every((c) => c === 3), '3/4 stays 3/4 throughout');
  const r6 = B.layBars(h, 6);
  ok(r6.count === 6 && countsOf(r6).every((c) => c === 6), 'six beats a bar when asked');
  const rh = B.layBars(h, 'heard');
  ok(rh.count == null && countsOf(rh).includes(1), 'as heard keeps the misheard bar');
}
// --- half time: the finder took eighth notes for beats and heard half bars
{
  const truth = song({ bars: 20, meter: 4, bpm: 100 });
  const fast = song({ bars: 40, meter: 4, bpm: 200 }); // beats twice as fast, a "bar" every half bar
  const h = heard(fast);
  for (let k = 0; k < fast.down.length; k++) h.d[fast.down[k]] = k % 2 ? 1.5 : 3.5; // the true downbeats a little stronger
  const half = B.halfTime(h, 4);
  const r = B.layBars(half, 'same');
  ok(r.count === 4 && countsOf(r).every((c) => c === 4), 'half time: 4/4 bars');
  const bpm = 60 / ((r.beats[r.beats.length - 1] - r.beats[0]) / (r.beats.length - 1));
  ok(Math.abs(bpm - 100) < 1.5, `half time: the beat at 100 BPM (${bpm.toFixed(1)})`);
  ok(r.downbeats.length === 20 && r.downbeats.every((t0, i) => near(t0, truth.t[truth.down[i]], 0.02)), 'half time: the downbeats are the true ones');
}
// --- half time when the finder heard the bars right but doubled the beat (8 beats a bar)
{
  const s = song({ bars: 20, meter: 8, bpm: 200 });
  const half = B.halfTime(heard(s), 8);
  const r = B.layBars(half, 'same');
  ok(r.count === 4 && countsOf(r).every((c) => c === 4) && r.downbeats.length === 20, 'half time of 8/4 bars: 4/4, same bars');
}
// --- double time: the finder took half notes for beats
{
  const slow = song({ bars: 20, meter: 4, bpm: 60 }); // each found bar is two real bars
  const dbl = B.doubleTime(heard(slow), 4);
  const r = B.layBars(dbl, 'same');
  ok(r.count === 4 && countsOf(r).every((c) => c === 4), 'double time: 4/4 bars');
  ok(r.downbeats.length >= 39, `double time: twice the bars (${r.downbeats.length})`);
  const bpm = 60 / ((r.beats[r.beats.length - 1] - r.beats[0]) / (r.beats.length - 1));
  ok(Math.abs(bpm - 120) < 1.5, `double time: the beat at 120 BPM (${bpm.toFixed(1)})`);
  // 2/4 at a halved beat is 4/4
  const twos = song({ bars: 30, meter: 2, bpm: 60 });
  const r2 = B.layBars(B.doubleTime(heard(twos), 2), 'same');
  ok(r2.count === 4 && r2.downbeats.length === 30, 'double time of 2/4 bars: 4/4, same bars');
}
// --- bars marked by hand (nothing heard kept) work the same way
{
  const s = song({ bars: 8, meter: 4 });
  const bars = s.down.map((i, k) => ({ bt: s.t.slice(i, (s.down[k + 1] ?? s.t.length - 1) + 1) })).filter((b) => b.bt.length > 1);
  const f = B.foundFromBars(bars);
  ok(f && f.f.length === bars.length && f.t.length === s.t.length, 'beats and downbeats from marked bars');
  const r = B.layBars(B.doubleTime(f, 4), 'same');
  ok(r.count === 4 && countsOf(r).length >= 13, 'and double time on them');
}
// --- kept small for project files
{
  const s = song({ bars: 4 });
  const c = B.compact(heard(s));
  ok(c && c.t.length === s.t.length && c.t.every((x) => Math.round(x * 1000) === x * 1000 || near(x, +x.toFixed(3))), 'compact found');
}
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);

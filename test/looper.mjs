// The looper's audio thread and footswitch logic, simulated: a musician plays clicks at known moments,
// the input reaches the looper R frames late, presses reach it a few milliseconds late, and the output is
// checked sample by sample. usage: node --no-warnings test/looper.mjs
import { defineLooper, Looper, HOLD_MS } from '../src/js/looper.js';

let failures = 0;
function check(ok, label, detail) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail !== undefined ? ': ' + detail : ''}`);
  if (!ok) failures++;
}
const SR = 48000, Q = 128;

class Base { constructor() { this.port = { postMessage: (m) => this.sent.push(m), onmessage: null }; this.sent = []; } }
const Proc = defineLooper(Base);

/** A looper with a musician: play(r) is what they play at real frame r; presses are delivered `lag` frames late. */
function rig({ R = 1500, lag = 900, maxSec = 300, level = 1 } = {}) {
  const p = new Proc({ processorOptions: { sr: SR, maxSec, latency: R, channel: 'L', level } });
  let f = 0;
  const out = [];
  const pending = []; // [deliverAt, msg]
  const rig = {
    p, out, play: () => 0,
    press(t, k, extra) { pending.push([k + lag, Object.assign({ t, k }, extra || {})]); },
    run(until) {
      while (f < until) {
        pending.sort((a, b) => a[0] - b[0]);
        while (pending.length && pending[0][0] <= f) p.port.onmessage({ data: pending.shift()[1] });
        const l = new Float32Array(Q);
        for (let i = 0; i < Q; i++) l[i] = rig.play(f + i - R); // input frame f carries what was played at real frame f - R
        const o = [new Float32Array(Q), new Float32Array(Q)];
        p.process([[l, l]], [o]);
        for (let i = 0; i < Q; i++) out[f + i] = o[0][i];
        f += Q;
      }
    },
    get f() { return f; },
  };
  return rig;
}
const clicksAt = (set) => (r) => (set.has(r) ? 1 : 0);
function peaks(out, from, to, thr = 0.3) { const p = []; for (let i = from; i < to; i++) if (Math.abs(out[i]) > thr) p.push(i); return p; }

// 1. record a 2 s loop of clicks; it plays back with a period of exactly 2 s
{
  const g = rig();
  const k0 = 48000, L = 96000;
  const played = new Set([k0 + 1000, k0 + 30000, k0 + 70000]);
  g.play = clicksAt(played);
  g.press('rec', k0); g.press('recEnd', k0 + L);
  g.run(k0 + 4 * L);
  const heard = peaks(g.out, k0 + L, k0 + 4 * L);
  const want = []; for (let n = 1; n < 4; n++) for (const c of played) want.push(c + n * L);
  want.sort((a, b) => a - b);
  // the first click after the end falls inside the press's own delivery lag: it can't be played in the past
  const late = want.filter((w) => w >= k0 + L + 900 + 128);
  check(late.every((w) => heard.includes(w)) && heard.every((h) => want.includes(h)), 'a recorded loop repeats every L frames, to the sample', `${heard.length} clicks heard`);
}

// 2. an overdub played in time with what was heard lands in time, whatever the round trip
for (const R of [300, 1500, 4000]) {
  const g = rig({ R });
  const k0 = 48000, L = 96000;
  g.play = clicksAt(new Set([k0 + 10000]));
  g.press('rec', k0); g.press('recEnd', k0 + L);
  g.run(k0 + L + 20000);
  // the musician hears the click at k0 + L + 10000 (+ n L) and plays a new one 0.25 s later, during the second pass
  const dubClick = k0 + 2 * L + 10000 + 12000;
  g.play = clicksAt(new Set([dubClick]));
  g.press('dub', k0 + 2 * L); g.press('dubEnd', k0 + 3 * L);
  g.run(k0 + 5 * L);
  const third = peaks(g.out, k0 + 4 * L, k0 + 5 * L);
  check(third.length === 2 && third[0] === k0 + 4 * L + 10000 && third[1] === k0 + 4 * L + 22000, `overdub lands where it was played (round trip ${Math.round(R / 48)} ms)`, third.map((x) => x - k0 - 4 * L).join(', '));
}

// 3. undo takes the last overdub off, redo puts it back; a new overdub after an undo can't bring the old one back
{
  const g = rig();
  const k0 = 48000, L = 96000;
  g.play = clicksAt(new Set([k0 + 5000]));
  g.press('rec', k0); g.press('recEnd', k0 + L);
  g.run(k0 + 2 * L);
  g.play = clicksAt(new Set([k0 + 2 * L + 40000]));
  g.press('dub', k0 + 2 * L); g.press('dubEnd', k0 + 3 * L);
  g.run(k0 + 4 * L);
  const before = peaks(g.out, k0 + 4 * L - L, k0 + 4 * L).length;
  g.p.port.onmessage({ data: { t: 'undo' } });
  g.run(k0 + 5 * L);
  const undone = peaks(g.out, k0 + 4 * L + 2000, k0 + 5 * L).length;
  g.p.port.onmessage({ data: { t: 'undo' } });
  g.run(k0 + 6 * L);
  const redone = peaks(g.out, k0 + 5 * L + 2000, k0 + 6 * L).length;
  const msgs = g.p.sent.filter((m) => m.t === 'undone' || m.t === 'redone').map((m) => m.t).join(',');
  check(before === 2 && undone === 1 && redone === 2 && msgs === 'undone,redone', 'hold to undo the overdub, hold again to redo it', `${before} → ${undone} → ${redone}, ${msgs}`);
}

// 4. stop, then play starts again from the loop's start; a cancelled overdub leaves nothing behind
{
  const g = rig();
  const k0 = 48000, L = 96000;
  g.play = clicksAt(new Set([k0 + 20000]));
  g.press('rec', k0); g.press('recEnd', k0 + L);
  g.run(k0 + 2 * L + 50000);
  g.play = clicksAt(new Set([k0 + 2 * L + 60000]));
  g.press('dub', k0 + 2 * L + 50000);
  g.press('dubCancel', k0 + 2 * L + 50000 + 15000);
  g.press('stop', k0 + 2 * L + 50000 + 15000);
  g.run(k0 + 4 * L);
  const silent = peaks(g.out, k0 + 2 * L + 50000 + 15000 + 2000, k0 + 4 * L).length;
  const k6 = k0 + 4 * L;
  g.play = () => 0;
  g.press('play', k6);
  g.run(k6 + 2 * L);
  const back = peaks(g.out, k6 + 2000, k6 + 2 * L);
  check(silent === 0 && back.length === 2 && back[0] === k6 + 20000 && back[1] === k6 + L + 20000, 'stop is silent; play restarts from the loop’s start; the cancelled overdub is gone', `${silent} while stopped, then ${back.map((x) => x - k6).join(', ')}`);
}

// 5. a press that reaches the audio thread late (more than the 120 ms it waits) still records from the press
{
  const g = rig({ lag: 9000 }); // 190 ms late
  const k0 = 48000, L = 96000;
  g.play = clicksAt(new Set([k0 + 300, k0 + 50000]));
  g.press('rec', k0); g.press('recEnd', k0 + L);
  g.run(k0 + 3 * L);
  const heard = peaks(g.out, k0 + 2 * L, k0 + 3 * L).map((x) => x - k0 - 2 * L);
  check(heard.join() === '300,50000', 'a late press still starts the take where it was made', heard.join(', '));
}

// 6. five minutes is the limit (here shortened to 3 s): the take ends itself and plays
{
  const g = rig({ maxSec: 3 });
  const k0 = 48000;
  g.play = clicksAt(new Set([k0 + 1000]));
  g.press('rec', k0);
  g.run(k0 + 8 * SR);
  const auto = g.p.sent.some((m) => m.t === 'auto'), st = g.p.sent.filter((m) => m.t === 'state').pop();
  // the take ends where the input handling reaches the limit, about 150 ms behind the speakers, so the first
  // 150 ms of the first pass are already gone; from then on it loops
  const heard = peaks(g.out, k0 + 3 * SR, k0 + 8 * SR).map((x) => x - k0);
  check(auto && st.mode === 'play' && st.len === 3 * SR && heard.join() === [1000 + 6 * SR].join(), 'the longest take ends itself and plays', `${st.mode} ${st.len / SR} s, clicks at ${heard.map((x) => (x / SR).toFixed(3)).join(', ')} s`);
}

// 7. a sine recorded over an odd length loops without a click at the loop point
{
  const g = rig();
  const k0 = 48000, L = 77777;
  g.play = (r) => 0.5 * Math.sin(2 * Math.PI * 220 * r / SR);
  g.press('rec', k0); g.press('recEnd', k0 + L);
  g.run(k0 + 3 * L);
  let worst = 0, wrapJump = 0;
  const step = 0.5 * 2 * Math.PI * 220 / SR * 1.02; // the largest step a 220 Hz sine at 0.5 takes, with a little room
  for (let i = k0 + L + 2000; i < k0 + 3 * L; i++) {
    const d = Math.abs(g.out[i] - g.out[i - 1]);
    if (((i - (k0 + L)) % L) === 0) wrapJump = Math.max(wrapJump, d);
    worst = Math.max(worst, d);
  }
  check(worst <= step && wrapJump <= step, 'no click where the loop wraps', `largest step ${worst.toFixed(4)} (a sine step is up to ${step.toFixed(4)})`);
}

// 8. loop level and clearing
{
  const g = rig({ level: 0.5 });
  const k0 = 48000, L = 96000;
  g.play = clicksAt(new Set([k0 + 30000]));
  g.press('rec', k0); g.press('recEnd', k0 + L);
  g.run(k0 + 3 * L);
  const pk = Math.max(...g.out.slice(k0 + 2 * L, k0 + 3 * L).map(Math.abs));
  g.p.port.onmessage({ data: { t: 'clear' } });
  g.run(k0 + 5 * L);
  const after = peaks(g.out, k0 + 3 * L + 1000, k0 + 5 * L, 0.01).length;
  const st = g.p.sent.filter((m) => m.t === 'state').pop();
  check(Math.abs(pk - 0.5) < 0.01 && after === 0 && st.mode === 'empty', 'Loop Level sets the playback level; clearing empties it', `peak ${pk.toFixed(3)}, ${after} after clearing, ${st.mode}`);
}

// 9. a kept loop comes back stopped, and plays from its start
{
  const g = rig();
  const data = new Float32Array(SR); data[1234] = 1;
  g.p.port.onmessage({ data: { t: 'load', data } });
  const st = g.p.sent.filter((m) => m.t === 'state').pop();
  g.run(SR);
  const quiet = peaks(g.out, 0, SR).length;
  g.press('play', SR);
  g.run(3 * SR);
  const heard = peaks(g.out, SR + 1000, 3 * SR).map((x) => x - SR);
  check(st.mode === 'stop' && quiet === 0 && heard.join() === '1234,49234', 'a kept loop comes back stopped and plays from its start', `${st.mode}, ${heard.join(', ')}`);
}

// 10. the footswitch: taps, double taps and holds, as the small Ditto does them
{
  const sent = [];
  const lp = new Looper();
  lp.ctx = { sampleRate: SR, currentTime: 10, outputLatency: 0.02, baseLatency: 0.005, getOutputTimestamp: () => ({ contextTime: 10, performanceTime: 1000 }) };
  lp.node = { port: { postMessage: (m) => sent.push(m.t) } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const tap = async (ms, hold = 60) => { lp.press(performance.now()); await sleep(hold); lp.release(); await sleep(ms); };
  const seq = async (fn) => { sent.length = 0; await fn(); return sent.join(' '); };
  const results = [];
  results.push(['tap, tap, tap, tap', await seq(async () => { await tap(600); await tap(600); await tap(600); await tap(600); }), 'rec recEnd dub dubEnd']);
  results.push(['double tap while playing stops (the overdub its first tap began is taken back)', await seq(async () => { await tap(120); await tap(600); }), 'dub dubCancel stop']);
  results.push(['tap while stopped plays from the start', await seq(async () => { await tap(600); }), 'play']);
  results.push(['hold while playing: undo', await seq(async () => { await tap(400, HOLD_MS + 200); }), 'dub dubCancel undo']);
  results.push(['hold again: redo', await seq(async () => { await tap(400, HOLD_MS + 200); }), 'dub dubCancel undo']);
  results.push(['double tap and hold: stop and clear', await seq(async () => { await tap(120); await tap(400, HOLD_MS + 200); }), 'dub dubCancel stop clear']);
  lp.mode = 'stop';
  results.push(['hold while stopped: clear', await seq(async () => { await tap(400, HOLD_MS + 200); }), 'play clear']);
  for (const [what, got, want] of results) check(got === want, `footswitch: ${what}`, got);
  const k = lp.frameAt(1500);
  check(k === Math.round(10.5 * SR), 'a press is placed in the audio clock by when it happened', k);
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);

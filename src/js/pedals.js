// The pedal tray: a tuner pedal and a looper that come out over any screen, like pedals put down on the floor.
// The tuner pedal is on whenever it's out (gestures pause, except the one that puts it away); it shows every
// string of a strum at once, or one note's needle. While the looper is out, Space is its footswitch.
import { $, clamp, noteName } from './util.js';
import { Looper } from './looper.js';
import { STRING_SETS } from './polytune.js';
import { tuneTo } from './tuner.js';

// poly display: lights out from the middle at these many cents (the middle alone is in tune)
const STEPS = [2.5, 7, 14, 25];

export function initPedals(app, fs) {
  const S = app.S;
  const tray = $('#pedals'), tp = $('#tunerPedal'), lp = $('#looperPedal');
  const sync = () => { tray.hidden = tp.hidden && lp.hidden; app.emit('pedals'); };

  // ------------------------------------------------------------- tuner pedal
  const strings = $('#tpStrings');
  strings.innerHTML = Object.entries(STRING_SETS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
  const stringsKey = () => (STRING_SETS[S.tunerStrings] ? S.tunerStrings : S.instrument === 'bass' ? 'bass4' : 'guitar');
  strings.value = stringsKey();
  strings.addEventListener('change', () => { S.tunerStrings = strings.value; app.save(); buildCols(); });
  const needle = $('#tpNeedle');
  needle.innerHTML = Array.from({ length: 17 }, (_, i) => `<i${i === 8 ? ' class="mid"' : ''}></i>`).join('');
  const needleLeds = [...needle.children];
  let cols = [];
  function buildCols() {
    const set = STRING_SETS[stringsKey()];
    $('#tpPoly').innerHTML = set.midis.map((m) => `<div class="tp-col"><span class="tp-leds">${Array.from({ length: 9 }, (_, i) => `<i${i === 4 ? ' class="mid"' : ''}></i>`).join('')}</span><b>${noteName(m).replace(/-?\d+$/, '')}</b></div>`).join('');
    cols = [...$('#tpPoly').children].map((c) => [...c.querySelectorAll('i')]);
  }
  buildCols();

  async function showTuner() {
    tp.hidden = false; sync(); renderTunerPedal(true);
    if (!(await fs.listen())) { tp.hidden = true; sync(); return 'The input isn’t listening'; }
    fs.setTuning(true, 'pedal');
    loop();
    return 'Tuner out';
  }
  function hideTuner() {
    if (tp.hidden) return 'Tuner away';
    tp.hidden = true; sync();
    if (fs.tuning && fs.tuningBy === 'pedal') fs.setTuning(false);
    return 'Tuner away';
  }
  function toggleTuner() { return tp.hidden ? (showTuner(), 'Tuner out') : hideTuner(); }
  // a hidden button keeps the focus (and would take Space): let it go
  $('#tpSwitch').addEventListener('click', (e) => { e.currentTarget.blur(); hideTuner(); });
  $('#tpClose').addEventListener('click', (e) => { e.currentTarget.blur(); hideTuner(); });
  app.on('tuning', (on) => { if (!on && !tp.hidden) { tp.hidden = true; sync(); } }); // stopped listening, or the Tune button
  app.on('tunerPedalAway', hideTuner);

  // the mini toggle: poly (strum the open strings, a column each) or mono (one note, the needle)
  const tunerMode = () => (S.tunerMode === 'mono' ? 'mono' : 'poly');
  const modeBtn = $('#tpMode');
  function showMode() {
    const m = tunerMode();
    tp.dataset.mode = m;
    modeBtn.setAttribute('aria-checked', String(m === 'mono'));
    modeBtn.title = m === 'poly' ? 'Poly: strum the open strings. Click for mono, one note at a time.' : 'Mono: one note at a time. Click for poly, all the strings at once.';
  }
  modeBtn.addEventListener('click', () => { S.tunerMode = tunerMode() === 'poly' ? 'mono' : 'poly'; app.save(); showMode(); renderTunerPedal(true); });
  showMode();

  let shown = '';
  function renderTunerPedal(force) {
    const a = fs.audio;
    const set = STRING_SETS[stringsKey()];
    if (a.poly) a.poly.setStrings(set.midis, +S.refA4);
    const poly = a.poly && a.poly.result, mono = a.tuner && a.tuner.reading;
    const showPoly = tunerMode() === 'poly';
    let key;
    if (showPoly) {
      const strs = poly ? poly.strings : [];
      key = 'p' + (poly ? strs.map((s) => (s.heard ? Math.round(s.cents) + (s.shared ? 's' : '') : '-')).join() : '');
      if (key !== shown || force) {
        cols.forEach((leds, i) => {
          const s = strs[i] || { heard: false };
          let at = -1;
          if (s.heard) { const k = STEPS.findIndex((t) => Math.abs(s.cents) < t); const step = k < 0 ? 4 : k; at = 4 - Math.sign(s.cents) * step; if (step === 0) at = 4; }
          leds.forEach((el, j) => { el.className = (j === 4 ? 'mid' : '') + (j === at ? (at === 4 ? ' tune' : ' on') : '') + (j === at && s.shared ? ' unsure' : ''); });
          leds[0].parentElement.parentElement.classList.toggle('quiet', !s.heard);
        });
      }
    } else {
      let note = '–', oct = '', cents = fs.tuning ? 'Play a string' : 'Starting…', lit = -1, inTune = false;
      if (mono) {
        const t = tuneTo(mono.hz, +S.refA4), c = Math.round(t.cents), name = noteName(t.note);
        note = name.replace(/-?\d+$/, ''); oct = name.slice(note.length);
        inTune = Math.abs(t.cents) < 2.5;
        cents = inTune ? 'In tune' : (c > 0 ? '+' : '−') + Math.abs(c) + ' cents';
        lit = clamp(8 + Math.round(t.cents / 6), 0, 16);
      }
      key = ['m', note, oct, cents, lit, inTune].join('|');
      if (key !== shown || force) {
        $('#tpNote').textContent = note; $('#tpOct').textContent = oct; $('#tpCents').textContent = cents;
        $('#tpMono').classList.toggle('intune', inTune); $('#tpMono').classList.toggle('idle', note === '–');
        needleLeds.forEach((el, i) => { el.className = (i === 8 ? 'mid' : '') + (i === lit ? (inTune ? ' tune' : ' on') : ''); });
      }
    }
    if (key !== shown || force) { $('#tpPoly').hidden = !showPoly; $('#tpMono').hidden = showPoly; $('#tpRef').textContent = `A ${S.refA4}`; shown = key; }
  }
  let raf = 0;
  function loop() {
    cancelAnimationFrame(raf);
    const step = () => { if (tp.hidden) return; renderTunerPedal(false); raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
  }

  // ------------------------------------------------------------------ looper
  const led = $('#lpLed'), status = $('#lpStatus');
  const looper = new Looper({
    level: S.looperLevel == null ? 1 : +S.looperLevel, channel: S.channel || 'L', offsetMs: +S.looperOffset || 0,
    onChange: () => renderLooper(), onBlink: (what) => blink(what),
  });
  async function attach() {
    const a = fs.audio;
    if (looper.attached || !a.running || !a.ctx || !a.src) return looper.attached;
    try {
      if (S.outputDevice && a.ctx.setSinkId) a.ctx.setSinkId(S.outputDevice).catch(() => {});
      await looper.attach(a.ctx, a.src, a.track);
    } catch (e) { status.textContent = 'The looper couldn’t start (' + (e.name || 'error') + ')'; }
    renderLooper();
    return looper.attached;
  }
  async function showLooper() {
    lp.hidden = false; sync(); renderLooper();
    status.textContent = 'Starting the input…';
    if (!(await fs.listen())) { lp.hidden = true; sync(); return 'The input isn’t listening'; }
    await attach();
    return 'Looper out: Space is its footswitch';
  }
  function hideLooper() {
    if (lp.hidden) return 'Looper away';
    lp.hidden = true; sync();
    if (['rec', 'play', 'dub'].includes(looper.mode)) looper.send('stop'); // put away: it stops, and the loop stays in memory
    looper.release();
    return 'Looper away';
  }
  function toggleLooper() { return lp.hidden ? (showLooper(), 'Looper out: Space is its footswitch') : hideLooper(); }
  $('#lpClose').addEventListener('click', (e) => { e.currentTarget.blur(); hideLooper(); });
  app.on('input', (on) => { if (!on) { looper.detach(); renderLooper(); } else if (!lp.hidden) attach(); });
  app.on('channel', () => looper.setChannel(S.channel || 'L'));

  // the footswitch: Space while the looper is out, or the switch itself
  const sw = $('#lpSwitch');
  function press(ms) {
    if (!looper.attached) { attach(); status.textContent = 'Starting the input…'; return; }
    sw.classList.add('down'); looper.press(ms);
  }
  function release() { sw.classList.remove('down'); looper.release(); }
  sw.addEventListener('pointerdown', (e) => { e.preventDefault(); sw.setPointerCapture(e.pointerId); press(e.timeStamp); });
  sw.addEventListener('pointerup', release);
  sw.addEventListener('pointercancel', release);
  sw.addEventListener('keydown', (e) => { if ((e.key === 'Enter') && !e.repeat) { e.preventDefault(); press(e.timeStamp); } });
  sw.addEventListener('keyup', (e) => { if (e.key === 'Enter') release(); });
  app.keyIntercept = (e, phase) => {
    if (lp.hidden || e.code !== 'Space' || e.ctrlKey || e.metaKey || e.altKey) return false; // typing and Tab-focused controls were let through already (shortcuts.js)
    e.preventDefault();
    if (phase === 'down') { if (!e.repeat) press(e.timeStamp); } else release();
    return true;
  };
  window.addEventListener('blur', () => { if (sw.classList.contains('down')) release(); });

  // Loop Level: drag up or down, the wheel, or the arrow keys
  const knob = $('#lpKnob');
  function setLevel(v, keep) {
    v = clamp(v, 0, 1);
    looper.setLevel(v);
    knob.style.setProperty('--turn', (-135 + 270 * v).toFixed(1) + 'deg');
    knob.setAttribute('aria-valuenow', String(Math.round(v * 100)));
    knob.setAttribute('aria-valuetext', Math.round(v * 100) + '%');
    if (keep) { S.looperLevel = +v.toFixed(3); app.save(); }
  }
  setLevel(looper.level, false);
  knob.addEventListener('pointerdown', (e) => {
    knob.setPointerCapture(e.pointerId);
    const y0 = e.clientY, v0 = looper.level;
    const move = (ev) => setLevel(v0 + (y0 - ev.clientY) / 160, false);
    const up = () => { knob.removeEventListener('pointermove', move); knob.removeEventListener('pointerup', up); setLevel(looper.level, true); };
    knob.addEventListener('pointermove', move); knob.addEventListener('pointerup', up);
  });
  knob.addEventListener('wheel', (e) => { e.preventDefault(); setLevel(looper.level - Math.sign(e.deltaY) * 0.04, true); }, { passive: false });
  knob.addEventListener('keydown', (e) => {
    const d = { ArrowUp: 0.05, ArrowRight: 0.05, ArrowDown: -0.05, ArrowLeft: -0.05, PageUp: 0.2, PageDown: -0.2 }[e.key];
    if (e.key === 'Home') { e.preventDefault(); setLevel(0, true); } else if (e.key === 'End') { e.preventDefault(); setLevel(1, true); } else if (d) { e.preventDefault(); setLevel(looper.level + d, true); }
  });

  // LED and status, as the pedal shows them: red recording, green playing (dark for a moment at the loop's
  // start), green flashing when stopped with a loop kept, off when empty; two quick blinks for undo or redo
  function renderLooper() {
    const m = looper.mode;
    led.className = 'pd-led ' + ({ rec: 'red', dub: 'red', play: 'green', stop: 'green flash', empty: '' }[m] || '');
    lp.dataset.mode = m;
    const secs = looper.seconds.toFixed(1);
    status.textContent = !looper.attached ? (fs.audio.running ? 'Starting…' : 'Not listening')
      : m === 'empty' ? 'Space records' : m === 'rec' ? 'Recording' : m === 'dub' ? 'Overdubbing'
      : m === 'play' ? `Playing a ${secs} s loop${looper.layer && !looper.layerOn ? ', last overdub undone' : ''}` : `Stopped, ${secs} s loop kept`;
    sw.setAttribute('aria-label', `Looper footswitch (Space): ${status.textContent}`);
  }
  function blink(what) {
    if (what === 'cycle') { led.classList.add('cyc'); setTimeout(() => led.classList.remove('cyc'), 70); return; }
    led.classList.remove('dbl'); void led.offsetWidth; led.classList.add(what === 'cleared' ? 'gone' : 'dbl');
    setTimeout(() => led.classList.remove('dbl', 'gone'), 420);
    if (what === 'undone' || what === 'redone') app.toast(what === 'undone' ? 'Overdub undone' : 'Overdub back', 'looper');
    if (what === 'cleared') app.toast('Loop cleared', 'looper');
  }
  setInterval(() => { if (!lp.hidden && looper.mode === 'rec') renderLooper(); }, 250);
  renderLooper();

  // Settings: the looper's timing
  const off = $('#lpOffset'), offOut = $('#lpOffsetOut');
  const showOff = () => { offOut.textContent = (+off.value > 0 ? '+' : '') + off.value + ' ms'; };
  off.value = String(+S.looperOffset || 0); showOff();
  off.addEventListener('input', () => { showOff(); S.looperOffset = +off.value; app.save(); looper.setOffset(+off.value); });

  return {
    toggleTuner, toggleLooper, showTuner, hideTuner, showLooper, hideLooper, looper,
    get tunerOut() { return !tp.hidden; }, get looperOut() { return !lp.hidden; },
  };
}

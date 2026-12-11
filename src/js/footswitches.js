// The Footswitches tab: instrument input, gesture recognition, the six switches and what they do.
// Gestures keep working while the Track tab is showing; the header LED shows that.
import { $, $$, PC, noteName } from './util.js';
import { C } from './theme.js';
import { initVoicings } from './voicings.js';
import { Tuner, tuneTo } from './tuner.js';
import { PolyTuner } from './polytune.js';

const CR = require('../engine.js');

// What can set off a switch: the six built-in gestures, then chords in any key that can take one's place.
// Chords marked everyday turn up in songs, so they also fire when a phrase starts with them after a rest.
export const TRIGGERS = [
  { id: 'aug', glyph: '+', name: 'Augmented', eg: 'C E G♯', chord: true, group: 'Built-in gestures' },
  { id: 'sus', glyph: 'sus', name: 'Sus chord', eg: 'like F/G: G + F A C', chord: true, group: 'Built-in gestures' },
  { id: 'glissDown', glyph: 'down', name: 'Gliss down', group: 'Built-in gestures' },
  { id: 'glissUp', glyph: 'up', name: 'Gliss up', group: 'Built-in gestures' },
  { id: 'dim', glyph: 'ring', name: 'Diminished', eg: 'B D F', chord: true, group: 'Built-in gestures' },
  { id: 'cluster', glyph: '♭2', name: 'Semitone', eg: 'E + F together', chord: true, group: 'Built-in gestures' },
  { id: 'maj', glyph: 'maj', name: 'Major', eg: 'C E G', chord: true, group: 'Triads', everyday: true },
  { id: 'min', glyph: 'm', name: 'Minor', eg: 'C E♭ G', chord: true, group: 'Triads', everyday: true },
  { id: 'sus3', glyph: 'sus2', name: 'Sus2 or sus4', eg: 'C D G, or G C D', chord: true, group: 'Triads', everyday: true },
  { id: 'dom7', glyph: '7', name: 'Dominant 7th', eg: 'C E G B♭', chord: true, group: 'Four-note chords', everyday: true },
  { id: 'maj7', glyph: 'maj7', name: 'Major 7th', eg: 'C E G B', chord: true, group: 'Four-note chords', everyday: true },
  { id: 'min7', glyph: 'm7', name: 'Minor 7th', eg: 'C E♭ G B♭', chord: true, group: 'Four-note chords', everyday: true },
  { id: 'm7b5', glyph: 'ø7', name: 'Half-diminished', eg: 'B D F A', chord: true, group: 'Four-note chords' },
  { id: 'mM7', glyph: 'mM7', name: 'Minor-major 7th', eg: 'C E♭ G B', chord: true, group: 'Four-note chords' },
  { id: 'aug7', glyph: '+7', name: 'Augmented 7th', eg: 'C E G♯ B♭', chord: true, group: 'Four-note chords' },
  { id: 'augM7', glyph: '+M7', name: 'Augmented major 7th', eg: 'C E G♯ B', chord: true, group: 'Four-note chords' },
  { id: 'add9', glyph: 'add9', name: 'Add 9', eg: 'C D E G', chord: true, group: 'Four-note chords', everyday: true },
  { id: 'madd9', glyph: 'madd9', name: 'Minor add 9', eg: 'C D E♭ G', chord: true, group: 'Four-note chords' },
  { id: 'M2', glyph: '2', name: 'Whole tone', eg: 'C + D, any octave', chord: true, group: 'Two notes', everyday: true },
  { id: 'm3', glyph: '♭3', name: 'Minor third', eg: 'C + E♭, any octave', chord: true, group: 'Two notes', everyday: true },
  { id: 'M3', glyph: '3', name: 'Major third', eg: 'C + E, any octave', chord: true, group: 'Two notes', everyday: true },
  { id: 'P5', glyph: '5', name: 'Fourth or fifth', eg: 'C + G, any octave', chord: true, group: 'Two notes', everyday: true },
  { id: 'TT', glyph: '♭5', name: 'Tritone', eg: 'C + F♯, any octave', chord: true, group: 'Two notes' },
];
const T = Object.fromEntries(TRIGGERS.map((t) => [t.id, t]));
// The six switches, named after their default trigger. A switch keeps its action when its trigger changes.
export const SWITCHES = ['aug', 'sus', 'glissDown', 'glissUp', 'dim', 'cluster'];
const INTERVALS = ['', 'a semitone', 'a whole tone', 'a minor third', 'a major third', 'a fourth', 'a tritone', 'a fifth', 'a minor sixth', 'a major sixth', 'a minor seventh', 'a major seventh', 'an octave', 'a minor ninth', 'a ninth', 'a minor tenth'];

const WORKLET = `
class ChordRemoteTap extends AudioWorkletProcessor {
  constructor(o) { super(); this.n = (o.processorOptions && o.processorOptions.block) || 1024; this.l = new Float32Array(this.n); this.r = new Float32Array(this.n); this.i = 0; }
  process(inputs) {
    const ch = inputs[0];
    if (ch && ch.length) {
      const L = ch[0], R = ch.length > 1 ? ch[1] : ch[0];
      for (let k = 0; k < L.length; k++) {
        this.l[this.i] = L[k]; this.r[this.i] = R[k];
        if (++this.i === this.n) {
          this.port.postMessage({ l: this.l, r: this.r }, [this.l.buffer, this.r.buffer]);
          this.l = new Float32Array(this.n); this.r = new Float32Array(this.n); this.i = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('chord-remote-tap', ChordRemoteTap);`;

const GLISS_SVG = (up) => `<svg viewBox="0 0 46 34" aria-hidden="true"><ellipse cx="7" cy="${up ? 27 : 7}" rx="5" ry="3.6" transform="rotate(-20 7 ${up ? 27 : 7})"/><line x1="12" y1="${up ? 25 : 9}" x2="34" y2="${up ? 9 : 25}" stroke-width="2.2" fill="none"/><ellipse cx="39" cy="${up ? 7 : 27}" rx="5" ry="3.6" transform="rotate(-20 39 ${up ? 7 : 27})"/></svg>`;
const RING_SVG = '<svg class="ring" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="13" r="8" stroke-width="3.4"/></svg>';

export function initFootswitches(app) {
  const S = app.S;
  const ACTIONS = app.gestureActions; // { id: { label(), run() } }
  const board = $('#board');
  const DESKTOP = app.desktop ? app.desktop.platform || 'unknown' : '';

  // ---------------------------------------------------------- triggers
  // S.triggers: switch -> what sets it off. Unknown or doubled-up entries (an older or hand-edited
  // settings file) put every switch back on its own gesture.
  function checkTriggers() {
    const t = S.triggers && typeof S.triggers === 'object' ? S.triggers : {};
    const kinds = SWITCHES.map((sw) => (T[t[sw]] ? t[sw] : sw));
    S.triggers = Object.fromEntries(SWITCHES.map((sw, i) => [sw, new Set(kinds).size === kinds.length ? kinds[i] : sw]));
  }
  checkTriggers();
  const trigOf = (sw) => S.triggers[sw];
  const switchOf = (kind) => SWITCHES.find((sw) => S.triggers[sw] === kind) || null;
  const isDefault = () => SWITCHES.every((sw) => S.triggers[sw] === sw);
  const chordTriggers = () => SWITCHES.map(trigOf).filter((k) => T[k].chord);

  function engineOptions() {
    const s = +S.sensitivity;
    const enabled = {};
    for (const t of TRIGGERS) enabled[t.id] = false;
    for (const sw of SWITCHES) enabled[trigOf(sw)] = S.map[sw] !== 'none';
    return {
      instrument: S.instrument, refA4: +S.refA4,
      threshold: 0.80 + 0.025 * (5 - s), margin: Math.max(0.005, 0.05 + 0.01 * (5 - s)),
      holdMs: +S.holdMs, quietMs: +S.quietMs, glissSpan: +S.glissSpan, glissMaxMs: +S.glissMaxMs,
      cooldownMs: +S.cooldownMs, gateDb: S.gateAuto ? null : +S.gateDb, noiseRefDb: S.noiseRefDb, enabled,
      commands: chordTriggers(),
    };
  }

  // ------------------------------------------------------------ board
  let mine = null; // your voicings (set up below, once the audio side exists)
  function actionOptions(sel) {
    let html = '', group = null;
    for (const [k, a] of Object.entries(ACTIONS)) {
      if ((a.group || null) !== group) { if (group) html += '</optgroup>'; group = a.group || null; if (group) html += `<optgroup label="${group}">`; }
      html += `<option value="${k}"${k === sel ? ' selected' : ''}>${a.label()}</option>`;
    }
    return html + (group ? '</optgroup>' : '');
  }
  function glissEg() { return INTERVALS[S.glissSpan] ? INTERVALS[S.glissSpan] + ' or more' : S.glissSpan + ' semitones or more'; }
  function triggerOptions(sw) {
    let html = '', group = null;
    for (const t of TRIGGERS) {
      if (t.group !== group) { if (group) html += '</optgroup>'; group = t.group; html += `<optgroup label="${group}">`; }
      html += `<option value="${t.id}"${t.id === trigOf(sw) ? ' selected' : ''}>${t.name}${t.id === sw && t.id !== trigOf(sw) ? ' (default)' : ''}</option>`;
    }
    return html + '</optgroup>';
  }
  function renderBoard() {
    board.innerHTML = SWITCHES.map((sw, i) => {
      const t = T[trigOf(sw)];
      return `
      <div class="sw${t.id !== sw ? ' moved' : ''}" data-g="${sw}">
        <span class="led" aria-hidden="true"></span>
        <div class="glyph" aria-hidden="true">${t.glyph === 'up' ? GLISS_SVG(true) : t.glyph === 'down' ? GLISS_SVG(false) : t.glyph === 'ring' ? RING_SVG : t.glyph}</div>
        <select class="trig" aria-label="Switch ${i + 1} is set off by" title="What sets this switch off">${triggerOptions(sw)}</select>
        <div class="eg">${t.chord ? t.eg : glissEg()}</div>
        <select class="act" aria-label="Switch ${i + 1} (${t.name}) does">${actionOptions(S.map[sw])}</select>
        <button type="button" class="cap" aria-label="Run the ${t.name} action now" title="Run this action now"></button>
        ${t.chord ? `<button type="button" class="teach">${S.learned[t.id] ? 'Taught · teach again' : 'Teach how I play it'}</button>` : '<span class="spacer"></span>'}
      </div>`;
    }).join('');
    board.querySelectorAll('.sw').forEach((el) => {
      const sw = el.dataset.g;
      el.querySelector('select.trig').addEventListener('change', (e) => setTrigger(sw, e.target.value));
      el.querySelector('select.act').addEventListener('change', (e) => { S.map[sw] = e.target.value; app.save(); applyEngine(); });
      el.querySelector('.cap').addEventListener('click', () => trigger(sw, { manual: true }));
      const t = el.querySelector('.teach');
      if (t) t.addEventListener('click', () => teach(trigOf(sw)));
    });
    $('#trigReset').hidden = isDefault();
  }
  // A trigger already on another switch swaps places with this one, so every switch keeps its own.
  function setTrigger(sw, kind) {
    const old = trigOf(sw), other = switchOf(kind);
    if (!T[kind] || kind === old) return;
    S.triggers[sw] = kind;
    if (other) S.triggers[other] = old;
    app.save(); applyEngine(); renderBoard(); renderTeach();
    const does = (s) => (ACTIONS[S.map[s]] ? ACTIONS[S.map[s]].label() : 'Nothing');
    if (other) app.toast('Swapped', `${T[kind].name}: ${does(sw)}. ${T[old].name}: ${does(other)}.`);
    else if (T[kind].everyday) app.toast(`${T[kind].name}: ${does(sw)}`, `${T[kind].name} is an everyday chord, so it also fires when a phrase starts with it after a rest.`);
    else app.toast(`${T[kind].name}: ${does(sw)}`, T[old].name + (T[old].chord ? ' is an ordinary chord again' : ' does nothing now'));
  }
  $('#trigReset').addEventListener('click', () => {
    S.triggers = Object.fromEntries(SWITCHES.map((sw) => [sw, sw]));
    app.save(); applyEngine(); renderBoard(); renderTeach();
    app.toast('Default triggers', 'Each switch is set off by its own gesture again');
  });
  function refreshActionLabels() {
    board.querySelectorAll('.sw').forEach((el) => {
      el.querySelector('select.act').innerHTML = actionOptions(S.map[el.dataset.g]);
      if (!T[trigOf(el.dataset.g)].chord) el.querySelector('.eg').textContent = glissEg();
    });
    if (mine) mine.refreshActions();
  }
  const swTimers = {};
  function flash(id) {
    const el = document.querySelector(`#screen-pedals .sw[data-g="${CSS.escape(id)}"]`);
    ledFireUntil = performance.now() + 900;
    if (!el) return;
    el.classList.add('fire', 'press');
    clearTimeout(swTimers[id]); clearTimeout(swTimers[id + 'p']);
    swTimers[id + 'p'] = setTimeout(() => el.classList.remove('press'), 160);
    swTimers[id] = setTimeout(() => el.classList.remove('fire'), 1100);
  }

  // --------------------------------------------------------- triggers
  const logItems = [];
  /** What a heard gesture (a trigger kind, or 'v:' + a voicing) would do. */
  function actionFor(g) {
    if (g.startsWith('v:')) { const v = mine.find(g.slice(2)); return v ? v.action : null; }
    const sw = switchOf(g);
    return sw ? S.map[sw] : null;
  }
  function trigger(id, detail) {
    const v = id.startsWith('v:') ? mine.find(id.slice(2)) : null;
    if (id.startsWith('v:') && !v) return; // deleted while it rang
    const g = v ? { name: mine.label(v) } : T[trigOf(id)], action = v ? v.action : S.map[id];
    flash(id);
    let result;
    const heard = detail.manual ? 'switch pressed' : detail.name ? 'heard ' + detail.name : detail.span ? `heard a ${detail.span}-semitone gliss` : '';
    if (action === 'none') result = 'Not mapped';
    else if (!S.armed && !detail.manual) result = 'Not sent (player control is off)';
    else if (!app.player.has()) result = 'Nothing loaded';
    else result = ACTIONS[action].run() || 'Nothing loaded';
    app.toast(result, `${g.name}${heard ? ', ' + heard : ''}`);
    logItems.unshift({ at: new Date(), g: g.name, heard, result, taught: !!detail.learned });
    logItems.length = Math.min(logItems.length, 40);
    renderLog();
  }
  function renderLog() {
    const el = $('#log');
    el.innerHTML = logItems.length ? '' : '<li><time></time><span class="sub">Nothing yet.</span></li>';
    for (const it of logItems) {
      const li = document.createElement('li');
      const time = document.createElement('time');
      time.textContent = it.at.toTimeString().slice(0, 8);
      const body = document.createElement('span');
      body.textContent = `${it.g}: ${it.result}`;
      const sub = document.createElement('span');
      sub.className = 'sub';
      sub.textContent = (it.heard ? ' (' + it.heard + (it.taught ? ', taught voicing' : '') + ')' : '');
      body.appendChild(sub);
      li.append(time, body);
      el.appendChild(li);
    }
  }

  // ------------------------------------------------------------ audio
  const audio = { ctx: null, stream: null, engine: null, running: false, lvl: { L: -120, R: -120 }, mismatchSince: 0 };
  function rmsDb(x) { let e = 0; for (let i = 0; i < x.length; i++) e += x[i] * x[i]; return 10 * Math.log10(e / x.length + 1e-15); }

  async function startAudio(deviceId) {
    stopAudio();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatus('Audio input needs a secure page. Use the desktop app, or serve this folder from localhost.'); return;
    }
    $('#listen').disabled = true; $('#mtext').textContent = 'Asking for input access…';
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        channelCount: { ideal: 2 },
      } });
    } catch (e) {
      $('#listen').disabled = false;
      const blocked = DESKTOP === 'darwin' ? 'Input access is blocked. Turn on Chord Feature in System Settings › Privacy & Security › Microphone, then press Start listening again.'
        : DESKTOP === 'win32' ? 'Input access is blocked. Turn on “Let desktop apps access your microphone” in Settings › Privacy & security › Microphone, then press Start listening again.'
        : DESKTOP ? 'Input access is blocked by the system. Check that no other program holds the interface exclusively, then press Start listening again.'
        : 'Input access is blocked. Allow the microphone for this page in the address bar’s site settings, then press Start listening again.';
      const why = e && e.name === 'NotAllowedError' ? blocked
        : e && (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') ? 'That input isn’t available. Plug in the interface and press Start listening again.'
        : 'Couldn’t open the audio input (' + (e && e.name || 'unknown error') + ').';
      $('#mtext').textContent = 'Not listening'; setStatus(why);
      app.toast('Not listening', why); // started from the header, the page with the status may not be showing
      if (deviceId) { S.deviceId = ''; app.save(); }
      return;
    }
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    if (ctx.state === 'suspended') await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const sink = ctx.createGain(); sink.gain.value = 0; sink.connect(ctx.destination);
    const onBlock = (l, r) => {
      if (audio.ctx !== ctx) return; // a block still on its way from an input that has since been stopped or swapped
      audio.lvl.L = 0.7 * audio.lvl.L + 0.3 * rmsDb(l); audio.lvl.R = 0.7 * audio.lvl.R + 0.3 * rmsDb(r);
      let x = l;
      if (S.channel === 'R') x = r;
      else if (S.channel === 'mix') { x = new Float32Array(l.length); for (let i = 0; i < l.length; i++) x[i] = 0.5 * (l[i] + r[i]); }
      // the engine keeps listening while the tuner is on (so nothing jumps when it goes off); its gestures are
      // dropped, except one that puts the tuner pedal away (so it can be put away hands-free)
      if (tuning) {
        const gate = Math.max(-70, audio.engine.monitor.gateDb); // quiet strings and hum stay blank
        audio.tuner.gateDb = gate; audio.tuner.push(x);
        if (tuningBy === 'pedal') { audio.poly.gateDb = gate; audio.poly.push(x); }
      }
      for (const ev of audio.engine.process(x)) if (!tuning || (ev.type !== 'gesture' && ev.type !== 'note') || (ev.type === 'gesture' && actionFor(ev.gesture) === 'tunerPedal')) onEngineEvent(ev);
      app.player.tick(performance.now()); // audio blocks keep arriving when the window is in the background; frames don't
    };
    let node;
    try {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      node = new AudioWorkletNode(ctx, 'chord-remote-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'discrete', processorOptions: { block: 1024 } });
      node.port.onmessage = (e) => onBlock(e.data.l, e.data.r);
    } catch (e) {
      node = ctx.createScriptProcessor(1024, 2, 1); // older browsers
      node.onaudioprocess = (ev) => { const b = ev.inputBuffer; const l = b.getChannelData(0).slice(); onBlock(l, b.numberOfChannels > 1 ? b.getChannelData(1).slice() : l); };
    }
    src.connect(node); node.connect(sink);
    audio.ctx = ctx; audio.stream = stream; audio.src = src; audio.track = stream.getAudioTracks()[0] || null; audio.running = true;
    audio.engine = new CR.Engine(ctx.sampleRate, engineOptions());
    audio.tuner = new Tuner(ctx.sampleRate, { makeFFT: CR.makeFFT });
    audio.poly = new PolyTuner(ctx.sampleRate, { makeFFT: CR.makeFFT });
    audio.engine.setLearned(S.learned);
    audio.engine.setVoicings(mine.forEngine());
    audio.engine.calibrate(1.5);
    $('#listen').disabled = false; $('#listen').textContent = 'Stop listening'; $('#listen').classList.remove('primary');
    setStatus('Measuring the noise for a moment. Keep your hands off the strings.');
    app.emit('input', true);
    await fillDevices(stream);
  }
  function stopAudio() {
    if (audio.running) app.emit('input', false); // the looper keeps its loop before the input goes
    if (audio.stream) audio.stream.getTracks().forEach((t) => t.stop());
    if (audio.ctx) audio.ctx.close().catch(() => {});
    audio.ctx = audio.stream = audio.engine = audio.tuner = audio.poly = audio.src = audio.track = null; audio.running = false;
    if (tuning) setTuning(false);
    $('#listen').textContent = 'Start listening'; $('#listen').classList.add('primary');
    $('#mtext').textContent = 'Not listening'; $('#mgateText').textContent = '';
  }
  async function fillDevices(stream) {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
    const sel = $('#device');
    const current = stream.getAudioTracks()[0] && stream.getAudioTracks()[0].getSettings().deviceId;
    sel.innerHTML = devs.map((d, i) => `<option value="${d.deviceId}">${(d.label || 'Input ' + (i + 1)).replace(/[<>&"]/g, '')}</option>`).join('');
    sel.disabled = false;
    sel.value = current || '';
    // first run: prefer an audio interface over a laptop microphone
    if (!S.deviceId) {
      const iface = devs.find((d) => /scarlett|focusrite|audient|motu|presonus|steinberg|behringer|universal audio|apollo|volt|babyface|interface|usb audio|pro audio/i.test(d.label));
      if (iface && iface.deviceId !== current) { S.deviceId = iface.deviceId; app.save(); return startAudio(iface.deviceId); }
    }
  }
  $('#listen').addEventListener('click', (e) => { e.currentTarget.blur(); if (audio.running) { stopAudio(); setStatus('Stopped listening.'); } else startAudio(S.deviceId); });
  $('#device').addEventListener('change', (e) => { S.deviceId = e.target.value; app.save(); startAudio(S.deviceId); });
  $('#channel').value = S.channel;
  $('#channel').addEventListener('change', (e) => { S.channel = e.target.value; app.save(); $('#chanHint').hidden = true; app.emit('channel'); });
  function applyEngine() { if (audio.engine) audio.engine.setOptions(engineOptions()); }
  function applyVoicings() { if (audio.engine) audio.engine.setVoicings(mine.forEngine()); }

  // ------------------------------------------------------ your voicings
  mine = initVoicings(app, {
    actionOptions, trigger, engine: () => audio.engine, changed: applyVoicings,
    switchChords: () => chordTriggers().filter((k) => k !== 'sus').map((k) => ({ id: k, name: T[k].name, sets: CR.KINDS[k] })),
  });

  // ------------------------------------------- jump: a voicing, then a note
  // E = start, F = 10% … C♯ = 90%: frets 0-9 on the E string, in any octave
  const JUMP_FROM = 4;
  let jumpUntil = 0;
  app.armJump = () => {
    if (!audio.engine) return 'Start listening first';
    if (tuning) return 'The tuner is on';
    audio.engine.armNote(2);
    jumpUntil = performance.now() + 2000;
    return 'Play a note: E = start … C♯ = 90%';
  };
  function onJumpNote(ev) {
    jumpUntil = 0;
    const k = (ev.pc - JUMP_FROM + 12) % 12, name = PC[ev.pc];
    let result;
    if (k > 9) result = 'No jump';
    else if (!S.armed) result = 'Not sent (player control is off)';
    else result = app.jumpTenth(k);
    app.toast(result, k > 9 ? `${name} isn’t a tenth: E = start … C♯ = 90%` : `heard ${name}`);
    logItems.unshift({ at: new Date(), g: 'Jump note', heard: 'heard ' + name, result });
    logItems.length = Math.min(logItems.length, 40);
    renderLog();
  }
  const gateAuto = $('#gateAuto'), gateSlider = $('#gate');
  gateAuto.checked = !!S.gateAuto;
  gateSlider.value = S.gateDb;
  gateAuto.addEventListener('change', () => { S.gateAuto = gateAuto.checked; if (!S.gateAuto) S.gateDb = +gateSlider.value; app.save(); applyEngine(); });
  gateSlider.addEventListener('input', () => { S.gateAuto = false; gateAuto.checked = false; S.gateDb = +gateSlider.value; app.save(); applyEngine(); });
  $('#measure').addEventListener('click', (e) => {
    e.currentTarget.blur();
    if (!audio.engine) { app.toast('Start listening first', 'Measuring needs the instrument input'); return; }
    S.gateAuto = true; gateAuto.checked = true; app.save(); applyEngine();
    audio.engine.calibrate(1.5);
    setStatus('Measuring the noise. Keep your hands off the strings for a moment.');
  });
  const instButtons = $$('#screen-pedals .seg button[data-inst]');
  instButtons.forEach((b) => b.addEventListener('click', () => { S.instrument = b.dataset.inst; app.save(); renderInst(); applyEngine(); }));
  function renderInst() { instButtons.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.inst === S.instrument))); }

  // ------------------------------------------------------------- tuner
  let tuning = false, tuningBy = null; // 'panel' (this page's Tune button) or 'pedal' (the tuner pedal)
  const tuneBtn = $('#tuneBtn'), tnRead = $('#tnRead'), tnNote = $('#tnNote'), tnOct = $('#tnOct'), tnCents = $('#tnCents'), tnHz = $('#tnHz');
  const tnStrip = $('#tnStrip');
  tnStrip.innerHTML = Array.from({ length: 21 }, (_, i) => `<i${i === 10 ? ' class="mid"' : ''}></i>`).join('');
  const tnSegs = [...tnStrip.children];
  function setTuning(on, by = 'panel') {
    const was = tuning;
    tuning = !!on && !!audio.tuner;
    tuningBy = tuning ? (was && tuningBy === 'pedal' ? 'pedal' : by) : null;
    if (tuning && !was) {
      audio.tuner.reset(); audio.poly.reset();
      if (teaching) { audio.engine.cancelLearn(); clearTimeout(teaching.timer); teaching = null; renderTeach(); }
      if (audio.engine) audio.engine.cancelNote();
      jumpUntil = 0;
    }
    tuneBtn.setAttribute('aria-pressed', String(tuning));
    tuneBtn.textContent = tuning ? 'Stop tuning' : 'Tune';
    renderTuner(null);
    if (was !== tuning) app.emit('tuning', tuning);
  }
  tuneBtn.addEventListener('click', async (e) => {
    e.currentTarget.blur();
    if (tuning) { if (tuningBy === 'pedal') app.emit('tunerPedalAway'); setTuning(false); return; }
    if (!audio.running) await startAudio(S.deviceId);
    if (audio.running) setTuning(true);
  });
  let tnShown = '';
  function renderTuner(r) {
    let note = '–', oct = '', cents = tuning ? 'Play a string' : 'Off', hz = '', lit = -1, inTune = false;
    if (tuning && r) {
      const t = tuneTo(r.hz, +S.refA4), c = Math.round(t.cents);
      const name = noteName(t.note);
      note = name.replace(/-?\d+$/, ''); oct = name.slice(note.length);
      inTune = Math.abs(t.cents) < 2.5;
      cents = inTune ? 'In tune' : (c > 0 ? '+' : c < 0 ? '−' : '') + Math.abs(c) + ' cents';
      hz = r.hz.toFixed(r.hz < 100 ? 2 : 1) + ' Hz';
      lit = Math.max(0, Math.min(20, 10 + Math.round(t.cents / 5)));
    }
    const key = [note, oct, cents, hz, lit, inTune].join('|');
    if (key === tnShown) return;
    tnShown = key;
    tnNote.textContent = note; tnOct.textContent = oct; tnCents.textContent = cents; tnHz.textContent = hz;
    tnRead.className = 'tn-read' + (note === '–' ? ' idle' : '') + (inTune ? ' intune' : '');
    tnStrip.classList.toggle('intune', inTune);
    tnSegs.forEach((el, i) => el.classList.toggle('on', i === lit && !inTune));
  }
  function renderTunerRef() { $('#tnRef').textContent = `A = ${S.refA4} Hz`; }
  renderTunerRef();

  // ---------------------------------------------------------- teaching
  let teaching = null;
  function teach(id) {
    if (!audio.engine) { app.toast('Start listening first', 'Teaching needs the instrument input'); return; }
    if (teaching) { audio.engine.cancelLearn(); clearTimeout(teaching.timer); }
    audio.engine.learn(id);
    teaching = { id, timer: setTimeout(() => { if (audio.engine) audio.engine.cancelLearn(); teaching = null; renderTeach(); setStatus('No strum heard. Press Teach and strum the chord within 8 seconds.'); }, 8000) };
    renderTeach();
  }
  function renderTeach() {
    board.querySelectorAll('.sw').forEach((el) => {
      const t = el.querySelector('.teach'); if (!t) return;
      const id = trigOf(el.dataset.g), on = teaching && teaching.id === id;
      t.classList.toggle('on', !!on);
      t.textContent = on ? 'Strum it now' : S.learned[id] ? 'Taught · teach again' : 'Teach how I play it';
    });
    const box = $('#taught');
    const ids = Object.keys(S.learned).filter((k) => T[k] && T[k].chord);
    box.innerHTML = ids.length ? '' : '<p class="dim" style="margin:0">None yet.</p>';
    for (const id of ids) {
      const row = document.createElement('div'); row.className = 'taught-row';
      const name = document.createElement('span'); name.textContent = T[id].name + (switchOf(id) ? '' : ' (on no switch)');
      const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Forget';
      b.addEventListener('click', () => { delete S.learned[id]; app.save(); if (audio.engine) audio.engine.forget(id); renderTeach(); });
      row.append(name, b); box.appendChild(row);
    }
  }

  function onEngineEvent(ev) {
    if (ev.type === 'gesture') { const sw = ev.gesture.startsWith('v:') ? ev.gesture : switchOf(ev.gesture); if (sw) trigger(sw, ev); }
    else if (ev.type === 'note') onJumpNote(ev);
    else if (ev.type === 'noteTimeout') { jumpUntil = 0; app.toast('No jump', 'No note within 2 seconds'); }
    else if (ev.type === 'noteCancelled') jumpUntil = 0;
    else if (ev.type === 'captured' || ev.type === 'captureFailed') mine.onCapture(ev);
    else if (ev.type === 'calibrated') {
      S.noiseRefDb = ev.noiseDb; app.save();
      setStatus(`Noise measured at ${Math.round(ev.noiseDb)} dB. Mute the strings, then play a gesture.`);
    } else if (ev.type === 'calibrateFailed') {
      setStatus(ev.reason === 'silent'
        ? 'No signal at all on this input. Check the cable, the gain and which input the instrument is on.'
        : `Heard playing while measuring the noise, so ${S.noiseRefDb != null ? 'the last measurement stays' : 'the gate follows the quietest moments'}. Press Measure noise with your hands off the strings.`);
    } else if (ev.type === 'learned') {
      if (teaching) clearTimeout(teaching.timer);
      teaching = null;
      S.learned = audio.engine.getLearned(); app.save(); renderTeach();
      const rival = ev.rival > 0.9 && ev.rivalCls && !chordTriggers().includes(ev.rivalCls);
      app.toast('Taught', T[ev.cls].name + (rival ? '. It sits close to an ordinary chord, so expect the odd false trigger.' : ''));
    } else if (ev.type === 'learnFailed') {
      if (teaching) clearTimeout(teaching.timer);
      teaching = null; renderTeach();
      setStatus('That strum was too short to learn from. Press Teach and let the chord ring for a second.');
    }
  }

  // ----------------------------------------------------------- monitor
  const pcsEl = $('#pcs');
  pcsEl.innerHTML = PC.map((n) => `<div class="pc"><i></i><span>${n}</span></div>`).join('');
  const pcEls = [...pcsEl.children];
  let statusOverride = null, statusUntil = 0, ledFireUntil = 0;
  function setStatus(text) { statusOverride = text; statusUntil = performance.now() + 6000; $('#status').textContent = text; }
  const trace = [];
  const HINTS = {
    'mute the strings first': (g) => `Heard ${g}. Mute the strings for a moment first, then strum it.`,
    'not a fresh strum': (g) => `Heard ${g} still ringing. Strum it fresh to trigger.`,
    'not struck together': (g) => `Heard ${g}, but its notes came one after another. Strike them together.`,
    unmapped: (g) => `Heard ${g}, but it isn’t mapped to anything.`,
    sent: () => 'Done. Mute the strings before the next gesture.',
  };

  const gled = $('#gled'), gledText = $('#gledText');
  let gledState = '';
  function updateLed(now) {
    const waiting = audio.running && now < jumpUntil;
    const st = !audio.running ? 'off' : tuning ? 'on' : waiting ? 'wait' : now < ledFireUntil ? 'fire' : 'on';
    const text = !audio.running ? 'Gestures off' : tuning ? 'Tuning' : waiting ? 'Play a note' : S.armed ? 'Gestures on' : 'Gestures muted';
    if (st + text !== gledState) {
      gledState = st + text;
      gled.className = 'gled ' + st;
      gledText.textContent = text;
      gled.setAttribute('aria-pressed', String(audio.running));
      gled.title = !audio.running ? 'Not listening. Click to start listening to your instrument.'
        : tuning ? 'The tuner is on, so gestures are paused. Click to stop listening (the tuner goes too).'
        : S.armed ? 'Listening to your instrument. Click to stop.' : 'Listening, but gestures leave the player alone (switch it on in Footswitches). Click to stop.';
    }
  }

  function frame(now, visible) {
    if (tuning && tuningBy === 'panel' && !visible) setTuning(false); // leaving the page puts gestures back on (the pedal keeps tuning)
    updateLed(now);
    const eng = audio.engine;
    if (!visible) { if (eng) trace.push({ t: now, m: eng.monitor.midi }); while (trace.length && trace[0].t < now - 3000) trace.shift(); return; }
    if (tuning) renderTuner(audio.tuner && audio.tuner.reading);
    if (eng) {
      const m = eng.monitor;
      const lv = S.channel === 'R' ? audio.lvl.R : S.channel === 'mix' ? Math.max(audio.lvl.L, audio.lvl.R) - 3 : audio.lvl.L;
      const pos = (db) => Math.max(0, Math.min(100, ((db + 80) / 80) * 100));
      $('#mfill').style.width = pos(lv) + '%';
      $('#mgate').style.left = pos(m.gateDb) + '%';
      $('#mtext').textContent = `Level ${lv > -99 ? Math.round(lv) : '–∞'} dB`;
      $('#mgateText').textContent = `Gate ${Math.round(m.gateDb)} dB`;
      if (S.gateAuto && document.activeElement !== gateSlider) gateSlider.value = Math.round(m.gateDb);
      const other = S.channel === 'L' ? audio.lvl.R : S.channel === 'R' ? audio.lvl.L : null;
      if (other !== null && other > -55 && lv < other - 18) {
        if (!audio.mismatchSince) audio.mismatchSince = now;
        if (now - audio.mismatchSince > 1500 && $('#chanHint').hidden) {
          const target = S.channel === 'L' ? 'R' : 'L';
          const h = $('#chanHint');
          h.innerHTML = `The signal is on ${target === 'R' ? 'input 2' : 'input 1'}. <br><button type="button">Use ${target === 'R' ? 'input 2' : 'input 1'}</button>`;
          h.hidden = false;
          h.querySelector('button').onclick = () => { S.channel = target; app.save(); $('#channel').value = target; h.hidden = true; audio.mismatchSince = 0; app.emit('channel'); };
        }
      } else audio.mismatchSince = 0;

      const ro = $('#readout'), notes = $('#notes'), st = $('#status');
      let text = '', cls = '';
      if (m.chord) {
        text = m.notes && m.notes.length === 1 ? noteName(m.notes[0]) : m.chord.name;
        cls = m.candidate ? 'cmd' : '';
        notes.textContent = m.notes ? m.notes.map(noteName).join('  ') : '';
      } else if (m.midi != null && m.levelDb > m.gateDb) {
        const n = Math.round(m.midi), c = Math.round((m.midi - n) * 100);
        text = noteName(n); notes.textContent = (c >= 0 ? '+' : '') + c + ' cents';
      } else { text = '–'; cls = 'idle'; notes.textContent = ''; }
      if (ro.textContent !== text) ro.textContent = text;
      ro.className = 'readout ' + cls;
      const chroma = m.chroma;
      pcEls.forEach((el, i) => { el.style.setProperty('--a', chroma ? chroma[i].toFixed(2) : 0); el.classList.toggle('cmd', !!m.candidate); });
      $('#holdfill').style.width = m.candidate ? Math.round(m.holdFrac * 100) + '%' : '0';
      let line;
      const cand = m.candidate, cv = cand && cand.startsWith('v:') ? mine.find(cand.slice(2)) : null;
      const csw = cand && !cv ? switchOf(cand) : null;
      const cname = cv ? mine.label(cv) : csw ? T[cand].name : '';
      const cact = cv ? cv.action : csw ? S.map[csw] : null;
      if (tuning) line = 'Tuner on: gestures are paused.';
      else if (teaching) line = `Strum your ${T[teaching.id].name.toLowerCase()} voicing and let it ring.`;
      else if (m.capturing) line = 'Strum the voicing and let it ring.';
      else if (now < jumpUntil) line = 'Play a note to jump: E = start, F = 10% … C♯ = 90%.';
      else if (cand && m.hint && HINTS[m.hint]) line = HINTS[m.hint](cv ? `your ${cname} voicing` : cname.toLowerCase());
      else if (cand && (cv || csw)) line = `${cname}: ${ACTIONS[cact] ? ACTIONS[cact].label() : 'Nothing'}`;
      else if (statusOverride && now < statusUntil) line = statusOverride;
      else if (m.levelDb <= m.gateDb) line = 'Quiet. Ready for a gesture.';
      else line = 'Listening.';
      if (st.textContent !== line) st.textContent = line;
      trace.push({ t: now, m: m.midi });
    } else {
      $('#mfill').style.width = '0';
      if (statusOverride && $('#status').textContent !== statusOverride) $('#status').textContent = statusOverride;
    }
    while (trace.length && trace[0].t < now - 3000) trace.shift();
    drawTrace(now);
  }

  const cv = $('#trace'), cx = cv.getContext('2d');
  function drawTrace(now) {
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (!W) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx.clearRect(0, 0, W, H);
    const vals = trace.filter((p) => p.m != null).map((p) => p.m);
    if (!vals.length) return;
    let lo = Infinity, hi = -Infinity;
    for (const v of vals) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const mid = (lo + hi) / 2, span = Math.max(14, hi - lo + 4);
    const y = (m) => H / 2 - ((m - mid) / span) * H;
    cx.strokeStyle = C.traceGrid; cx.lineWidth = 1;
    for (let o = Math.ceil((mid - span / 2) / 12) * 12; o < mid + span / 2; o += 12) { cx.beginPath(); cx.moveTo(0, y(o)); cx.lineTo(W, y(o)); cx.stroke(); }
    cx.strokeStyle = C.traceLine; cx.lineWidth = 2; cx.lineJoin = 'round'; cx.beginPath();
    let pen = false;
    for (const p of trace) {
      if (p.m == null) { pen = false; continue; }
      const xx = W - ((now - p.t) / 3000) * W, yy = y(p.m);
      if (!pen) { cx.moveTo(xx, yy); pen = true; } else cx.lineTo(xx, yy);
    }
    cx.stroke();
  }

  // --------------------------------------------------------- settings
  const FIELDS = [
    ['sens', 'sensitivity', (v) => `${v} of 10`],
    ['hold', 'holdMs', (v) => `${v} ms`],
    ['quiet', 'quietMs', (v) => (+v ? `${v} ms` : 'off')],
    ['span', 'glissSpan', (v) => `${v} semitones${INTERVALS[v] ? ' (' + INTERVALS[v] + ')' : ''}`],
    ['gtime', 'glissMaxMs', (v) => `${v} ms`],
    ['cool', 'cooldownMs', (v) => `${v} ms`],
    ['ref', 'refA4', (v) => `A = ${v} Hz`],
  ];
  function bindSettings() {
    for (const [id, key, show] of FIELDS) {
      const el = $('#' + id), out = $('#o-' + id);
      el.value = S[key]; out.textContent = show(S[key]);
      el.oninput = () => { S[key] = +el.value; out.textContent = show(el.value); app.save(); applyEngine(); if (key === 'glissSpan') refreshActionLabels(); if (key === 'refA4') { app.emit('refA4'); renderTunerRef(); } };
    }
  }
  const armed = $('#armed');
  armed.checked = !!S.armed;
  armed.addEventListener('change', () => { S.armed = armed.checked; app.save(); app.toast(S.armed ? 'Gestures control the player' : 'Gestures only light up', S.armed ? '' : 'The player ignores them until you switch this back on'); });

  renderInst(); renderBoard(); renderTeach(); bindSettings(); renderLog();
  return {
    audio, logItems, frame, refreshActionLabels, setTuning, get tuning() { return tuning; }, get tuningBy() { return tuningBy; },
    /** Start listening if needed; resolves true once the input runs. */
    async listen() { if (!audio.running) await startAudio(S.deviceId); return audio.running; },
    // the light in the header: start or stop listening, from any screen
    async toggleListening() {
      if (audio.running) { stopAudio(); setStatus('Stopped listening.'); return false; }
      await startAudio(S.deviceId);
      return audio.running;
    },
    reset() { checkTriggers(); bindSettings(); renderBoard(); renderTeach(); applyEngine(); mine.render(); applyVoicings(); armed.checked = !!S.armed; gateAuto.checked = !!S.gateAuto; gateSlider.value = S.gateDb; renderInst(); },
  };
}

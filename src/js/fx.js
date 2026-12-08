// The effects panel (Transcribe!'s Fx window): Speed, Tuning, EQ, Mix and stored Loops pages.
// It floats over the track and can be dragged by its header.
import { $, $$, esc, fmt, clamp, pitchLabel, noteName } from './util.js';
import { RefTone } from './tone.js';
import { EQ_FREQS, EQ_MIN, EQ_MAX, EQ_PRESETS, flatEq } from './effects.js';
import { C, onTheme } from './theme.js';
import { wheelNotches } from './wheel.js';

const SPEED_PRESETS = [200, 150, 125, 110, 100, 90, 80, 75, 70, 60, 50, 45, 40, 35, 30, 25, 20, 10];

export function initFx(app) {
  const S = app.S, P = app.player, panel = $('#fx');
  const tone = new RefTone();

  // ------------------------------------------------------------ open / move
  function open(page) {
    panel.hidden = false;
    show(page || S.fxPage || 'speed');
    place();
    render();
  }
  function close() { panel.hidden = true; tone.stop(); renderTone(); }
  function toggle(page) { if (panel.hidden || (page && page !== S.fxPage)) open(page); else close(); }
  function show(page) {
    S.fxPage = page; app.save();
    panel.classList.toggle('wide', page === 'eq');
    $$('.fx-tabs button', panel).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.page === page)));
    $$('.fx-page', panel).forEach((p) => { p.hidden = p.dataset.page !== page; });
    if (!panel.hidden) place(); // the EQ page is wider: keep the panel on screen
    render();
  }
  function place() {
    if (!S.fxPos) { // under the toolbar, at the right
      panel.style.left = ''; panel.style.right = '';
      panel.style.top = Math.round($('#screen-track .toolbar').getBoundingClientRect().bottom + 8) + 'px';
      return;
    }
    const r = panel.getBoundingClientRect();
    panel.style.right = 'auto';
    panel.style.left = clamp(S.fxPos.x, 0, window.innerWidth - r.width) + 'px';
    panel.style.top = clamp(S.fxPos.y, 0, window.innerHeight - 60) + 'px';
  }
  $$('.fx-tabs button', panel).forEach((b) => b.addEventListener('click', () => show(b.dataset.page)));
  $('#fxClose').addEventListener('click', close);
  const head = $('#fxHead');
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const r = panel.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    head.setPointerCapture(e.pointerId);
    const move = (ev) => { S.fxPos = { x: ev.clientX - dx, y: ev.clientY - dy }; place(); };
    const up = () => { head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); app.save(); };
    head.addEventListener('pointermove', move); head.addEventListener('pointerup', up);
  });
  window.addEventListener('resize', () => { if (!panel.hidden) place(); });

  // ------------------------------------------------------------------ speed
  const speedPresets = $('#fxSpeedPresets'), slider = $('#fxSpeed'), num = $('#fxSpeedNum');
  speedPresets.innerHTML = SPEED_PRESETS.map((p) => `<button type="button" data-speed="${p}">${p}</button>`).join('');
  speedPresets.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) app.setSpeed(+b.dataset.speed / 100); });
  slider.addEventListener('input', () => app.setSpeed(+slider.value / 100, true));
  num.addEventListener('change', () => app.setSpeed(clamp(+num.value || 100, 5, 200) / 100));
  let beforeHalf = 1;
  $('#fxHalf').addEventListener('click', () => {
    if (Math.abs(P.rate - 0.5) < 0.005) app.setSpeed(beforeHalf);
    else { beforeHalf = P.rate; app.setSpeed(0.5); }
  });

  // ----------------------------------------------------------------- tuning
  const semis = $('#fxSemis'), cents = $('#fxCents');
  semis.addEventListener('input', () => P.setPitch(+semis.value, P.cents));
  cents.addEventListener('input', () => P.setPitch(P.semis, +cents.value));
  $$('[data-semis]', panel).forEach((b) => b.addEventListener('click', () => {
    const v = +b.dataset.semis;
    P.setPitch(v === 0 ? 0 : P.semis + v, v === 0 ? P.cents : P.cents);
  }));
  $('#fxPitchReset').addEventListener('click', () => P.setPitch(0, 0));
  const toneNote = $('#toneNote');
  const NOTES = [];
  for (let m = 28; m <= 84; m++) NOTES.push(m);
  toneNote.innerHTML = NOTES.map((m) => `<option value="${m}"${m === 69 ? ' selected' : ''}>${noteName(m)}</option>`).join('');
  const toneFreq = () => (+S.refA4 || 440) * Math.pow(2, (+toneNote.value - 69) / 12);
  $('#toneBtn').addEventListener('click', () => { if (tone.playing) tone.stop(); else tone.play(toneFreq()); renderTone(); });
  toneNote.addEventListener('change', () => { if (tone.playing) tone.play(toneFreq()); renderTone(); });
  app.on('refA4', () => { if (tone.playing) tone.play(toneFreq()); renderTone(); });
  function renderTone() {
    const b = $('#toneBtn');
    b.textContent = tone.playing ? `Stop (${toneFreq().toFixed(1)} Hz)` : 'Play tone';
    b.setAttribute('aria-pressed', String(tone.playing));
  }

  // ------------------------------------------------------------------ loops
  const loopList = $('#loopList'), posList = $('#posList');
  $('#storeLoop').addEventListener('click', () => {
    const sel = app.view.sel;
    if (!sel) { app.toast('Select something first', 'Drag across the waveform, or double-click between markers'); return; }
    app.doc.addLoop(sel.a, sel.b);
  });
  $('#storePos').addEventListener('click', () => { if (P.has()) app.doc.addPosition(P.time()); });
  function renderStored() {
    const doc = app.doc;
    loopList.innerHTML = doc.loops.length ? doc.loops.map((l) => `<li data-id="${l.id}"><button type="button" data-act="go" title="Loop this">${esc(l.name)}<span class="t num">${fmt(l.a, true)}–${fmt(l.b, true)}</span></button><button type="button" data-act="name">Rename</button><button type="button" data-act="del" aria-label="Delete ${esc(l.name)}">Delete</button></li>`).join('') : '<li><span class="none">None yet. Select a passage, then store it.</span></li>';
    posList.innerHTML = doc.positions.length ? doc.positions.map((p) => `<li data-id="${p.id}"><button type="button" data-act="go" title="Go here">${esc(p.name)}<span class="t num">${fmt(p.t, true)}</span></button><button type="button" data-act="name">Rename</button><button type="button" data-act="del" aria-label="Delete ${esc(p.name)}">Delete</button></li>`).join('') : '<li><span class="none">None yet.</span></li>';
  }
  function storedClick(list, kind) {
    list.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-act]'), li = e.target.closest('li[data-id]');
      if (!b || !li) return;
      const id = li.dataset.id, doc = app.doc;
      const item = (kind === 'loop' ? doc.loops : doc.positions).find((x) => x.id === id);
      if (!item) return;
      if (b.dataset.act === 'go') { if (kind === 'loop') app.recallLoop(item); else { P.seek(item.t); app.view.reveal(item.t); } }
      else if (b.dataset.act === 'del') { if (kind === 'loop') doc.removeLoop(id); else doc.removePosition(id); }
      else if (b.dataset.act === 'name') {
        const r = b.getBoundingClientRect();
        app.pop.show(r.left, r.bottom, `<h4>Rename</h4><label>Name<input type="text" maxlength="60" value="${esc(item.name)}"></label><div class="row"><button type="button" data-cancel>Cancel</button><button type="button" class="primary" data-ok>OK</button></div>`, (el) => {
          el.querySelector('[data-cancel]').onclick = () => app.pop.close();
          el.querySelector('[data-ok]').onclick = () => { const v = el.querySelector('input').value.trim(); if (v) { if (kind === 'loop') doc.renameLoop(id, v); else doc.renamePosition(id, v); } app.pop.close(); };
        });
      }
    });
  }
  storedClick(loopList, 'loop'); storedClick(posList, 'pos');
  app.doc.on('change', renderStored);
  const vol = $('#fxVol');
  vol.value = Math.round(app.fxState.vol * 100);
  vol.addEventListener('input', () => { app.setVolume(+vol.value / 100, true); render(); }); // the recording's own volume
  vol.addEventListener('change', () => app.setVolume(+vol.value / 100));

  // --------------------------------------------------------------------- EQ
  const eqCv = $('#eqCanvas');
  $('#eqPreset').innerHTML = '<option value="">Presets…</option>' + EQ_PRESETS.map((p) => `<option value="${p.id}">${esc(p.label)}</option>`).join('');
  $('#eqPreset').addEventListener('change', (e) => {
    const p = EQ_PRESETS.find((x) => x.id === e.target.value);
    if (p) { app.fxState.eq = { on: true, gains: p.gains() }; app.applyEffects(); }
    e.target.value = '';
  });
  $('#eqFlat').addEventListener('click', () => { app.fxState.eq.gains = flatEq(); app.applyEffects(); });
  $('#eqOn').addEventListener('change', (e) => { app.fxState.eq.on = e.target.checked; app.applyEffects(); });
  const LABELS = { 31.5: '31', 63: '63', 125: '125', 250: '250', 500: '500', 1000: '1k', 2000: '2k', 4000: '4k', 8000: '8k', 16000: '16k' };
  function eqGeom() {
    const W = eqCv.clientWidth, H = eqCv.clientHeight, top = 14, bot = H - 20;
    const y = (db) => top + ((EQ_MAX - db) / (EQ_MAX - EQ_MIN)) * (bot - top);
    const db = (yy) => Math.round(Math.max(EQ_MIN, Math.min(EQ_MAX, EQ_MAX - ((yy - top) / (bot - top)) * (EQ_MAX - EQ_MIN)))) || 0; // no -0
    return { W, H, top, bot, y, db, bw: W / EQ_FREQS.length };
  }
  function drawEq() {
    if (panel.hidden || S.fxPage !== 'eq') return;
    const dpr = window.devicePixelRatio || 1, g = eqGeom();
    if (!g.W) return;
    if (eqCv.width !== Math.round(g.W * dpr) || eqCv.height !== Math.round(g.H * dpr)) { eqCv.width = Math.round(g.W * dpr); eqCv.height = Math.round(g.H * dpr); }
    const cx = eqCv.getContext('2d'); cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx.clearRect(0, 0, g.W, g.H);
    cx.font = '500 10px "Archivo", sans-serif'; cx.textBaseline = 'middle';
    for (const d of [12, 6, 0, -6, -12, -18, -24, -30]) {
      cx.fillStyle = d === 0 ? C.eqZero : C.eqGrid;
      cx.fillRect(0, Math.round(g.y(d)), g.W, 1);
      cx.fillStyle = C.eqText; cx.fillText((d > 0 ? '+' : '') + d, 3, g.y(d) - 6);
    }
    const on = app.fxState.eq.on !== false, gains = app.fxState.eq.gains;
    EQ_FREQS.forEach((f, i) => {
      const x = i * g.bw + 2, w = g.bw - 4, v = gains[i] || 0, y0 = g.y(0), y1 = g.y(v);
      cx.fillStyle = !on ? C.eqOff : v < 0 ? C.eqCut : C.eqBar;
      cx.fillRect(x, Math.min(y0, y1), w, Math.max(2, Math.abs(y1 - y0)));
      if (LABELS[f]) { cx.fillStyle = C.eqText; cx.textAlign = 'center'; cx.fillText(LABELS[f], x + w / 2, g.H - 8); cx.textAlign = 'left'; }
    });
  }
  let eqDrag = null;
  const eqSet = (e) => {
    const r = eqCv.getBoundingClientRect(), g = eqGeom();
    const i = Math.max(0, Math.min(EQ_FREQS.length - 1, Math.floor((e.clientX - r.left) / g.bw)));
    const v = g.db(e.clientY - r.top), gains = app.fxState.eq.gains;
    const from = eqDrag && eqDrag.last != null ? eqDrag.last : i;
    for (let k = Math.min(from, i); k <= Math.max(from, i); k++) gains[k] = v; // painting across bars fills the gaps
    if (eqDrag) eqDrag.last = i;
    app.fxState.eq.on = true;
    app.applyEffects(true);
  };
  eqCv.addEventListener('pointerdown', (e) => { eqCv.setPointerCapture(e.pointerId); eqDrag = { last: null }; eqSet(e); });
  eqCv.addEventListener('pointermove', (e) => { if (eqDrag) eqSet(e); });
  eqCv.addEventListener('pointerup', () => { eqDrag = null; app.applyEffects(); });
  let eqWheelSave = 0;
  eqCv.addEventListener('wheel', (e) => { // the wheel over a band raises or lowers it a dB a notch
    e.preventDefault();
    const n = wheelNotches(e, eqCv);
    if (!n) return;
    const r = eqCv.getBoundingClientRect(), i = Math.max(0, Math.min(EQ_FREQS.length - 1, Math.floor((e.clientX - r.left) / eqGeom().bw)));
    const gains = app.fxState.eq.gains;
    gains[i] = Math.max(EQ_MIN, Math.min(EQ_MAX, (gains[i] || 0) + n)) || 0;
    app.fxState.eq.on = true;
    app.applyEffects(true);
    clearTimeout(eqWheelSave);
    eqWheelSave = setTimeout(() => app.applyEffects(), 300);
  }, { passive: false });
  eqCv.addEventListener('dblclick', (e) => {
    const r = eqCv.getBoundingClientRect(), i = Math.floor((e.clientX - r.left) / eqGeom().bw);
    if (i >= 0 && i < EQ_FREQS.length) { app.fxState.eq.gains[i] = 0; app.applyEffects(); }
  });
  new ResizeObserver(drawEq).observe(eqCv);
  onTheme(() => drawEq());

  // -------------------------------------------------------------------- mix
  $$('#mixMode button').forEach((b) => b.addEventListener('click', () => { app.fxState.mix.mode = b.dataset.mode; app.applyEffects(); }));
  $('#mixPan').addEventListener('input', (e) => { app.fxState.mix.mode = 'mono'; app.fxState.mix.pan = +e.target.value / 100; app.applyEffects(true); });
  $('#keepLow').addEventListener('change', (e) => { app.fxState.mix.keepLow = e.target.checked; app.applyEffects(); });
  const MIX_NOTES = {
    stereo: 'The recording as it is.',
    mono: 'Both speakers play one mix of the two channels. Slide it fully left or right to hear one side alone (Shift+L, Shift+C, Shift+R).',
    karaoke: 'Plays the difference between the channels, which cancels whatever is panned to the centre: usually the lead vocal, often the bass and kick too.',
  };
  function renderMix(can) {
    const m = app.fxState.mix;
    $$('#mixMode button').forEach((b) => { b.setAttribute('aria-checked', String(b.dataset.mode === m.mode)); b.disabled = !can; });
    $('#panField').hidden = m.mode !== 'mono';
    $('#keepLowField').hidden = m.mode !== 'karaoke';
    const pan = Math.round((m.pan || 0) * 100);
    if (document.activeElement !== $('#mixPan')) $('#mixPan').value = pan;
    $('#oPan').textContent = pan === 0 ? 'centre' : pan === -100 ? 'left channel only' : pan === 100 ? 'right channel only' : `${Math.abs(pan)}% ${pan < 0 ? 'left' : 'right'}`;
    $('#keepLow').checked = !!m.keepLow;
    $('#mixNote').textContent = can ? MIX_NOTES[m.mode] || '' : 'The mix can only be changed for recordings opened as files.';
    $('#mixNote').classList.toggle('warn', !can);
  }

  // ----------------------------------------------------------------- render
  function render() {
    const r = P.rate, pct = Math.round(r * 100);
    $('#fxSpeedBig').textContent = pct + '%';
    $('#fxSpeedBig').classList.toggle('on', pct !== 100);
    if (document.activeElement !== slider) slider.value = pct;
    if (document.activeElement !== num) num.value = pct;
    const yt = P.kind === 'yt', allowed = P.allowedRates();
    $$('button', speedPresets).forEach((b) => {
      const v = +b.dataset.speed / 100;
      b.setAttribute('aria-pressed', String(Math.abs(v - r) < 0.004));
      b.disabled = !!(allowed && !allowed.some((x) => Math.abs(x - v) < 0.004));
    });
    $('#fxSpeedNote').textContent = yt ? 'YouTube plays at its own steps between 25% and 200%; other speeds round to the nearest one.'
      : P.kind === 'media' ? 'This file plays in simple mode: speed down to 6%, no pitch shift.'
      : 'Slowing down keeps the pitch. Any speed from 5% to 200%.';
    $('#fxSpeedNote').classList.toggle('warn', yt || P.kind === 'media'); // a limit stays in view when descriptions are folded
    // tuning
    const can = P.has() ? P.canPitch() : true;
    $('#fxPitchBig').textContent = pitchLabel(P.semis, P.cents) === '0' ? '0 st' : pitchLabel(P.semis, P.cents).replace(/^([+−]?\d+)/, '$1 st');
    $('#fxPitchBig').classList.toggle('on', !!(P.semis || P.cents));
    if (document.activeElement !== semis) semis.value = P.semis;
    if (document.activeElement !== cents) cents.value = P.cents;
    $('#oSemis').textContent = (P.semis > 0 ? '+' : '') + P.semis;
    $('#oCents').textContent = (P.cents > 0 ? '+' : '') + P.cents + ' cents';
    for (const el of [semis, cents, $('#fxPitchReset'), ...$$('[data-semis]', panel)]) el.disabled = !can;
    const note = $('#fxTuneNote');
    note.classList.toggle('warn', !can);
    note.textContent = can ? 'Shift by semitones to play along in another key; fine-tune to match a recording that isn’t at A = 440.'
      : yt ? 'YouTube videos can’t be pitch-shifted here. Open the recording as a file for pitch and tuning.' : 'This file plays in simple mode, which can’t shift pitch.';
    $('#oVol').textContent = Math.round(app.fxState.vol * 100) + '%';
    if (document.activeElement !== vol) vol.value = Math.round(app.fxState.vol * 100);
    renderTone();
    const fxOk = !P.has() || P.kind === 'audio';
    $('#eqOn').checked = app.fxState.eq.on !== false;
    for (const el of [$('#eqOn'), $('#eqPreset'), $('#eqFlat')]) el.disabled = !fxOk;
    $('#eqNote').textContent = fxOk ? 'Drag across the bars to boost or cut. Cuts go down to −30 dB, enough to pull one part out of a mix. Double-click a bar to reset it.' : 'The EQ only works on recordings opened as files.';
    $('#eqNote').classList.toggle('warn', !fxOk);
    drawEq();
    renderMix(fxOk);
  }
  P.on('fx', render); P.on('media', render); app.on('effects', render);
  renderStored();
  return { open, close, toggle, render, get isOpen() { return !panel.hidden; } };
}

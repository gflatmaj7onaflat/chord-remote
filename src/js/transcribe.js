// Transcription. Find bars hears the beats and downbeats (Beat This!) and puts a measure marker on every
// bar; Transcribe hears the notes of the whole mix or of one separated stem (Basic Pitch) and the Score
// pane writes them out as standard notation on those bars, following playback. MusicXML, MIDI and a
// printed score take it on to other programs. What the note network heard is kept per recording, so
// changing the note settings later decodes it again in an instant.
import { $, esc, clamp, debounce } from './util.js';
import * as BP from './basicpitch.js';
import * as SC from './score.js';
import * as BARS from './bars.js';
import * as MX from './musicxml.js';
import * as PARTS from './parts.js';
import { groupOfProgram, DRUMS_GROUP } from '../../desktop/mt3.mjs';
import * as store from './notestore.js';
import { decode44 } from './audiofile.js';
import { fingerprint } from './project.js';
import { STEMS } from './stems.js';
import { initScoreView, sheetOf } from './scoreview.js';
import { onTheme } from './theme.js';

const here = (p) => new URL(p, location.href).href;
const BEAT_MODEL = {
  desktop: { url: 'downloads/beat-this.onnx', size: 83008106, sha256: '5d8a94ce99fb33a6b26df6f6d8076decd52b8fd9439e3206d9b8bcdb1c2881bd', cache: false, host: 'GitHub' },
  web: { url: 'https://huggingface.co/musetric/beat-this-onnx/resolve/main/beat_this.onnx', size: 83143431, sha256: '078572af6ca47741e06a82d09525d13c793eaa8e311a8cf15e831dcd7e73f218', cache: true, host: 'Hugging Face' },
};
const VERDICTS = 'chordRemote.gpuVerdicts';
export const SCORE_DEFAULTS = { instrument: 'auto', key: 'auto', sub: 4, triplets: true, meter: 'auto', single: null, onset: 0.5, frame: 0.3, minLenMs: 128, source: 'mix', barBeats: 'same', engine: 'muscriptor', groups: null, swing: 'auto' };
// beats in a bar: 'same' (one time signature, the one heard most), 'heard' (as heard: it may change), or a number
const BAR_BEATS = [['same', 'One throughout'], [2, '2 beats'], [3, '3 beats'], [4, '4 beats'], [5, '5 beats'], [6, '6 beats'], [7, '7 beats'], ['heard', 'As heard (may change)']];
const KEYS = [];
for (let f = -6; f <= 6; f++) KEYS.push({ id: `${f},major`, fifths: f, mode: 'major' });
for (let f = -6; f <= 6; f++) KEYS.push({ id: `${f},minor`, fifths: f, mode: 'minor' });

export function initTranscribe(app) {
  const S = app.S, P = app.player, doc = app.doc;
  const pane = $('#score'), status = $('#scStatus');
  const T = app.transcription = {
    raw: null, // { frames, note, onset } as bytes: what the note network heard
    meta: null, // { source, rate, frames, created }
    notes: null, // [{ t0, t1, p, a }] in the recording's time and pitch
    score: null, xml: '', error: '',
    settings: Object.assign({}, SCORE_DEFAULTS, S.score || {}),
    job: null, key: null, fromProject: false, beatModel: null,
    imported: null, // a score read back in: { name, text, doc, score, laid, sheet, notes, semis }
  };
  const view = initScoreView(app, {
    view: $('#scView'), sheet: $('#scSheet'), head: $('#scHead'),
    onSeek: (t) => { P.seek(t); app.emit('seeked'); },
    size: (hz) => sizeStrip(hz),
  });

  // The strip's height: its own (the score's height at the usual size) until its top edge is dragged, then
  // the height it was dragged to; never so tall that the waveform (and the video, when there is one) is
  // squeezed under the height it needs. The score is drawn to fill the strip's height.
  const track = pane.parentElement, bar = pane.querySelector('.score-bar'), scView = $('#scView'), grip = $('#scGrip');
  function room() {
    let used = bar.offsetHeight + grip.offsetHeight;
    for (const el of track.children) {
      if (el === pane || el.id === 'work' || el.hidden || getComputedStyle(el).position === 'fixed') continue;
      used += el.offsetHeight;
    }
    const video = $('#videobox');
    const workMin = 170 + (video && !video.hidden ? 67 : 0) + 10; // the waveform's and the video's own minimums
    return track.clientHeight - used - workMin;
  }
  const BORDER = 1;
  function stripHeight(hz) {
    const own = hz ? clamp(Math.round(hz * 0.9 + 20), 110, 360) : 130;
    return Math.round(Math.max(56, Math.min(S.scoreH > 0 ? S.scoreH : own, room())));
  }
  /** Size the strip for a score hz pixels tall at zoom 1; returns the height to draw it in. */
  function sizeStrip(hz) {
    const h = stripHeight(hz);
    if (scView.style.height !== h + 'px') scView.style.height = h + 'px';
    return scView.clientHeight - 6;
  }
  const refit = debounce(() => view.refit(), 160);
  function fit() {
    if (pane.hidden) return;
    sizeStrip(view.natural());
    if (view.hasScore()) refit();
  }
  const ro = new ResizeObserver(() => fit());
  for (const el of [track, bar, $('.toolbar'), $('#spec'), $('#videobox')]) if (el) ro.observe(el);
  // drag the strip's top edge: taller or shorter, the score with it; a double-click gives it its own height back
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId); grip.classList.add('drag');
    const y0 = e.clientY, h0 = scView.offsetHeight, max = Math.max(56, room() + (h0 - scView.offsetHeight));
    const move = (ev) => {
      const h = Math.round(clamp(h0 + (y0 - ev.clientY), 56, Math.max(56, max)));
      scView.style.height = h + 'px';
      S.scoreH = h;
      view.preview((h - 6 - BORDER) / Math.max(1, h0 - 6 - BORDER), (h - h0) / 2);
    };
    const up = () => {
      grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up);
      grip.classList.remove('drag');
      app.save();
      view.preview(1, 0);
      fit();
    };
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
  });
  grip.addEventListener('dblclick', () => { S.scoreH = null; app.save(); fit(); });
  grip.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowUp' ? 12 : e.key === 'ArrowDown' ? -12 : 0;
    if (!d) return;
    e.preventDefault();
    S.scoreH = clamp(scView.offsetHeight + d, 56, Math.max(56, room()));
    app.save(); fit();
  });

  // ------------------------------------------------------------ settings
  const instrSel = $('#scInstr'), keySel = $('#scKey');
  // the model: MuScriptor (every instrument, in the desktop app) or Basic Pitch (notes, quickly)
  const MS = app.desktop && app.desktop.muscriptor;
  const engine = () => (MS && T.settings.engine !== 'basic' ? 'muscriptor' : 'basic');
  /** What the notes on hand came from: 'muscriptor' or 'basic'. */
  const heardBy = () => (T.meta && T.meta.engine === 'muscriptor' ? 'muscriptor' : 'basic');
  function instrOptions() {
    if (engine() === 'muscriptor') {
      // MuScriptor: every instrument it hears, one, or several (each becomes a part of the score)
      const g = T.settings.groups;
      const several = g && g.length > 1 ? `<option value="custom">${esc(g.map(PARTS.nameOf).join(', '))}</option>` : '';
      instrSel.innerHTML = '<option value="all">Every instrument</option>' + several + PARTS.CHOICES.map((c) => `<option value="g${c.id}">${esc(c.name)}</option>`).join('') + '<option value="several">Several…</option>';
      instrSel.value = !g || !g.length ? 'all' : g.length > 1 ? 'custom' : 'g' + g[0];
      instrSel.title = 'The instruments to write, each a part. MuScriptor listens for these when you transcribe, so choose every one that plays (Several…); then one of them alone narrows the score to it.';
    } else {
      instrSel.innerHTML = SC.INSTRUMENTS.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('');
      instrSel.value = T.settings.instrument;
      instrSel.title = 'The staff and the range of notes';
    }
  }
  function keyOptions() {
    const auto = T.score && T.settings.key === 'auto' ? ` (${SC.keyName(T.score.key.fifths, T.score.key.mode)})` : '';
    keySel.innerHTML = `<option value="auto">Automatic${esc(auto)}</option>` + KEYS.map((k) => `<option value="${k.id}">${esc(SC.keyName(k.fifths, k.mode))}</option>`).join('');
    keySel.value = T.settings.key === 'auto' ? 'auto' : `${T.settings.key.fifths},${T.settings.key.mode}`;
  }
  /** The stems there are to transcribe from (besides the whole mix). */
  const stemChoices = () => { const st = app.stems; return st && st.loaded ? STEMS.filter((x) => x.id !== 'drums') : []; };
  function showSettings() { instrOptions(); keyOptions(); }
  function setSetting(k, v, { redecode } = {}) {
    T.settings[k] = v;
    S.score = Object.assign({}, T.settings); app.save();
    app.persist();
    if (redecode) decode(); else rebuild();
  }
  const saveSettings = () => { S.score = Object.assign({}, T.settings); app.save(); app.persist(); };
  function setGroups(groups) {
    T.settings.groups = groups && groups.length ? [...new Set(groups)].sort((a, b) => a - b) : null;
    saveSettings(); instrOptions();
    rebuild(); // the parts on hand follow at once; transcribing again listens for just these
  }
  instrSel.addEventListener('change', () => {
    if (engine() === 'basic') { setSetting('instrument', instrSel.value, { redecode: true }); return; }
    const v = instrSel.value;
    if (v === 'all') setGroups(null);
    else if (v === 'custom') return;
    else if (v === 'several') chooseSeveral();
    else setGroups([+v.slice(1)]);
  });
  /** Several instruments: a list to tick. */
  function chooseSeveral() {
    const r = instrSel.getBoundingClientRect(), on = new Set(T.settings.groups || []);
    // the instruments heard last time first
    const heardGroups = new Set((T.notes || []).map((n) => n.g).filter((g) => g != null));
    const list = [...PARTS.CHOICES].sort((a, b) => (heardGroups.has(b.id) ? 1 : 0) - (heardGroups.has(a.id) ? 1 : 0) || a.name.localeCompare(b.name));
    app.pop.show(r.left, r.bottom, `<h4>Instruments to write</h4>
      <div class="pop-list">${list.map((c) => `<label class="check"><input type="checkbox" value="${c.id}"${on.has(c.id) ? ' checked' : ''}> ${esc(c.name)}${heardGroups.has(c.id) ? ' <span class="dim">heard</span>' : ''}</label>`).join('')}</div>
      <p class="fx-note">Each becomes a part of the score, and MuScriptor listens for these when you transcribe again. Tick every instrument that plays: it writes what it hears as one of those ticked.</p>
      <div class="row"><button type="button" data-all>Every instrument</button><button type="button" class="primary" data-ok>Done</button></div>`, (el) => {
      const ticked = () => [...el.querySelectorAll('input:checked')].map((x) => +x.value);
      el.querySelector('.pop-list').addEventListener('change', () => setGroups(ticked())); // closed any way, the ticks hold
      el.querySelector('[data-ok]').onclick = () => { setGroups(ticked()); app.pop.close(); };
      el.querySelector('[data-all]').onclick = () => { setGroups(null); app.pop.close(); };
    });
    app.pop.onClose = () => instrOptions(); // closed without Done: the list shows what's chosen
  }
  // Parameters: what only takes effect the next time you transcribe (what to hear, which model, its size)
  $('#scParams').addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect(), s = T.settings, stems = stemChoices();
    const src = stems.some((x) => x.id === s.source) ? s.source : 'mix';
    const size = S.muscriptorSize === 'small' ? 'small' : 'medium';
    app.pop.show(r.left, r.bottom, `<h4>Parameters</h4>
      <label>From<select data-k="source"${stems.length ? '' : ' disabled title="Separate the stems (Fx → Stems) to transcribe just one instrument"'}><option value="mix">The whole mix</option>${stems.map((x) => `<option value="${x.id}">The ${esc(x.label.toLowerCase())} stem</option>`).join('')}</select></label>
      ${MS ? `<label>Model<select data-k="engine"><option value="muscriptor">MuScriptor: every instrument, a part each</option><option value="basic">Basic Pitch: quick, one instrument</option></select></label>
      <label data-size${engine() === 'muscriptor' ? '' : ' hidden'}>Size<select data-k="size"><option value="medium">Medium: the best (340 MB)</option><option value="small">Small: about three times faster (132 MB)</option></select></label>` : ''}
      <p class="fx-note">These take effect the next time you transcribe.${stems.length ? '' : ' Separate the stems (Fx → Stems) to transcribe one of them.'}</p>`, (el) => {
      el.querySelector('[data-k=source]').value = src;
      if (MS) { el.querySelector('[data-k=engine]').value = engine(); el.querySelector('[data-k=size]').value = size; }
      el.addEventListener('change', (ev) => {
        const k = ev.target.dataset.k, v = ev.target.value;
        if (k === 'source') T.settings.source = v;
        else if (k === 'engine') { T.settings.engine = v; el.querySelector('[data-size]').hidden = v !== 'muscriptor'; instrOptions(); }
        else if (k === 'size') { S.muscriptorSize = v; app.save(); }
        saveSettings(); say();
      });
    });
  });
  keySel.addEventListener('change', () => {
    const k = KEYS.find((x) => x.id === keySel.value);
    setSetting('key', k ? { fifths: k.fifths, mode: k.mode } : 'auto');
  });

  $('#scMore').addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect(), s = T.settings;
    const ins = SC.instrument(s.instrument), single = s.single == null ? ins.single : s.single;
    app.pop.show(r.left, r.bottom, `<h4>Rhythm and notes</h4>
      <label>Shortest note<select data-k="sub"><option value="4">Sixteenth</option><option value="2">Eighth</option></select></label>
      <label>Time signature<select data-k="barBeats">${BAR_BEATS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
      <label>Swing<select data-k="swing"><option value="auto">Automatic</option><option value="straight">Straight</option><option value="swing">Swung eighths</option></select></label>
      <label>Beats<select data-k="meter"><option value="auto">Automatic</option><option value="simple">Split in two (4/4, 3/4…)</option><option value="compound">Split in three (6/8, 12/8…)</option></select></label>
      <label class="check"><input type="checkbox" data-k="triplets"${s.triplets ? ' checked' : ''}> Triplets where they’re played</label>
      <div class="pop-group"${heardBy() === 'muscriptor' ? ' hidden' : ''}>
      <label class="check"><input type="checkbox" data-k="single"${single ? ' checked' : ''}> One note at a time</label>
      <label>Split notes at softer attacks <input type="range" data-k="onset" min="0.25" max="0.85" step="0.05" value="${s.onset}"></label>
      <label>Notes heard less surely <input type="range" data-k="frame" min="0.15" max="0.6" step="0.05" value="${0.75 - s.frame}"></label>
      <label>Shortest note heard <output>${Math.round(s.minLenMs)} ms</output><input type="range" data-k="minLenMs" min="40" max="300" step="4" value="${s.minLenMs}"></label>
      </div>
      <p class="fx-note">One time signature throughout lays the bars again at a steady count; as heard, a loud hit can start a bar of its own. Swung eighths are written as plain eighths under a Swing marking.${heardBy() === 'muscriptor' ? '' : ' The sliders change what counts as a note. Further right: more notes.'}</p>
      <div class="row"><button type="button" data-reset>Defaults</button><button type="button" class="primary" data-ok>Done</button></div>`, (el) => {
      el.querySelector('[data-k=sub]').value = String(s.sub);
      el.querySelector('[data-k=meter]').value = s.meter;
      el.querySelector('[data-k=barBeats]').value = String(s.barBeats);
      el.querySelector('[data-k=swing]').value = s.swing || 'auto';
      const slide = debounce((k, v) => setSetting(k, v, { redecode: true }), 250);
      el.addEventListener('change', (ev) => {
        const k = ev.target.dataset.k;
        if (k === 'sub') setSetting('sub', +ev.target.value);
        else if (k === 'meter') setSetting('meter', ev.target.value);
        else if (k === 'swing') setSetting('swing', ev.target.value);
        else if (k === 'barBeats') { const v = ev.target.value; setBarBeats(/^\d+$/.test(v) ? +v : v); }
        else if (k === 'triplets') setSetting('triplets', ev.target.checked);
        else if (k === 'single') setSetting('single', ev.target.checked === ins.single ? null : ev.target.checked, { redecode: true });
      });
      el.addEventListener('input', (ev) => {
        const k = ev.target.dataset.k;
        if (k === 'onset') slide('onset', 1.1 - +ev.target.value);
        else if (k === 'frame') slide('frame', 0.75 - +ev.target.value);
        else if (k === 'minLenMs') { ev.target.previousElementSibling.textContent = (340 - +ev.target.value) + ' ms'; slide('minLenMs', 340 - +ev.target.value); }
      });
      // the sliders read "more notes to the right": they show the thresholds turned around
      el.querySelector('[data-k=onset]').value = String(1.1 - s.onset);
      el.querySelector('[data-k=minLenMs]').value = String(340 - s.minLenMs);
      el.querySelector('[data-k=minLenMs]').previousElementSibling.textContent = Math.round(s.minLenMs) + ' ms';
      el.querySelector('[data-ok]').onclick = () => app.pop.close();
      el.querySelector('[data-reset]').onclick = () => {
        const keep = { instrument: T.settings.instrument, key: T.settings.key, source: T.settings.source, barBeats: T.settings.barBeats, engine: T.settings.engine, groups: T.settings.groups };
        T.settings = Object.assign({}, SCORE_DEFAULTS, keep);
        S.score = Object.assign({}, T.settings); app.save(); app.persist();
        app.pop.close(); decode();
      };
    });
  });

  // -------------------------------------------------------------- status
  function say(text) {
    const j = T.job;
    if (text != null) T.error = text;
    let s = '';
    if (j) {
      const pct = (a, b) => (b ? Math.round((100 * a) / b) + ' %' : '');
      if (j.stage === 'prepare') s = j.kind === 'beats' ? 'Finding bars: reading the audio…' : 'Reading the audio…';
      else if (j.stage === 'download') s = `Downloading ${j.by === 'muscriptor' ? 'MuScriptor' : 'the bar finder'} (${pct(j.loaded, j.bytes)} of ${Math.round(j.bytes / 1e6)} MB), once`;
      else if (j.kind === 'beats') s = `Finding bars${j.device === 'gpu' ? ' on the graphics card' : ''}… ${pct(j.done, j.total)}`;
      else if (j.by === 'muscriptor') {
        if (j.stage === 'load') s = 'Starting MuScriptor…';
        else {
          // the time left, from the pace so far
          const per = j.done ? (performance.now() - j.tRun) / j.done : 0, left = per * (j.total - j.done) / 1000;
          const eta = j.done ? (left > 90 ? `, about ${Math.round(left / 60)} min left` : left > 5 ? `, about ${Math.round(left / 5) * 5} s left` : '') : '';
          s = `MuScriptor is hearing every instrument… ${pct(j.done, j.total)}${eta}`;
        }
      } else s = `Hearing the notes… ${pct(j.done, j.total)}`;
    } else if (T.error) s = T.error;
    else if (T.imported) {
      const I = T.imported, parts = I.score.parts.length;
      s = I.laid ? `${I.name}: ${I.score.count} measures${parts > 1 ? `, ${parts} parts` : ''}, laid on the bars. Transcribe again or close it to go back.` : `${I.name} needs bars to lie on: use Find bars, or add measure markers.`;
    } else if (T.notes && heardBy() === 'muscriptor') {
      const parts = T.score && T.score.parts ? T.score.parts : [];
      const count = (pt) => pt.src.length.toLocaleString('en');
      s = (parts.length ? parts.map((pt) => `${pt.name} ${count(pt)}`).join(', ') + ` notes${fromWhat()} (MuScriptor)` : `${T.notes.length} notes${fromWhat()} (MuScriptor)`) + swingNote();
      // choosing some of what it wrote only narrows the score; an instrument it wasn't listening for (or, left
      // to itself, didn't hear) needs another listen, told everything that plays: told only some of them,
      // MuScriptor writes the others as those
      const want = T.settings.groups || [], asked = T.meta.groups || [], heardG = new Set(T.notes.map((n) => n.g));
      const missing = want.filter((g) => (asked.length ? !asked.includes(g) : !heardG.has(g)));
      if (missing.length) s += `. To hear ${and(missing.map(PARTS.nameOf))}, choose Several…, tick ${missing.length > 1 ? 'them' : 'it'} with everything else that plays, and transcribe again`;
      else if (engine() === 'basic') s += '. Transcribe again to hear it with Basic Pitch.';
      // left to itself it can name an instrument wrongly (a horn as a voice); told what to expect, it rarely does
      else if (!asked.length) s += '. Wrong instruments? Under Instrument, choose Several…, tick every one that plays, and transcribe again: it listens better when told.';
    } else if (T.notes) {
      const bars = T.score ? T.score.bars.length : 0;
      s = `${T.notes.length} notes${fromWhat()}` + (bars ? `, ${bars} bars` : '') + swingNote() + (T.fromProject ? ' (from the project file)' : '') + (engine() === 'muscriptor' && T.meta && !T.fromProject ? '. Transcribe again to hear every instrument with MuScriptor.' : '');
      // one instrument out of a band comes out cleaner from its own stem
      if (engine() === 'basic' && T.meta && T.meta.source === 'mix' && !['auto', 'piano'].includes(T.settings.instrument) && !(app.stems && app.stems.loaded)) s += '. For a cleaner line, transcribe its stem (Fx → Stems).';
      else if (T.meta && T.settings.source !== T.meta.source && (T.settings.source === 'mix' || stemChoices().some((x) => x.id === T.settings.source))) s += `. Transcribe again to hear ${T.settings.source === 'mix' ? 'the whole mix' : `the ${T.settings.source} stem`}.`;
    } else if (P.kind === 'yt') s = 'YouTube doesn’t share its audio: open the recording as a file to transcribe it.';
    status.textContent = s;
    status.title = s;
    // the progress on the button too: the status can be narrow
    const share = j && j.stage === 'run' && j.total ? ` ${Math.round((100 * j.done) / j.total)} %` : j && j.stage === 'download' && j.bytes ? ` ${Math.round((100 * j.loaded) / j.bytes)} %` : '';
    $('#scGo').textContent = j ? 'Stop' + share : T.notes || T.imported ? 'Transcribe again' : 'Transcribe';
    $('#scGo').classList.toggle('primary', !(T.notes || T.imported) || !!j);
    const can = !!app.media && P.kind === 'audio';
    $('#scGo').disabled = !can;
    for (const b of [$('#scBars'), $('#mkFind')]) b.disabled = !can || !!j;
    const hasBars = !!app.media && doc.barGrid(app.view.duration).length > 1;
    for (const b of [$('#scHalf'), $('#scDouble')]) b.disabled = !hasBars || !!j;
    $('#scExport').disabled = !(T.score || (T.imported && T.imported.laid));
    $('#scImport').disabled = !app.media || !!j;
    // an imported score is what it is: the transcription's settings wait until it's closed
    for (const el of [instrSel, keySel]) el.disabled = !!T.imported;
    empty();
  }
  const and = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0] || '');
  /** What MuScriptor wrote, as parts, whatever's chosen to show: [{ g, name, n }], most notes first. */
  const heardParts = () => (T.notes && heardBy() === 'muscriptor' ? PARTS.partsOf(T.notes).map((pt) => ({ g: pt.g, name: pt.name, n: pt.notes.length })).sort((a, b) => b.n - a.n) : []);
  /** The instruments chosen aren't in this transcription: say what is. */
  function noParts() {
    const chosen = T.settings.groups || [], asked = (T.meta && T.meta.groups) || [], heard = heardParts();
    const told = chosen.some((g) => asked.includes(g)), them = chosen.length > 1 ? 'them' : 'it';
    let m = `MuScriptor didn’t write any notes as ${and(chosen.map(PARTS.nameOf))} this time${told ? `, though it was listening for ${them}` : ''}.`;
    if (heard.length) m += ` It wrote ${and(heard.map((h) => `${h.name} (${h.n.toLocaleString('en')})`))}: choose ${heard.length > 1 ? 'them' : 'it'} under Instrument, or Every instrument.${told ? ` It may have heard ${them} as one of those.` : ''}`;
    return m;
  }
  /** ' from the bass stem'; the whole mix goes without saying unless there are stems to choose from. */
  const fromWhat = () => (T.meta && T.meta.source !== 'mix' ? ` from the ${T.meta.source} stem` : stemChoices().length ? ' from the whole mix' : '');
  /** ', swung 2:1' when the score has swing in it. */
  function swingNote() {
    const sw = T.score && T.score.swing ? T.score.swing.filter((x) => x > 0.5) : [];
    if (!sw.length) return '';
    const r = sw.reduce((a, x) => a + x, 0) / sw.length;
    return `, swung ${SC.swingRatio(r).join(':')}${sw.length < T.score.swing.length ? ' in places' : ''}`;
  }
  function empty() {
    const el = $('#scEmpty');
    let msg = '';
    if (!app.media) msg = 'Open a recording, then Transcribe writes out its notes here.';
    else if (T.imported) msg = T.imported.laid ? '' : 'The imported score needs bars to lie on: use Find bars, or add measure markers.';
    else if (P.kind !== 'audio') msg = 'Transcribing needs the recording’s audio: open it as a file.';
    else if (!T.notes && !T.job) msg = 'Transcribe hears the notes and writes them out on your bars. Without measure markers it finds the bars first.';
    else if (T.notes && !T.score && !T.job) {
      msg = !T.notes.length ? 'No notes heard. Try the sliders under Rhythm and notes, further right.'
        : T.why === 'parts' ? noParts()
        : T.why === 'bars' ? 'No bars to write the notes on: add measure markers, or use Find bars.'
        : 'Couldn’t write these notes on the bars.';
    }
    el.textContent = msg;
    el.hidden = !msg;
  }

  // ---------------------------------------------------------------- jobs
  const threads = () => { const hc = navigator.hardwareConcurrency || 2; return typeof SharedArrayBuffer === 'undefined' ? 1 : clamp(hc <= 4 ? hc : hc - 1, 1, 12); };
  const verdicts = () => { try { return JSON.parse(localStorage.getItem(VERDICTS) || '{}'); } catch (e) { return {}; } };

  /** Mono 22,050 Hz audio of the mix or a stem; rate > 1 plays it a little fast to undo a flat tuning. */
  async function audio22(source, rate = 1, sr = 22050) {
    let L, R;
    if (source === 'mix') [L, R] = await decode44(app.mediaFile);
    else { const st = await app.stems.stems44(); [L, R] = st[source]; }
    const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil((L.length * sr) / 44100 / rate)), sr);
    const buf = ctx.createBuffer(2, L.length, 44100);
    buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
    const src = ctx.createBufferSource();
    src.buffer = buf; src.playbackRate.value = rate;
    src.connect(ctx.destination); src.start();
    return (await ctx.startRendering()).getChannelData(0);
  }

  function runWorker(kind, msg, transfer) {
    return new Promise((resolve, reject) => {
      const w = new Worker('transcribeworker.js', { type: 'module' });
      const j = T.job;
      j.worker = w; j.reject = reject;
      w.onerror = (e) => { e.preventDefault(); reject(new Error(e.message || 'it stopped unexpectedly')); };
      w.onmessage = (e) => {
        const m = e.data;
        if (T.job !== j) return;
        if (m.type === 'download') { j.stage = 'download'; j.loaded = m.loaded; j.bytes = m.total; }
        else if (m.type === 'device') { j.stage = 'run'; j.device = m.device; if (m.reason) app.toast('Finding bars on the processor', m.reason); }
        else if (m.type === 'gpuVerdict') { const v = verdicts(); v[m.key] = m.ok; try { localStorage.setItem(VERDICTS, JSON.stringify(v)); } catch (err) { /* checked again next time */ } }
        else if (m.type === 'progress') { j.stage = 'run'; j.done = m.done; j.total = m.total; }
        else if (m.type === 'error') reject(new Error(m.message));
        else if (m.type === kind) resolve(m);
        say();
      };
      w.postMessage(Object.assign({ type: kind, assets: { ort: here('vendor/ort/'), notesModel: here('models/basic-pitch.onnx') }, threads: threads() }, msg), transfer);
    });
  }
  function endJob() { if (T.job && T.job.worker) T.job.worker.terminate(); T.job = null; say(); }
  function stop() { const j = T.job; if (!j) return; if (j.cancel) j.cancel(); if (j.reject) j.reject(new Error('stopped')); endJob(); }

  /** Find bars: measure markers on the downbeats, with the beats in between. */
  async function findBars() {
    if (T.job || !app.media || P.kind !== 'audio') return false;
    const media = app.media;
    T.job = { kind: 'beats', stage: 'prepare', done: 0, total: 0 };
    say('');
    try {
      const audio = await audio22('mix');
      if (app.media !== media || !T.job) return false;
      const model = T.beatModel || (app.desktop ? BEAT_MODEL.desktop : BEAT_MODEL.web); // (tests point beatModel at a local copy)
      const m = await runWorker('beats', { audio, model: Object.assign({}, model, { url: here(model.url) }), device: S.stemDevice === 'cpu' ? 'cpu' : 'auto', gpuVerdicts: verdicts(), allowSoftwareGpu: !!(app.stems && app.stems.allowSoftwareGpu) }, [audio.buffer]);
      endJob();
      if (app.media !== media) return false;
      const flags = new Set(m.downbeats.map((t) => m.beats.indexOf(t)).filter((i) => i >= 0));
      const found = BARS.compact({ t: m.beats, d: m.strength || m.beats.map((_, i) => (flags.has(i) ? 3 : -3)), f: [...flags] });
      const r = found ? layAndSet(found) : null;
      if (!r) { say('No beat found: mark the bars by hand.'); return false; }
      app.toast(`Found ${r.bars} bars`, `${r.count ? `${r.count}/4 throughout` : `mostly ${r.common}/4`}, about ${r.bpm} BPM. Undo (Ctrl+Z) puts the old markers back.`);
      say('');
      return true;
    } catch (e) {
      const stopped = /stopped/.test(e.message);
      endJob();
      if (!stopped) say('Couldn’t find the bars: ' + e.message);
      return false;
    }
  }

  /** Lay the bars from what was heard, with the time signature setting, as one undo step. */
  function layAndSet(found) {
    const r = BARS.layBars(found, T.settings.barBeats);
    if (!r.downbeats.length || r.beats.length < 2) return null;
    const dur = app.view.duration;
    doc.setBars(r.beats, r.downbeats, dur, BARS.compact(found));
    const ms = doc.measures(dur), counts = {};
    for (const x of ms) counts[x.beats] = (counts[x.beats] || 0) + 1;
    const common = +Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    const spb = (r.beats[r.beats.length - 1] - r.beats[0]) / (r.beats.length - 1);
    return { bars: ms.length, count: r.count, common, bpm: Math.round(60 / spb) };
  }
  /** What was heard (or, for bars marked by hand, the bars as they are). */
  const heard = () => doc.found || BARS.foundFromBars(doc.barGrid(app.view.duration));
  const shownCount = (found) => (typeof T.settings.barBeats === 'number' ? T.settings.barBeats : BARS.typicalCount(found));
  /** Half or double time: the beats at half or twice the pace, the bars with them. */
  function tempoBy(f) {
    const found = heard();
    if (!found) { app.toast('No bars yet', 'Find bars first, or mark them.'); return; }
    const next = (f < 1 ? BARS.halfTime : BARS.doubleTime)(found, shownCount(BARS.normalise(found)));
    const r = next && layAndSet(next);
    if (!r) { app.toast('That didn’t leave any bars', ''); return; }
    app.toast(f < 1 ? 'Half time' : 'Double time', `${r.bars} bars at about ${r.bpm} BPM. Undo (Ctrl+Z) goes back.`);
    say();
  }
  /** The time signature setting: the bars laid again from what was heard. */
  function setBarBeats(v) {
    T.settings.barBeats = v;
    S.score = Object.assign({}, T.settings); app.save(); app.persist();
    const found = app.media && heard();
    if (!found) return;
    const r = layAndSet(found);
    if (r) app.toast(r.count ? `${r.count}/4 throughout` : 'Bars as heard', `${r.bars} bars. Undo (Ctrl+Z) goes back.`);
  }

  /** Transcribe: find the bars if there are none, hear the notes, write the score. */
  async function transcribe() {
    if (T.job) { stop(); return; }
    if (!app.media || P.kind !== 'audio') return;
    const by = engine();
    // MuScriptor's model comes from Hugging Face the first time, on its makers' terms: say so first
    if (by === 'muscriptor' && !(await muscriptorAgreed())) return;
    if (T.imported) closeImport();
    const media = app.media, source = T.settings.source === 'mix' || stemChoices().some((x) => x.id === T.settings.source) ? T.settings.source : 'mix';
    // no bars: find them first (if that fails, the notes still come, and the pane says what's missing)
    if (!doc.barGrid(app.view.duration).length && !(await findBars()) && T.error) app.toast('No bars found', T.error.replace(/^Couldn’t find the bars: /, ''));
    if (app.media !== media) return;
    T.job = { kind: 'notes', by, stage: 'prepare', done: 0, total: 0, t0: performance.now() };
    say('');
    try {
      const rate = Math.pow(2, (P.cents || 0) / 1200);
      if (by === 'muscriptor') { await hearEveryInstrument(media, source, rate); return; }
      const audio = await audio22(source, rate);
      if (app.media !== media || !T.job) return;
      const m = await runWorker('notes', { audio }, [audio.buffer]);
      endJob();
      if (app.media !== media) return;
      T.raw = { frames: m.frames, note: m.note, onset: m.onset };
      T.meta = { v: 1, engine: 'basic', source, rate, frames: m.frames, created: new Date().toISOString() };
      T.fromProject = false;
      decode();
      if (T.key) store.save(T.key, T.meta, m.note, m.onset).catch(() => {});
    } catch (e) {
      const stopped = /stopped/.test(e.message);
      endJob();
      if (!stopped) say('Couldn’t transcribe: ' + e.message);
    }
  }

  /** MuScriptor, in the desktop app: 16 kHz audio to every instrument's notes (desktop/transcriber.js). */
  async function hearEveryInstrument(media, source, rate) {
    const j = T.job;
    const audio = await audio22(source, rate, 16000);
    if (app.media !== media || T.job !== j) return;
    const off = MS.onProgress((m) => {
      if (T.job !== j) return;
      if (m.stage === 'download') { j.stage = 'download'; j.loaded = m.loaded; j.bytes = m.total; }
      else if (m.stage === 'load') j.stage = 'load';
      else if (m.stage === 'run') { if (j.stage !== 'run') j.tRun = performance.now(); j.stage = 'run'; j.done = m.done; j.total = m.total; }
      say();
    });
    j.cancel = () => MS.stop();
    const groups = T.settings.groups && T.settings.groups.length ? T.settings.groups.slice() : null;
    let r;
    try { r = await MS.run(audio, { groups, size: S.muscriptorSize === 'small' ? 'small' : 'medium' }); } finally { off(); }
    if (T.job !== j) return;
    endJob();
    if (app.media !== media) return;
    setHeard(r, { source, rate, groups, size: S.muscriptorSize === 'small' ? 'small' : 'medium' });
    if (T.key) store.saveJSON(T.msKey, { meta: T.meta, notes: r.notes, drums: r.drums }).catch(() => {});
  }
  /** MuScriptor's result (notes in the recording's time; pitch as heard) as the transcription. */
  function setHeard(r, meta) {
    const rate = meta.rate || 1;
    T.raw = null;
    T.meta = { v: 2, engine: 'muscriptor', created: new Date().toISOString(), seconds: r.seconds, ...meta };
    T.notes = r.notes.map((n) => {
      const g = groupOfProgram(n.program);
      return { t0: n.t0 * rate, t1: n.t1 * rate, p: n.pitch, a: 0.8, g: g ? g.id : null };
    }).filter((n) => n.g != null && n.g !== DRUMS_GROUP && n.t1 > n.t0).sort((a, b) => a.t0 - b.t0 || a.p - b.p);
    T.drums = (r.drums || []).map((d) => ({ t: d.t * rate, p: d.pitch }));
    T.fromProject = false;
    T.error = '';
    rebuild();
  }
  /** Before MuScriptor's first download: what it is, how big, and its makers' terms. */
  async function muscriptorAgreed() {
    let st = null;
    try { st = await MS.state(S.muscriptorSize === 'small' ? 'small' : 'medium'); } catch (e) { st = null; }
    if (st && st.have) return true;
    const mb = st ? Math.round(st.bytes / 1e6) : 340;
    const r = $('#scGo').getBoundingClientRect();
    return new Promise((resolve) => {
      let answer = false;
      app.pop.show(r.left, r.bottom, `<h4>Transcribe with MuScriptor</h4>
        <p class="fx-note">MuScriptor (Mirelo, Kyutai and IRCAM, 2026) writes out every instrument it hears, each as a part of the score. Its model (${mb} MB) downloads once from Hugging Face and then runs on this computer.</p>
        <p class="fx-note">Its makers share it for non-commercial use (CC BY-NC 4.0), and ask that you have the rights to the music you transcribe with it.</p>
        <div class="row"><button type="button" data-basic>Use Basic Pitch</button><button type="button" class="primary" data-ok>Download and transcribe</button></div>`, (el) => {
        el.querySelector('[data-ok]').onclick = () => { answer = true; app.pop.close(); };
        el.querySelector('[data-basic]').onclick = () => { T.settings.engine = 'basic'; saveSettings(); showSettings(); answer = false; app.pop.close(); setTimeout(() => transcribe(), 0); };
      });
      app.pop.onClose = () => resolve(answer);
    });
  }
  $('#scGo').addEventListener('click', () => transcribe());
  $('#scBars').addEventListener('click', () => findBars());
  $('#mkFind').addEventListener('click', () => findBars());
  $('#scHalf').addEventListener('click', () => tempoBy(0.5));
  $('#scDouble').addEventListener('click', () => tempoBy(2));

  // ------------------------------------------------- notes and the score
  /** Notes from what the network heard, with the current settings. */
  function decode() {
    if (!T.raw) { rebuild(); return; }
    const s = T.settings, ins = SC.instrument(s.instrument), n = T.raw.frames * 88;
    const note = new Float32Array(n), onset = new Float32Array(n);
    for (let i = 0; i < n; i++) { note[i] = T.raw.note[i] / 255; onset[i] = T.raw.onset[i] / 255; }
    const range = ins.range || [21, 108];
    const raw = BP.decodeNotes(note, onset, T.raw.frames, { onset: s.onset, frame: s.frame, minLenMs: s.minLenMs, lo: range[0], hi: range[1] });
    const single = s.single == null ? ins.single : s.single;
    const rate = (T.meta && T.meta.rate) || 1;
    // one instrument out of a whole band: its line is the lowest (bass) or highest (melody) note that's
    // clearly there; out of its own stem, simply its strongest
    const prefer = T.meta && T.meta.source === 'mix' && ins.line ? ins.line : 'strong';
    T.notes = BP.notesInSeconds(BP.tidyNotes(raw, { single, prefer })).map((x) => ({ t0: x.t0 * rate, t1: x.t1 * rate, p: x.p, a: x.a }));
    T.error = '';
    rebuild();
  }

  /** The score from the notes and the bars as they are now. */
  function rebuildNow() {
    T.score = null; T.xml = ''; T.why = '';
    if (T.notes && T.notes.length && app.media) {
      const bars = doc.barGrid(app.view.duration);
      const shift = P.semis || 0; // the score shows what plays
      const notes = shift ? T.notes.map((x) => ({ ...x, p: x.p + shift })) : T.notes;
      const s = T.settings, title = app.media.name.replace(/\.[^.]+$/, '');
      try {
        if (heardBy() === 'muscriptor') {
          // every instrument it heard (or those chosen), each a part of its own
          const parts = PARTS.partsOf(notes, { only: s.groups });
          T.why = !bars.length ? 'bars' : !parts.length ? 'parts' : '';
          T.score = bars.length && parts.length ? SC.buildScore(null, bars, { parts, key: s.key, sub: s.sub, triplets: s.triplets, meter: s.meter, swing: s.swing, title }) : null;
        } else {
          T.why = bars.length ? '' : 'bars';
          T.score = bars.length ? SC.buildScore(notes, bars, { instrument: s.instrument, key: s.key, sub: s.sub, triplets: s.triplets, meter: s.meter, swing: s.swing, single: s.single, title }) : null;
        }
        if (T.score) T.xml = SC.toMusicXML(T.score, { date: new Date().toISOString().slice(0, 10) });
      } catch (e) { console.error(e); T.error = 'Couldn’t write the score: ' + e.message; }
    }
    if (T.imported) layImport();
    keyOptions();
    say();
    app.view.dirty = true;
    draw();
    app.emit('transcription');
  }
  const rebuild = debounce(rebuildNow, 120);
  /** What the strip shows: an imported score, else the transcription's. */
  function sheet() {
    if (T.imported) return T.imported.sheet || null;
    return T.score ? sheetOf(T.score) : null;
  }
  function draw() {
    const sh = sheet();
    if (sh && !pane.hidden) view.show(sh).catch((e) => { T.error = 'Couldn’t draw the score: ' + e.message; say(); });
    else if (!sh) { view.clear(); fit(); }
  }
  // the bars or the pitch changed: write the score again
  doc.on('change', (why) => { if ((T.notes || T.imported) && why !== 'drag') rebuild(); say(); });
  let lastSemis = P.semis;
  P.on('fx', () => { if (P.semis !== lastSemis) { lastSemis = P.semis; if (T.notes) rebuild(); } });
  onTheme(() => { if (sheet() && !pane.hidden) draw(); });

  // -------------------------------------------------------------- import
  /** Lay the imported score on the bars as they are now. */
  function layImport() {
    const I = T.imported;
    const bars = app.media ? doc.barGrid(app.view.duration) : [];
    const laid = bars.length > 1 ? MX.layOnBars(I.score, bars) : null;
    I.laid = laid;
    I.sheet = laid ? { n: I.score.count, grid: laid.grid, xml: (from, to) => MX.sliceXML(I.doc, from, to), span: (i) => laid.spans[i] } : null;
    // the roll shows the recording's pitch: the score was written at the pitch shift there was when it came in
    I.notes = laid ? laid.notes.map((n) => ({ t0: n.t0, t1: n.t1, p: n.p - (I.semis || 0), a: 0.7 })) : null;
  }
  /** Read a score file (MusicXML or .mxl) and lay it on the bars, finding them first if there are none. */
  async function importScore(file, { text } = {}) {
    if (!app.media || T.job) return false;
    const media = app.media;
    let doc2, score, xml;
    try {
      xml = text != null ? text : await MX.scoreText(new Uint8Array(await file.arrayBuffer()));
      doc2 = MX.parseXML(xml);
      score = MX.readScore(doc2);
      if (!score.count) throw new Error('the score has no measures');
    } catch (e) {
      app.toast('Couldn’t import the score', e.message);
      return false;
    }
    if (doc.barGrid(app.view.duration).length < 2 && P.kind === 'audio') await findBars();
    if (app.media !== media) return false;
    T.imported = { name: file ? file.name : 'Score', text: xml, doc: doc2, score, laid: null, sheet: null, notes: null, semis: P.semis || 0 };
    T.error = '';
    rebuildNow();
    if (T.imported && T.imported.laid) app.toast('Score imported', `${score.count} measures on the bars. It follows playback.`);
    persistImport();
    return true;
  }
  function closeImport() {
    if (!T.imported) return;
    T.imported = null;
    persistImport();
    rebuildNow();
  }
  // kept with the recording (the browser's storage) so it's there when the recording opens again
  function persistImport() {
    const k = T.key;
    if (!k) return;
    try {
      if (T.imported) localStorage.setItem('chordFeature.import.' + k, JSON.stringify({ name: T.imported.name, text: T.imported.text, semis: T.imported.semis }));
      else localStorage.removeItem('chordFeature.import.' + k);
    } catch (e) { /* too big to keep: it stays for this session */ }
  }
  function restoreImport(saved) {
    if (!saved || typeof saved.text !== 'string') return false;
    try {
      const d = MX.parseXML(saved.text), score = MX.readScore(d);
      T.imported = { name: saved.name || 'Score', text: saved.text, doc: d, score, laid: null, sheet: null, notes: null, semis: saved.semis || 0 };
      return true;
    } catch (e) { return false; }
  }
  const importInput = $('#scImportFile');
  $('#scImport').addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', () => { const f = importInput.files[0]; importInput.value = ''; if (f) importScore(f); });

  // -------------------------------------------------------------- export
  const baseName = () => (app.media ? app.media.name.replace(/\.[^.]+$/, '') : 'Transcription');
  async function saveBytes(bytes, kind, ext, mime) {
    const name = baseName();
    if (app.desktop && app.desktop.saveFile) { const r = await app.desktop.saveFile(bytes, { kind, name }); return r && r.path; }
    const blob = new Blob([bytes], { type: mime });
    if (window.showSaveFilePicker) {
      try {
        const h = await window.showSaveFilePicker({ suggestedName: `${name}.${ext}`, types: [{ description: kind === 'midi' ? 'MIDI' : 'MusicXML', accept: { [mime]: ['.' + ext] } }] });
        const w = await h.createWritable(); await w.write(blob); await w.close();
        return h.name;
      } catch (e) { if (e && e.name === 'AbortError') return null; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${name}.${ext}`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return `${name}.${ext}`;
  }
  async function printScore() {
    const box = $('#scPrint');
    box.innerHTML = '';
    document.body.classList.add('printing-score');
    const letter = /^en-(US|CA)|^es-(MX|US)/.test(navigator.language || '');
    try {
      const xml = T.imported ? T.imported.text : T.xml;
      if (!xml) throw new Error('there’s no score to print');
      await view.pages(box, xml, { letter, title: true });
      if (!box.querySelector('svg')) throw new Error('the pages didn’t come out');
      // let the pages be laid out and painted before printing them
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (app.desktop && app.desktop.savePdf) {
        const r = await app.desktop.savePdf({ name: baseName(), page: letter ? 'letter' : 'a4' });
        if (r && r.path) app.toast('Score saved as PDF', r.path);
      } else window.print();
    } catch (e) {
      app.toast('Couldn’t print the score', e.message);
    } finally {
      document.body.classList.remove('printing-score');
      box.innerHTML = '';
    }
  }
  /** MIDI of the imported score, each part on a channel of its own, in time with the recording. */
  function importedMidi() {
    const I = T.imported, L = I.laid, m0 = I.score.parts[0].measures;
    const measures = L.spans.map((sp, k) => {
      const m = m0[k] || m0[m0.length - 1], quarters = sp.whole * 4;
      return { pos0: sp.pos0, len: sp.len, quarters, num: Math.max(1, Math.round((quarters * m.beatType) / 4)), den: m.beatType };
    });
    const tracks = L.parts.map((p) => ({ program: p.program == null ? 0 : p.program, drums: p.drums, notes: p.notes }));
    return SC.midiFile({ grid: L.grid, measures, title: I.score.title || baseName(), key: null, tracks });
  }
  $('#scExport').addEventListener('click', (e) => {
    const I = T.imported;
    if (!T.score && !(I && I.laid)) return;
    const r = e.currentTarget.getBoundingClientRect();
    const pdf = `<button type="button" data-x="pdf">${app.desktop ? 'PDF' : 'Print or PDF'}</button>`;
    const body = I
      ? `<h4>The imported score</h4>
      <button type="button" data-x="xml">MusicXML</button>
      <button type="button" data-x="midi">MIDI</button>
      ${pdf}
      <button type="button" data-x="close">Close it${T.notes ? ', back to the transcription' : ''}</button>
      <p class="fx-note">The MIDI file follows the recording’s tempo beat by beat, so dropped into a DAW at 0:00 it lines up with it.</p>`
      : `<h4>Export the score</h4>
      <button type="button" data-x="xml">MusicXML</button>
      <button type="button" data-x="midi">MIDI, as written</button>
      <button type="button" data-x="played">MIDI, as played</button>
      ${pdf}
      <p class="fx-note">MusicXML opens in MuseScore, Dorico, Sibelius and Finale for editing; Import brings it back here. Both MIDI files follow the recording’s tempo beat by beat, so dropped into a DAW at 0:00 they line up with it.</p>`;
    app.pop.show(r.left, r.bottom, body, (el) => {
      el.addEventListener('click', async (ev) => {
        const x = ev.target.dataset && ev.target.dataset.x;
        if (!x) return;
        app.pop.close();
        let where = null;
        if (x === 'close') { closeImport(); return; }
        if (x === 'xml') where = await saveBytes(new TextEncoder().encode(I ? I.text : T.xml), 'musicxml', 'musicxml', 'application/vnd.recordare.musicxml+xml');
        else if (I && x === 'midi') where = await saveBytes(importedMidi(), 'midi', 'mid', 'audio/midi');
        else if (x === 'midi' || x === 'played') {
          const shift = P.semis || 0, notes = shift ? T.notes.map((n) => ({ ...n, p: n.p + shift })) : T.notes;
          where = await saveBytes(SC.toMidi(T.score, notes, { quantized: x === 'midi' }), 'midi', 'mid', 'audio/midi');
        } else if (x === 'pdf') { await printScore(); return; }
        if (where) app.toast('Exported', where);
      });
    });
  });

  // ---------------------------------------------------------- pane toggle
  function setVisible(on) {
    S.showScore = !!on; app.save();
    pane.hidden = !on;
    $('#tScore').setAttribute('aria-pressed', String(!!on));
    if (on) { showSettings(); say(); fit(); draw(); }
    app.view.dirty = true;
  }
  $('#tScore').addEventListener('click', () => setVisible(pane.hidden));

  // ----------------------------------------------------- per recording
  /** A recording was opened (or closed): its settings, and its notes if they were kept. */
  T.restore = async (saved, fromProject) => {
    if (T.job) stop();
    T.raw = null; T.meta = null; T.notes = null; T.drums = null; T.score = null; T.xml = ''; T.error = ''; T.fromProject = false; T.key = null; T.msKey = null; T.imported = null;
    view.clear();
    T.settings = Object.assign({}, SCORE_DEFAULTS, S.score || {}, saved || {});
    showSettings(); say();
    const media = app.media;
    if (!media || media.kind !== 'file') { rebuild(); return; }
    T.key = await store.keyFor(fingerprint(media));
    if (app.media !== media) return;
    // an imported score: from the project file, else the one kept with this recording
    let kept = null;
    try { kept = JSON.parse(localStorage.getItem('chordFeature.import.' + T.key) || 'null'); } catch (e) { kept = null; }
    restoreImport((fromProject && fromProject.imported) || kept);
    T.msKey = await store.keyFor(fingerprint(media), 'muscriptor');
    if (app.media !== media) return;
    // what was kept: MuScriptor's notes and Basic Pitch's maps; the model chosen now goes first
    const ms = store.has(T.msKey) ? await store.loadJSON(T.msKey) : null;
    if (app.media !== media) return;
    const bp = !ms || engine() === 'basic' ? (store.has(T.key) ? await store.load(T.key) : null) : null;
    if (app.media !== media) return;
    if (ms && !(bp && engine() === 'basic')) { setHeard(ms, ms.meta || {}); T.meta = Object.assign({}, ms.meta, { engine: 'muscriptor' }); return; }
    if (bp) { T.raw = { frames: bp.meta.frames, note: bp.note, onset: bp.onset }; T.meta = Object.assign({ engine: 'basic' }, bp.meta); decode(); return; }
    if (fromProject && Array.isArray(fromProject.notes) && fromProject.notes.length) {
      T.notes = fromProject.notes.filter((x) => Array.isArray(x) && x.length >= 3).map(([t0, t1, p, a, g]) => ({ t0: +t0, t1: +t1, p: p | 0, a: a == null ? 0.7 : +a, g: g == null ? undefined : g | 0 }));
      T.meta = { engine: fromProject.engine === 'muscriptor' ? 'muscriptor' : 'basic', source: fromProject.source || 'mix', rate: 1 };
      T.fromProject = true;
    }
    rebuild();
  };
  /** For project files: the notes themselves (the maps stay in this browser's storage), and an imported score. */
  T.forProject = () => {
    if (!T.notes && !T.imported) return null;
    const ms = heardBy() === 'muscriptor';
    const out = { source: (T.meta && T.meta.source) || 'mix', engine: ms ? 'muscriptor' : 'basic', notes: (T.notes || []).map((x) => (ms ? [+x.t0.toFixed(3), +x.t1.toFixed(3), x.p, +x.a.toFixed(2), x.g] : [+x.t0.toFixed(3), +x.t1.toFixed(3), x.p, +x.a.toFixed(2)])) };
    if (T.imported) out.imported = { name: T.imported.name, text: T.imported.text, semis: T.imported.semis };
    return out;
  };
  T.clearKept = () => store.clear();
  T.usage = () => store.usage();
  app.on('stems', () => say());
  app.on('media', () => { if (!app.media) T.restore(null); say(); });

  // the notes for the piano roll: the imported score's, else the transcription's
  T.rollNotes = () => (T.imported && T.imported.notes ? T.imported.notes : T.notes ? T.notes : null);
  T.importScore = importScore; // (tests)
  T.view = view; // (tests)
  T.frame = (t) => { if (!pane.hidden) view.frame(t); };
  setVisible(!!S.showScore);
  say();
  return T;
}

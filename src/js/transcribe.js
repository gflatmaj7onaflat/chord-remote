// Transcription. Find bars hears the beats and downbeats (Beat This!) and puts a measure marker on every
// bar; Transcribe hears the notes of the whole mix or of one separated stem (Basic Pitch) and the Score
// pane writes them out as standard notation on those bars, following playback. MusicXML, MIDI and a
// printed score take it on to other programs. What the note network heard is kept per recording, so
// changing the note settings later decodes it again in an instant.
import { $, esc, clamp, debounce } from './util.js';
import * as BP from './basicpitch.js';
import * as SC from './score.js';
import * as store from './notestore.js';
import { decode44 } from './audiofile.js';
import { fingerprint } from './project.js';
import { STEMS } from './stems.js';
import { initScoreView } from './scoreview.js';
import { onTheme } from './theme.js';

const here = (p) => new URL(p, location.href).href;
const BEAT_MODEL = {
  desktop: { url: 'downloads/beat-this.onnx', size: 83008106, sha256: '5d8a94ce99fb33a6b26df6f6d8076decd52b8fd9439e3206d9b8bcdb1c2881bd', cache: false, host: 'GitHub' },
  web: { url: 'https://huggingface.co/musetric/beat-this-onnx/resolve/main/beat_this.onnx', size: 83143431, sha256: '078572af6ca47741e06a82d09525d13c793eaa8e311a8cf15e831dcd7e73f218', cache: true, host: 'Hugging Face' },
};
const VERDICTS = 'chordRemote.gpuVerdicts';
export const SCORE_DEFAULTS = { instrument: 'auto', key: 'auto', sub: 4, triplets: true, meter: 'auto', single: null, onset: 0.5, frame: 0.3, minLenMs: 128, source: 'mix' };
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
  };
  const view = initScoreView(app, {
    view: $('#scView'), sheet: $('#scSheet'), head: $('#scHead'),
    onSeek: (t) => { P.seek(t); app.emit('seeked'); },
    onLayout: (h) => { want = clamp(Math.ceil(h) + 16, 110, 360); fit(); },
  });

  // The strip is as tall as the engraved score needs, but never so tall that the waveform (and the video,
  // when there is one) is squeezed under the height it needs to be usable: in a short window the strip
  // gives way and scrolls. (Squeezed below that, the waveform would spill over the panes under it.)
  let want = 110;
  const track = pane.parentElement, bar = pane.querySelector('.score-bar'), scView = $('#scView');
  function fit() {
    if (pane.hidden) return;
    let used = bar.offsetHeight;
    for (const el of track.children) {
      if (el === pane || el.id === 'work' || el.hidden || getComputedStyle(el).position === 'fixed') continue;
      used += el.offsetHeight;
    }
    const video = $('#videobox');
    const workMin = 170 + (video && !video.hidden ? 67 : 0) + 10; // the waveform's and the video's own minimums
    const h = Math.round(Math.max(56, Math.min(want, track.clientHeight - used - workMin)));
    if (scView.style.height !== h + 'px') scView.style.height = h + 'px';
  }
  const ro = new ResizeObserver(() => fit());
  for (const el of [track, bar, $('.toolbar'), $('#spec'), $('#videobox')]) if (el) ro.observe(el);

  // ------------------------------------------------------------ settings
  const instrSel = $('#scInstr'), keySel = $('#scKey'), fromSel = $('#scFrom');
  instrSel.innerHTML = SC.INSTRUMENTS.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('');
  function keyOptions() {
    const auto = T.score && T.settings.key === 'auto' ? ` (${SC.keyName(T.score.key.fifths, T.score.key.mode)})` : '';
    keySel.innerHTML = `<option value="auto">Automatic${esc(auto)}</option>` + KEYS.map((k) => `<option value="${k.id}">${esc(SC.keyName(k.fifths, k.mode))}</option>`).join('');
    keySel.value = T.settings.key === 'auto' ? 'auto' : `${T.settings.key.fifths},${T.settings.key.mode}`;
  }
  function fromOptions() {
    const st = app.stems, stems = st && st.loaded ? STEMS.filter((s) => s.id !== 'drums') : [];
    fromSel.innerHTML = '<option value="mix">Whole mix</option>' + stems.map((s) => `<option value="${s.id}">${esc(s.label)} stem</option>`).join('');
    fromSel.value = stems.some((s) => s.id === T.settings.source) ? T.settings.source : 'mix';
    fromSel.disabled = !stems.length;
    fromSel.title = stems.length ? 'What to transcribe: the whole recording, or one stem' : 'Separate the stems (Fx → Stems) to transcribe just one instrument';
  }
  function showSettings() {
    instrSel.value = T.settings.instrument;
    keyOptions(); fromOptions();
  }
  function setSetting(k, v, { redecode } = {}) {
    T.settings[k] = v;
    S.score = Object.assign({}, T.settings); app.save();
    app.persist();
    if (redecode) decode(); else rebuild();
  }
  instrSel.addEventListener('change', () => setSetting('instrument', instrSel.value, { redecode: true }));
  keySel.addEventListener('change', () => {
    const k = KEYS.find((x) => x.id === keySel.value);
    setSetting('key', k ? { fifths: k.fifths, mode: k.mode } : 'auto');
  });
  fromSel.addEventListener('change', () => { T.settings.source = fromSel.value; S.score = Object.assign({}, T.settings); app.save(); app.persist(); say(); });

  $('#scMore').addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect(), s = T.settings;
    const ins = SC.instrument(s.instrument), single = s.single == null ? ins.single : s.single;
    app.pop.show(r.left, r.bottom, `<h4>Rhythm and notes</h4>
      <label>Shortest note<select data-k="sub"><option value="4">Sixteenth</option><option value="2">Eighth</option></select></label>
      <label>Time<select data-k="meter"><option value="auto">Automatic</option><option value="simple">Beats in two (4/4, 3/4…)</option><option value="compound">Beats in three (6/8, 12/8…)</option></select></label>
      <label class="check"><input type="checkbox" data-k="triplets"${s.triplets ? ' checked' : ''}> Triplets where they’re played</label>
      <label class="check"><input type="checkbox" data-k="single"${single ? ' checked' : ''}> One note at a time</label>
      <label>Split notes at softer attacks <input type="range" data-k="onset" min="0.25" max="0.85" step="0.05" value="${s.onset}"></label>
      <label>Notes heard less surely <input type="range" data-k="frame" min="0.15" max="0.6" step="0.05" value="${0.75 - s.frame}"></label>
      <label>Shortest note heard <output>${Math.round(s.minLenMs)} ms</output><input type="range" data-k="minLenMs" min="40" max="300" step="4" value="${s.minLenMs}"></label>
      <p class="fx-note">The sliders change what counts as a note. Further right: more notes.</p>
      <div class="row"><button type="button" data-reset>Defaults</button><button type="button" class="primary" data-ok>Done</button></div>`, (el) => {
      el.querySelector('[data-k=sub]').value = String(s.sub);
      el.querySelector('[data-k=meter]').value = s.meter;
      const slide = debounce((k, v) => setSetting(k, v, { redecode: true }), 250);
      el.addEventListener('change', (ev) => {
        const k = ev.target.dataset.k;
        if (k === 'sub') setSetting('sub', +ev.target.value);
        else if (k === 'meter') setSetting('meter', ev.target.value);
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
        const keep = { instrument: T.settings.instrument, key: T.settings.key, source: T.settings.source };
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
      else if (j.stage === 'download') s = `Downloading the bar finder (${pct(j.loaded, j.bytes)} of ${Math.round(j.bytes / 1e6)} MB), once`;
      else if (j.kind === 'beats') s = `Finding bars${j.device === 'gpu' ? ' on the graphics card' : ''}… ${pct(j.done, j.total)}`;
      else s = `Hearing the notes… ${pct(j.done, j.total)}`;
    } else if (T.error) s = T.error;
    else if (T.notes) {
      const src = T.meta && T.meta.source !== 'mix' ? `the ${T.meta.source} stem` : 'the whole mix';
      const bars = T.score ? T.score.bars.length : 0;
      s = `${T.notes.length} notes from ${src}` + (bars ? `, ${bars} bars` : '') + (T.fromProject ? ' (from the project file)' : '');
      // one instrument out of a band comes out cleaner from its own stem
      if (T.meta && T.meta.source === 'mix' && !['auto', 'piano'].includes(T.settings.instrument) && !(app.stems && app.stems.loaded)) s += '. For a cleaner line, transcribe its stem (Fx → Stems).';
      else if (T.meta && T.settings.source !== T.meta.source && fromSel.value === T.settings.source) s += `. Transcribe again to hear ${T.settings.source === 'mix' ? 'the whole mix' : `the ${T.settings.source} stem`}.`;
    } else if (P.kind === 'yt') s = 'YouTube doesn’t share its audio: open the recording as a file to transcribe it.';
    status.textContent = s;
    $('#scGo').textContent = j ? 'Stop' : T.notes ? 'Transcribe again' : 'Transcribe';
    $('#scGo').classList.toggle('primary', !T.notes || !!j);
    const can = !!app.media && P.kind === 'audio';
    $('#scGo').disabled = !can;
    for (const b of [$('#scBars'), $('#mkFind')]) b.disabled = !can || !!j;
    $('#scExport').disabled = !T.score;
    empty();
  }
  function empty() {
    const el = $('#scEmpty');
    let msg = '';
    if (!app.media) msg = 'Open a recording, then Transcribe writes out its notes here.';
    else if (P.kind !== 'audio') msg = 'Transcribing needs the recording’s audio: open it as a file.';
    else if (!T.notes && !T.job) msg = 'Transcribe hears the notes and writes them out on your bars. Without measure markers it finds the bars first.';
    else if (T.notes && !T.score && !T.job) msg = T.notes.length ? 'No bars to write the notes on: add measure markers, or use Find bars.' : 'No notes heard. Try the sliders under Rhythm and notes, further right.';
    el.textContent = msg;
    el.hidden = !msg;
  }

  // ---------------------------------------------------------------- jobs
  const threads = () => { const hc = navigator.hardwareConcurrency || 2; return typeof SharedArrayBuffer === 'undefined' ? 1 : clamp(hc <= 4 ? hc : hc - 1, 1, 12); };
  const verdicts = () => { try { return JSON.parse(localStorage.getItem(VERDICTS) || '{}'); } catch (e) { return {}; } };

  /** Mono 22,050 Hz audio of the mix or a stem; rate > 1 plays it a little fast to undo a flat tuning. */
  async function audio22(source, rate = 1) {
    let L, R;
    if (source === 'mix') [L, R] = await decode44(app.mediaFile);
    else { const st = await app.stems.stems44(); [L, R] = st[source]; }
    const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil(L.length / 2 / rate)), 22050);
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
  function stop() { const j = T.job; if (!j) return; if (j.reject) j.reject(new Error('stopped')); endJob(); }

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
      const n = doc.setBars(m.beats, m.downbeats, app.view.duration);
      if (!n) { say('No beat found: mark the bars by hand.'); return false; }
      const ms = doc.measures(app.view.duration), counts = {};
      for (const x of ms) counts[x.beats] = (counts[x.beats] || 0) + 1;
      const common = +Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
      const spb = (m.beats[m.beats.length - 1] - m.beats[0]) / (m.beats.length - 1);
      app.toast(`Found ${ms.length} bars`, `mostly ${common}/4, about ${Math.round(60 / spb)} BPM. Undo (Ctrl+Z) puts the old markers back.`);
      say('');
      return true;
    } catch (e) {
      const stopped = /stopped/.test(e.message);
      endJob();
      if (!stopped) say('Couldn’t find the bars: ' + e.message);
      return false;
    }
  }

  /** Transcribe: find the bars if there are none, hear the notes, write the score. */
  async function transcribe() {
    if (T.job) { stop(); return; }
    if (!app.media || P.kind !== 'audio') return;
    const media = app.media, source = T.settings.source;
    // no bars: find them first (if that fails, the notes still come, and the pane says what's missing)
    if (!doc.barGrid(app.view.duration).length && !(await findBars()) && T.error) app.toast('No bars found', T.error.replace(/^Couldn’t find the bars: /, ''));
    if (app.media !== media) return;
    T.job = { kind: 'notes', stage: 'prepare', done: 0, total: 0 };
    say('');
    try {
      const rate = Math.pow(2, (P.cents || 0) / 1200);
      const audio = await audio22(source, rate);
      if (app.media !== media || !T.job) return;
      const m = await runWorker('notes', { audio }, [audio.buffer]);
      endJob();
      if (app.media !== media) return;
      T.raw = { frames: m.frames, note: m.note, onset: m.onset };
      T.meta = { v: 1, source, rate, frames: m.frames, created: new Date().toISOString() };
      T.fromProject = false;
      decode();
      if (T.key) store.save(T.key, T.meta, m.note, m.onset).catch(() => {});
    } catch (e) {
      const stopped = /stopped/.test(e.message);
      endJob();
      if (!stopped) say('Couldn’t transcribe: ' + e.message);
    }
  }
  $('#scGo').addEventListener('click', () => transcribe());
  $('#scBars').addEventListener('click', () => findBars());
  $('#mkFind').addEventListener('click', () => findBars());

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
    T.score = null; T.xml = '';
    if (T.notes && T.notes.length && app.media) {
      const bars = doc.barGrid(app.view.duration);
      const shift = P.semis || 0; // the score shows what plays
      const notes = shift ? T.notes.map((x) => ({ ...x, p: x.p + shift })) : T.notes;
      const s = T.settings;
      try {
        T.score = bars.length ? SC.buildScore(notes, bars, { instrument: s.instrument, key: s.key, sub: s.sub, triplets: s.triplets, meter: s.meter, single: s.single, title: app.media.name.replace(/\.[^.]+$/, '') }) : null;
        if (T.score) T.xml = SC.toMusicXML(T.score, { date: new Date().toISOString().slice(0, 10) });
      } catch (e) { console.error(e); T.error = 'Couldn’t write the score: ' + e.message; }
    }
    keyOptions();
    say();
    app.view.dirty = true;
    if (T.score && !pane.hidden) view.show(T.score).catch((e) => { T.error = 'Couldn’t draw the score: ' + e.message; say(); });
    else if (!T.score) { view.clear(); want = 110; fit(); }
    app.emit('transcription');
  }
  const rebuild = debounce(rebuildNow, 120);
  // the bars or the pitch changed: write the score again
  doc.on('change', (why) => { if (T.notes && why !== 'drag') rebuild(); });
  let lastSemis = P.semis;
  P.on('fx', () => { if (P.semis !== lastSemis) { lastSemis = P.semis; if (T.notes) rebuild(); } });
  onTheme(() => { if (T.score && !pane.hidden) view.show(T.score).catch(() => {}); });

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
      if (!T.xml) throw new Error('there’s no score to print');
      await view.pages(box, T.xml, { letter, title: true });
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
  $('#scExport').addEventListener('click', (e) => {
    if (!T.score) return;
    const r = e.currentTarget.getBoundingClientRect();
    app.pop.show(r.left, r.bottom, `<h4>Export the score</h4>
      <button type="button" data-x="xml">MusicXML</button>
      <button type="button" data-x="midi">MIDI, as written</button>
      <button type="button" data-x="played">MIDI, as played</button>
      <button type="button" data-x="pdf">${app.desktop ? 'PDF' : 'Print or PDF'}</button>
      <p class="fx-note">MusicXML opens in MuseScore, Dorico, Sibelius and Finale for editing. Both MIDI files follow the recording’s tempo beat by beat, so dropped into a DAW at 0:00 they line up with it.</p>`, (el) => {
      el.addEventListener('click', async (ev) => {
        const x = ev.target.dataset && ev.target.dataset.x;
        if (!x) return;
        app.pop.close();
        let where = null;
        if (x === 'xml') where = await saveBytes(new TextEncoder().encode(T.xml), 'musicxml', 'musicxml', 'application/vnd.recordare.musicxml+xml');
        else if (x === 'midi' || x === 'played') {
          const shift = P.semis || 0, notes = shift ? T.notes.map((n) => ({ ...n, p: n.p + shift })) : T.notes;
          where = await saveBytes(SC.toMidi(T.score, notes, { quantized: x === 'midi' }), 'midi', 'mid', 'audio/midi');
        } else if (x === 'pdf') { await printScore(); return; }
        if (where) app.toast('Exported', where);
      });
    });
  });
  $('#scZoomIn').addEventListener('click', () => { S.scoreZoom = view.setZoom(view.zoom * 1.15); app.save(); });
  $('#scZoomOut').addEventListener('click', () => { S.scoreZoom = view.setZoom(view.zoom / 1.15); app.save(); });
  if (S.scoreZoom) view.setZoom(S.scoreZoom);

  // ---------------------------------------------------------- pane toggle
  function setVisible(on) {
    S.showScore = !!on; app.save();
    pane.hidden = !on;
    $('#tScore').setAttribute('aria-pressed', String(!!on));
    if (on) { showSettings(); if (T.score) view.show(T.score).catch(() => {}); else say(); fit(); }
    app.view.dirty = true;
  }
  $('#tScore').addEventListener('click', () => setVisible(pane.hidden));

  // ----------------------------------------------------- per recording
  /** A recording was opened (or closed): its settings, and its notes if they were kept. */
  T.restore = async (saved, fromProject) => {
    if (T.job) stop();
    T.raw = null; T.meta = null; T.notes = null; T.score = null; T.xml = ''; T.error = ''; T.fromProject = false; T.key = null;
    view.clear();
    T.settings = Object.assign({}, SCORE_DEFAULTS, S.score || {}, saved || {});
    showSettings(); say();
    const media = app.media;
    if (!media || media.kind !== 'file') { rebuild(); return; }
    T.key = await store.keyFor(fingerprint(media));
    if (app.media !== media) return;
    const got = store.has(T.key) ? await store.load(T.key) : null;
    if (app.media !== media) return;
    if (got) { T.raw = { frames: got.meta.frames, note: got.note, onset: got.onset }; T.meta = got.meta; decode(); return; }
    if (fromProject && Array.isArray(fromProject.notes)) {
      T.notes = fromProject.notes.filter((x) => Array.isArray(x) && x.length >= 3).map(([t0, t1, p, a]) => ({ t0: +t0, t1: +t1, p: p | 0, a: a == null ? 0.7 : +a }));
      T.meta = { source: fromProject.source || 'mix', rate: 1 };
      T.fromProject = true;
    }
    rebuild();
  };
  /** For project files: the notes themselves (the maps stay in this browser's storage). */
  T.forProject = () => (T.notes ? { source: (T.meta && T.meta.source) || 'mix', notes: T.notes.map((x) => [+x.t0.toFixed(3), +x.t1.toFixed(3), x.p, +x.a.toFixed(2)]) } : null);
  T.clearKept = () => store.clear();
  T.usage = () => store.usage();
  app.on('stems', () => { if (!fromSel.matches(':focus')) fromOptions(); });
  app.on('media', () => { if (!app.media) T.restore(null); fromOptions(); say(); });

  // the transcribed notes, for the piano roll, as they play (after a pitch shift)
  T.rollNotes = () => (T.notes ? T.notes : null);
  T.view = view; // (tests)
  T.frame = (t) => { if (!pane.hidden) view.frame(t); };
  setVisible(!!S.showScore);
  say();
  return T;
}

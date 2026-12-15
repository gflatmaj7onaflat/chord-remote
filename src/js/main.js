// Chord Feature: a Transcribe!-style practice player whose transport you can also play from your
// instrument. This file wires the pieces together.
import { $, $$, Emitter, clamp, esc, fmt, pitchLabel, debounce } from './util.js';
import { loadSettings, saveSettings, defaultsKeeping } from './store.js';
import { Doc } from './doc.js';
import { Player, createOutput, AudioBackend, MediaBackend, YouTubeBackend, loadYouTubeApi, parseYouTube } from './player.js';
import { decodeAudio, buildPeaks, analysisCopy } from './decode.js';
import { WaveView, Overview } from './waveview.js';
import { Popover } from './popover.js';
import { initFx } from './fx.js';
import { Shortcuts } from './shortcuts.js';
import { initFootswitches } from './footswitches.js';
import { initSpectrum } from './spectrum.js';
import { flatEq, EQ_FREQS } from './effects.js';
import { renderAudio, encodeWav, decode44 } from './audiofile.js';
import { THEMES, TOKENS, applyTheme, onTheme, baseColours, palette, contrast, validHex } from './theme.js';
import { fingerprint, autoLoad, autoStore, projectText, parseProject, saveProjectFile } from './project.js';
import { initStems, stemGains, STEMS } from './stems.js';
import * as stemStore from './stemstore.js';
import { initDisclosures } from './disclose.js';
import { initLicks } from './licks.js';
import { initPedals } from './pedals.js';
import { initWheel } from './wheel.js';
import { initTranscribe } from './transcribe.js';
import { initGpu } from './gpu.js';

const app = new Emitter();
app.S = loadSettings();
app.save = () => saveSettings(app.S);
app.desktop = window.chordRemoteDesktop || null;
app.doc = new Doc();
app.doc.defaultBeats = app.S.beatsPerBar || 4;
app.player = new Player();
app.pop = new Popover($('#pop'));
app.loopOn = true;
app.media = null;
app.analysis = null;
app.projectPath = null; app.projectHandle = null; app.pendingProject = null;
// Fx belong to the recording: saved with it (snapshot) and back when it's opened again; a recording opened for the
// first time starts from these
const fxDefaults = () => ({ eq: { on: true, gains: flatEq() }, mix: { mode: 'stereo', pan: 0, keepLow: true }, vol: 1 });
app.fxState = fxDefaults();
const S = app.S, P = app.player, doc = app.doc;
applyTheme(S); // before anything draws
P.setVolume(1);
let fxPanel = null; // the Fx panel (js/fx.js), once it's built

// ------------------------------------------------------------------- toast
let toastTimer = 0;
app.toast = (main, sub) => {
  const el = $('#toast');
  el.querySelector('b').textContent = main;
  el.querySelector('span').textContent = sub || '';
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1500);
};

// --------------------------------------------------------------- the views
const view = new WaveView($('#wave'), app);
const overview = new Overview($('#overview'), app, view);
app.view = view;
const video = $('#video'), videobox = $('#videobox'), split = $('#split'), work = $('#work'), empty = $('#empty');
const WELCOME = empty.innerHTML;

function showEmpty(kind, a, b) {
  empty.hidden = false;
  if (kind === 'welcome') { empty.innerHTML = WELCOME; if (app.disclosures) app.disclosures.wire(empty); }
  else if (kind === 'loading') empty.innerHTML = `<h1>Opening ${esc(a)}…</h1><p>Reading the audio and drawing the waveform.</p>`;
  else if (kind === 'error') empty.innerHTML = `<h1>${esc(a)}</h1><p>${b}</p><div class="empty-actions"><label class="btn primary" for="file">Open a file</label><span>or paste a YouTube link above.</span></div>`;
  else if (kind === 'locate') empty.innerHTML = `<h1>Find ${esc(a)}</h1><p>The project ${esc(b)} works on this recording, but it can’t be opened from where the project says it is. Open it and the markers, loops and notes come back.</p><div class="empty-actions"><label class="btn primary" for="file">Locate ${esc(a)}</label><button type="button" id="cancelLocate">Cancel</button></div>`;
  else if (kind === 'lick') empty.innerHTML = `<h1>Find ${esc(a)}</h1><p>The lick ${esc(b)} is in this recording, but it can’t be opened from here. Open it and the lick comes up looped.</p><div class="empty-actions"><label class="btn primary" for="file">Locate ${esc(a)}</label><button type="button" id="cancelLocate">Cancel</button></div>`;
  const g = $('#gotoPedals'); if (g) g.onclick = () => setTab('pedals');
  const c = $('#cancelLocate'); if (c) c.onclick = () => { app.pendingProject = null; app.pendingLick = null; showEmpty('welcome'); };
}
function hideEmpty() { empty.hidden = true; }

// the video box: there when the recording has a picture, unless it's hidden with the Video button (a YouTube
// player stays: YouTube's terms don't allow playing its videos with the picture hidden)
let hasVideo = false, isYt = false;
function showVideo(on, yt) {
  hasVideo = !!on; isYt = !!yt;
  const shown = hasVideo && (isYt || S.showVideo !== false);
  videobox.hidden = !shown; split.hidden = !shown;
  video.hidden = !!yt; $('#ytwrap').hidden = !yt;
  work.style.setProperty('--video-h', Math.round(clamp(S.videoH || 0.42, 0.15, 0.8) * 100) + '%');
  const b = $('#tVideo');
  b.disabled = !hasVideo || isYt;
  b.setAttribute('aria-pressed', String(shown));
  b.title = !hasVideo ? 'This recording has no video' : isYt ? 'YouTube’s player has to stay on screen' : shown ? 'Hide the video' : 'Show the video';
}
$('#tVideo').addEventListener('click', () => {
  if (!hasVideo || isYt) return;
  S.showVideo = S.showVideo === false; app.save();
  showVideo(hasVideo, isYt);
  view.dirty = true;
});
// drag the bar between video and waveform
split.addEventListener('pointerdown', (e) => {
  split.setPointerCapture(e.pointerId); split.classList.add('drag');
  const r = work.getBoundingClientRect();
  const move = (ev) => { S.videoH = clamp((ev.clientY - r.top) / r.height, 0.15, 0.8); work.style.setProperty('--video-h', Math.round(S.videoH * 100) + '%'); };
  const up = () => { split.removeEventListener('pointermove', move); split.removeEventListener('pointerup', up); split.classList.remove('drag'); app.save(); };
  split.addEventListener('pointermove', move); split.addEventListener('pointerup', up);
});

// ------------------------------------------------------------------ output
let outP = null;
app.output = () => outP || (outP = createOutput().then((out) => { out.effects.set(app.fxState, true); applySink(out); return out; }).catch((e) => { outP = null; throw e; }));
/** Send playback to the chosen output device (the stretch graph, or the media element in simple mode). */
function applySink(out) {
  const id = S.outputDevice || '';
  if (out && out.ctx.setSinkId && (out.ctx.sinkId || '') !== id) out.ctx.setSinkId(id).catch(() => { if (id) { S.outputDevice = ''; app.save(); out.ctx.setSinkId('').catch(() => {}); } });
  const v = $('#video');
  if (v.setSinkId && (v.sinkId || '') !== id) v.setSinkId(id).catch(() => {});
}
/** Push the current mix and EQ to the audio graph. live: called while dragging, don't save yet. */
app.applyEffects = (live) => {
  if (outP) outP.then((out) => out.effects.set(app.fxState)).catch(() => {});
  app.emit('effects');
  if (!live) schedulePersist();
};
/** The recording's volume (0 to 1.5). live: while dragging, don't save yet. */
app.setVolume = (v, live) => {
  app.fxState.vol = Math.max(0, Math.min(1.5, +v || 0));
  P.setVolume(app.fxState.vol);
  if (!live) schedulePersist();
};

// ------------------------------------------------------------- open media
let loadToken = 0;
function closeMedia() {
  persistNow();
  if (app.stems) app.stems.onClose();
  P.detach();
  video.pause();
  if (video.src) { URL.revokeObjectURL(video.src); video.removeAttribute('src'); video.load(); }
  $('#ytwrap').innerHTML = '<div id="yt"></div>';
  showVideo(false);
  app.media = null; app.mediaFile = null; app.analysis = null; app.projectPath = null; app.projectHandle = null;
  // the next recording starts clean: nothing of this one's Fx carries over (it was saved above)
  app.fxState = fxDefaults();
  P.setRate(1); P.setPitch(0, 0); P.setVolume(1);
  app.applyEffects(true);
  if (fxPanel) fxPanel.render();
  view.setMedia({ duration: 0 });
  overview.invalidate();
  doc.load(null);
  updateTitle();
  app.emit('media');
}

async function openFile(file, opts) {
  if (!file) return;
  opts = opts || {};
  if (/\.chord(feature|remote)$/i.test(file.name)) return openProjectFile(file);
  const token = ++loadToken;
  const pending = app.pendingProject;
  closeMedia();
  app.pendingProject = pending;
  showEmpty('loading', file.name);
  const isVideo = /^video\//.test(file.type) || /\.(mp4|m4v|webm|mov|mkv|ogv|avi)$/i.test(file.name);
  const path = opts.path || (app.desktop && app.desktop.pathForFile ? app.desktop.pathForFile(file) : null) || null;
  const media = { kind: 'file', name: file.name, size: file.size, hasVideo: isVideo, path };
  let backend = null, wave = null;
  if (file.size < 900e6) {
    try {
      const out = await app.output();
      if (out.ctx.state !== 'running') out.ctx.resume().catch(() => {});
      const dec = await decodeAudio(file, out.ctx);
      if (token !== loadToken) return;
      const peaks = buildPeaks(dec.stereo ? [dec.L, dec.R] : [dec.L]);
      app.analysis = analysisCopy(dec.L, dec.R, dec.sr);
      await AudioBackend.load(out, dec.L, dec.R);
      if (token !== loadToken) return;
      backend = new AudioBackend(out, { duration: dec.duration }, isVideo ? video : null);
      wave = { peaks, sr: dec.sr, stereo: dec.stereo, duration: dec.duration };
    } catch (e) {
      console.warn('Decoding failed, using simple playback:', e);
      backend = null;
    }
  }
  const url = URL.createObjectURL(file);
  if (backend) {
    if (isVideo) { video.muted = true; video.src = url; showVideo(true, false); } else URL.revokeObjectURL(url);
  } else {
    video.muted = false; video.src = url;
    const ok = await new Promise((res) => {
      video.onloadedmetadata = () => { video.onloadedmetadata = video.onerror = null; res(true); };
      video.onerror = () => { video.onloadedmetadata = video.onerror = null; res(false); };
    });
    if (token !== loadToken) return;
    if (!ok) {
      URL.revokeObjectURL(url); video.removeAttribute('src');
      app.pendingProject = null;
      showEmpty('error', 'This file won’t open', 'Chord Feature reads MP3, WAV, FLAC, OGG, M4A/AAC and Opus audio, and MP4 or WebM video. Convert other formats first, for example with <code>ffmpeg -i in.mkv out.mp4</code>.');
      return;
    }
    backend = new MediaBackend(video);
    showVideo(isVideo && video.videoWidth > 0, false);
    wave = { peaks: null, duration: video.duration, message: 'This file plays in simple mode: no waveform or pitch shift. Converted to MP3, WAV or MP4 it gets everything.' };
  }
  app.media = media;
  app.mediaFile = file;
  P.attach(backend);
  hideEmpty();
  view.setMedia(wave);
  overview.invalidate();
  restoreState(file.name);
  updateTitle();
  app.stems.onOpen();
  app.emit('media');
}

const FILE_HELP = 'YouTube refuses to play inside pages opened straight from disk. Use the desktop app, or run <code>./serve.sh</code> in the app’s folder and open <code>http://localhost:8000/app/</code>.';
const YT_ERRORS = {
  2: 'That link has a malformed video ID. Copy it again from the address bar.',
  5: 'YouTube could not play this video in the embedded player. Try another video.',
  100: 'That video is private or has been removed.',
  101: 'The owner of this video doesn’t allow it to play on other sites. Pick another video, or open a copy of the recording as a file.',
  150: 'The owner of this video doesn’t allow it to play on other sites. Pick another video, or open a copy of the recording as a file.',
  153: FILE_HELP,
};
async function openYouTube(text) {
  const p = parseYouTube(text);
  if (!p) { app.toast('Not a YouTube link', 'Paste a youtube.com or youtu.be address'); return; }
  S.lastUrl = String(text).trim(); app.save();
  const pending = app.pendingProject;
  closeMedia();
  app.pendingProject = pending;
  if (location.protocol === 'file:') { showEmpty('error', 'YouTube needs the app or a local server', FILE_HELP); return; }
  const token = ++loadToken;
  showEmpty('loading', 'the YouTube video');
  try { await loadYouTubeApi(); } catch (e) {
    showEmpty('error', 'YouTube didn’t load', 'Check the internet connection and try again, or open a file instead.');
    return;
  }
  if (token !== loadToken) return;
  showVideo(true, true);
  app.media = { kind: 'youtube', id: p.id, url: S.lastUrl, name: 'YouTube video' };
  const backend = new YouTubeBackend('yt', p, (code) => {
    showEmpty('error', 'This video won’t play here', YT_ERRORS[code] || 'YouTube reported error ' + code + '.');
  }, () => {
    try { const t = backend.yt.getVideoData().title; if (t && app.media) { app.media.name = t; updateTitle(); } } catch (e) { /* ignore */ }
    view.setDuration(backend.duration());
    P.setRate(P.rate);
    applyPendingView();
  });
  P.attach(backend);
  hideEmpty();
  view.setMedia({ peaks: null, duration: 0, message: 'YouTube doesn’t share its audio, so there’s no waveform. Speed, loops, markers and notes all work.' });
  overview.invalidate();
  restoreState();
  updateTitle();
  app.stems.onOpen();
  app.emit('media');
}

// ------------------------------------------------------- per-recording state
function snapshot(forFile) {
  const m = app.media;
  const media = m.kind === 'youtube' ? { kind: 'youtube', id: m.id, url: m.url, name: m.name }
    : { kind: 'file', name: m.name, size: m.size, path: m.path || undefined, duration: +view.duration.toFixed(3) };
  const T = app.transcription;
  return {
    media, doc: doc.data(),
    fx: { rate: P.rate, semis: P.semis, cents: P.cents, eq: app.fxState.eq, mix: app.fxState.mix, vol: app.fxState.vol, stems: app.stems.mix },
    view: { t0: +view.t0.toFixed(3), pps: +view.pps.toFixed(3) },
    selection: view.sel, loopOn: app.loopOn, position: +P.time().toFixed(3),
    score: T ? T.settings : undefined,
    // a project file carries the transcribed notes too (this browser keeps the rest)
    transcription: forFile && T ? T.forProject() || undefined : undefined,
  };
}
function persistNow() { if (app.media) autoStore(fingerprint(app.media), snapshot()); }
const schedulePersist = debounce(persistNow, 700);
app.persist = schedulePersist;
let pendingView = null;
function restoreState(name) {
  const pending = app.pendingProject;
  app.pendingProject = null;
  const st = pending || autoLoad(fingerprint(app.media));
  doc.load(st ? st.doc : null);
  P.setRate(st && st.fx ? st.fx.rate || 1 : 1);
  P.setPitch(st && st.fx ? st.fx.semis || 0 : 0, st && st.fx ? st.fx.cents || 0 : 0);
  const fx = (st && st.fx) || {};
  const gains = fx.eq && Array.isArray(fx.eq.gains) && fx.eq.gains.length === EQ_FREQS.length ? fx.eq.gains.map((g) => Math.max(-30, Math.min(12, +g || 0))) : flatEq();
  app.fxState.eq = { on: !(fx.eq && fx.eq.on === false), gains };
  const mix = fx.mix || {};
  app.fxState.mix = { mode: ['stereo', 'mono', 'karaoke'].includes(mix.mode) ? mix.mode : 'stereo', pan: Math.max(-1, Math.min(1, +mix.pan || 0)), keepLow: mix.keepLow !== false };
  app.setVolume(fx.vol == null ? 1 : fx.vol, true);
  app.applyEffects(true);
  if (fxPanel) fxPanel.render();
  app.stems.setMixState(fx.stems);
  app.transcription.restore(st && st.score, pending && pending.transcription);
  app.loopOn = true; // a selection loops (Looping on/off, Ctrl+L, can still turn it off for a while)
  pendingView = st || null;
  if (P.kind !== 'yt') applyPendingView();
  const n = doc.markers.length + doc.texts.length + doc.loops.length;
  if (pending) app.toast('Project opened', app.media.name);
  else if (name) app.toast('Opened', n ? `${name}, with your markers and loops from last time` : name);
  renderToolbar();
}
function applyPendingView() {
  const st = pendingView; pendingView = null;
  if (st) {
    if (st.view && st.view.pps) { view.pps = st.view.pps; view.t0 = st.view.t0 || 0; view.clampView(); view.dirty = true; view.renderTexts(); }
    if (st.selection && st.selection.b > st.selection.a) { view.setSelection(st.selection, true); applyLoop(); }
    if (st.position != null && P.has()) P.seek(st.position);
  }
  // a lick opened from Licc comes up looped once its recording is open
  const l = app.pendingLick;
  if (l) { app.pendingLick = null; if (app.media && fingerprint(app.media) === fingerprint(l.media)) applyLick(l); }
}

// --------------------------------------------------------------- licks
function mediaSnap() {
  const m = app.media;
  if (!m) return null;
  return m.kind === 'youtube' ? { kind: 'youtube', id: m.id, url: m.url, name: m.name }
    : { kind: 'file', name: m.name, size: m.size, path: m.path || undefined, duration: +view.duration.toFixed(3) };
}
function applyLick(l) {
  app.setSelection({ a: l.a, b: l.b });
  app.loopOn = true; applyLoop();
  P.seek(l.a); view.reveal(l.a);
  app.toast('Lick', l.name);
}
async function openLick(l) {
  if (app.media && fingerprint(app.media) === fingerprint(l.media)) { applyLick(l); return; }
  setTab('track');
  app.pendingLick = l;
  if (l.media.kind === 'youtube') { await openYouTube(l.media.url || 'https://youtu.be/' + l.media.id); return; }
  if (l.media.path && app.desktop && app.desktop.readMedia) {
    const r = await app.desktop.readMedia(l.media.path);
    if (r && r.bytes) { await openFile(new File([r.bytes], r.name, { type: r.type || '' }), { path: r.path }); return; }
  }
  closeMedia();
  app.pendingLick = l;
  showEmpty('lick', l.media.name || 'the recording', l.name);
}
doc.on('change', (why) => { if (why !== 'load' && why !== 'drag') schedulePersist(); });
P.on('fx', () => { schedulePersist(); renderToolbar(); });
app.on('stemsMix', () => schedulePersist());
window.addEventListener('beforeunload', persistNow);
setInterval(() => { if (P.playing()) persistNow(); }, 15000);

// ---------------------------------------------------------------- projects
async function saveProject(saveAs) {
  if (!app.media) { app.toast('Nothing to save', 'Open a recording first'); return; }
  try {
    const where = await saveProjectFile(app, projectText(snapshot(true)), saveAs);
    if (where) app.toast('Project saved', String(where).split(/[\\/]/).pop());
  } catch (e) { app.toast('Couldn’t save', String(e.message || e)); }
}
async function openProjectFile(file) {
  let proj;
  try { proj = parseProject(await file.text()); } catch (e) { app.toast('Can’t open that', e.message); return; }
  const projPath = app.desktop && app.desktop.pathForFile ? app.desktop.pathForFile(file) : null;
  app.pendingProject = proj;
  if (proj.media.kind === 'youtube') { await openYouTube(proj.media.url || proj.media.id); return; }
  if (projPath && app.desktop.readProjectMedia) {
    const r = await app.desktop.readProjectMedia(projPath);
    if (r && r.bytes) {
      await openFile(new File([r.bytes], r.name, { type: r.type || '' }), { path: r.path });
      app.projectPath = projPath;
      return;
    }
  }
  closeMedia();
  app.pendingProject = proj;
  showEmpty('locate', proj.media.name || 'the recording', file.name);
}

// ------------------------------------------------------------ selection
function applyLoop() {
  const s = view.sel;
  if (app.loopOn && s) P.setLoop(s.a, s.b); else P.setLoop(null);
  view.dirty = true;
  renderToolbar();
}
app.setSelection = (sel) => { view.pendingA = null; view.setSelection(sel, true); applyLoop(); schedulePersist(); app.emit('selection'); };
view.on('selection', (sel, final) => {
  applyLoop();
  app.emit('selection');
  if (final && sel && P.has()) {
    const t = P.time();
    if (!P.playing() || t < sel.a || t > sel.b) P.seek(sel.a);
  }
  schedulePersist();
});
view.on('click', (t) => {
  if (!P.has()) return;
  view.pendingA = null;
  applyLoop();
  P.seek(t);
  if (S.clickPlays && !P.playing()) P.play();
});
app.recallLoop = (l) => {
  app.setSelection({ a: l.a, b: l.b });
  app.loopOn = true; applyLoop();
  P.seek(l.a); view.reveal(l.a);
  if (!P.playing()) P.play();
};

// -------------------------------------------------------------- actions
function need() { return P.has(); }
function loopStep() {
  if (!need()) return null;
  const t = P.time();
  if (view.pendingA == null && !view.sel) { view.pendingA = t; view.dirty = true; return `Loop from ${fmt(t)}`; }
  if (view.pendingA != null) {
    let a = view.pendingA, b = t;
    if (b < a) [a, b] = [b, a];
    if (b - a < 0.5) b = a + 0.5;
    view.pendingA = null;
    app.setSelection({ a, b });
    app.loopOn = true; applyLoop();
    P.seek(a);
    return `Looping ${fmt(a)}–${fmt(b)}`;
  }
  app.setSelection(null);
  return 'Loop cleared';
}
function speedSteps() {
  let steps = String(S.speeds).split(/[\s,]+/).map(Number).filter((x) => x >= 5 && x <= 200).map((x) => x / 100);
  if (!steps.length) steps = [1, 0.75, 0.5];
  const yr = P.allowedRates();
  if (yr && yr.length) {
    steps = steps.map((r) => yr.reduce((b, x) => (Math.abs(x - r) < Math.abs(b - r) ? x : b), yr[0]));
    steps = steps.filter((r, i) => steps.indexOf(r) === i);
  }
  return steps;
}
app.setSpeed = (r) => P.setRate(r);
function speedStep() {
  if (!need()) return null;
  const steps = speedSteps(), cur = P.rate;
  let i = 0;
  steps.forEach((r, k) => { if (Math.abs(r - cur) < Math.abs(steps[i] - cur)) i = k; });
  const next = P.setRate(steps[(i + 1) % steps.length]);
  return `Speed ${Math.round(next * 100)}%`;
}
function jump(kind, dir) {
  if (!need()) return null;
  const t = P.time(), nb = doc.neighbours(t, kind, P.duration());
  const x = dir < 0 ? nb.prev : nb.next;
  const what = { S: 'section', M: 'measure', B: 'beat' }[kind];
  if (x == null) return `No ${dir < 0 ? 'earlier' : 'later'} ${what} marker`;
  P.seek(x); view.reveal(x);
  const at = doc.locate(x, P.duration());
  return kind === 'S' && at ? `Section ${at.section || ''}`.trim() : at ? `Measure ${at.measure}` : fmt(x);
}
function selectAround(kind, loopIt) {
  if (!need()) return null;
  const r = doc.regionAround(P.time(), P.duration(), kind);
  if (!r) return `No ${kind === 'S' ? 'section' : 'measure'} markers yet`;
  app.setSelection({ a: r[0], b: r[1] });
  if (loopIt) { app.loopOn = true; applyLoop(); }
  if (!P.playing()) P.seek(r[0]);
  return `${loopIt ? 'Looping' : 'Selected'} ${fmt(r[0])}–${fmt(r[1])}`;
}
function back() { if (!need()) return null; const lo = P.loop ? P.loop.a : 0; P.seek(Math.max(lo, P.time() - S.step)); return `Back ${S.step} s`; }
function forward() { if (!need()) return null; P.seek(P.time() + S.step); return `Forward ${S.step} s`; }
let beforeHalf = 1;
function halfSpeed() {
  if (!need()) return null;
  if (Math.abs(P.rate - 0.5) < 0.01) { P.setRate(beforeHalf); return `Speed ${Math.round(P.rate * 100)}%`; }
  beforeHalf = P.rate; P.setRate(0.5); return 'Half speed';
}
function addMarkerNow(type) {
  if (!need()) return;
  const t = P.time();
  doc.addMarker(type, t);
  view.reveal(t);
}

// what the six footswitches can do
/** Jump to k tenths of the way through (0 = the start), like YouTube's number keys. */
function jumpTenth(k) {
  const d = P.has() ? P.duration() : 0;
  if (!d) return 'Nothing loaded';
  const t = (k / 10) * d;
  P.seek(t); view.reveal(t);
  return k ? `${k * 10}%` : 'Start';
}
app.jumpTenth = jumpTenth;

app.gestureActions = {
  none: { label: () => 'Nothing' },
  play: { group: 'Play', label: () => 'Play', run: () => { if (P.playing()) return 'Already playing'; P.play(); return 'Playing'; } },
  pause: { group: 'Play', label: () => 'Pause', run: () => { P.pause(); return 'Paused'; } },
  toggle: { group: 'Play', label: () => 'Play / pause', run: () => (P.playing() ? (P.pause(), 'Paused') : (P.play(), 'Playing')) },
  speed: { group: 'Play', label: () => 'Next speed', run: speedStep },
  halfSpeed: { group: 'Play', label: () => 'Half speed on/off', run: halfSpeed },
  back: { group: 'Move', label: () => `Back ${S.step} s`, run: back },
  forward: { group: 'Move', label: () => `Forward ${S.step} s`, run: forward },
  restart: { group: 'Move', label: () => 'To loop start', run: () => { P.seek(P.loop ? P.loop.a : 0); return P.loop ? 'Loop start' : 'Start'; } },
  prevSection: { group: 'Move', label: () => 'Previous section', run: () => jump('S', -1) },
  nextSection: { group: 'Move', label: () => 'Next section', run: () => jump('S', 1) },
  prevMeasure: { group: 'Move', label: () => 'Previous measure', run: () => jump('M', -1) },
  nextMeasure: { group: 'Move', label: () => 'Next measure', run: () => jump('M', 1) },
  loop: { group: 'Loop', label: () => 'Loop A–B', run: loopStep },
  loopMeasure: { group: 'Loop', label: () => 'Loop this measure', run: () => selectAround('M', true) },
  loopSection: { group: 'Loop', label: () => 'Loop this section', run: () => selectAround('S', true) },
  jumpNote: { group: 'Jump', label: () => 'Jump, then play a note', run: () => (app.armJump ? app.armJump() : 'Not listening') },
  markB: { group: 'Mark', label: () => 'Beat marker here', run: () => { if (!P.has()) return 'Open a recording first'; addMarkerNow('B'); return 'Beat marker'; } },
  addLick: { group: 'Mark', label: () => 'Add the loop to Licc', run: () => app.licks.addLick()[0] },
  tunerPedal: { group: 'Pedals', label: () => 'Tuner pedal out / away', run: () => app.pedals.toggleTuner() },
  looperPedal: { group: 'Pedals', label: () => 'Looper out / away', run: () => app.pedals.toggleLooper() },
};
for (let k = 0; k <= 9; k++) app.gestureActions['jump' + k] = { group: 'Jump', label: () => (k ? `Jump to ${k * 10}%` : 'Jump to the start'), run: () => jumpTenth(k) };
// stems: mute or solo one, or back to everything
for (const { id, label, noun } of STEMS) {
  const Id = id[0].toUpperCase() + id.slice(1);
  app.gestureActions['mute' + Id] = { group: 'Stems', label: () => `Mute ${noun} on/off`, run: () => app.stems.toggleMute(id) };
  app.gestureActions['solo' + Id] = { group: 'Stems', label: () => `${label} alone on/off`, run: () => app.stems.toggleSolo(id) };
}
app.gestureActions.stemsFull = { group: 'Stems', label: () => 'All stems back (full mix)', run: () => app.stems.fullMix() };

// keyboard commands
const say = (r) => { if (r) app.toast(r, 'keyboard'); };
let heldStarted = false;
const commands = {
  toggle: { label: 'Play / pause', run: () => P.toggle() },
  playHeld: { label: 'Play while the key is held', down: () => { heldStarted = !P.playing(); if (heldStarted) P.play(); }, up: () => { if (heldStarted) P.pause(); heldStarted = false; } },
  playSelection: { label: 'Play from the selection start', run: () => { if (!need()) return; P.seek(view.sel ? view.sel.a : P.time()); P.play(); } },
  back: { label: 'Back one skip step', run: () => back(), repeat: true },
  forward: { label: 'Forward one skip step', run: () => forward(), repeat: true },
  toStart: { label: 'To the start', run: () => { if (need()) { P.seek(0); view.reveal(0); } } },
  toEnd: { label: 'To the end', run: () => { if (need()) { P.seek(P.duration()); view.reveal(P.duration()); } } },
  markS: { label: 'Section marker here', run: () => addMarkerNow('S') },
  markM: { label: 'Measure marker here', run: () => addMarkerNow('M') },
  markB: { label: 'Beat marker here', run: () => addMarkerNow('B') },
  addText: { label: 'Text note here', run: () => { if (need()) textPopover(null, null, null, P.time()); } },
  prevBeat: { label: 'Previous beat', run: () => jump('B', -1), repeat: true },
  nextBeat: { label: 'Next beat', run: () => jump('B', 1), repeat: true },
  prevMeasure: { label: 'Previous measure', run: () => jump('M', -1), repeat: true },
  nextMeasure: { label: 'Next measure', run: () => jump('M', 1), repeat: true },
  prevSection: { label: 'Previous section', run: () => jump('S', -1) },
  nextSection: { label: 'Next section', run: () => jump('S', 1) },
  selectMeasure: { label: 'Select this measure', run: () => say(selectAround('M', false)) },
  selectSection: { label: 'Select this section', run: () => say(selectAround('S', false)) },
  speed100: { label: 'Speed 100%', run: () => P.setRate(1) },
  speed50: { label: 'Speed 50%', run: () => P.setRate(0.5) },
  speed25: { label: 'Speed 25%', run: () => P.setRate(0.25) },
  speedUp: { label: 'Speed up 5%', run: () => P.setRate(Math.round(P.rate * 100 + 5) / 100), repeat: true },
  speedDown: { label: 'Slow down 5%', run: () => P.setRate(Math.round(P.rate * 100 - 5) / 100), repeat: true },
  pitchUp: { label: 'Pitch up a semitone', run: () => P.setPitch(P.semis + 1, P.cents), repeat: true },
  pitchDown: { label: 'Pitch down a semitone', run: () => P.setPitch(P.semis - 1, P.cents), repeat: true },
  zoomIn: { label: 'Zoom in', run: () => view.zoom(1.5), repeat: true },
  zoomOut: { label: 'Zoom out', run: () => view.zoom(1 / 1.5), repeat: true },
  zoomFit: { label: 'Show the whole track', run: () => view.fit() },
  loopAB: { label: 'Loop A–B (set start, set end, clear)', run: () => say(loopStep()) },
  loopToggle: { label: 'Looping on/off', run: () => { app.loopOn = !app.loopOn; applyLoop(); app.toast(app.loopOn ? 'Looping on' : 'Looping off', 'keyboard'); } },
  mixLeft: { label: 'Mix: left channel only', run: () => setMix('mono', -1) },
  mixCentre: { label: 'Mix: both channels to the centre', run: () => setMix('mono', 0) },
  mixRight: { label: 'Mix: right channel only', run: () => setMix('mono', 1) },
  mixStereo: { label: 'Mix: back to stereo', run: () => setMix('stereo') },
  karaoke: { label: 'Karaoke (cancel the centre) on/off', run: () => setMix(app.fxState.mix.mode === 'karaoke' ? 'stereo' : 'karaoke') },
  fx: { label: 'Effects panel', run: () => fx.toggle() },
  licc: { label: 'Licc (the lick library)', run: () => app.licks.toggle() },
  addLick: { label: 'Add the loop to Licc', run: () => app.toast(...app.licks.addLick()) },
  tunerPedal: { label: 'Tuner pedal out / away', run: () => app.pedals.toggleTuner() },
  looperPedal: { label: 'Looper out / away (Space is its footswitch while it’s out)', run: () => app.pedals.toggleLooper() },
  open: { label: 'Open a file or project', run: () => $('#file').click() },
  save: { label: 'Save project', run: () => saveProject(false) },
  undo: { label: 'Undo marker or note change', run: () => { if (doc.undo()) app.toast('Undone', ''); } },
  redo: { label: 'Redo', run: () => { if (doc.redo()) app.toast('Redone', ''); } },
};
for (let k = 0; k <= 9; k++) commands['jump' + k] = { label: k ? `Jump to ${k * 10}%` : 'Jump to the start (0%)', run: () => { if (need()) say(jumpTenth(k)); } };
for (const { id, label, noun } of STEMS) {
  const Id = id[0].toUpperCase() + id.slice(1);
  commands['mute' + Id] = { label: `Stems: mute ${noun} on/off`, run: () => say(app.stems.toggleMute(id)) };
  commands['solo' + Id] = { label: `Stems: ${label} alone on/off`, run: () => say(app.stems.toggleSolo(id)) };
}
commands.stemsFull = { label: 'Stems: all back (full mix)', run: () => say(app.stems.fullMix()) };
commands.stemsPage = { label: 'Stems page of the effects panel', run: () => fx.toggle('stems') };
const ORDER = ['toggle', 'playHeld', 'playSelection', 'back', 'forward', 'toStart', 'toEnd', 'jump0', 'jump1', 'jump2', 'jump3', 'jump4', 'jump5', 'jump6', 'jump7', 'jump8', 'jump9', 'markS', 'markM', 'markB', 'addText',
  'prevBeat', 'nextBeat', 'prevMeasure', 'nextMeasure', 'prevSection', 'nextSection', 'selectMeasure', 'selectSection', 'loopAB', 'loopToggle',
  'speed100', 'speed50', 'speed25', 'speedUp', 'speedDown', 'pitchUp', 'pitchDown', 'mixLeft', 'mixCentre', 'mixRight', 'mixStereo', 'karaoke',
  'stemsPage', 'muteVocals', 'soloVocals', 'muteDrums', 'soloDrums', 'muteBass', 'soloBass', 'muteOther', 'soloOther', 'stemsFull', 'zoomIn', 'zoomOut', 'zoomFit', 'fx', 'licc', 'addLick', 'tunerPedal', 'looperPedal', 'open', 'save', 'undo', 'redo'];
const keys = new Shortcuts(app, commands, ORDER);

function setMix(mode, pan) {
  if (P.has() && P.kind !== 'audio') { app.toast('Mix needs a file', 'Open the recording as a file to change its mix'); return; }
  app.fxState.mix.mode = mode;
  if (pan != null) app.fxState.mix.pan = pan;
  app.applyEffects();
  app.toast(mode === 'stereo' ? 'Stereo' : mode === 'karaoke' ? 'Karaoke' : pan < 0 ? 'Left channel' : pan > 0 ? 'Right channel' : 'Mono, centre', 'mix');
}

// --------------------------------------------------------- marker popovers
const TYPE_NAMES = { S: 'Section', M: 'Measure', B: 'Beat' };
function markerPopover(id, x, y, tNew) {
  const isNew = !id;
  const m = isNew ? { type: 'M', t: tNew, label: '', beats: undefined } : doc.marker(id);
  if (!m) return;
  const ms = !isNew ? doc.measures(view.duration).find((q) => q.id === id) : null;
  const beats = m.beats || (ms ? ms.beats : doc.defaultBeats);
  const seg = ['S', 'M', 'B'].map((k) => `<button type="button" role="radio" data-type="${k}" aria-checked="${k === m.type}">${TYPE_NAMES[k]}</button>`).join('');
  app.pop.show(x, y, `<h4>${isNew ? 'New marker' : TYPE_NAMES[m.type] + ' marker'} at ${fmt(m.t, true)}</h4>
    <div class="seg" role="radiogroup" aria-label="Marker type">${seg}</div>
    <label data-show="SM">Name<input type="text" maxlength="60" value="${esc(m.label || '')}" placeholder="${m.type === 'S' ? 'Verse, Chorus, Solo…' : 'optional'}"></label>
    <label data-show="SM">Beats in this measure<input type="number" min="1" max="32" step="1" value="${beats}"></label>
    <div class="row">${isNew ? '' : '<button type="button" class="danger" data-del>Delete</button>'}<button type="button" data-cancel>Cancel</button><button type="button" class="primary" data-ok>OK</button></div>`, (el) => {
    let type = m.type;
    const sync = () => {
      el.querySelectorAll('[data-type]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.type === type)));
      el.querySelectorAll('[data-show]').forEach((l) => { l.hidden = !l.dataset.show.includes(type); });
    };
    el.querySelectorAll('[data-type]').forEach((b) => b.addEventListener('click', () => { type = b.dataset.type; sync(); }));
    sync();
    const [label, beatsIn] = el.querySelectorAll('input');
    el.querySelector('[data-cancel]').onclick = () => app.pop.close();
    const del = el.querySelector('[data-del]');
    if (del) del.onclick = () => { doc.removeMarker(id); app.pop.close(); };
    el.querySelector('[data-ok]').onclick = () => {
      const props = { type, label: type === 'B' ? '' : label.value.trim().slice(0, 60) };
      const bv = Math.round(+beatsIn.value);
      if (type !== 'B' && bv >= 1 && bv <= 32 && bv !== (ms ? ms.beats : doc.defaultBeats)) props.beats = bv;
      if (type === 'S' && !props.label) props.label = isNew || m.type !== 'S' ? doc.nextSectionLabel() : m.label;
      if (isNew) doc.addMarker(type, m.t, props); else doc.updateMarker(id, props);
      app.pop.close();
    };
  });
}
function textPopover(id, x, y, tNew) {
  const n = id ? doc.text(id) : { t: tNew, text: '' };
  if (!n) return;
  if (x == null) { const r = view.el.getBoundingClientRect(); x = r.left + clamp(view.x(n.t), 10, r.width - 10); y = r.bottom - 40; }
  app.pop.show(x, y, `<h4>Note at ${fmt(n.t, true)}</h4><label>Text<textarea maxlength="2000">${esc(n.text)}</textarea></label>
    <div class="row">${id ? '<button type="button" class="danger" data-del>Delete</button>' : ''}<button type="button" data-cancel>Cancel</button><button type="button" class="primary" data-ok>OK</button></div>`, (el) => {
    el.querySelector('[data-cancel]').onclick = () => app.pop.close();
    const del = el.querySelector('[data-del]');
    if (del) del.onclick = () => { doc.removeText(id); app.pop.close(); };
    el.querySelector('[data-ok]').onclick = () => {
      const v = el.querySelector('textarea').value.trim();
      if (id) { if (v) doc.updateText(id, { text: v }); else doc.removeText(id); } else if (v) { doc.addText(n.t, v); view.reveal(n.t); }
      app.pop.close();
    };
  });
}
view.on('add-marker', (t, x, y) => markerPopover(null, x, y, t));
view.on('edit-marker', (id, x, y) => markerPopover(id, x, y));
view.on('add-text', (t, x, y) => textPopover(null, x, y, t));
view.on('edit-text', (id, x, y) => textPopover(id, x, y));

// ------------------------------------------------------------- toolbar
const fx = initFx(app);
fxPanel = fx;
initWheel(); // the mouse wheel on any slider
app.licks = initLicks(app, { media: mediaSnap, selection: () => view.sel, open: openLick });
app.openFx = (page) => fx.open(page);
initStems(app);
// Speed: one field. Scroll over it to step by 10 % (10 to 100 %); click it to type one.
const speedIn = $('#speedIn');
const SPEED_MIN = 10, SPEED_MAX = 100;
const typing = () => document.activeElement === speedIn;
function stepSpeed(dir) {
  const pct = Math.round(P.rate * 100), yr = P.allowedRates();
  if (yr && yr.length) { // YouTube has steps of its own
    const ok = yr.map((x) => Math.round(x * 100)).filter((x) => x >= SPEED_MIN && x <= SPEED_MAX).sort((a, b) => a - b);
    const next = dir > 0 ? ok.find((x) => x > pct) : ok.filter((x) => x < pct).pop();
    if (next != null) P.setRate(next / 100);
  } else if (dir > 0 ? pct < SPEED_MAX : pct > SPEED_MIN) {
    const next = dir > 0 ? Math.floor(pct / 10 + 1e-9) * 10 + 10 : Math.ceil(pct / 10 - 1e-9) * 10 - 10;
    P.setRate(clamp(next, SPEED_MIN, SPEED_MAX) / 100);
  }
  if (typing()) { speedIn.value = String(Math.round(P.rate * 100)); typedFrom = speedIn.value; speedIn.select(); }
}
let wheelAcc = 0, wheelAt = 0;
speedIn.addEventListener('wheel', (e) => {
  e.preventDefault();
  const d = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
  if (!d) return;
  const now = performance.now();
  if (now - wheelAt > 300) wheelAcc = 0;
  wheelAt = now;
  // a mouse wheel's notch is a step; a touchpad's small moves add up to one
  if (Math.abs(d) >= 50) { wheelAcc = 0; for (let k = Math.max(1, Math.round(Math.abs(d) / 100)); k > 0; k--) stepSpeed(d < 0 ? 1 : -1); return; }
  wheelAcc += d;
  if (Math.abs(wheelAcc) >= 100) { stepSpeed(wheelAcc < 0 ? 1 : -1); wheelAcc = 0; }
}, { passive: false });
const showSpeed = () => { speedIn.value = Math.round(P.rate * 100) + '%'; };
let typedFrom = '';
// clicked, it holds the number, all selected, ready to be typed over (a click mustn't drop a caret into it)
speedIn.addEventListener('mousedown', (e) => { if (!typing()) { e.preventDefault(); speedIn.focus(); } });
speedIn.addEventListener('focus', () => { speedIn.value = typedFrom = String(Math.round(P.rate * 100)); speedIn.select(); });
speedIn.addEventListener('blur', () => {
  const txt = speedIn.value.trim(), v = parseFloat(txt.replace(',', '.'));
  if (txt !== typedFrom && Number.isFinite(v)) P.setRate(clamp(Math.round(v), SPEED_MIN, SPEED_MAX) / 100);
  showSpeed();
});
speedIn.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); speedIn.blur(); }
  else if (e.key === 'Escape') { e.preventDefault(); speedIn.value = typedFrom; speedIn.blur(); }
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); stepSpeed(e.key === 'ArrowUp' ? 1 : -1); }
  e.stopPropagation(); // typing a number isn't a shortcut
});
function renderToolbar() {
  const has = P.has() || !!app.media;
  const r = P.rate, pct = Math.round(r * 100);
  if (!typing()) showSpeed();
  speedIn.classList.toggle('on', pct !== 100);
  const pr = $('#pitchRead'); pr.textContent = pitchLabel(P.semis, P.cents); pr.classList.toggle('on', !!(P.semis || P.cents));
  pr.disabled = !!(P.has() && !P.canPitch());
  pr.title = pr.disabled ? 'Pitch shift works on files you open, not on YouTube or in simple mode' : 'Pitch and tuning';
  for (const id of ['tStart', 'tBack', 'pp', 'tFwd', 'mkS', 'mkM', 'mkB', 'mkT', 'zOut', 'zIn', 'zFit', 'saveProject']) $('#' + id).disabled = !has;
  $('#exportBtn').disabled = !(app.media && P.kind === 'audio');
}
$('#pp').addEventListener('click', () => P.toggle());
$('#tStart').addEventListener('click', () => commands.toStart.run());
$('#tBack').addEventListener('click', () => back());
$('#tFwd').addEventListener('click', () => forward());
$('#pitchRead').addEventListener('click', () => fx.toggle('tuning'));
$('#openFx').addEventListener('click', () => fx.toggle());
$('#mkS').addEventListener('click', () => addMarkerNow('S'));
$('#mkM').addEventListener('click', () => addMarkerNow('M'));
$('#mkB').addEventListener('click', () => addMarkerNow('B'));
$('#mkT').addEventListener('click', () => commands.addText.run());
$('#zIn').addEventListener('click', () => view.zoom(1.5));
$('#zOut').addEventListener('click', () => view.zoom(1 / 1.5));
$('#zFit').addEventListener('click', () => view.fit());
$('#saveProject').addEventListener('click', () => saveProject(false));
P.on('media', renderToolbar); P.on('state', renderToolbar);

// ----------------------------------------------------- open: file / link / drop
const release = () => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); };
$('#srcForm').addEventListener('submit', (e) => { e.preventDefault(); release(); openYouTube($('#url').value); });
$('#file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; release(); if (f) openFile(f); });
$('#url').value = S.lastUrl || '';
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { dragDepth++; work.classList.add('drop'); } });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) work.classList.remove('drop'); });
window.addEventListener('dragover', (e) => { e.preventDefault(); });
window.addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; work.classList.remove('drop');
  const f = [...(e.dataTransfer.files || [])][0];
  if (f) { setTab('track'); openFile(f); }
});

// ------------------------------------------------------------------ export
$('#exportBtn').addEventListener('click', () => {
  if (!app.media || P.kind !== 'audio' || !app.mediaFile) { app.toast('Nothing to export', P.kind === 'yt' ? 'YouTube audio can’t be exported; open a file instead' : 'Open a recording as a file first'); return; }
  const r = $('#exportBtn').getBoundingClientRect(), sel = view.sel;
  const fxs = [];
  if (Math.abs(P.rate - 1) > 0.001) fxs.push(`speed ${Math.round(P.rate * 100)}%`);
  if (P.semis || P.cents) fxs.push(`pitch ${pitchLabel(P.semis, P.cents)}`);
  if (app.fxState.mix.mode !== 'stereo') fxs.push(app.fxState.mix.mode === 'karaoke' ? 'karaoke' : 'mono mix');
  if (app.fxState.eq.on !== false && app.fxState.eq.gains.some((g) => g)) fxs.push('EQ');
  const stemsOn = app.stems.loaded, gains = stemsOn ? stemGains(app.stems.mix) : null;
  if (gains) fxs.unshift('your stem mix');
  app.pop.show(r.left, r.bottom, `<h4>Export audio</h4>
    <div class="seg" role="radiogroup" aria-label="What to export">
      <button type="button" role="radio" data-what="sel" aria-checked="${!!sel}" ${sel ? '' : 'disabled'}>The selection</button><button type="button" role="radio" data-what="all" aria-checked="${!sel}">Whole track</button>
    </div>
    ${stemsOn ? `<div class="seg" role="radiogroup" aria-label="Which sound">
      <button type="button" role="radio" data-how="mix" aria-checked="true">As you hear it</button><button type="button" role="radio" data-how="each" aria-checked="false">Each stem, one file each</button>
    </div>` : ''}
    <p class="fx-note" data-what-note>As you hear it: ${fxs.length ? fxs.join(', ') : 'no changes'}. Saved as a WAV file.</p>
    <p class="fx-note" data-progress></p>
    <div class="row"><button type="button" data-cancel>Cancel</button><button type="button" class="primary" data-ok>Export</button></div>`, (el) => {
    let what = sel ? 'sel' : 'all', how = 'mix';
    el.querySelectorAll('[data-what]').forEach((b) => b.addEventListener('click', () => { what = b.dataset.what; el.querySelectorAll('[data-what]').forEach((x) => x.setAttribute('aria-checked', String(x === b))); }));
    const note = el.querySelector('[data-what-note]');
    const eachFx = fxs.filter((x) => x !== 'your stem mix');
    el.querySelectorAll('[data-how]').forEach((b) => b.addEventListener('click', () => {
      how = b.dataset.how; el.querySelectorAll('[data-how]').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      note.textContent = how === 'each' ? `Four WAV files (vocals, drums, bass, other) at full level${eachFx.length ? ', with ' + eachFx.join(', ') : ''}.` : `As you hear it: ${fxs.length ? fxs.join(', ') : 'no changes'}. Saved as a WAV file.`;
    }));
    el.querySelector('[data-cancel]').onclick = () => app.pop.close();
    const ok = el.querySelector('[data-ok]'), prog = el.querySelector('[data-progress]');
    ok.onclick = async () => {
      ok.disabled = true;
      const a = what === 'sel' && sel ? sel.a : 0, b = what === 'sel' && sel ? sel.b : P.duration();
      const base = app.media.name.replace(/\.[^.]+$/, '');
      const suffix = `${what === 'sel' ? ` ${a.toFixed(1)}-${b.toFixed(1)}s` : ''}${Math.abs(P.rate - 1) > 0.001 ? ' ' + Math.round(P.rate * 100) + '%' : ''}${P.semis ? ` ${P.semis > 0 ? '+' : ''}${P.semis}st` : ''}`;
      const opts = { a, b, rate: P.rate, semitones: P.semis + P.cents / 100, fx: app.fxState };
      try {
        const jobs = []; // [{ name, input }]
        if (how === 'each') for (const st of STEMS) jobs.push({ name: `${base} - ${st.label.toLowerCase()}${suffix}.wav`, input: async () => (await app.stems.stems44())[st.id] });
        else if (gains) jobs.push({ name: `${base} (stem mix)${suffix}.wav`, input: async () => mixStems(await app.stems.stems44(), gains) });
        else jobs.push({ name: `${base}${suffix}.wav`, input: null });
        const files = [];
        for (let i = 0; i < jobs.length; i++) {
          const pre = jobs.length > 1 ? `${i + 1} of ${jobs.length}: ` : '';
          prog.textContent = pre + 'Rendering…';
          const wav = await renderAudio(app.mediaFile, Object.assign({ input: jobs[i].input }, opts), (p) => { prog.textContent = `${pre}Rendering… ${Math.round(p * 100)}%`; });
          files.push({ name: jobs[i].name, bytes: new Uint8Array(wav) });
        }
        prog.textContent = 'Saving…';
        let where = null;
        if (files.length > 1) where = await saveFiles(files);
        else if (app.desktop && app.desktop.saveAudio) { const res = await app.desktop.saveAudio(files[0].bytes, { name: files[0].name }); where = res && res.path; }
        else where = await saveBlob(new Blob([files[0].bytes], { type: 'audio/wav' }), files[0].name);
        if (prog.isConnected) app.pop.close(); // unless another popover has replaced this one
        if (where) app.toast('Exported', String(where).split(/[\\/]/).pop());
        else { ok.disabled = false; prog.textContent = ''; }
      } catch (e) { if (prog.isConnected) { prog.textContent = 'Export failed: ' + (e.message || e); ok.disabled = false; } else app.toast('Export failed', e.message || String(e)); }
    };
  });
});
/** The stems summed with the mixer's gains, at 44.1 kHz. */
function mixStems(stems, gains) {
  const n = stems.vocals[0].length, L = new Float32Array(n), R = new Float32Array(n);
  for (const { id } of STEMS) {
    const g = gains[id];
    if (!g) continue;
    const [l, r] = stems[id];
    for (let i = 0; i < n; i++) { L[i] += g * l[i]; R[i] += g * r[i]; }
  }
  return [L, R];
}
/** Several WAV files: the desktop app asks for a folder once; browsers download each. */
async function saveFiles(files) {
  if (app.desktop && app.desktop.saveAudioFiles) {
    const res = await app.desktop.saveAudioFiles(files);
    return res && res.dir;
  }
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([f.bytes], { type: 'audio/wav' })); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    await new Promise((r) => setTimeout(r, 300));
  }
  return files.length + ' files';
}
async function saveBlob(blob, name) {
  if (window.showSaveFilePicker) {
    try {
      const h = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'WAV audio', accept: { 'audio/wav': ['.wav'] } }] });
      const w = await h.createWritable(); await w.write(blob); await w.close();
      return h.name;
    } catch (e) { if (e && e.name === 'AbortError') return null; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return name;
}

// ------------------------------------------------------------------ tabs
function setTab(which) {
  S.tab = which; app.save();
  $('#tab-track').setAttribute('aria-selected', String(which === 'track'));
  $('#tab-pedals').setAttribute('aria-selected', String(which === 'pedals'));
  $('#screen-track').hidden = which !== 'track';
  $('#screen-pedals').hidden = which !== 'pedals';
  if (which === 'track') view.dirty = true;
}
$('#tab-track').addEventListener('click', () => setTab('track'));
$('#tab-pedals').addEventListener('click', () => setTab('pedals'));
$('#gled').addEventListener('click', () => pedals.toggleListening()); // the Footswitches tab is the way to the page
$('#gotoPedals').addEventListener('click', () => setTab('pedals'));

// -------------------------------------------------------------- settings
const drawer = $('#drawer'), scrim = $('#scrim');
// ------------------------------------------------------------ colours
function renderThemes() {
  const box = $('#themes');
  const chip = (id, label, note, c) => `<button type="button" role="radio" data-theme="${id}" aria-checked="${S.theme === id}">
      <span class="dots" aria-hidden="true">${[c.bg, c.deep, c.field, c.fieldInk, c.accent].map((x) => `<i style="background:${x}"></i>`).join('')}</span>
      <b>${esc(label)}</b><small>${esc(note)}</small></button>`;
  const own = S.customTheme || baseColours(S);
  box.innerHTML = THEMES.map((t) => chip(t.id, t.label, t.note, t.c)).join('') + chip('custom', 'Your own', 'Pick each colour below', own);
  box.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.theme;
    if (id === 'custom' && !S.customTheme) S.customTheme = Object.fromEntries(TOKENS.map(([k]) => [k, baseColours(S)[k]]));
    S.theme = id; app.save(); applyTheme(S); renderThemes();
  }));
  const custom = S.theme === 'custom';
  $('#themeCustom').hidden = !custom;
  if (custom) renderCustom();
}
function renderCustom() {
  const c = baseColours(S);
  $('#tcGrid').innerHTML = TOKENS.map(([k, label]) => `<label><input type="color" data-k="${k}" value="${c[k]}"><span>${esc(label)}</span></label>`).join('');
  $('#tcGrid').querySelectorAll('input').forEach((inp) => inp.addEventListener('input', () => {
    if (!validHex(inp.value)) return;
    S.customTheme = Object.assign({}, S.customTheme, { [inp.dataset.k]: inp.value });
    applyTheme(S); saveSoon(); checkContrast();
    const dots = $('#themes [data-theme=custom] .dots');
    if (dots) dots.innerHTML = ['bg', 'deep', 'field', 'fieldInk', 'accent'].map((x) => `<i style="background:${S.customTheme[x]}"></i>`).join('');
  }));
  $('#tcGrid').querySelectorAll('input').forEach((inp) => inp.addEventListener('change', () => app.save())); // picker closed: keep it now
  checkContrast();
}
const saveSoon = debounce(() => app.save(), 400);
function checkContrast() {
  const p = palette(baseColours(S)), bad = [];
  const need = (a, b, min, what) => { const r = contrast(a, b); if (r < min) bad.push(`${what} (${r.toFixed(1)}:1)`); };
  need(p.ink, p.bg, 4.5, 'text on the panels');
  need(p.ink, p.deep, 4.5, 'text on the buttons');
  need(p.fieldInk, p.field, 4.5, 'drawing on the screens');
  need(p.accent, p.field, 3, 'the playhead on the screens');
  $('#tcWarn').textContent = bad.length ? `Hard to read: ${bad.join(', ')}. Aim for 4.5:1 or more.` : '';
}
renderThemes();
onTheme(() => { view.dirty = true; overview.invalidate(); });

async function fillOutputs() {
  const sel = $('#outDev');
  let outs = [];
  try { outs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default'); } catch (e) { /* none listed */ }
  sel.innerHTML = '<option value="">System default</option>' + outs.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || 'Output ' + (i + 1))}</option>`).join('');
  sel.value = outs.some((d) => d.deviceId === S.outputDevice) ? S.outputDevice : '';
  sel.disabled = !(window.AudioContext && AudioContext.prototype.setSinkId);
  if (sel.disabled) { $('#outDevNote').textContent = 'This browser always plays through the system default output.'; $('#outDevNote').classList.add('warn'); }
}
$('#outDev').addEventListener('change', (e) => { S.outputDevice = e.target.value; app.save(); if (outP) outP.then(applySink).catch(() => {}); else applySink(null); });
function openDrawer() { fillOutputs(); renderStemUsage(); gpu.render(); drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false'); scrim.hidden = false; $('#openSettings').setAttribute('aria-expanded', 'true'); keys.render($('#keys')); $('#closeSettings').focus(); }
function closeDrawer() { drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); scrim.hidden = true; $('#openSettings').setAttribute('aria-expanded', 'false'); }
const gpu = initGpu(app);
$('#openSettings').addEventListener('click', openDrawer);
$('#closeSettings').addEventListener('click', closeDrawer);
scrim.addEventListener('click', closeDrawer);
// Esc goes back to the plain track screen from anywhere: Settings closes, the Footswitches page gives way, the Fx and
// Licc panels close. Whatever took the Esc first keeps it: a menu, a dialog, a field being typed in, a name being
// edited, a key being set.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || keys.waiting || e.ctrlKey || e.metaKey || e.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  if (e.target.closest && e.target.closest('textarea, [contenteditable]:not([contenteditable=false]), input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file])')) return;
  if (app.pop.open) { app.pop.close(); e.preventDefault(); return; } // a menu over a panel: this Esc closes only the menu
  let did = false;
  if (drawer.classList.contains('open')) { closeDrawer(); if (drawer.contains(document.activeElement)) document.activeElement.blur(); did = true; }
  if (S.tab !== 'track') { setTab('track'); did = true; }
  if (fx.isOpen) { fx.close(); did = true; }
  if (app.licks.isOpen) { app.licks.close(); did = true; }
  if (did) e.preventDefault();
});
function bindSettings() {
  const step = $('#step'), ostep = $('#o-step');
  step.value = S.step; ostep.textContent = S.step + ' s';
  step.oninput = () => { S.step = +step.value; ostep.textContent = S.step + ' s'; app.save(); pedals.refreshActionLabels(); };
  const sp = $('#speeds'); sp.value = S.speeds;
  sp.onchange = () => { S.speeds = sp.value; app.save(); renderToolbar(); };
  const cp = $('#clickPlays'); cp.checked = !!S.clickPlays; cp.onchange = () => { S.clickPlays = cp.checked; app.save(); };
  const fp = $('#followPlay'); fp.checked = !!S.followPlay; fp.onchange = () => { S.followPlay = fp.checked; app.save(); };
  const bpb = $('#bpb'), obpb = $('#o-bpb');
  bpb.value = S.beatsPerBar; obpb.textContent = S.beatsPerBar;
  bpb.oninput = () => { S.beatsPerBar = +bpb.value; obpb.textContent = S.beatsPerBar; doc.defaultBeats = S.beatsPerBar; view.dirty = true; app.save(); };
  const sd = $('#stemDevice'); sd.value = S.stemDevice === 'cpu' ? 'cpu' : 'auto';
  sd.onchange = () => { S.stemDevice = sd.value; app.save(); };
  renderStemUsage();
  renderNoteUsage();
}
function renderNoteUsage() {
  const u = app.transcription ? app.transcription.usage() : { count: 0, bytes: 0 };
  $('#noteUsage').textContent = u.count ? `Transcriptions are kept for ${u.count} recording${u.count === 1 ? '' : 's'} (${Math.max(1, Math.round(u.bytes / 1e6))} MB).` : 'No transcriptions kept yet.';
  $('#notesClear').disabled = !u.count;
}
app.on('transcription', () => { if ($('#drawer').classList.contains('open')) renderNoteUsage(); });
$('#notesClear').addEventListener('click', async () => {
  await app.transcription.clearKept();
  renderNoteUsage();
  app.toast('Transcriptions deleted', 'The one on screen stays until you open another recording');
});
function renderStemUsage() {
  const u = stemStore.usage(), gb = (x) => (x >= 1e9 ? (x / 1e9).toFixed(1) + ' GB' : Math.round(x / 1e6) + ' MB');
  $('#stemUsage').textContent = u.count ? `Stems are kept for ${u.count} recording${u.count === 1 ? '' : 's'} (${gb(u.bytes)}), so they open instantly next time. The oldest go once they pass ${gb(stemStore.LIMIT)}.` : 'No stems kept yet.';
  $('#stemsClear').disabled = !u.count;
}
app.on('stems', () => { if ($('#drawer').classList.contains('open')) renderStemUsage(); });
$('#stemsClear').addEventListener('click', async () => {
  await stemStore.clear();
  if (app.stems.loaded) await app.stems.remove();
  renderStemUsage();
  app.toast('Kept stems deleted', 'Separate a recording again to get its stems back');
});
$('#modelClear').addEventListener('click', async () => {
  if (app.stems.job) { app.toast('Separating right now', 'Cancel it first, then delete the model'); return; }
  if (app.transcription.job) { app.toast('Transcribing right now', 'Stop it first, then delete the models'); return; }
  let gone = await caches.delete('chord-remote-models-v1').catch(() => false);
  if (app.desktop && app.desktop.deleteModels) gone = (await app.desktop.deleteModels().catch(() => false)) || gone;
  app.toast(gone ? 'Models deleted' : 'No models downloaded', gone ? 'Each downloads again the next time it’s needed' : '');
});
$('#keysReset').addEventListener('click', () => keys.reset());
$('#reset').addEventListener('click', () => {
  const keep = ['learned', 'lastUrl', 'deviceId', 'channel', 'instrument', 'noiseRefDb', 'keymap', 'tab', 'outputDevice', 'theme', 'customTheme', 'voicings'];
  const fresh = defaultsKeeping(S, keep);
  for (const k of Object.keys(S)) delete S[k];
  Object.assign(S, fresh); app.save();
  bindSettings(); renderToolbar(); pedals.reset();
  doc.defaultBeats = S.beatsPerBar; view.dirty = true;
  app.toast('Defaults restored', 'Taught voicings, input choice and keys kept');
});

// -------------------------------------------------------------- status
let lastStatus = 0;
function statusbar(now, t) {
  if (now - lastStatus < 90) return;
  lastStatus = now;
  const d = P.duration();
  $('#sPos').textContent = P.has() ? `${fmt(t, true)} / ${fmt(d)}` : '–';
  const s = view.sel;
  $('#sSel').textContent = s ? `${fmt(s.a, true)} – ${fmt(s.b, true)} (${(s.b - s.a).toFixed(2)} s)` : view.pendingA != null ? `from ${fmt(view.pendingA, true)}` : 'none';
  const at = P.has() ? doc.locate(t, d) : null;
  $('#sBar').textContent = at && !at.beyond ? `${at.measure}${at.beat ? ', beat ' + at.beat : ''}` : '–';
  $('#sSec').textContent = at && at.section ? at.section : '–';
  $('#sBpm').textContent = at && !at.beyond && at.bpm ? `${at.bpm.toFixed(at.bpm < 100 ? 1 : 0)} bpm` : '–';
  const m = app.media;
  $('#sMedia').textContent = m ? (m.kind === 'youtube' ? 'YouTube: ' : '') + m.name + (P.kind === 'media' ? ' (simple mode)' : '') : '';
}
function updateTitle() { document.title = app.media ? `${app.media.name} – Chord Feature` : 'Chord Feature'; }
function updatePlayIcon(playing) {
  const want = playing ? 'M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z' : 'M4 2.5v11l9-5.5z';
  const icon = $('#ppIcon');
  if (icon.getAttribute('d') !== want) { icon.setAttribute('d', want); $('#pp').setAttribute('aria-label', playing ? 'Pause' : 'Play'); }
}

// ---------------------------------------------------------------- frame
let pedals;
function frame(now) {
  P.tick(now);
  if (P.kind === 'yt' && P.has()) { const d = P.duration(); if (d && Math.abs(d - view.duration) > 0.5) { view.setDuration(d); overview.invalidate(); } }
  const t = P.time(), playing = P.playing();
  if (S.tab !== 'pedals') {
    view.frame(now, t, playing);
    overview.frame(t);
    spec.frame(now);
    app.transcription.frame(t);
    updatePlayIcon(playing);
    statusbar(now, t);
  }
  pedals.frame(now, S.tab === 'pedals');
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------ as an app
if (!app.desktop && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* offline start just won't be available */ });
}
let installPrompt = null;
const installBtn = $('#install');
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); if (app.desktop) return; installPrompt = e; installBtn.hidden = false; });
installBtn.addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  try { await installPrompt.userChoice; } catch (e) { /* dismissed */ }
  installPrompt = null; installBtn.hidden = true;
});
window.addEventListener('appinstalled', () => { installBtn.hidden = true; app.toast('Installed', 'Chord Feature is in your app launcher now'); });

// ----------------------------------------------------------------- start
pedals = initFootswitches(app);
app.pedals = initPedals(app, pedals);
$('#tunerOut').addEventListener('click', () => app.pedals.toggleTuner());
$('#looperOut').addEventListener('click', (e) => { e.currentTarget.blur(); app.pedals.toggleLooper(); }); // so Space goes to the looper, never this button
app.on('pedals', () => {
  $('#tunerOut').setAttribute('aria-pressed', String(app.pedals.tunerOut));
  $('#looperOut').setAttribute('aria-pressed', String(app.pedals.looperOut));
});
app.disclosures = initDisclosures();
const spec = initSpectrum(app);
initTranscribe(app);
bindSettings(); renderToolbar();
setTab(S.tab === 'pedals' ? 'pedals' : 'track');
requestAnimationFrame(frame);

// test hook (used by the automated tests; harmless otherwise)
window.__chordRemote = {
  app, player: P, S, doc, view, openFile, openYouTube, renderAudio, stemStore, decode44,
  get audio() { return pedals.audio; },
  get log() { return pedals.logItems; },
  loop: { get a() { return P.loop ? P.loop.a : view.pendingA; }, get b() { return P.loop ? P.loop.b : null; } },
};

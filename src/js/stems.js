// Stems: separating the open recording with Demucs (in stemsworker.js), keeping the result, loading it
// into the player, and the mixer on the Fx panel's Stems page (volume, mute and solo per stem).
import { $, $$, esc, clamp } from './util.js';
import * as store from './stemstore.js';
import { loadStems, unloadStems, setStemGains, STEM_ORDER } from './player.js';
import { analysisCopy } from './decode.js';
import { decode44 } from './audiofile.js';
import { fingerprint } from './project.js';

export const MODEL = {
  id: 'htdemucs_ft',
  // the Demucs author's repository, at a fixed revision so the files can't change under the app
  base: 'https://huggingface.co/adefossez/HTDemucs-ft/resolve/d74ac89c3a1e874fc78f152555cf4d8533f06cd4/',
  sigs: ['f7e0c4bc', 'd12395a8', '92cfc3b6', '04573f0d'], // one network per stem, in STEM_ORDER
  picks: [0, 1, 2, 3],
  sources: STEM_ORDER,
  bytes: 84025440, // each file, exactly (the repository's 336,101,760 bytes over four)
  mb: 336,
};
export const STEMS = [
  { id: 'vocals', label: 'Vocals', noun: 'the vocals' },
  { id: 'drums', label: 'Drums', noun: 'the drums' },
  { id: 'bass', label: 'Bass', noun: 'the bass' },
  { id: 'other', label: 'Other', noun: 'the other stem', title: 'Guitars, keys, synths and everything else' },
];
const NAMES = Object.fromEntries(STEMS.map((s) => [s.id, s.label]));
const VERDICTS = 'chordRemote.gpuVerdicts';

export function freshMix() {
  const o = (v) => Object.fromEntries(STEMS.map((s) => [s.id, v]));
  return { vol: o(1), mute: o(false), solo: o(false), listen: 'mix' };
}
/** A stored mix, made safe. */
export function cleanMix(m) {
  const f = freshMix();
  if (!m || typeof m !== 'object') return f;
  for (const s of STEMS) {
    if (m.vol && Number.isFinite(+m.vol[s.id])) f.vol[s.id] = clamp(+m.vol[s.id], 0, 1.5);
    if (m.mute) f.mute[s.id] = !!m.mute[s.id];
    if (m.solo) f.solo[s.id] = !!m.solo[s.id];
  }
  f.listen = NAMES[m.listen] ? m.listen : 'mix';
  return f;
}
/** What each stem plays at, or null when everything is at full level (then the recording itself plays). */
export function stemGains(m) {
  const neutral = STEMS.every((s) => m.vol[s.id] === 1 && !m.mute[s.id] && !m.solo[s.id]);
  if (neutral) return null;
  const solo = STEMS.some((s) => m.solo[s.id]);
  return Object.fromEntries(STEMS.map((s) => [s.id, m.mute[s.id] || (solo && !m.solo[s.id]) ? 0 : m.vol[s.id]]));
}

export function initStems(app) {
  const S = app.S, P = app.player;
  const st = {
    mix: freshMix(), loaded: false, key: null, job: null, memory: null,
    modelBase: MODEL.base, allowSoftwareGpu: false, lastRun: null,
  };
  app.stems = st;
  app.analysisStems = null;
  app.analysisNow = () => (st.loaded && st.mix.listen !== 'mix' && app.analysisStems ? app.analysisStems[st.mix.listen] : app.analysis);
  const changed = () => { app.emit('stems'); render(); };

  // ------------------------------------------------------------ the mix
  function applyMix() {
    app.output().then((out) => setStemGains(out, st.loaded ? stemGains(st.mix) : null)).catch(() => {});
  }
  st.applyMix = applyMix;
  function setMix(fn, persist = true) {
    fn(st.mix);
    applyMix();
    changed();
    if (persist) app.emit('stemsMix');
  }
  st.setMixState = (m) => { st.mix = cleanMix(m); applyMix(); changed(); };
  st.toggleMute = (id) => { if (!need()) return null; setMix((m) => { m.mute[id] = !m.mute[id]; }); return `${NAMES[id]} ${st.mix.mute[id] ? 'muted' : 'back on'}`; };
  st.toggleSolo = (id) => { if (!need()) return null; setMix((m) => { m.solo[id] = !m.solo[id]; }); return st.mix.solo[id] ? `${NAMES[id]} alone` : `${NAMES[id]} with the rest`; };
  st.fullMix = () => { if (!need()) return null; setMix((m) => { const f = freshMix(); m.vol = f.vol; m.mute = f.mute; m.solo = f.solo; }); return 'Full mix'; };
  function need() {
    if (st.loaded) return true;
    app.toast('No stems yet', P.kind === 'audio' ? 'Separate them on the Fx panel’s Stems page' : 'Stems need the recording opened as a file');
    return false;
  }

  // ------------------------------------------------- opening and closing
  st.onOpen = async () => {
    st.loaded = false; st.memory = null; st.key = null; app.analysisStems = null;
    const media = app.media;
    if (!media || media.kind !== 'file' || P.kind !== 'audio' || !store.available()) { changed(); return; }
    const key = await store.keyFor(fingerprint(media), MODEL.id);
    if (app.media !== media) return;
    st.key = key;
    changed();
    if (!store.has(key)) return;
    const got = await store.load(key);
    if (got && app.media === media) await attach(got.stems, media);
    else changed();
  };
  st.onClose = () => {
    st.loaded = false; st.memory = null; st.key = null; app.analysisStems = null;
    app.output().then((out) => unloadStems(out)).catch(() => {});
    changed();
  };

  /** Put stems into the player. keep: the caller still needs stems44 (else the player takes them over). */
  async function attach(stems44, media, keep) {
    const out = await app.output();
    const an = {};
    for (const s of STEMS) an[s.id] = analysisCopy(stems44[s.id][0], stems44[s.id][1], 44100);
    const forCtx = out.ctx.sampleRate !== 44100 ? await resampleAll(stems44, out.ctx.sampleRate) : keep ? copyAll(stems44) : stems44;
    if (app.media !== media) return;
    await loadStems(out, forCtx);
    if (app.media !== media) { await unloadStems(out); return; }
    st.loaded = true;
    app.analysisStems = an;
    if (P.b && P.b.syncStems) P.b.syncStems();
    applyMix();
    changed();
    if (st.mix.listen !== 'mix') app.emit('analysisSource');
  }
  const copyAll = (stems) => Object.fromEntries(Object.entries(stems).map(([k, [L, R]]) => [k, [L.slice(), R.slice()]]));
  /** To the player's rate, one stem at a time (keeps the peak memory down on long recordings). */
  async function resampleAll(stems, rate) {
    const out = {};
    for (const [k, [L, R]] of Object.entries(stems)) {
      const n = L.length, len = Math.max(1, Math.round((n * rate) / 44100));
      const ctx = new OfflineAudioContext(2, len, rate), buf = ctx.createBuffer(2, n, 44100);
      buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
      const src = ctx.createBufferSource();
      src.buffer = buf; src.connect(ctx.destination); src.start();
      const res = await ctx.startRendering();
      const l = new Float32Array(len), r = new Float32Array(len);
      res.copyFromChannel(l, 0); res.copyFromChannel(r, 1);
      out[k] = [l, r];
    }
    return out;
  }

  /** Tests: play these stems ({ name: [L, R] } at 44.1 kHz) as the open recording's, without storing them. */
  st.useForTest = async (stems) => { st.memory = stems; await attach(stems, app.media, true); };

  /** The stems at 44.1 kHz for exporting: from the store, or from memory if storing failed. */
  st.stems44 = async () => {
    if (st.memory) return st.memory;
    const got = st.key ? await store.load(st.key) : null;
    if (!got) throw new Error('the stems aren’t stored any more. Separate them again.');
    return got.stems;
  };

  // ------------------------------------------------------------ separating
  // all cores on small machines (playback runs at a higher priority anyway), one spare on bigger ones
  const threads = () => { const hc = navigator.hardwareConcurrency || 2; return typeof SharedArrayBuffer === 'undefined' ? 1 : clamp(hc <= 4 ? hc : hc - 1, 1, 12); };
  const verdicts = () => { try { return JSON.parse(localStorage.getItem(VERDICTS) || '{}'); } catch (e) { return {}; } };

  st.separate = async () => {
    if (st.job) return;
    const media = app.media, file = app.mediaFile, key = st.key;
    if (!media || !file || P.kind !== 'audio' || !key) { app.toast('Nothing to separate', 'Open a recording as a file first'); return; }
    const job = st.job = { media, key, name: media.name, stage: 'prepare', done: 0, total: 0, loaded: 0, bytes: 0, stems: {}, t0: performance.now(), t1: 0, device: null };
    changed();
    let L, R;
    try { [L, R] = await decode44(file); } catch (e) { fail(job, 'Couldn’t read the audio: ' + (e.message || e)); return; }
    if (st.job !== job) return;
    if (R === L) R = L.slice();
    const w = job.worker = new Worker('stemsworker.js', { type: 'module' });
    w.onmessage = (e) => onMessage(job, e.data);
    w.onerror = (e) => { e.preventDefault(); fail(job, e.message || 'the separation stopped unexpectedly'); };
    const here = (p) => new URL(p, location.href).href;
    w.postMessage({
      type: 'separate', L, R,
      models: { base: st.modelBase, sigs: MODEL.sigs, picks: MODEL.picks, sources: MODEL.sources, bytes: MODEL.bytes },
      assets: { graph: here('stems/htdemucs.onnx'), manifest: here('stems/htdemucs.json'), ort: here('vendor/ort/') },
      device: S.stemDevice === 'cpu' ? 'cpu' : 'auto', threads: threads(), gpuVerdicts: verdicts(), allowSoftwareGpu: st.allowSoftwareGpu,
    }, [L.buffer, R.buffer]);
  };

  function onMessage(job, m) {
    if (st.job !== job) return;
    if (m.type === 'download') { job.stage = 'download'; job.loaded = m.loaded; job.bytes = m.total; }
    else if (m.type === 'device') {
      job.stage = 'separate'; job.device = m.device; job.deviceName = m.name; job.threads = m.threads;
      if (m.reason) app.toast('Separating on the processor', m.reason);
    } else if (m.type === 'gpuVerdict') {
      const v = verdicts(); v[m.key] = m.ok;
      try { localStorage.setItem(VERDICTS, JSON.stringify(v)); } catch (e) { /* not remembered, checked again next time */ }
    } else if (m.type === 'progress') {
      job.done = m.done; job.total = m.total;
      if (m.done === 1) job.t1 = performance.now();
    } else if (m.type === 'stem') job.stems[m.name] = [m.L, m.R];
    else if (m.type === 'done') finish(job);
    else if (m.type === 'error') fail(job, m.message);
    changed();
  }

  async function finish(job) {
    job.worker.terminate();
    st.lastRun = { device: job.device, deviceName: job.deviceName, threads: job.threads, seconds: (performance.now() - job.t0) / 1000 };
    job.stage = 'store';
    changed();
    let kept = true;
    try { await store.save(job.key, { sr: 44100, model: MODEL.id, name: job.name }, job.stems); } catch (e) { kept = false; }
    st.job = null;
    if (app.media === job.media) {
      if (!kept) st.memory = job.stems;
      await attach(job.stems, job.media, !kept);
    }
    app.toast('Stems ready', kept ? job.name : 'They couldn’t be stored (disk full?), so they last until you close the recording');
    changed();
  }
  function fail(job, msg) {
    if (job.worker) job.worker.terminate();
    if (st.job === job) st.job = null;
    st.error = { name: job.name, msg };
    app.toast('Separation failed', msg);
    changed();
  }
  st.cancel = () => {
    const job = st.job;
    if (!job) return;
    if (job.worker) job.worker.terminate();
    st.job = null;
    app.toast('Separation cancelled', job.name);
    changed();
  };
  st.remove = async () => {
    if (!st.key) return;
    await store.remove(st.key);
    st.memory = null;
    st.loaded = false; app.analysisStems = null;
    st.mix = freshMix();
    applyMix();
    app.output().then((out) => unloadStems(out)).catch(() => {});
    app.emit('stemsMix');
    changed();
  };

  /** "Separating … 37%" etc. for the status bar and the Stems page. */
  st.status = () => {
    const j = st.job;
    if (!j) return null;
    if (j.stage === 'prepare') return { pct: 0, text: 'Reading the audio…' };
    if (j.stage === 'download') {
      const mb = (x) => Math.round(x / 1e6);
      return { pct: j.bytes ? (100 * j.loaded) / j.bytes : 0, text: `Downloading the model: ${mb(j.loaded)} of ${mb(j.bytes)} MB (only the first time)` };
    }
    if (j.stage === 'store') return { pct: 100, text: 'Keeping the stems…' };
    const pct = j.total ? (100 * j.done) / j.total : 0;
    let left = '';
    if (j.done >= 2 && j.t1) {
      const per = (performance.now() - j.t1) / (j.done - 1), s = (per * (j.total - j.done)) / 1000;
      left = s < 90 ? ' · under 2 min left' : ` · about ${Math.round(s / 60)} min left`;
    }
    const where = !j.device ? '' : j.device === 'gpu' ? ' on the graphics card' : ` on the processor (${j.threads} thread${j.threads === 1 ? '' : 's'})`;
    return { pct, text: `Separating${where}: ${Math.round(pct)}%${left}` };
  };

  // -------------------------------------------------------------- the page
  const rows = $('#stemRows');
  rows.innerHTML = STEMS.map((s) => `<div class="stem" data-stem="${s.id}"${s.title ? ` title="${esc(s.title)}"` : ''}>
    <span class="stem-name">${s.label}</span>
    <button type="button" class="ms" data-act="mute" aria-pressed="false" aria-label="Mute ${s.label.toLowerCase()}" title="Mute">M</button>
    <button type="button" class="ms" data-act="solo" aria-pressed="false" aria-label="${s.label} alone" title="Solo: only this (and other soloed stems)">S</button>
    <input type="range" min="0" max="150" step="1" aria-label="${s.label} volume">
    <output class="num">100%</output>
  </div>`).join('');
  rows.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]'), row = e.target.closest('[data-stem]');
    if (!b || !row) return;
    const id = row.dataset.stem;
    if (b.dataset.act === 'mute') st.toggleMute(id); else st.toggleSolo(id);
  });
  rows.addEventListener('input', (e) => {
    const row = e.target.closest('[data-stem]');
    if (row && e.target.type === 'range') setMix((m) => { m.vol[row.dataset.stem] = +e.target.value / 100; }, false);
  });
  rows.addEventListener('change', (e) => { if (e.target.type === 'range') app.emit('stemsMix'); });
  rows.addEventListener('dblclick', (e) => {
    const row = e.target.closest('[data-stem]');
    if (row && e.target.type === 'range') setMix((m) => { m.vol[row.dataset.stem] = 1; });
  });
  $('#stemsGo').addEventListener('click', () => st.separate());
  $('#stemsCancel').addEventListener('click', () => st.cancel());
  $('#stemsReset').addEventListener('click', () => st.fullMix());
  $('#stemsRemove').addEventListener('click', () => st.remove());
  $('#sStems').addEventListener('click', () => app.openFx && app.openFx('stems'));

  function render() {
    const j = st.job, can = P.kind === 'audio' && !!st.key;
    const mine = j && j.media === app.media;
    $('#stemsIdle').hidden = st.loaded || !!mine;
    $('#stemsRun').hidden = !j;
    $('#stemsMixer').hidden = !st.loaded;
    const go = $('#stemsGo');
    go.disabled = !can || !!j;
    const note = $('#stemsIdleNote');
    note.classList.toggle('warn', !can || !!(j && !mine) || !!(st.error && st.error.name === (app.media && app.media.name)));
    note.textContent = j && !mine ? `Already separating ${j.name}. One recording at a time.`
      : !can ? (P.kind === 'yt' ? 'YouTube doesn’t share its audio, so it can’t be separated. Open the recording as a file.' : P.has() ? 'This file plays in simple mode, which can’t be separated. Converted to MP3, WAV or MP4 it can.' : 'Open a recording as a file to separate it.')
      : st.error && st.error.name === (app.media && app.media.name) ? `The last try failed: ${st.error.msg}`
      : `A graphics card usually takes a few minutes per song; the processor takes longer, up to half an hour or more on one with few cores. The first time downloads the model (${MODEL.mb} MB). You can keep playing while it works.`;
    const s = st.status();
    if (s) {
      $('#stemsBar').style.width = s.pct.toFixed(1) + '%';
      $('#stemsStatus').textContent = (mine ? '' : j.name + ': ') + s.text;
    }
    const sb = $('#sStems');
    sb.hidden = !s;
    if (s) sb.textContent = s.text.startsWith('Separating') ? `Stems ${Math.round(s.pct)}%` : s.text.startsWith('Downloading') ? `Stems: downloading ${Math.round(s.pct)}%` : 'Stems…';
    if (st.loaded) {
      const g = stemGains(st.mix);
      for (const row of $$('.stem', rows)) {
        const id = row.dataset.stem, v = Math.round(st.mix.vol[id] * 100);
        row.querySelector('[data-act=mute]').setAttribute('aria-pressed', String(st.mix.mute[id]));
        row.querySelector('[data-act=solo]').setAttribute('aria-pressed', String(st.mix.solo[id]));
        const r = row.querySelector('input');
        if (document.activeElement !== r) r.value = v;
        row.querySelector('output').textContent = v + '%';
        row.classList.toggle('silent', !!g && !g[id]);
      }
      const last = st.lastRun;
      $('#stemsNote').textContent = (g ? 'Playing the stems.' : 'Every stem at full level: playing the recording itself.')
        + (last ? ` Separated in ${Math.max(1, Math.round(last.seconds / 60))} min on ${last.device === 'gpu' ? 'the graphics card' : `the processor (${last.threads} thread${last.threads === 1 ? '' : 's'})`}.` : '');
    }
    renderFrom();
  }
  st.render = render;
  setInterval(() => { if (st.job) render(); }, 1000); // the time left counts down between chunks

  // "Notes from" in the spectrum pane
  const from = $('#specFrom');
  from.innerHTML = '<option value="mix">Whole mix</option>' + STEMS.map((s) => `<option value="${s.id}">${s.label}</option>`).join('');
  from.addEventListener('change', () => { st.mix.listen = from.value; app.emit('stemsMix'); app.emit('analysisSource'); });
  function renderFrom() {
    $('#specFromWrap').hidden = !st.loaded;
    from.value = st.loaded ? st.mix.listen : 'mix';
  }

  render();
  return st;
}

// Licc, the lick library: loops kept across recordings. A lick is a recording and an A–B range; new ones
// land loose at the bottom of the panel, where they can be named and filed into folders. The panel floats
// over the track like the Fx panel and is opened from the Mark group.
import { $, esc, fmt, clamp } from './util.js';

const KEY = 'chordRemote.licks';
const PLAY_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9-5.5z"/></svg>';
const MORE_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3" cy="8" r="1.6"/><circle cx="8" cy="8" r="1.6"/><circle cx="13" cy="8" r="1.6"/></svg>';
const FOLD_SVG = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M3 1.4 8.4 5 3 8.6z"/></svg>';

export function loadLibrary() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (v && Array.isArray(v.licks) && Array.isArray(v.folders)) {
      const folders = v.folders.filter((f) => f && typeof f.id === 'string').map((f) => ({ id: f.id, name: String(f.name || 'Folder').slice(0, 80), open: f.open !== false }));
      const ids = new Set(folders.map((f) => f.id));
      const licks = v.licks.filter((l) => l && typeof l.id === 'string' && l.media && l.b > l.a).map((l) => ({
        id: l.id, name: String(l.name || 'Lick').slice(0, 120), folder: ids.has(l.folder) ? l.folder : null,
        media: l.media, a: +l.a, b: +l.b, added: +l.added || 0,
      }));
      return { v: 1, folders, licks };
    }
  } catch (e) { /* start empty */ }
  return { v: 1, folders: [], licks: [] };
}
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const baseName = (name) => String(name || 'Recording').replace(/\.[a-z0-9]{2,5}$/i, '');

/** h: { media(): current media snapshot or null, selection(): {a,b} or null, open(lick) } */
export function initLicks(app, h) {
  const S = app.S, panel = $('#licc'), list = $('#liccList');
  let lib = loadLibrary();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(lib)); } catch (e) { app.toast('Couldn’t keep the lick library', 'The browser’s storage is full'); } };

  // ------------------------------------------------------------ open / move
  function open() { panel.hidden = false; place(); render(); $('#liccBtn').setAttribute('aria-pressed', 'true'); }
  function close() { panel.hidden = true; $('#liccBtn').setAttribute('aria-pressed', 'false'); }
  function toggle() { if (panel.hidden) open(); else close(); }
  function place() {
    if (!S.liccPos) { // under the toolbar, at the left of the waveform
      panel.style.left = '16px'; panel.style.right = 'auto';
      panel.style.top = Math.round($('#screen-track .toolbar').getBoundingClientRect().bottom + 8) + 'px';
      return;
    }
    const r = panel.getBoundingClientRect();
    panel.style.right = 'auto';
    panel.style.left = clamp(S.liccPos.x, 0, window.innerWidth - r.width) + 'px';
    panel.style.top = clamp(S.liccPos.y, 0, window.innerHeight - 60) + 'px';
  }
  const head = $('#liccHead');
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const r = panel.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    head.setPointerCapture(e.pointerId);
    const move = (ev) => { S.liccPos = { x: ev.clientX - dx, y: ev.clientY - dy }; place(); };
    const up = () => { head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); app.save(); };
    head.addEventListener('pointermove', move); head.addEventListener('pointerup', up);
  });
  window.addEventListener('resize', () => { if (!panel.hidden) place(); });
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.target.closest('input')) { e.preventDefault(); close(); $('#liccBtn').focus(); } });
  $('#liccClose').addEventListener('click', close);
  $('#liccBtn').addEventListener('click', toggle);
  $('#liccFolder').addEventListener('click', () => {
    const f = { id: uid(), name: 'New folder', open: true };
    lib.folders.push(f); save(); render();
    rename(list.querySelector(`[data-folder="${f.id}"] .lf-name`), f);
  });
  $('#liccAdd').addEventListener('click', () => app.toast(...addLick()));

  // ------------------------------------------------------------- licks
  /** Add the current loop; returns [title, detail] for a toast. */
  function addLick() {
    const m = h.media(), sel = h.selection();
    if (!m) return ['No loop to keep', 'Open a recording first'];
    if (!sel || sel.b - sel.a < 0.05) return ['No loop to keep', 'Select a passage, then add it'];
    const a = +sel.a.toFixed(3), b = +sel.b.toFixed(3);
    const same = lib.licks.find((l) => sameMedia(l.media, m) && Math.abs(l.a - a) < 0.02 && Math.abs(l.b - b) < 0.02);
    if (same) return ['Already in Licc', same.name];
    const lick = { id: uid(), name: `${baseName(m.name)} ${fmt(a)}–${fmt(b)}`, folder: null, media: m, a, b, added: Date.now() };
    lib.licks.push(lick); save();
    if (!panel.hidden) render();
    app.emit('licks');
    return ['Added to Licc', lick.name];
  }
  function sameMedia(x, y) {
    if (!x || !y || x.kind !== y.kind) return false;
    return x.kind === 'youtube' ? x.id === y.id : x.name === y.name && x.size === y.size;
  }
  function lickRow(l) {
    const here = sameMedia(l.media, h.media());
    const src = l.media.kind === 'youtube' ? (l.media.name || 'YouTube video') : baseName(l.media.name);
    return `<li class="lk${here ? ' here' : ''}" data-lick="${l.id}" draggable="true">
      <button type="button" class="ic lk-go" data-go aria-label="Loop ${esc(l.name)}" title="Open and loop this lick">${PLAY_SVG}</button>
      <div class="lk-text"><span class="lk-name" title="Double-click to rename">${esc(l.name)}</span><span class="lk-src"><span>${esc(src)}</span><span class="num">${fmt(l.a)}–${fmt(l.b)}</span></span></div>
      <button type="button" class="ic lk-more" data-more aria-label="More for ${esc(l.name)}" title="Rename, move or delete">${MORE_SVG}</button>
    </li>`;
  }
  function render() {
    if (panel.hidden) return;
    const loose = lib.licks.filter((l) => !l.folder);
    let html = '';
    for (const f of lib.folders) {
      const items = lib.licks.filter((l) => l.folder === f.id);
      html += `<section class="lf" data-folder="${f.id}">
        <div class="lf-head" data-drop="${f.id}">
          <button type="button" class="lf-toggle" aria-expanded="${f.open}" aria-label="${esc(f.name)}: ${f.open ? 'close' : 'open'}">${FOLD_SVG}</button>
          <span class="lf-name" title="Double-click to rename">${esc(f.name)}</span><span class="lf-count num">${items.length}</span>
          <button type="button" class="ic lk-more" data-fmore aria-label="More for the ${esc(f.name)} folder" title="Rename or delete the folder">${MORE_SVG}</button>
        </div>
        <ul class="lk-list" data-drop="${f.id}"${f.open ? '' : ' hidden'}>${items.map(lickRow).join('') || '<li class="lk-none">Drag licks here</li>'}</ul>
      </section>`;
    }
    html += `<ul class="lk-list loose" data-drop="">${loose.map(lickRow).join('')}</ul>`;
    if (!lib.licks.length) html += '<p class="lk-empty">No licks yet. Loop a passage you want to keep, then add it.</p>';
    list.innerHTML = html;
    $('#liccAdd').disabled = !h.media() || !h.selection();
  }
  const byId = (id) => lib.licks.find((l) => l.id === id);
  const folderById = (id) => lib.folders.find((f) => f.id === id);

  list.addEventListener('click', (e) => {
    const row = e.target.closest('[data-lick]'), fsec = e.target.closest('[data-folder]');
    if (e.target.closest('[data-go]') && row) { const l = byId(row.dataset.lick); if (l) h.open(l); return; }
    if (e.target.closest('[data-more]') && row) { lickMenu(e.target.closest('[data-more]'), byId(row.dataset.lick)); return; }
    if (e.target.closest('[data-fmore]') && fsec) { folderMenu(e.target.closest('[data-fmore]'), folderById(fsec.dataset.folder)); return; }
    if (e.target.closest('.lf-toggle') && fsec) { const f = folderById(fsec.dataset.folder); f.open = !f.open; save(); render(); }
  });
  list.addEventListener('dblclick', (e) => {
    const name = e.target.closest('.lk-name, .lf-name');
    if (!name) return;
    const row = name.closest('[data-lick]'), fsec = name.closest('[data-folder]');
    if (row) rename(name, byId(row.dataset.lick));
    else if (fsec) rename(name, folderById(fsec.dataset.folder));
  });

  // rename in place: Enter or leaving the field keeps it, Escape puts the old name back
  function rename(span, item) {
    if (!span || !item) return;
    const input = document.createElement('input');
    input.type = 'text'; input.value = item.name; input.className = 'lk-rename'; input.maxLength = 120;
    input.setAttribute('aria-label', 'Name');
    span.replaceWith(input); input.focus(); input.select();
    let done = false;
    const finish = (keep) => {
      if (done) return; done = true;
      const v = input.value.trim();
      if (keep && v) { item.name = v; save(); }
      render();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
  }
  function lickMenu(btn, l) {
    if (!l) return;
    const r = btn.getBoundingClientRect();
    const opts = [`<option value=""${l.folder ? '' : ' selected'}>No folder</option>`, ...lib.folders.map((f) => `<option value="${f.id}"${l.folder === f.id ? ' selected' : ''}>${esc(f.name)}</option>`)].join('');
    app.pop.show(r.left, r.bottom, `<h4>${esc(l.name)}</h4>
      <label>Folder<select data-folder-sel>${opts}</select></label>
      <div class="row"><button type="button" data-rename>Rename</button><button type="button" data-del>Delete</button></div>`, (el) => {
      el.querySelector('[data-folder-sel]').onchange = (ev) => { l.folder = ev.target.value || null; save(); render(); };
      el.querySelector('[data-rename]').onclick = () => { app.pop.close(); rename(list.querySelector(`[data-lick="${l.id}"] .lk-name`), l); };
      el.querySelector('[data-del]').onclick = () => {
        lib.licks = lib.licks.filter((x) => x !== l); save(); app.pop.close(); render();
        app.toast('Lick deleted', l.name);
      };
    });
  }
  function folderMenu(btn, f) {
    if (!f) return;
    const r = btn.getBoundingClientRect(), n = lib.licks.filter((l) => l.folder === f.id).length;
    app.pop.show(r.left, r.bottom, `<h4>${esc(f.name)}</h4>
      <div class="row"><button type="button" data-rename>Rename</button><button type="button" data-del>Delete folder</button></div>
      ${n ? `<p class="fx-note">Deleting the folder keeps its ${n === 1 ? 'lick' : n + ' licks'}: ${n === 1 ? 'it goes' : 'they go'} back to the bottom.</p>` : ''}`, (el) => {
      el.querySelector('[data-rename]').onclick = () => { app.pop.close(); rename(list.querySelector(`[data-folder="${f.id}"] .lf-name`), f); };
      el.querySelector('[data-del]').onclick = () => {
        for (const l of lib.licks) if (l.folder === f.id) l.folder = null;
        lib.folders = lib.folders.filter((x) => x !== f); save(); app.pop.close(); render();
      };
    });
  }

  // drag a lick onto a folder (its header or its list) or onto the loose list at the bottom
  let dragging = null;
  list.addEventListener('dragstart', (e) => {
    const row = e.target.closest('[data-lick]');
    if (!row) return;
    dragging = row.dataset.lick;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', row.querySelector('.lk-name').textContent);
    row.classList.add('dragging');
  });
  list.addEventListener('dragend', () => { dragging = null; list.querySelectorAll('.dragging, .drop').forEach((x) => x.classList.remove('dragging', 'drop')); });
  const target = (e) => e.target.closest && e.target.closest('[data-drop]');
  list.addEventListener('dragover', (e) => {
    const t = target(e);
    if (!dragging || !t) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    list.querySelectorAll('.drop').forEach((x) => { if (x !== t) x.classList.remove('drop'); });
    t.classList.add('drop');
  });
  list.addEventListener('drop', (e) => {
    const t = target(e), l = dragging && byId(dragging);
    if (!t || !l) return;
    e.preventDefault();
    l.folder = t.dataset.drop || null;
    const f = l.folder && folderById(l.folder);
    if (f) f.open = true;
    save(); render();
  });

  app.on('selection', () => { if (!panel.hidden) $('#liccAdd').disabled = !h.media() || !h.selection(); });
  app.on('media', render);
  return {
    open, close, toggle, addLick, render,
    get isOpen() { return !panel.hidden; },
    get library() { return lib; },
    reload() { lib = loadLibrary(); render(); },
  };
}

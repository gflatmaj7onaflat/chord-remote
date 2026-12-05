// Saving work. Every recording's markers, loops, notes and speed/pitch are kept automatically
// (keyed by file name and size, or the YouTube id) and come back when the same recording is
// opened again. "Save project" additionally writes a .chordfeature file you can keep or move
// (.chordremote files, from before the app was renamed, open too).

const PFX = 'chordRemote.doc.';
const INDEX = 'chordRemote.docIndex';
const KEEP = 150;

export function fingerprint(media) {
  if (!media) return null;
  if (media.kind === 'youtube') return 'y:' + media.id;
  return 'f:' + media.name + ':' + media.size;
}

export function autoLoad(fp) {
  if (!fp) return null;
  try { return JSON.parse(localStorage.getItem(PFX + fp) || 'null'); } catch (e) { return null; }
}

export function autoStore(fp, data) {
  if (!fp) return;
  try {
    localStorage.setItem(PFX + fp, JSON.stringify(data));
    const idx = JSON.parse(localStorage.getItem(INDEX) || '{}');
    idx[fp] = Date.now();
    const keys = Object.keys(idx).sort((a, b) => idx[b] - idx[a]);
    for (const k of keys.slice(KEEP)) { localStorage.removeItem(PFX + k); delete idx[k]; }
    localStorage.setItem(INDEX, JSON.stringify(idx));
  } catch (e) { /* storage full or unavailable: nothing to do */ }
}

export function projectText(state) {
  return JSON.stringify(Object.assign({ app: 'Chord Feature', format: 1, saved: new Date().toISOString() }, state), null, 1);
}

export function parseProject(text) {
  let o;
  try { o = JSON.parse(text); } catch (e) { throw new Error('This file isn’t a Chord Feature project.'); }
  if (!o || !['Chord Feature', 'Chord Remote'].includes(o.app) || !o.media) throw new Error('This file isn’t a Chord Feature project.'); // (it was called Chord Remote)
  if (o.format > 1) throw new Error('This project was saved by a newer Chord Feature. Update the app to open it.');
  return o;
}

const baseName = (name) => String(name || 'Untitled').replace(/\.[^.]+$/, '');

/** Save: desktop app writes through a native dialog; browsers use the file picker or a download. */
export async function saveProjectFile(app, text, saveAs) {
  const suggested = baseName(app.media && app.media.name) + '.chordfeature';
  if (app.desktop && app.desktop.saveProject) {
    const r = await app.desktop.saveProject(text, { suggestedName: suggested, path: saveAs ? null : app.projectPath || null });
    if (r && r.path) app.projectPath = r.path;
    return r && r.path ? r.path : null;
  }
  if (window.showSaveFilePicker) {
    try {
      let h = !saveAs && app.projectHandle;
      if (!h) h = await window.showSaveFilePicker({ suggestedName: suggested, types: [{ description: 'Chord Feature project', accept: { 'application/json': ['.chordfeature'] } }] });
      const w = await h.createWritable();
      await w.write(text); await w.close();
      app.projectHandle = h;
      return h.name;
    } catch (e) {
      if (e && e.name === 'AbortError') return null;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = suggested;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return suggested;
}

// Keeps transcriptions, so a recording is only transcribed once: per recording one file in the
// origin-private file system holding what the note network heard (its two activation maps, one byte per
// value) and the settings used, found by a hash of the recording's name and size. Changing the note
// settings later decodes these again in an instant instead of running the network. MuScriptor's notes are
// kept the same way, as JSON, under a key of their own. The least recently used go once there are more
// than KEEP.

const DIR = 'transcriptions';
const INDEX = 'chordFeature.noteIndex';
const MAGIC = 0x4e544643; // "CFTN"
const KEEP = 80;

const index = () => { try { return JSON.parse(localStorage.getItem(INDEX) || '{}'); } catch (e) { return {}; } };
const saveIndex = (ix) => { try { localStorage.setItem(INDEX, JSON.stringify(ix)); } catch (e) { /* full: the files still exist */ } };
export const available = () => !!(navigator.storage && navigator.storage.getDirectory);

async function dir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIR, { create: true });
}

export async function keyFor(fp, kind = 'notes') {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(kind + '|' + fp));
  return Array.from(new Uint8Array(h).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

export const has = (key) => !!index()[key];

/** { meta, note, onset } or null. */
export async function load(key) {
  const ix = index();
  if (!ix[key] || !available()) return null;
  try {
    const buf = await (await (await (await dir()).getFileHandle(key + '.cftn')).getFile()).arrayBuffer();
    const dv = new DataView(buf);
    if (dv.getUint32(0, true) !== MAGIC) throw new Error('not a transcription');
    const hl = dv.getUint32(4, true);
    const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl)));
    const n = meta.frames * 88, o = 8 + hl;
    if (buf.byteLength < o + 2 * n) throw new Error('cut short');
    ix[key].used = Date.now(); saveIndex(ix);
    return { meta, note: new Uint8Array(buf, o, n), onset: new Uint8Array(buf, o + n, n) };
  } catch (e) {
    delete ix[key]; saveIndex(ix);
    return null;
  }
}

export async function save(key, meta, note, onset) {
  if (!available()) return false;
  const head = new TextEncoder().encode(JSON.stringify(meta));
  const out = new Uint8Array(8 + head.length + note.length + onset.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true); dv.setUint32(4, head.length, true);
  out.set(head, 8); out.set(note, 8 + head.length); out.set(onset, 8 + head.length + note.length);
  try {
    const d = await dir(), w = await (await d.getFileHandle(key + '.cftn', { create: true })).createWritable();
    await w.write(out); await w.close();
    const ix = index();
    ix[key] = { used: Date.now(), bytes: out.length };
    const old = Object.keys(ix).sort((a, b) => ix[b].used - ix[a].used).slice(KEEP);
    for (const k of old) { const j = ix[k].json; delete ix[k]; d.removeEntry(k + (j ? '.json' : '.cftn')).catch(() => {}); }
    saveIndex(ix);
    return true;
  } catch (e) { return false; }
}

/** MuScriptor's notes for a key: { meta, notes, drums } or null. */
export async function loadJSON(key) {
  const ix = index();
  if (!ix[key] || !available()) return null;
  try {
    const text = await (await (await (await dir()).getFileHandle(key + '.json')).getFile()).text();
    const got = JSON.parse(text);
    if (!got || !Array.isArray(got.notes)) throw new Error('not a transcription');
    ix[key].used = Date.now(); saveIndex(ix);
    return got;
  } catch (e) {
    delete ix[key]; saveIndex(ix);
    return null;
  }
}
export async function saveJSON(key, value) {
  if (!available()) return false;
  const text = JSON.stringify(value);
  try {
    const d = await dir(), w = await (await d.getFileHandle(key + '.json', { create: true })).createWritable();
    await w.write(text); await w.close();
    const ix = index();
    ix[key] = { used: Date.now(), bytes: text.length, json: true };
    const old = Object.keys(ix).sort((a, b) => ix[b].used - ix[a].used).slice(KEEP);
    for (const k of old) { const j = ix[k].json; delete ix[k]; d.removeEntry(k + (j ? '.json' : '.cftn')).catch(() => {}); }
    saveIndex(ix);
    return true;
  } catch (e) { return false; }
}

/** Only the settings changed: rewrite the header, keep the maps. */
export async function updateMeta(key, meta) {
  const got = await load(key);
  if (got) await save(key, Object.assign({}, got.meta, meta), got.note, got.onset);
}

export async function remove(key) {
  const ix = index();
  delete ix[key]; saveIndex(ix);
  try { await (await dir()).removeEntry(key + '.cftn'); } catch (e) { /* not there */ }
}

export async function clear() {
  saveIndex({});
  try { const root = await navigator.storage.getDirectory(); await root.removeEntry(DIR, { recursive: true }); } catch (e) { /* nothing kept */ }
}

export function usage() { const ix = index(); return { count: Object.keys(ix).length, bytes: Object.values(ix).reduce((a, x) => a + (x.bytes || 0), 0) }; }

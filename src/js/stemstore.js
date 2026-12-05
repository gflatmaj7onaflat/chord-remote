// Keeps separated stems, so a recording is only separated once. Each recording's stems are one file
// in the origin-private file system (16-bit, each channel scaled to its own peak), found by a hash of
// the recording's name and size. The oldest are dropped when the total passes the limit.

const DIR = 'stems';
const INDEX = 'chordRemote.stemIndex';
const MAGIC = 0x54535243; // "CRST"
export const LIMIT = 6e9;

const index = () => { try { return JSON.parse(localStorage.getItem(INDEX) || '{}'); } catch (e) { return {}; } };
const saveIndex = (ix) => { try { localStorage.setItem(INDEX, JSON.stringify(ix)); } catch (e) { /* full: the files still exist */ } };

export const available = () => !!(navigator.storage && navigator.storage.getDirectory);

async function dir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIR, { create: true });
}

/** The file name for a recording's stems: a hash of its fingerprint and the model. */
export async function keyFor(fp, model) {
  const bytes = new TextEncoder().encode(model + '|' + fp);
  const h = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(h).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function has(key) { return !!index()[key]; }

export async function load(key) {
  const ix = index();
  if (!ix[key]) return null;
  try {
    const f = await (await (await dir()).getFileHandle(key + '.crst')).getFile();
    const buf = await f.arrayBuffer(), dv = new DataView(buf);
    if (dv.getUint32(0, true) !== MAGIC) throw new Error('not a stems file');
    const hl = dv.getUint32(8, true);
    const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, hl)));
    let o = 12 + hl; o += (4 - (o % 4)) % 4;
    const stems = {};
    let c = 0;
    for (const name of head.sources) {
      const pair = [];
      for (let ch = 0; ch < 2; ch++, c++) {
        const q = new Int16Array(buf, o, head.length), k = head.scale[c], x = new Float32Array(head.length);
        for (let i = 0; i < head.length; i++) x[i] = q[i] * k;
        pair.push(x); o += head.length * 2;
      }
      stems[name] = pair;
    }
    ix[key].used = Date.now(); saveIndex(ix);
    return { sr: head.sr, length: head.length, model: head.model, stems };
  } catch (e) {
    delete ix[key]; saveIndex(ix); // unreadable: forget it, separating again will replace it
    return null;
  }
}

/** Store stems ({ name: [L, R] }); drops the least recently used recordings to stay under LIMIT. */
export async function save(key, info, stems) {
  const sources = Object.keys(stems), length = stems[sources[0]][0].length;
  const scale = [], chans = [];
  for (const s of sources) for (const x of stems[s]) {
    let peak = 0;
    for (let i = 0; i < length; i++) { const v = Math.abs(x[i]); if (v > peak) peak = v; }
    const k = peak > 0 ? peak / 32767 : 1, q = new Int16Array(length);
    for (let i = 0; i < length; i++) q[i] = Math.round(x[i] / k);
    scale.push(k); chans.push(q);
  }
  const head = new TextEncoder().encode(JSON.stringify({ sr: info.sr, length, sources, scale, model: info.model, name: info.name }));
  const pre = new ArrayBuffer(12 + head.length + ((4 - ((12 + head.length) % 4)) % 4)), dv = new DataView(pre);
  dv.setUint32(0, MAGIC, true); dv.setUint32(4, 1, true); dv.setUint32(8, head.length, true);
  new Uint8Array(pre, 12).set(head);
  const bytes = pre.byteLength + chans.length * length * 2;
  const ix = index();
  evict(ix, LIMIT - bytes, key);
  const d = await dir();
  const fh = await d.getFileHandle(key + '.crst', { create: true });
  const w = await fh.createWritable();
  try {
    await w.write(pre);
    for (const q of chans) await w.write(q);
    await w.close();
  } catch (e) {
    try { await w.abort(); } catch (e2) { /* already closed */ }
    try { await d.removeEntry(key + '.crst'); } catch (e2) { /* nothing written */ }
    throw e;
  }
  ix[key] = { name: info.name, bytes, used: Date.now() };
  saveIndex(ix);
}

function evict(ix, room, keep) {
  const keys = Object.keys(ix).filter((k) => k !== keep).sort((a, b) => ix[a].used - ix[b].used);
  let total = keys.reduce((s, k) => s + (ix[k].bytes || 0), 0);
  const gone = [];
  while (total > room && keys.length) { const k = keys.shift(); total -= ix[k].bytes || 0; gone.push(k); delete ix[k]; }
  if (gone.length) dir().then((d) => Promise.all(gone.map((k) => d.removeEntry(k + '.crst').catch(() => {})))).catch(() => {});
}

export async function remove(key) {
  const ix = index();
  delete ix[key]; saveIndex(ix);
  try { await (await dir()).removeEntry(key + '.crst'); } catch (e) { /* not there */ }
}

export function usage() {
  const ix = index(), keys = Object.keys(ix);
  return { count: keys.length, bytes: keys.reduce((s, k) => s + (ix[k].bytes || 0), 0) };
}

export async function clear() {
  saveIndex({});
  try { const root = await navigator.storage.getDirectory(); await root.removeEntry(DIR, { recursive: true }); } catch (e) { /* nothing stored */ }
}

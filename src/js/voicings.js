// Your voicings: triggers picked note by note on a keyboard (or captured from the instrument). A voicing is
// the exact stack of notes from the bass up, so a different inversion or spread of the same chord is a
// different voicing. Each fires in any key by default, or only at the picked pitches.
import { $, $$, esc, PC } from './util.js';
import { RefTone } from './tone.js';
import { guessChords } from './analysis.js';

const CR = require('../engine.js');

// interval numbers the way players say them: 1 3 5, 1 5 10, 1 ♭7 10
const NUM = [['1', '♭2', '2', '♭3', '3', '4', '♭5', '5', '♯5', '6', '♭7', '7'], ['8', '♭9', '9', '♯9', '10', '11', '♯11', '12', '♭13', '13', '♭14', '14'], ['15', '♭16', '16', '♯16', '17', '18', '♯18', '19', '♭20', '20', '♭21', '21']];
const ivName = (i) => (i < 36 ? NUM[Math.floor(i / 12)][i % 12] : NUM[2][i % 12] + '+');
const BLACK = new Set([1, 3, 6, 8, 10]);
export const RANGES = { bass: [28, 67], guitar: [40, 84] };

/** Note names spelled the way the chord they make is written (G♯ in E major). */
export function spellNotes(notes) {
  if (!notes.length) return [];
  const ch = guessChords(notes.map((m) => ({ midi: m, strength: 1 })));
  const names = ch[0] && !ch[0].single ? ch[0].spell : PC;
  return notes.map((m) => names[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1));
}
const shapeOf = (notes) => notes.map((n) => n - notes[0]);
export const describeShape = (notes) => shapeOf(notes).map(ivName).join('-');
export function autoName(v) {
  const ch = guessChords(v.notes.map((m) => ({ midi: m, strength: 1 })));
  const name = ch[0] ? ch[0].name : '';
  if (v.fixed) return name || spellNotes(v.notes).join(' ');
  // in any key the root isn't fixed, so say what kind of chord it is: E7 -> "7 chord", Em -> "minor"
  const q = name.replace(/^[A-G][♯♭]?/, '').replace(/\/.*$/, '');
  const kind = { '': 'major', m: 'minor', '+': 'augmented', '°': 'diminished', '°7': 'diminished 7', '5': 'power' }[q] ?? (q || 'voicing');
  return kind.charAt(0).toUpperCase() + kind.slice(1) + ' ' + describeShape(v.notes);
}

export function initVoicings(app, h) {
  const S = app.S;
  if (!Array.isArray(S.voicings)) S.voicings = [];
  const tone = new RefTone();
  const list = $('#mineList'), dlg = $('#vdlg'), keysEl = $('#vKeys');
  let ed = null; // { id|null, notes: [], fixed, name, action }
  let capturing = false;

  const range = () => RANGES[S.instrument] || RANGES.bass;
  const label = (v) => v.name || autoName(v);

  // ------------------------------------------------------------ cards
  function mini(notes) {
    const lo = Math.max(0, Math.floor((notes[0] - 2) / 12) * 12), hi = Math.ceil((notes[notes.length - 1] + 3) / 12) * 12;
    const whites = [];
    for (let m = lo; m <= hi; m++) if (!BLACK.has(m % 12)) whites.push(m);
    const W = 8, H = 30, on = new Set(notes);
    let svg = `<svg viewBox="0 0 ${whites.length * W} ${H}" aria-hidden="true" preserveAspectRatio="none">`;
    whites.forEach((m, i) => { svg += `<rect x="${i * W + 0.5}" y="0" width="${W - 1}" height="${H}" rx="1" class="${on.has(m) ? 'on' : 'w'}"/>`; });
    whites.forEach((m, i) => {
      const b = m + 1;
      if (b <= hi && BLACK.has(b % 12)) svg += `<rect x="${(i + 1) * W - 2.6}" y="0" width="5.2" height="${H * 0.6}" rx="1" class="${on.has(b) ? 'on' : 'b'}"/>`;
    });
    return svg + '</svg>';
  }
  function render() {
    list.innerHTML = S.voicings.map((v) => `
      <div class="sw vc" data-g="v:${esc(v.id)}">
        <span class="led" aria-hidden="true"></span>
        <div class="mini">${mini(v.notes)}</div>
        <div class="name">${esc(label(v))}</div>
        <div class="eg">${esc(spellNotes(v.notes).join(' ') + (v.fixed ? ' only' : ' · any key'))}</div>
        <select aria-label="${esc(label(v))} does">${h.actionOptions(v.action)}</select>
        <button type="button" class="cap" aria-label="Run the ${esc(label(v))} action now" title="Run this action now"></button>
        <div class="vc-tools"><button type="button" class="teach" data-edit>Edit</button><button type="button" class="teach" data-del>Delete</button></div>
      </div>`).join('') + `
      <div class="sw vc-add"><button type="button" id="addVoicing"><span aria-hidden="true">+</span> Add a voicing</button>
        <small class="dim">${S.voicings.length ? 'Pick the notes on a keyboard.' : 'Pick the notes on a keyboard, or play them.'}</small></div>`;
    list.querySelectorAll('.vc').forEach((el) => {
      const id = el.dataset.g.slice(2), v = S.voicings.find((x) => x.id === id);
      el.querySelector('select').addEventListener('change', (e) => { v.action = e.target.value; app.save(); h.changed(); });
      el.querySelector('.cap').addEventListener('click', () => h.trigger('v:' + id, { manual: true }));
      el.querySelector('[data-edit]').addEventListener('click', () => open(v));
      el.querySelector('[data-del]').addEventListener('click', () => {
        S.voicings = S.voicings.filter((x) => x !== v); app.save(); h.changed(); render();
        app.toast('Voicing deleted', label(v));
      });
    });
    $('#addVoicing').addEventListener('click', () => open(null));
  }
  function refreshActions() { list.querySelectorAll('.vc').forEach((el) => { const v = S.voicings.find((x) => 'v:' + x.id === el.dataset.g); if (v) el.querySelector('select').innerHTML = h.actionOptions(v.action); }); }

  // ----------------------------------------------------------- editor
  function buildKeys() {
    const [lo, hi] = range();
    const whites = [];
    for (let m = lo; m <= hi; m++) if (!BLACK.has(m % 12)) whites.push(m);
    keysEl.style.setProperty('--whites', whites.length);
    let html = '';
    whites.forEach((m, i) => {
      html += `<button type="button" class="wk" data-m="${m}" aria-pressed="false" aria-label="${PC[m % 12]}${Math.floor(m / 12) - 1}" style="--i:${i}">${m % 12 === 0 ? `<i>C${Math.floor(m / 12) - 1}</i>` : ''}<b></b></button>`;
      const b = m + 1;
      if (b <= hi && BLACK.has(b % 12)) html += `<button type="button" class="bk" data-m="${b}" aria-pressed="false" aria-label="${PC[b % 12]}${Math.floor(b / 12) - 1}" style="--i:${i + 1}"><b></b></button>`;
    });
    keysEl.innerHTML = html;
    keysEl.querySelectorAll('button').forEach((k) => k.addEventListener('click', () => {
      const m = +k.dataset.m;
      ed.notes = ed.notes.includes(m) ? ed.notes.filter((x) => x !== m) : [...ed.notes, m].sort((a, b) => a - b);
      if (ed.notes.includes(m)) tone.pluck(440 * Math.pow(2, (m - 69) / 12));
      renderEditor();
    }));
  }
  function open(v) {
    ed = v ? { id: v.id, notes: v.notes.slice(), fixed: !!v.fixed, name: v.name || '', action: v.action } : { id: null, notes: [], fixed: false, name: '', action: 'none' };
    $('#vdlgTitle').textContent = v ? 'Edit voicing' : 'New voicing';
    $('#vName').value = ed.name;
    $('#vAction').innerHTML = h.actionOptions(ed.action);
    buildKeys();
    renderEditor();
    dlg.showModal();
  }
  function close() { if (capturing) cancelCapture(); tone.stop(); if (dlg.open) dlg.close(); ed = null; }
  function warnings() {
    const n = ed.notes, out = [];
    if (n.length < 2) return { block: n.length ? 'Pick at least one more note: a voicing needs two or more.' : 'Click two or more keys, or play the voicing on your instrument.', notes: [] };
    const [lo, hi] = range();
    if (n.some((m) => m < lo || m > hi)) out.push(`Some notes are outside the ${S.instrument}’s range here.`);
    const same = S.voicings.find((x) => x.id !== ed.id && (ed.fixed || x.fixed ? x.fixed === ed.fixed && x.notes.join() === n.join() : shapeOf(x.notes).join() === shapeOf(n).join()));
    if (same) return { block: `That’s the same voicing as “${label(same)}”.`, notes: out };
    // how it sits with the built-in switches and with ordinary playing
    const iv = shapeOf(n), pcs = [...new Set(iv.map((i) => i % 12))].sort((a, b) => a - b);
    const isSet = (sets) => sets.some((st) => { for (let r = 0; r < 12; r++) { const t = st.map((x) => (x + r) % 12).sort((a, b) => a - b); if (t.join() === pcs.join()) return true; } return false; });
    const onSwitches = h.switchChords();
    for (const t of onSwitches) if (isSet(t.sets)) out.push(`The ${t.name} switch hears any voicing of this chord; this exact voicing goes to yours instead.`);
    for (const [cls, sets] of Object.entries(CR.DECOYS)) if (cls !== 'note' && !onSwitches.some((t) => t.id === cls) && isSet(sets)) { out.push('This is an everyday chord, so it can fire when you play it in a song after a rest. Something you don’t normally play works best.'); break; }
    return { block: null, notes: out };
  }
  function renderEditor() {
    const n = ed.notes;
    keysEl.querySelectorAll('button').forEach((k) => {
      const on = n.includes(+k.dataset.m);
      k.setAttribute('aria-pressed', String(on));
      k.querySelector('b').textContent = on ? spellNotes(n)[n.indexOf(+k.dataset.m)].replace(/-?\d+$/, '') : '';
    });
    $('#vNotes').textContent = n.length ? spellNotes(n).join('  ') : 'No notes yet';
    $('#vShape').textContent = n.length >= 2 ? (ed.fixed ? 'only at these pitches' : `from the bass up ${describeShape(n)}, in any key`) : '';
    $$('#vMode button').forEach((b) => b.setAttribute('aria-checked', String((b.dataset.fixed === '1') === ed.fixed)));
    $('#vName').placeholder = n.length >= 2 ? autoName(ed) : 'Name (optional)';
    const w = warnings();
    $('#vWarn').innerHTML = [w.block ? `<b>${esc(w.block)}</b>` : '', ...w.notes.map((x) => esc(x))].filter(Boolean).join('<br>');
    $('#vSave').disabled = !!w.block;
    $('#vHear').disabled = !n.length;
  }
  function save() {
    if (!ed || warnings().block) return;
    const v = { id: ed.id || Math.random().toString(36).slice(2, 9), notes: ed.notes.slice(), fixed: ed.fixed, name: $('#vName').value.trim(), action: $('#vAction').value };
    const i = S.voicings.findIndex((x) => x.id === v.id);
    if (i >= 0) S.voicings[i] = v; else S.voicings.push(v);
    app.save(); h.changed(); render();
    app.toast(i >= 0 ? 'Voicing saved' : 'Voicing added', label(v));
    close();
  }
  function hear() {
    ed.notes.forEach((m, k) => setTimeout(() => tone.pluck(440 * Math.pow(2, (m - 69) / 12)), k * 45));
  }
  // capture: the next strum's notes fill the keyboard
  function startCapture() {
    const eng = h.engine();
    if (!eng) { $('#vWarn').innerHTML = '<b>Start listening first</b> (Input, on this tab), then press this and strum the voicing.'; return; }
    capturing = true; eng.capture();
    $('#vCapture').textContent = 'Strum it now…'; $('#vCapture').classList.add('on');
    clearTimeout(startCapture.t);
    startCapture.t = setTimeout(() => { if (capturing) { cancelCapture(); $('#vWarn').innerHTML = '<b>No strum heard.</b> Press it again and strum within 8 seconds.'; } }, 8000);
  }
  function cancelCapture() {
    capturing = false; clearTimeout(startCapture.t);
    const eng = h.engine(); if (eng) eng.cancelCapture();
    $('#vCapture').textContent = 'Fill from my instrument'; $('#vCapture').classList.remove('on');
  }
  function onCapture(ev) {
    if (!capturing || !ed) return false;
    cancelCapture();
    if (ev.type === 'captured') {
      const [lo, hi] = range();
      ed.notes = ev.notes.filter((m) => m >= lo && m <= hi);
      renderEditor();
      if (ed.notes.length >= 2) hear();
    } else $('#vWarn').innerHTML = '<b>That strum was too short to read.</b> Press it again and let the chord ring for a second.';
    return true;
  }

  $('#vHear').addEventListener('click', hear);
  $('#vCapture').addEventListener('click', () => (capturing ? cancelCapture() : startCapture()));
  $('#vClear').addEventListener('click', () => { ed.notes = []; renderEditor(); });
  $$('#vMode button').forEach((b) => b.addEventListener('click', () => { ed.fixed = b.dataset.fixed === '1'; renderEditor(); }));
  $('#vName').addEventListener('input', () => { ed.name = $('#vName').value; });
  $('#vAction').addEventListener('change', (e) => { ed.action = e.target.value; });
  $('#vSave').addEventListener('click', (e) => { e.preventDefault(); save(); });
  dlg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dlg.addEventListener('keydown', (e) => e.stopPropagation()); // letters typed here aren't shortcuts
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); }); // click on the backdrop

  render();
  return {
    render, refreshActions, onCapture,
    find: (id) => S.voicings.find((x) => x.id === id),
    label,
    /** what the engine needs */
    forEngine: () => S.voicings.map((v) => ({ id: v.id, notes: v.notes, fixed: v.fixed, name: label(v), enabled: v.action !== 'none' })),
  };
}

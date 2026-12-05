// App settings, kept in localStorage. Per-recording data (markers, loops, notes) lives in project.js.

const STORE = 'chordRemote.v1';

export const DEFAULTS = {
  // gesture input
  instrument: 'bass', channel: 'L', deviceId: '',
  sensitivity: 5, holdMs: 100, quietMs: 150, glissSpan: 3, glissMaxMs: 500, cooldownMs: 300,
  gateAuto: true, gateDb: -45, noiseRefDb: null, refA4: 440, armed: true,
  map: { aug: 'pause', sus: 'play', glissDown: 'back', glissUp: 'forward', dim: 'loop', cluster: 'speed' },
  // what sets off each switch (by default its own gesture); any chord in footswitches.js TRIGGERS can stand in
  triggers: { aug: 'aug', sus: 'sus', glissDown: 'glissDown', glissUp: 'glissUp', dim: 'dim', cluster: 'cluster' },
  learned: {},
  // playback
  step: 5, speeds: '100 75 50 35 20', clickPlays: true, followPlay: true, beatsPerBar: 4, volume: 1,
  // layout
  tab: 'track', fxPage: 'speed', fxPos: null, videoH: 0.42, showSpectrum: true, showRoll: false, transpose: 'C', recordDevice: '', outputDevice: '', theme: 'classic', customTheme: null, voicings: [], stemDevice: 'auto',
  keymap: {},
  lastUrl: '',
  version: 3,
};

const clone = (o) => JSON.parse(JSON.stringify(o));

export function loadSettings() {
  const s = clone(DEFAULTS);
  try {
    const v = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (v && typeof v === 'object') {
      Object.assign(s, v);
      s.map = Object.assign(clone(DEFAULTS.map), v.map || {});
      s.triggers = Object.assign(clone(DEFAULTS.triggers), v.triggers || {});
      s.keymap = Object.assign({}, v.keymap || {});
      if (!(v.version >= 2)) {
        // v1 -> v2: faster detection, minor-third gliss, new gate, sus redefined (F/G-type), so old values go
        for (const k of ['holdMs', 'quietMs', 'glissSpan', 'glissMaxMs', 'cooldownMs', 'gateAuto', 'gateDb']) s[k] = DEFAULTS[k];
        if (s.learned) delete s.learned.sus;
      }
      s.version = 3;
    }
  } catch (e) { /* storage unavailable: defaults */ }
  return s;
}

export function saveSettings(S) {
  try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (e) { /* ignore */ }
}

export function defaultsKeeping(S, keys) {
  const s = clone(DEFAULTS);
  for (const k of keys) s[k] = S[k];
  return s;
}

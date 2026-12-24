// Chord Feature desktop app: the web app in its own window.
//
// The page is served by a tiny web server on 127.0.0.1 inside this process. YouTube embeds need a real
// http origin (they refuse pages opened from disk), and 127.0.0.1 counts as a secure origin, so the
// microphone works. The port is fixed because settings are stored per address.
'use strict';
const { app, BrowserWindow, session, shell, systemPreferences, ipcMain, dialog, net } = require('electron');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 47219;
const ROOT = path.join(__dirname, '..', 'app');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.otf': 'font/otf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream',
};
const MEDIA_TYPES = {
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg',
  '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
};

app.setName('Chord Feature');
// a plain Chrome user agent; some sites treat "Electron/…" as an unknown browser
app.userAgentFallback = app.userAgentFallback.replace(/\s(Electron|Chord ?(Remote|Feature)|chord-(remote|feature))\/\S+/gi, '');

// The app used to be called Chord Remote. Its folder (settings, gestures, voicings, per-recording
// notes, kept stems, the stem model) moves over the first time Chord Feature starts. If Chord Remote
// is still running from that folder, it has to close first; if the folder can't be moved, it's used
// where it is.
const OLD_DIR = path.join(app.getPath('appData'), 'Chord Remote');
const emptyOrMissing = (d) => { try { return fs.readdirSync(d).length === 0; } catch (e) { return e.code === 'ENOENT'; } };
function carryOver() {
  const dir = app.getPath('userData');
  // Electron makes an empty userData folder before this code runs, so an empty one is a new one
  if (dir === OLD_DIR || !fs.existsSync(OLD_DIR) || !emptyOrMissing(dir)) return 'nothing';
  try {
    const m = /^(.*)-(\d+)$/.exec(fs.readlinkSync(path.join(OLD_DIR, 'SingletonLock')));
    if (m && m[1] === os.hostname()) { process.kill(+m[2], 0); return 'running'; }
  } catch (e) { /* no lock, or a stale one: Chord Remote isn't running */ }
  try {
    if (fs.existsSync(dir)) fs.rmdirSync(dir);
    fs.renameSync(OLD_DIR, dir);
    return 'moved';
  } catch (e) { app.setPath('userData', OLD_DIR); return 'kept'; }
}
const carried = carryOver();
// gestures start playback without a click on the page
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// stem separation: threads for the processor version (a web page gets them only when cross-origin
// isolated, which would block the YouTube player), and WebGPU on graphics cards Chrome hasn't enabled
// it for by default on Linux. The app checks a card's first results against the processor's before
// trusting it, and never uses a software renderer.
app.commandLine.appendSwitch('enable-unsafe-webgpu');
// The graphics card on Linux: Chromium reaches it for WebGPU through Vulkan, and turns that on by itself only
// for some cards (Intel's newer ones; NVIDIA's with a recent driver, under Wayland). For the others it takes
// Vulkan switched on for the whole window, under X11 (XWayland), which the Graphics card setting does at the
// next start. A start that way whose window doesn't come up goes back to the usual way and opens again (see
// gpuGiveUp below), and `chord-feature --usual-graphics` starts the usual way whatever was set.
const GPU_FILE = path.join(app.getPath('userData'), 'graphics.json');
const readGpu = () => { try { return JSON.parse(fs.readFileSync(GPU_FILE, 'utf8')) || {}; } catch (e) { return {}; } };
const writeGpu = (o) => { try { fs.mkdirSync(path.dirname(GPU_FILE), { recursive: true }); fs.writeFileSync(GPU_FILE, JSON.stringify(o)); } catch (e) { /* stays as it is */ } };
const USUAL = '--usual-graphics';
if (process.argv.includes(USUAL) && readGpu().mode === 'vulkan') writeGpu({ mode: 'auto' });
const gpuPrefs = readGpu();
let gpuMode = process.platform === 'linux' && gpuPrefs.mode === 'vulkan' ? 'vulkan' : 'auto';
let gpuFailed = !!gpuPrefs.failed;
let gpuWhy = gpuPrefs.why || '';
// a first start with Vulkan that ended before its window came up (the whole app gone at once)
if (gpuMode === 'vulkan' && gpuPrefs.trial >= 2) {
  gpuMode = 'auto'; gpuFailed = true; gpuWhy = 'the app closed before its window came up';
  writeGpu({ mode: 'auto', failed: true, why: gpuWhy });
} else if (gpuMode === 'vulkan' && gpuPrefs.trial === 1) writeGpu({ ...gpuPrefs, trial: 2 });
// Every start with Vulkan is watched until its window is up and drawn: if instead the graphics process stops,
// no window comes up for a while, or the app is opened again meanwhile, it goes back to the usual way and opens
// again at once. Waiting for the next start isn't enough: a start that hangs keeps the app's one-instance lock,
// so opening it again would only find the hung one, with no window to show.
const gpuWatch = gpuMode === 'vulkan';
let gpuShown = false, gpuDrawn = false, gpuUp = false;
function gpuGiveUp(why) {
  if (!gpuWatch || gpuUp) return;
  writeGpu({ mode: 'auto', failed: true, why });
  app.relaunch({ args: process.argv.slice(1).filter((a) => a !== USUAL) });
  app.exit(0);
}
function gpuCameUp() {
  if (!gpuWatch || gpuUp || !gpuShown || !gpuDrawn) return;
  // the card drew the usual way: if with Vulkan Chromium draws without it, that's worse, so go back
  if (gpuPrefs.trial && gpuPrefs.before === 'enabled') {
    let now = null;
    try { now = app.getGPUFeatureStatus().gpu_compositing; } catch (e) { /* not known */ }
    if (now && now !== 'enabled') return gpuGiveUp('with it, Chromium could only draw without the graphics card');
  }
  gpuUp = true;
  if (gpuPrefs.trial) writeGpu({ mode: 'vulkan' }); // kept
}
if (gpuWatch) {
  const GPU_WAIT_S = Number(process.env.CHORD_FEATURE_GPU_WAIT_S) || 30;
  setTimeout(() => gpuGiveUp(`its window didn’t come up within ${GPU_WAIT_S} s`), GPU_WAIT_S * 1000);
  app.on('child-process-gone', (e, d) => {
    if (d.type === 'GPU') gpuGiveUp(`its graphics process stopped (${d.reason}${d.exitCode ? `, exit code ${d.exitCode}` : ''})`);
  });
}
const features = ['SharedArrayBuffer'];
if (gpuMode === 'vulkan') {
  features.push('Vulkan', 'VulkanFromANGLE');
  app.commandLine.appendSwitch('use-angle', 'vulkan');
  app.commandLine.appendSwitch('ozone-platform', 'x11');
}
app.commandLine.appendSwitch('enable-features', features.join(','));

let win = null;
let appOrigin = null;

// ------------------------------------------------------------------ downloaded models
// The bar finder's weights (83 MB) don't ship with the app. The first time bars are found, the page asks
// for /downloads/beat-this.onnx: this process fetches the file from GitHub (whose downloads a web page
// can't read), passes it on as it arrives, checks it and keeps it with the app's data for next time.
const MODEL_FILES = {
  'beat-this.onnx': {
    url: 'https://github.com/jgorset/beat-this/releases/download/v1.0.0/beat-this.onnx',
    size: 83008106, sha256: '5d8a94ce99fb33a6b26df6f6d8076decd52b8fd9439e3206d9b8bcdb1c2881bd',
  },
};
const modelDir = () => path.join(app.getPath('userData'), 'models');
// tests: CHORD_FEATURE_MODEL_URL fetches the files from another address (a local stand-in for GitHub)
const modelUrl = (name) => (process.env.CHORD_FEATURE_MODEL_URL ? process.env.CHORD_FEATURE_MODEL_URL.replace(/\/?$/, '/') + name : MODEL_FILES[name].url);
const modelDownloads = new Map(); // name -> promise of the finished file

function sendFile(file, size, res) {
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size, 'Cache-Control': 'no-store' });
  fs.createReadStream(file).on('error', (e) => res.destroy(e)).pipe(res);
}

async function serveModel(name, res) {
  const m = MODEL_FILES[name], dest = path.join(modelDir(), name);
  const fail = (status, text) => { if (!res.headersSent) { res.writeHead(status, { 'Content-Type': 'text/plain' }); res.end(text); } else res.destroy(); };
  try { if ((await fs.promises.stat(dest)).size === m.size) { sendFile(dest, m.size, res); return; } } catch (e) { /* not kept yet */ }
  if (modelDownloads.has(name)) {
    try { await modelDownloads.get(name); sendFile(dest, m.size, res); } catch (e) { fail(502, String(e.message || e)); }
    return;
  }
  let finish;
  const done = new Promise((resolve, reject) => { finish = { resolve, reject }; });
  done.catch(() => {});
  modelDownloads.set(name, done);
  const tmp = dest + '.part';
  try {
    const up = await net.fetch(modelUrl(name), { cache: 'no-store' }); // follows GitHub's redirect; the system's proxy settings apply
    if (!up.ok || !up.body) throw new Error('GitHub answered ' + up.status);
    await fs.promises.mkdir(modelDir(), { recursive: true });
    const out = fs.createWriteStream(tmp), hash = crypto.createHash('sha256'), reader = up.body.getReader();
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': m.size, 'Cache-Control': 'no-store' });
    let got = 0;
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      got += value.length;
      hash.update(value);
      const buf = Buffer.from(value);
      if (!out.write(buf)) await new Promise((r) => out.once('drain', r));
      if (!res.destroyed) res.write(buf);
    }
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
    if (got !== m.size || hash.digest('hex') !== m.sha256) throw new Error('the downloaded file isn’t the expected one');
    await fs.promises.rename(tmp, dest);
    res.end();
    finish.resolve(dest);
  } catch (e) {
    fs.promises.rm(tmp, { force: true }).catch(() => {});
    fail(502, String(e.message || e));
    finish.reject(e);
  } finally {
    modelDownloads.delete(name);
  }
}

ipcMain.handle('gpu:info', async (e) => {
  if (!fromApp(e)) return null;
  let device = null;
  try { const g = await app.getGPUInfo('basic'); device = (g.gpuDevice || []).find((d) => d.active) || (g.gpuDevice || [])[0] || null; } catch (err) { /* not known */ }
  return { platform: process.platform, mode: gpuMode, failed: gpuFailed, why: gpuWhy, status: app.getGPUFeatureStatus(), device };
});
// the page has drawn frames: with the window shown, a start with Vulkan worked
ipcMain.handle('gpu:ok', (e) => {
  if (!fromApp(e)) return false;
  gpuDrawn = true;
  gpuCameUp();
  return true;
});
ipcMain.handle('gpu:mode', (e, mode) => {
  if (!fromApp(e) || process.platform !== 'linux') return false;
  let before = null; // how Chromium draws now, to compare with
  try { before = app.getGPUFeatureStatus().gpu_compositing || null; } catch (err) { /* not known */ }
  writeGpu(mode === 'vulkan' ? { mode: 'vulkan', trial: 1, before } : { mode: 'auto' });
  app.relaunch();
  app.quit();
  return true;
});

// MuScriptor: every instrument as notes (desktop/transcriber.js)
const transcriber = require('./transcriber').init({ fromApp: (e) => fromApp(e), modelDir });

ipcMain.handle('models:delete', async (e) => {
  if (!fromApp(e) || transcriber.busy()) return false;
  await fs.promises.rm(modelDir(), { recursive: true, force: true });
  return true;
});

function serve(port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let p;
      try { p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); } catch (e) { res.writeHead(400); res.end(); return; }
      if (p.startsWith('/downloads/') && MODEL_FILES[p.slice(11)]) { serveModel(p.slice(11), res); return; }
      if (p.endsWith('/')) p += 'index.html';
      const file = path.join(ROOT, path.normalize(p));
      if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); res.end(); return; }
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
        res.end(data);
      });
    });
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

function originOf(url) {
  try { return new URL(url).origin; } catch (e) { return ''; }
}

function allowPermissions() {
  const ses = session.defaultSession;
  // microphone (audio only) for the app's own page; fullscreen for the video; nothing else
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission === 'media') {
      const audioOnly = (details.mediaTypes || []).every((t) => t === 'audio');
      if (originOf(details.requestingUrl || wc.getURL()) !== appOrigin || !audioOnly) { callback(false); return; }
      // macOS keeps its own per-app microphone switch: ask for it when Start listening is pressed
      if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
        systemPreferences.askForMediaAccess('microphone').then((granted) => callback(granted), () => callback(false));
        return;
      }
      callback(true);
      return;
    }
    callback(permission === 'fullscreen');
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin) =>
    (permission === 'media' && originOf(requestingOrigin) === appOrigin) || permission === 'fullscreen');
}

// ------------------------------------------------------------------ projects
// The page never names arbitrary paths to read or write. It can save to a path that a native dialog
// produced (or a project it opened), and it can ask for the recording named inside a project file.
const projectPaths = new Set();
function fromApp(e) { return e && e.senderFrame && originOf(e.senderFrame.url) === appOrigin; }

ipcMain.handle('project:save', async (e, text, opts) => {
  if (!fromApp(e) || typeof text !== 'string' || text.length > 20e6) return null;
  let target = opts && typeof opts.path === 'string' && projectPaths.has(opts.path) ? opts.path : null;
  if (!target) {
    const name = String((opts && opts.suggestedName) || 'Untitled.chordfeature').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 120);
    const r = await dialog.showSaveDialog(win, {
      title: 'Save project', defaultPath: path.join(app.getPath('music'), name),
      filters: [{ name: 'Chord Feature project', extensions: ['chordfeature', 'chordremote'] }],
    });
    if (r.canceled || !r.filePath) return null;
    target = /\.chord(feature|remote)$/i.test(r.filePath) ? r.filePath : r.filePath + '.chordfeature';
  }
  await fs.promises.writeFile(target, text, 'utf8');
  projectPaths.add(target);
  return { path: target };
});

ipcMain.handle('project:media', async (e, projectPath) => {
  if (!fromApp(e) || !/\.chord(feature|remote)$/i.test(projectPath) || !path.isAbsolute(projectPath)) return null;
  let proj;
  try { proj = JSON.parse(await fs.promises.readFile(projectPath, 'utf8')); } catch (err) { return null; }
  if (!proj || !['Chord Feature', 'Chord Remote'].includes(proj.app) || !proj.media || proj.media.kind !== 'file') return null;
  projectPaths.add(projectPath);
  const name = path.basename(String(proj.media.name || ''));
  // where the project says, then next to the project (for projects moved together with their audio)
  const candidates = [proj.media.path, name && path.join(path.dirname(projectPath), name)].filter((p) => typeof p === 'string' && path.isAbsolute(p));
  for (const p of candidates) {
    try {
      const st = await fs.promises.stat(p);
      if (!st.isFile() || st.size > 2e9) continue;
      const bytes = await fs.promises.readFile(p);
      return { name: path.basename(p), path: p, type: MEDIA_TYPES[path.extname(p).toLowerCase()] || '', bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length) };
    } catch (err) { /* try the next place */ }
  }
  return { missing: true };
});

// a lick's recording, from the path it was opened from: audio and video files only
ipcMain.handle('media:read', async (e, mediaPath) => {
  if (!fromApp(e) || typeof mediaPath !== 'string' || !path.isAbsolute(mediaPath)) return null;
  const type = MEDIA_TYPES[path.extname(mediaPath).toLowerCase()];
  if (!type) return null;
  try {
    const st = await fs.promises.stat(mediaPath);
    if (!st.isFile() || st.size > 2e9) return null;
    const bytes = await fs.promises.readFile(mediaPath);
    return { name: path.basename(mediaPath), path: mediaPath, type, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length) };
  } catch (err) { return { missing: true }; }
});

// exported audio goes where the user picks
ipcMain.handle('audio:save', async (e, bytes, opts) => {
  if (!fromApp(e) || !(bytes instanceof Uint8Array) || bytes.length > 2e9) return null;
  const name = String((opts && opts.name) || 'Chord Feature.wav').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 150);
  const r = await dialog.showSaveDialog(win, { title: 'Export audio', defaultPath: path.join(app.getPath('music'), name), filters: [{ name: 'WAV audio', extensions: ['wav'] }] });
  if (r.canceled || !r.filePath) return null;
  const target = /\.wav$/i.test(r.filePath) ? r.filePath : r.filePath + '.wav';
  await fs.promises.writeFile(target, bytes);
  return { path: target };
});

// scores: MusicXML and MIDI through a save dialog, and the printed score as a PDF
const SAVE_KINDS = {
  musicxml: { title: 'Export the score', filter: { name: 'MusicXML', extensions: ['musicxml'] } },
  midi: { title: 'Export MIDI', filter: { name: 'MIDI', extensions: ['mid'] } },
};
async function saveDialog(kind, name) {
  const k = SAVE_KINDS[kind] || { title: 'Save the score as PDF', filter: { name: 'PDF', extensions: ['pdf'] } };
  const ext = k.filter.extensions[0];
  const clean = String(name || 'Chord Feature').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 150);
  // tests: CHORD_FEATURE_SAVE_DIR saves there without asking
  if (process.env.CHORD_FEATURE_SAVE_DIR) return path.join(process.env.CHORD_FEATURE_SAVE_DIR, clean + '.' + ext);
  const r = await dialog.showSaveDialog(win, { title: k.title, defaultPath: path.join(app.getPath('documents'), clean + '.' + ext), filters: [k.filter] });
  if (r.canceled || !r.filePath) return null;
  return r.filePath.toLowerCase().endsWith('.' + ext) ? r.filePath : r.filePath + '.' + ext;
}
ipcMain.handle('file:save', async (e, bytes, opts) => {
  if (!fromApp(e) || !(bytes instanceof Uint8Array) || bytes.length > 200e6 || !SAVE_KINDS[opts && opts.kind]) return null;
  const target = await saveDialog(opts.kind, opts.name);
  if (!target) return null;
  await fs.promises.writeFile(target, bytes);
  return { path: target };
});
ipcMain.handle('pdf:save', async (e, opts) => {
  if (!fromApp(e) || !win) return null;
  const target = await saveDialog('pdf', opts && opts.name);
  if (!target) return null;
  const letter = opts && opts.page === 'letter';
  const pdf = await win.webContents.printToPDF({ pageSize: letter ? 'Letter' : 'A4', printBackground: true, preferCSSPageSize: true, margins: { marginType: 'none' } });
  await fs.promises.writeFile(target, pdf);
  return { path: target };
});

// stems exported one file each: the user picks a folder once
ipcMain.handle('audio:saveMany', async (e, files) => {
  if (!fromApp(e) || !Array.isArray(files) || !files.length || files.length > 16) return null;
  if (!files.every((f) => f && typeof f.name === 'string' && f.bytes instanceof Uint8Array && f.bytes.length <= 2e9)) return null;
  const r = await dialog.showOpenDialog(win, { title: 'Export stems into a folder', defaultPath: app.getPath('music'), properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const dir = r.filePaths[0], written = [];
  for (const f of files) {
    const name = path.basename(String(f.name)).replace(/[\\/:*?"<>|]+/g, '-').slice(0, 150) || 'stem.wav';
    let target = path.join(dir, /\.wav$/i.test(name) ? name : name + '.wav');
    for (let i = 2; fs.existsSync(target); i++) target = path.join(dir, name.replace(/(\.wav)?$/i, ` (${i}).wav`));
    await fs.promises.writeFile(target, f.bytes);
    written.push(target);
  }
  return { dir, files: written };
});

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 820, minHeight: 600,
    backgroundColor: '#1d2c52',
    title: 'Chord Feature',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false, // keep loop timing exact when the window is behind your DAW
    },
  });
  win.once('ready-to-show', () => { win.show(); gpuShown = true; gpuCameUp(); });
  // a first paint that never says so: show it anyway (with Vulkan, the watch above decides instead)
  if (!gpuWatch) setTimeout(() => { if (win && !win.isDestroyed() && !win.isVisible()) win.show(); }, 10000);
  // links leave the app for the normal browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (originOf(url) !== appOrigin) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); }
  });
  win.on('closed', () => { win = null; });
  win.loadURL(appOrigin + '/');
}

if (carried === 'running') {
  app.whenReady().then(() => {
    dialog.showMessageBoxSync({ type: 'info', title: 'Chord Feature', message: 'Chord Remote is still open',
      detail: 'Chord Remote is now called Chord Feature. Quit Chord Remote, then open Chord Feature again: your settings, gestures, voicings and stems come along.' });
    app.quit();
  });
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    // opened again while a start with Vulkan hasn't come up: it isn't going to; start over the usual way
    // (--usual-graphics from a second start has already been written for the next start). A moment later, so
    // that the second start hears back first and leaves this one to open again
    if (gpuWatch && !gpuUp) { setTimeout(() => gpuGiveUp('it was opened again before its window came up'), 100); return; }
    if (!win) return;
    if (!win.isVisible()) win.show();
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(async () => {
    let server;
    try { server = await serve(PORT); } catch (e) { server = await serve(0); } // port taken: run anyway
    appOrigin = `http://127.0.0.1:${server.address().port}`;
    allowPermissions();
    createWindow();
    app.on('activate', () => { if (!win) createWindow(); });
  });

  app.on('window-all-closed', () => app.quit());
}

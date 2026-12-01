// Chord Remote desktop app: the web app in its own window.
//
// The page is served by a tiny web server on 127.0.0.1 inside this process. YouTube embeds need a real
// http origin (they refuse pages opened from disk), and 127.0.0.1 counts as a secure origin, so the
// microphone works. The port is fixed because settings are stored per address.
'use strict';
const { app, BrowserWindow, session, shell, systemPreferences } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 47219;
const ROOT = path.join(__dirname, '..', 'app');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

app.setName('Chord Remote');
// a plain Chrome user agent; some sites treat "Electron/…" as an unknown browser
app.userAgentFallback = app.userAgentFallback.replace(/\s(Electron|ChordRemote|Chord ?Remote|chord-remote)\/\S+/gi, '');
// gestures start playback without a click on the page
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let win = null;
let appOrigin = null;

function serve(port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let p;
      try { p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); } catch (e) { res.writeHead(400); res.end(); return; }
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

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 820, minHeight: 600,
    backgroundColor: '#1d2c52',
    title: 'Chord Remote',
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
  win.once('ready-to-show', () => win.show());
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

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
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

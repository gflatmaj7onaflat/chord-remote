// Tells the page it runs inside the desktop app (no browser install button, no offline cache needed).
'use strict';
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('chordRemoteDesktop', { platform: process.platform });

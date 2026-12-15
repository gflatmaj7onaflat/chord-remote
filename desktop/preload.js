// Tells the page it runs inside the desktop app, and gives it the few file operations a web page
// can't do: remember where an opened file lives, save projects and audio through native dialogs, and
// open the recording a project or a lick refers to.
'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('chordRemoteDesktop', {
  platform: process.platform,
  pathForFile: (file) => { try { return webUtils.getPathForFile(file) || null; } catch (e) { return null; } },
  saveProject: (text, opts) => ipcRenderer.invoke('project:save', String(text), opts || {}),
  readProjectMedia: (projectPath) => ipcRenderer.invoke('project:media', String(projectPath)),
  readMedia: (mediaPath) => ipcRenderer.invoke('media:read', String(mediaPath)),
  saveAudio: (bytes, opts) => ipcRenderer.invoke('audio:save', bytes, opts || {}),
  saveAudioFiles: (files) => ipcRenderer.invoke('audio:saveMany', files),
  saveFile: (bytes, opts) => ipcRenderer.invoke('file:save', bytes, opts || {}),
  savePdf: (opts) => ipcRenderer.invoke('pdf:save', opts || {}),
  deleteModels: () => ipcRenderer.invoke('models:delete'),
  gpuInfo: () => ipcRenderer.invoke('gpu:info'),
  gpuOk: () => ipcRenderer.invoke('gpu:ok'),
  setGpuMode: (mode) => ipcRenderer.invoke('gpu:mode', String(mode)),
  // MuScriptor: its model's state, a transcription of 16 kHz mono audio, and its progress
  muscriptor: {
    state: (size) => ipcRenderer.invoke('muscriptor:state', size),
    run: (audio, opts) => ipcRenderer.invoke('muscriptor:run', audio, opts || {}),
    stop: () => ipcRenderer.invoke('muscriptor:stop'),
    onProgress: (fn) => { const f = (e, m) => fn(m); ipcRenderer.on('muscriptor:progress', f); return () => ipcRenderer.removeListener('muscriptor:progress', f); },
  },
});

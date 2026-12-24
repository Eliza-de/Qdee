// What the pages may ask of the MediQ station program (nothing else of the PC is reachable from a page).
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('mediq', {
  // the display / kiosk page: full screen on and off (the ⛶ button, the F key)
  toggleFullscreen: () => ipcRenderer.send('mediq-toggle-fullscreen'),
  isFullscreen: () => ipcRenderer.invoke('mediq-is-fullscreen'),
  onFullscreen: (cb) => ipcRenderer.on('mediq-fullscreen', (e, on) => cb(on)),
  // the call page: tells the pill how many queues are waiting (and which is next), and can put the window away
  queueCount: (count, next) => ipcRenderer.send('mediq-queue-count', count, next || ''),
  hideCallWindow: () => ipcRenderer.send('mediq-hide-main'),
  // the pill window
  toggleMain: () => ipcRenderer.send('mediq-toggle-main'),
  pillMenu: () => ipcRenderer.send('mediq-pill-menu'),
  mainVisible: () => ipcRenderer.invoke('mediq-main-visible'),
  onCount: (cb) => ipcRenderer.on('mediq-count', (e, count, next) => cb(count, next)),
  onMain: (cb) => ipcRenderer.on('mediq-main', (e, on) => cb(on)),
  // the first-start window
  saveSetup: (role, url) => ipcRenderer.send('mediq-setup', role, url)
})

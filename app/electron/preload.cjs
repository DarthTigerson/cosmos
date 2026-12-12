const { contextBridge, ipcRenderer, webFrame } = require('electron')

// The window learns where the core is and the token to reach it, can
// scale itself for the text size chosen in the footer, and can read the
// Mac's memory and battery for the title bar, can copy text, and can take
// a screenshot of a screen or window he picks for her. Cmd+B
// in the View menu folds the side nav.
contextBridge.exposeInMainWorld('cosmos', {
  conn: () => ipcRenderer.invoke('cosmos:conn'),
  memory: () => ipcRenderer.invoke('cosmos:memory'),
  memoryBreakdown: () => ipcRenderer.invoke('cosmos:memory-breakdown'),
  battery: () => ipcRenderer.invoke('cosmos:battery'),
  renderPage: (req) => ipcRenderer.invoke('cosmos:render-page', req),
  copy: (text) => ipcRenderer.invoke('cosmos:copy', text),
  screens: () => ipcRenderer.invoke('cosmos:screens'),
  screenshot: (id) => ipcRenderer.invoke('cosmos:screenshot', id),
  screenSettings: () => ipcRenderer.invoke('cosmos:screen-settings'),
  setZoom: (factor) => webFrame.setZoomFactor(factor),
  onTextSize: (handler) => {
    const listener = (_e, dir) => handler(dir)
    ipcRenderer.on('cosmos:text-size', listener)
    return () => ipcRenderer.removeListener('cosmos:text-size', listener)
  },
  onToggleNav: (handler) => {
    const listener = () => handler()
    ipcRenderer.on('cosmos:toggle-nav', listener)
    return () => ipcRenderer.removeListener('cosmos:toggle-nav', listener)
  },
})

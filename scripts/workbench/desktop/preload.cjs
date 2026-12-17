// One-way navigation only. Never expose IPC, the event object or a Node API to the page.
const { ipcRenderer } = require('electron')

if (process.isMainFrame) {
  ipcRenderer.on('spark:menu', (_event, command) => {
    if (['new-session', 'conversation', 'friends', 'settings'].includes(command)) {
      window.dispatchEvent(new CustomEvent('spark:menu', { detail: command }))
    }
  })
}

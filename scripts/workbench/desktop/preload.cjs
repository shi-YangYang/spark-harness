// One-way desktop state only. Never expose IPC, the event object or a Node API to the page.
const { ipcRenderer } = require('electron')

if (process.isMainFrame) {
  if (process.platform === 'darwin') {
    // The host reads data-platform to select its keyboard transport at startup.
    const markDesktop = () => { document.documentElement.dataset.sparkPlatform = 'darwin' }
    if (document.documentElement) markDesktop()
    else document.addEventListener('readystatechange', markDesktop, { once: true })
    ipcRenderer.on('spark:fullscreen', (_event, active) => {
      document.documentElement?.toggleAttribute('data-fullscreen', active === true)
    })
  }
  ipcRenderer.on('spark:menu', (_event, command) => {
    if (['new-session', 'conversation', 'friends', 'settings'].includes(command)) {
      window.dispatchEvent(new CustomEvent('spark:menu', { detail: command }))
    }
  })
}

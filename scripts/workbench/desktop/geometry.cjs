const { readFileSync, renameSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

// Electron's display and window rectangles both use device-independent pixels.
function fitWindow(state, screen) {
  const valid = state && [state.x, state.y, state.width, state.height].every(n =>
    Number.isInteger(n) && Math.abs(n) <= 0x7fffffff) && state.width > 0 && state.height > 0
  const display = valid ? screen.getDisplayMatching(state) : screen.getPrimaryDisplay()
  const area = display.workArea
  const minWidth = Math.min(900, area.width)
  const minHeight = Math.min(600, area.height)
  const width = clamp(valid ? state.width : 1360, minWidth, area.width)
  const height = clamp(valid ? state.height : 880, minHeight, area.height)
  const x = valid ? clamp(state.x, area.x, area.x + area.width - width)
    : area.x + Math.floor((area.width - width) / 2)
  const y = valid ? clamp(state.y, area.y, area.y + area.height - height)
    : area.y + Math.floor((area.height - height) / 2)
  return {
    bounds: { x, y, width, height }, minWidth, minHeight,
    maximized: Boolean(valid && state.maximized === true),
  }
}

function cardBounds(reference, screen) {
  const { workArea } = screen.getDisplayMatching(reference)
  const width = Math.min(400, workArea.width)
  const height = Math.min(500, workArea.height)
  return {
    width, height,
    x: workArea.x + Math.floor((workArea.width - width) / 2),
    y: workArea.y + Math.floor((workArea.height - height) / 2),
  }
}

function windowGeometry(profile, screen) {
  const file = join(profile, 'window.json')
  let saved, workspace = false, switching = false
  try { saved = JSON.parse(readFileSync(file, 'utf8')) }
  catch { /* First launch or invalid window preferences: center on the primary display. */ }

  function save(window) {
    if (!workspace || switching) return
    // A compact window (including one moved by the user) never replaces
    // normal bounds, even on lock, shutdown or a display change.
    try {
      saved = { ...window.getNormalBounds(), maximized: window.isMaximized() }
      const next = file + '.' + process.pid
      writeFileSync(next, JSON.stringify(saved), { mode: 0o600, flag: 'wx' })
      renameSync(next, file)
    } catch { /* Window preferences must not prevent service shutdown. */ }
  }

  function layout(window) {
    if (window.isMinimized()) return
    if (window.isFullScreen()) {
      if (!workspace) window.setFullScreen(false)
      return // On macOS wait for leave-full-screen before changing bounds.
    }
    if (window.isMaximized()) {
      if (!workspace) window.unmaximize()
      return
    }
    const current = window.getBounds()
    const normal = fitWindow(switching ? saved : current, screen)
    const bounds = workspace ? normal.bounds : cardBounds(current, screen)
    const maximize = switching && workspace && normal.maximized
    switching = false
    window.setResizable(true)
    window.setMaximizable(workspace)
    window.setFullScreenable(workspace)
    window.setMinimumSize(workspace ? normal.minWidth : 0, workspace ? normal.minHeight : 0)
    if (Object.keys(bounds).some(key => current[key] !== bounds[key])) window.setBounds(bounds)
    if (!workspace) window.setResizable(false)
    if (maximize) window.maximize()
  }

  return {
    options: {
      ...cardBounds(fitWindow(saved, screen).bounds, screen),
      resizable: false, maximizable: false, fullscreenable: false,
    },
    show(window) {
      const adjust = () => layout(window)
      screen.on('display-removed', adjust)
      screen.on('display-metrics-changed', adjust)
      window.on('restore', adjust)
      window.on('unmaximize', adjust)
      window.on('leave-full-screen', adjust)
      window.once('closed', () => {
        screen.off('display-removed', adjust)
        screen.off('display-metrics-changed', adjust)
      })
      window.show()
    },
    setWorkspace(window, active) {
      if (workspace === active) return
      save(window)
      workspace = active
      switching = true
      layout(window)
    },
    save,
  }
}

module.exports = { fitWindow, windowGeometry }

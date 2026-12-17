const { mkdirSync } = require('node:fs')
const { join } = require('node:path')
const { app, BrowserWindow, dialog, nativeImage, nativeTheme, screen } = require('electron')
const { windowGeometry } = require('./geometry.cjs')
const { IntegrityError } = require('./integrity.cjs')
const { installStartupMenu, installMenu } = require('./menu.cjs')
const { connectWorkbench, loadWorkbench } = require('./workbench.cjs')

const name = 'Spark Harness'
const mac = process.platform === 'darwin'
const background = () => nativeTheme.shouldUseDarkColors ? '#18181a' : '#fefefe'

// start() runs only in the primary process and returns a private login URL.
// stop() must also handle an aborted, still-starting service and wait for its exit.
function launchDesktop({ profile, icon, start, stop, ready, activation = false, local = false }) {
  const lifetime = new AbortController()
  const { signal } = lifetime
  const initialView = Promise.withResolvers()
  let window, geometry, deadline, menu, controls, view
  let startCalled = false
  let shown = false
  let failure = '无法打开桌面，请检查数据目录权限和应用文件。'

  async function finish(message, code = message ? 1 : 0) {
    if (signal.aborted) return
    clearTimeout(deadline)
    lifetime.abort()
    if (window && !window.isDestroyed()) {
      if (shown) geometry.save(window)
      window.destroy()
    }
    try {
      if (startCalled) await stop?.()
    } catch { message ||= '本机工作台未能正常关闭。'; code ||= 1 }
    // Neither exception text nor a private login URL belongs in UI or logs.
    // The CLI parent reports a nonzero exit to the terminal instead.
    try {
      // A modal error box during activation would keep the old installation
      // locked. The runner reports the failure after restoring it instead.
      if (message && !local && !activation) dialog.showErrorBox(name, message)
    } finally { app.exit(code) }
  }
  function present() {
    const workspace = view === 'workspace'
    if (activation && !workspace && view !== 'resume') {
      // Distinguish an offline relay and a missing/revoked login from a
      // local startup failure. None of these is an installation receipt.
      return void finish(failure, view === 'offline' ? 31 : view === 'failed' ? 33 : 32)
    }
    geometry.setWorkspace(window, workspace)
    menu(controls, workspace)
    if (!shown) geometry.show(window)
    if (activation ? workspace : !shown) {
      ready?.()
      activation = false
      clearTimeout(deadline)
    }
    shown = true
  }
  function onView(next) {
    if (signal.aborted || next === view ||
      !['signin', 'resume', 'expired', 'offline', 'failed', 'workspace'].includes(next)) return
    view = next
    initialView.resolve()
    if (shown) present()
  }
  function updateMenu(state) {
    controls = state
    menu?.(state, view === 'workspace')
  }
  const close = () => void finish()
  const fail = () => void finish(failure)
  const confirmUpdate = async ({ action, version, size, notes }) => {
    if (signal.aborted || !shown || view !== 'workspace' || window.isDestroyed()) return false
    const restart = action === 'restart'
    const { response } = await dialog.showMessageBox(window, {
      type: 'question', title: name, defaultId: 1, cancelId: 1, noLink: true,
      message: (restart ? '重启并安装 ' : '下载整应用更新 ') + name + ' ' + version + '？',
      detail: restart ? '请先保存工作。重启将中断正在进行的任务，安装完成后会重新打开应用。'
        : (size / 1048576).toFixed(1) + ' MB · 包含桌面应用、内置内核和工作台。下载后可选择重启时间。\n\n' + notes,
      buttons: [restart ? '重启并安装' : '确认下载', '取消'],
    })
    return response === 0 && !signal.aborted
  }
  const requestClose = event => {
    event.preventDefault()
    close()
  }
  const focus = () => {
    if (!shown || signal.aborted || window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
  process.on('uncaughtException', fail)
  process.on('unhandledRejection', fail)
  process.on('SIGINT', close)
  process.on('SIGTERM', close)
  app.on('before-quit', requestClose)
  app.on('window-all-closed', close)

  async function open() {
    app.setName(name)
    app.enableSandbox()
    if (process.platform === 'win32') {
      app.setAppUserModelId(local ? 'com.sparkharness.desktop.local' : 'com.sparkharness.desktop')
    }
    mkdirSync(profile, { recursive: true, mode: 0o700 })
    app.setPath('userData', profile)
    app.setPath('sessionData', profile)
    if (!app.requestSingleInstanceLock()) return app.exit(0)
    app.on('second-instance', focus)
    app.on('activate', focus)
    deadline = setTimeout(fail, activation ? 80_000 : 90_000)
    await app.whenReady()
    signal.throwIfAborted()
    installStartupMenu()
    const image = nativeImage.createFromPath(icon)
    if (image.isEmpty()) throw new IntegrityError()
    nativeTheme.themeSource = 'system'

    failure = '无法启动本机工作台，请检查数据目录权限和端口占用。'
    startCalled = true
    const login = await start({ signal, close, fail, confirmUpdate, updateMenu, onView })
    signal.throwIfAborted()
    failure = '无法加载工作台，请检查应用文件后重试。'
    const workbench = await connectWorkbench(login, signal)
    signal.throwIfAborted()
    geometry = windowGeometry(profile, screen)
    window = new BrowserWindow({
      ...geometry.options, title: name,
      // Use the native bundle/EXE icon for the Dock and Windows taskbar.
      icon: process.platform === 'linux' ? image : undefined,
      show: false,
      // The host sidebar's 52pt strip centres the controls at y=25.
      ...(mac ? {
        titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 },
        vibrancy: 'sidebar', backgroundColor: '#00000000',
      } : { backgroundColor: background() }),
      webPreferences: {
        session: workbench.partition, sandbox: true, contextIsolation: true, webSecurity: true,
        nodeIntegration: false, webviewTag: false, devTools: false, spellcheck: false,
        preload: join(__dirname, 'preload.cjs'),
      },
    })
    if (mac) {
      // Each navigation (including sign-in → workspace) has a new preload.
      const syncFullscreen = () => window.webContents.send('spark:fullscreen', window.isFullScreen())
      window.webContents.on('dom-ready', syncFullscreen)
      window.on('enter-full-screen', syncFullscreen)
      window.on('leave-full-screen', syncFullscreen)
    } else {
      const updateTheme = () => window.setBackgroundColor(background())
      nativeTheme.on('updated', updateTheme)
      window.once('closed', () => nativeTheme.off('updated', updateTheme))
    }
    window.on('close', requestClose)
    await Promise.all([loadWorkbench(window, workbench, fail), initialView.promise])
    signal.throwIfAborted()
    menu = installMenu(window)
    failure = '工作台意外停止，请重新打开 Spark Harness。'
    present()
  }
  open().catch(error => error instanceof IntegrityError ? finish(error.message) : fail())
}

module.exports = { launchDesktop }

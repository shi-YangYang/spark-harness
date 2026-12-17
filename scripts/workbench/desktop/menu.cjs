const { app, Menu } = require('electron')

const separator = { type: 'separator' }
const mac = process.platform === 'darwin'
const quit = { role: 'quit', label: '退出 Spark Harness', accelerator: 'CmdOrCtrl+Q' }

// Keep a usable Quit command, but no default Electron actions, during startup.
function installStartupMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: app.getName(), submenu: [quit] }]))
}

function editItems(flags) {
  const item = (role, label, capability) => ({ role, label, enabled: flags ? flags[capability] : true })
  return [
    item('undo', '撤销', 'canUndo'), item('redo', '重做', 'canRedo'), separator,
    item('cut', '剪切', 'canCut'), item('copy', '复制', 'canCopy'), item('paste', '粘贴', 'canPaste'),
    separator, item('selectAll', '全选', 'canSelectAll'),
  ]
}

function installMenu(window) {
  let controls
  const updates = ['primary', 'secondary'].map(key => ({
    id: 'update-' + key, label: '应用更新', visible: false,
    click: () => controls?.choose(key === 'secondary'),
  }))
  const contents = window.webContents
  const command = (id, label, key) => ({
    id, label, accelerator: 'CmdOrCtrl+' + key,
    click: () => { if (!contents.isDestroyed()) contents.send('spark:menu', id) },
  })
  const preferences = command('settings', '设置…', ',')
  const application = {
    label: app.getName(),
    submenu: [
      ...(app.isPackaged ? [{ role: 'about', label: '关于 Spark Harness' }, separator] : []),
      preferences, ...updates, separator,
      { role: 'hide', label: '隐藏 Spark Harness' }, { role: 'hideOthers', label: '隐藏其他应用' },
      { role: 'unhide', label: '显示全部' }, separator, quit,
    ],
  }
  const menu = Menu.buildFromTemplate([
    ...(mac ? [application] : []),
    { label: '会话', submenu: [
      command('new-session', '新建会话', 'N'),
      separator,
      command('conversation', '当前会话', '1'),
      command('friends', '团队/好友', '2'),
      ...(mac ? [] : [separator, preferences, ...updates]),
      separator, { role: 'close', label: '关闭窗口', accelerator: 'CmdOrCtrl+W' },
      ...(mac ? [] : [quit]),
    ] },
    { label: '编辑', submenu: editItems() },
    { label: '显示', submenu: [
      { role: 'zoomIn', label: '放大', accelerator: 'CmdOrCtrl+=' },
      { role: 'zoomIn', accelerator: 'CmdOrCtrl+Plus', visible: false, acceleratorWorksWhenHidden: true },
      { role: 'zoomOut', label: '缩小', accelerator: 'CmdOrCtrl+-' },
      { role: 'resetZoom', label: '实际大小', accelerator: 'CmdOrCtrl+0' },
      separator, { id: 'fullscreen', role: 'togglefullscreen', label: '切换全屏', accelerator: mac ? 'Ctrl+Cmd+F' : 'F11' },
    ] },
    { label: '窗口', role: 'windowMenu', submenu: [
      { role: 'minimize', label: '最小化', accelerator: 'CmdOrCtrl+M' },
      ...(mac ? [{ id: 'maximize', role: 'zoom', label: '缩放窗口' }] : [{
        id: 'maximize', label: '最大化或还原',
        click: () => window.isMaximized() ? window.unmaximize() : window.maximize(),
      }]),
    ] },
  ])
  Menu.setApplicationMenu(menu)

  contents.on('context-menu', (_event, { isEditable, editFlags }) => {
    if (!isEditable && !editFlags.canCopy) return
    const items = isEditable ? editItems(editFlags) : [{ role: 'copy', label: '复制' }]
    Menu.buildFromTemplate(items).popup({ window })
  })
  let active
  return (state, workspace) => {
    if (active !== workspace) {
      active = workspace
      if (!mac) window.setMenuBarVisibility(active)
      for (const id of ['fullscreen', 'maximize', 'new-session', 'conversation', 'friends', 'settings']) {
        menu.getMenuItemById(id).enabled = active
      }
    }
    controls = active ? state : undefined
    for (const key of ['primary', 'secondary']) {
      const item = menu.getMenuItemById('update-' + key)
      if (controls?.[key]) item.label = controls[key]
      item.visible = Boolean(controls?.[key])
    }
  }
}

module.exports = { installStartupMenu, installMenu }

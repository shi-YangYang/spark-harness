import { randomUUID } from 'node:crypto'
import type { UpdateState } from '../shared/studio.ts'
import type { createUpdates } from './client.ts'

type Updates = ReturnType<typeof createUpdates>

// An old signed UI treats every pending release as a switch on next launch.
// Do not show that promise for a desktop installer, even when the app closes.
export function legacyState(state: UpdateState): UpdateState {
  const { available, status, version, mode } = state
  if (available?.kind !== 'desktop') return state
  const menu = process.platform === 'darwin' ? 'Spark Harness' : '会话'
  const action = status === 'installing' ? '正在下载' : state.pending ? '已下载' : '可下载'
  const notice = '整应用 ' + available.version + ' ' + action + '。请在「' + menu + '」菜单中管理更新，直接退出不会安装。'
  // The legacy workbench itself is current; keep its Check button usable.
  // While the desktop owns a transfer, cancellation belongs to the menu.
  return { version, mode, status: status === 'available' ? 'current' : 'installing',
    startup: [state.startup, notice].filter(Boolean).join(' '), message: state.message }
}

// Activated only for the lifetime of a logged-in legacy Web Profile. The menu
// sends back an opaque request, not a version, command, path or installer.
export function legacyControls(updates: Updates) {
  let request: string | undefined
  let previous: string | undefined
  function refresh() {
    const { available, status, progress } = updates.state()
    let primary, secondary
    if (available?.kind === 'desktop') {
      if (status === 'available') primary = '下载整应用 ' + available.version + '…'
      if (status === 'installing') primary = '取消下载 · ' + Math.floor((progress ?? 0) / available.size * 100) + '%'
      if (status === 'pending') {
        primary = '重启并安装 ' + available.version + '…'
        secondary = '撤销更新'
      }
    } else if (status === 'error') primary = '重新检查更新'
    const operation = primary && status + ':' + available?.id
    if (operation !== previous) request = primary && randomUUID()
    previous = operation
    if (process.connected) process.send!({ sparkUpdate: 'menu', request, primary, secondary })
  }
  function choose(message: { sparkMenu?: string; secondary?: boolean }) {
    if (!request || message?.sparkMenu !== request) return
    const { available, status } = updates.state()
    if (status === 'error') void updates.check()
    else if (available?.kind === 'desktop') {
      // Failures are already published in the update state.
      if (status === 'pending' && !message.secondary) void updates.restart(available.id).catch(() => {})
      else if (status === 'available') void updates.install(available.id).catch(() => {})
      else updates.cancel(available.id)
    }
  }
  process.on('message', choose)
  refresh()
  return {
    refresh,
    close() {
      process.off('message', choose)
      if (process.connected) process.send!({ sparkUpdate: 'menu' })
    },
  }
}

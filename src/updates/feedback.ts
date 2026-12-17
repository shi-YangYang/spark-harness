import { lstatSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { desktopVersion } from '../shared/desktop-release.ts'
import type { Stage } from './desktop.ts'

const reasons = {
  parent: '应用未能及时退出，请关闭应用后重试。',
  lock: '数据目录正在使用或无法锁定，请关闭其他实例后重试。',
  install: '请检查更新、磁盘空间和安装权限。',
  offline: '无法连接团队以恢复登录，请检查网络和证书后重试。',
  session: '登录已失效，请重新登录后重试。',
  host: '新版未能打开本机工作台，请检查应用配置。',
  unknown: '未能确认新版启动，已保留原安装。',
}
export type UpdateFailure = keyof typeof reasons
const notice = z.strictObject({ version: desktopVersion, reason: z.enum(Object.keys(reasons) as UpdateFailure[]), nonce: z.uuid() })
const filename = (home: string) => join(home, '.spark-update-failure.json')

// A lock conflict must not write through the other instance's SQLite
// connection. Leave only fixed fields for the next desktop under its lock.
export function recordFailure(home: string, stage: Stage, reason: UpdateFailure) {
  const data = { version: stage.manifest.version, reason, nonce: stage.nonce }
  try { writeFileSync(filename(home), JSON.stringify(data), { mode: 0o600, flag: 'wx' }) }
  catch { /* Never overwrite an existing record or follow a link. */ }
}

export function takeFailure(home: string, installed: string) {
  const file = filename(home)
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 512) return
    const { version, reason, nonce } = notice.parse(JSON.parse(readFileSync(file, 'utf8')))
    unlinkSync(file)
    if (process.platform === 'win32') {
      // Windows locks the helper executable until it has exited. If no
      // candidate could start, finish only this operation's cleanup here.
      const directory = join(home, '.spark-desktop-' + nonce)
      try {
        if (lstatSync(directory).isDirectory()) {
          unlinkSync(join(directory, 'runner.exe'))
          rmdirSync(directory)
        }
      } catch { /* Missing, busy or non-empty: never recurse. */ }
    }
    return (reason === 'unknown' ? '未能确认整应用 ' : '未能安装整应用 ') +
      version + '，当前版本为 ' + installed + '。' + reasons[reason]
  } catch { return undefined }
}

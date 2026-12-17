import { lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// Keep one OS-backed write reservation on a dedicated empty file, never on studio.sqlite.
// Closing the connection or exiting releases it. Unlinking it could create two owners.
export function claimHome(home: string) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const path = join(home, '.studio-owner.sqlite')
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (file && (!file.isFile() || file.nlink !== 1 || file.size !== 0)) {
    throw new Error('工作台锁文件异常，请检查数据目录中的 .studio-owner.sqlite')
  }
  const lock = new DatabaseSync(path, { timeout: 0 })
  try {
    lock.exec('PRAGMA journal_mode = MEMORY; BEGIN IMMEDIATE')
    return lock
  } catch (error) {
    lock.close()
    if (error instanceof Error && 'errcode' in error && error.errcode === 5) { // SQLITE_BUSY
      throw new Error('此数据目录已有工作台运行，请使用原工作台。另开实例请指定不同的 SPARK_HOME 和 SPARK_PORT')
    }
    throw error
  }
}

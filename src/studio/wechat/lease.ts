import { lstatSync, readFileSync, unlinkSync, type BigIntStats } from 'node:fs'
import { link, lstat, opendir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

// One application home, one live attempt. Publish only the two generated names;
// the second link proves that a leftover directory is the one we reserved.
const lease = '.wechat-active'
const invalid = () => new Error('无法确认上次微信登录。')

function release(current: string, file: BigIntStats) {
  const active = lstatSync(current, { throwIfNoEntry: false, bigint: true })
  if (active?.dev === file.dev && active.ino === file.ino) unlinkSync(current)
}

export async function claimWechat(home: string) {
  const launch = dirname(home)
  const marker = join(home, lease)
  const current = join(dirname(launch), lease)
  await writeFile(marker, basename(launch) + '/' + basename(home), { flag: 'wx', mode: 0o600 })
  const file = lstatSync(marker, { bigint: true })
  await link(marker, current)
  return () => release(current, file)
}

// Never reopen redirected credentials or follow a link out of the private store.
async function checkStore(path: string) {
  const dir = await opendir(path)
  for await (const entry of dir) {
    const child = join(path, entry.name)
    const stat = await lstat(child)
    if (stat.isDirectory()) await checkStore(child)
    else if (!stat.isFile() || stat.nlink !== 1) throw invalid()
  }
}

/** Only the owner of the app home may recover a lease. Host teardown is scoped to its own launch. */
export async function logoutPreviousWechat(root: string, logout: (data: string) => Promise<void>, onlyLaunch?: string) {
  const current = join(root, lease)
  const file = lstatSync(current, { throwIfNoEntry: false, bigint: true })
  if (!file) return // Normal shutdown already logged out and removed the attempt.
  if (!file.isFile() || file.size > 64n) throw invalid()
  const match = /^(\.launch-[a-zA-Z0-9]{6})\/(wechat-[a-zA-Z0-9]{6})$/.exec(readFileSync(current, 'utf8'))
  if (!match) throw invalid()
  const launch = join(root, match[1])
  if (onlyLaunch && launch !== onlyLaunch) return
  const home = join(launch, match[2])
  for (const path of [launch, home]) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    // A killed host may have had its whole launch directory removed by its parent.
    if (!stat && file.nlink === 1n) return release(current, file)
    if (!stat?.isDirectory()) throw invalid()
  }
  const marker = lstatSync(join(home, lease), { throwIfNoEntry: false, bigint: true })
  // A host killed partway through removing its own directory can leave just the root link.
  if (onlyLaunch && !marker && file.nlink === 1n) return release(current, file)
  if (!marker || file.nlink !== 2n || file.ino !== marker.ino || file.dev !== marker.dev) throw invalid()
  try {
    const data = join(home, 'data')
    const store = lstatSync(data, { throwIfNoEntry: false })
    if (store) {
      if (!store.isDirectory()) throw invalid()
      await checkStore(data)
      // A missing or failed helper cannot keep an already revoked local lease alive.
      await logout(data).catch(() => {})
    }
  } finally {
    try { await rm(home, { recursive: true, force: true, maxRetries: 3 }) }
    finally { release(current, file) }
  }
}

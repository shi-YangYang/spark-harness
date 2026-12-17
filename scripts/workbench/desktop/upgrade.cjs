const { spawn } = require('node:child_process')
const { constants, copyFileSync, lstatSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const validNonce = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value)
function stage(home, nonce) {
  if (!validNonce(nonce)) throw new Error('无效的暂存目录')
  const path = join(home, '.spark-desktop-' + nonce)
  if (!lstatSync(path).isDirectory()) throw new Error('暂存目录已更改')
  return path
}

// This receives messages only from the base service. Neither the renderer
// nor the downloaded Web Profile has a reference to this IPC connection.
function updates(child, { signal, confirmUpdate, close, updateMenu }) {
  let download, restart, pending, prompting = false
  child.on('message', async message => {
    if (!message?.sparkUpdate || signal.aborted || pending) return
    const { sparkUpdate: action, request, id, version, notes, size } = message
    if (action === 'menu') {
      updateMenu?.(message.primary && {
        primary: message.primary, secondary: message.secondary,
        choose(secondary) {
          if (!signal.aborted && child.connected) child.send({ sparkMenu: request, secondary })
        },
      })
      return
    }
    if (prompting) {
      if (request && child.connected) child.send({ request, approved: false })
      return
    }
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return
    if (action === 'apply') {
      if (restart !== id || !validNonce(message.nonce)) return
      pending = { id, nonce: message.nonce, manifest: message.manifest }
      close()
      return
    }
    if (action !== 'download' && action !== 'restart') return
    prompting = true
    restart = undefined
    let approved = false
    try {
      if (action === 'download' || download === id) {
        approved = await confirmUpdate({ action, version, notes, size }) === true
      }
    } catch { /* A dismissed or unavailable dialog grants nothing. */ }
    prompting = false
    if (signal.aborted || !child.connected) return
    if (action === 'download') download = approved ? id : undefined
    else restart = approved ? id : undefined
    child.send({ request, approved })
  })
  return () => pending
}

// Start only after the service has exited cleanly. On Windows the helper
// cannot keep runtime\bin\node.exe mapped while NSIS checks the old tree.
async function launchInstaller(node, root, env, job) {
  const home = env.SPARK_HOME
  const directory = stage(home, job.nonce)
  if (process.platform === 'win32') {
    const helper = join(directory, 'runner.exe')
    copyFileSync(node, helper, constants.COPYFILE_EXCL)
    node = helper
  }
  const runner = spawn(node, [join(root, 'dist', 'src', 'updates', 'apply.js')], {
    env, cwd: home, detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  const ready = Promise.withResolvers()
  const failed = () => ready.reject(new Error('无法启动更新程序'))
  const deadline = setTimeout(failed, 15_000)
  runner.once('error', failed)
  runner.once('exit', failed)
  runner.once('message', reply => reply === 'ready' ? ready.resolve() : failed())
  runner.send(job, error => { if (error) failed() })
  try {
    await ready.promise
    // The helper also waits for this process to exit before changing files.
    await new Promise((resolve, reject) => runner.send('commit', error => error ? reject(error) : resolve()))
    runner.unref()
  } catch (error) {
    if (runner.connected) runner.disconnect()
    throw error
  } finally { clearTimeout(deadline) }
}

// Called only after an authenticated native RPC, not for the login shell.
function reportReady(root, home, nonce) {
  const directory = stage(home, nonce)
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  writeFileSync(join(directory, 'ready'), version, { flag: 'wx', mode: 0o600 })
  if (process.platform === 'win32') {
    let attempts = 0
    const cleanup = setInterval(() => {
      try {
        const path = stage(home, nonce)
        unlinkSync(join(path, 'runner.exe'))
        rmdirSync(path)
        clearInterval(cleanup)
      } catch { if (++attempts >= 30) clearInterval(cleanup) }
    }, 1000)
    cleanup.unref()
  }
}

module.exports = { updates, launchInstaller, reportReady, validNonce }

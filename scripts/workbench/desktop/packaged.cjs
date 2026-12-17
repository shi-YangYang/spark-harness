const { spawn } = require('node:child_process')
const { homedir } = require('node:os')
const { delimiter, isAbsolute, join } = require('node:path')
const { verifyRuntime } = require('./integrity.cjs')
const { updates, launchInstaller, reportReady, validNonce } = require('./upgrade.cjs')

// Never inherit loader options, debugger flags, publisher secrets or Electron
// process settings. The Node service, not the window, reads the settings file.
function serviceEnvironment(input, home, bin) {
  const env = { SPARK_HOME: home }
  for (const key of [
    'HOME', 'USERPROFILE', 'SystemRoot', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ', 'LOCALAPPDATA', 'APPDATA',
    'SPARK_UPDATE_EXPECTED',
    'SPARK_ENV_FILE', 'SPARK_RELAY_HOST', 'SPARK_RELAY_PORT', 'SPARK_ADMIN_TOKEN',
    'SPARK_UPDATE_PUBLIC_KEY', 'SPARK_RELAY_URL', 'SPARK_RELAY_CA_FILE', 'SPARK_PUBLIC_HOST', 'SPARK_HTTPS_PORT', 'SPARK_PORT',
    'SPARK_WORKSPACE', 'SPARK_PERSONA', 'SPARK_BASE_URL', 'SPARK_MODEL', 'SPARK_API_KEY', 'OPENCODE_GO_API_KEY',
  ]) {
    if (input[key] !== undefined) env[key] = input[key]
  }
  env.PATH = [bin, ...(input.PATH || '').split(delimiter).filter(path => path !== bin && isAbsolute(path))].join(delimiter)
  return env
}

function packagedDesktop(resources, input = process.env) {
  const root = join(resources, 'runtime')
  const bin = join(root, 'bin')
  const home = input.SPARK_HOME || join(homedir(), '.spark-harness')
  if (!isAbsolute(home)) throw new Error('桌面数据目录须使用绝对路径')
  const env = serviceEnvironment(input, home, bin)
  const receipt = input.SPARK_UPDATE_RECEIPT
  const node = join(bin, process.platform === 'win32' ? 'node.exe' : 'node')
  let child, stopped, pending

  return {
    profile: join(home, 'desktop'),
    icon: join(root, 'dist', 'web', 'spark.png'),
    activation: validNonce(receipt),
    ready() { if (validNonce(receipt)) reportReady(root, home, receipt) },
    start({ signal, fail, close, confirmUpdate, updateMenu, onView }) {
      signal.throwIfAborted()
      if (child) throw new Error('工作台已启动')
      verifyRuntime(root)
      child = spawn(node, [join(root, 'dist', 'src', 'main.js')], {
        cwd: home, env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      })
      const login = Promise.withResolvers()
      const failed = () => {
        login.reject(new Error('工作台已停止'))
        if (!signal.aborted) fail()
      }
      // After an explicit IPC disconnect Node may emit exit without close.
      // An unsuccessful spawn, on the other hand, emits error without exit.
      stopped = new Promise(resolve => {
        child.once('exit', code => {
          resolve(code)
          failed()
        })
        child.on('error', () => {
          if (!child.pid) resolve(null)
          failed()
        })
      })
      child.once('disconnect', failed)
      child.once('message', message => {
        if (typeof message?.sparkLogin !== 'string') return failed()
        pending = updates(child, { signal, close, confirmUpdate, updateMenu })
        child.on('message', message => {
          if (!signal.aborted && message?.sparkView) onView?.(message.sparkView)
        })
        login.resolve(message.sparkLogin)
      })
      return login.promise
    },
    async stop() {
      if (!child) return
      // Closing IPC works during startup and on Windows, where kill(SIGTERM)
      // would bypass Node's shutdown handlers. Allow the host its 8s DSH drain.
      if (child.connected) child.disconnect()
      const deadline = setTimeout(() => {
        if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      }, 12_000)
      try {
        if (await stopped !== 0 && child.pid) throw new Error('工作台关闭异常')
      } finally { clearTimeout(deadline) }
      const job = pending?.()
      if (job) {
        verifyRuntime(root)
        await launchInstaller(node, root, env, job)
      }
    },
  }
}

module.exports = { packagedDesktop }

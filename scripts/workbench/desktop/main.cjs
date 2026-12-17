const { join } = require('node:path')
const { createInterface } = require('node:readline')
const { app, dialog } = require('electron')
const { launchDesktop } = require('./desktop.cjs')

// Renaming electron.exe can make isPackaged true. Only Electron's default
// CLI loader sets process.defaultApp; installed builds load app.asar directly.
const windowsCli = process.platform === 'win32' && process.defaultApp === true
if (app.isPackaged && !windowsCli) {
  try {
    for (const name of ['remote-debugging-port', 'remote-debugging-pipe']) app.commandLine.removeSwitch(name)
    const { packagedDesktop } = require('./packaged.cjs')
    const desktop = packagedDesktop(process.resourcesPath)
    // Renderer processes must not inherit the service's configuration.
    for (const key of Object.keys(process.env)) {
      if (/^(?:SPARK_|OPENCODE_GO_API_KEY$)/i.test(key)) delete process.env[key]
    }
    launchDesktop(desktop)
  } catch {
    dialog.showErrorBox('Spark Harness', '无法打开桌面，请检查数据目录和应用文件。')
    app.exit(1)
  }
} else {
  // In CLI mode Node owns the services. EOF ends the GUI even when the parent dies.
  launchDesktop({
    local: true,
    profile: app.commandLine.getSwitchValue('user-data-dir'),
    icon: join(__dirname, '../../../dist/web/spark.png'),
    start({ close, onView }) {
      const parent = createInterface({ input: process.stdin })
      parent.once('close', close)
      return new Promise(resolve => parent.once('line', login => {
        parent.on('line', onView)
        resolve(login)
      }))
    },
    ready() { process.stdout.write('ready\n') },
  })
}

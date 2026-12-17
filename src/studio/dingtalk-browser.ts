import { spawn } from 'node:child_process'
import { join } from 'node:path'

export type OpenBrowser = (url: string) => Promise<void>

/** Only the host calls this with a validated DingTalk URL. Neither the workspace
 * nor the studio's private environment should follow the user into the browser. */
export function systemBrowser(desktopHome?: string): OpenBrowser {
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', HOME: desktopHome, USERPROFILE: desktopHome }
  for (const key of ['LANG', 'LC_ALL', 'TMPDIR', 'TEMP', 'TMP', 'DISPLAY', 'WAYLAND_DISPLAY']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  let command = process.platform === 'darwin' ? '/usr/bin/open' : '/usr/bin/xdg-open'
  const args: string[] = []
  if (process.platform === 'win32') {
    env.SystemRoot = process.env.SystemRoot || 'C:\\Windows'
    env.PATH = join(env.SystemRoot, 'System32')
    command = join(env.PATH, 'rundll32.exe')
    args.push(join(env.PATH, 'url.dll') + ',FileProtocolHandler')
  }
  return url => new Promise((resolve, reject) => {
    const child = spawn(command, [...args, url], {
      cwd: env.SystemRoot || '/', env, shell: false, windowsHide: true, stdio: 'ignore',
    })
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('无法启动系统浏览器')))
    // A Linux browser may stay attached to its launcher after the handoff.
    child.unref()
  })
}

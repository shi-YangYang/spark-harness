import { spawn } from 'node:child_process'
import { win32 } from 'node:path'

export type OpenBrowser = (url: string, signal: AbortSignal) => Promise<void>

// FileProtocolHandler can report success even when Windows only showed an
// app picker. Check the registered scheme first and fail if it can't launch.
// The URL is data, not part of the PowerShell source or the app's environment.
const windowsDingTalk = String.raw`
$ErrorActionPreference = 'Stop'
$key = 'HKEY_CLASSES_ROOT\dingtalk'
if ($null -eq [Microsoft.Win32.Registry]::GetValue($key, 'URL Protocol', $null) -or
    ![Microsoft.Win32.Registry]::GetValue($key + '\shell\open\command', '', $null)) { exit 1 }
$info = [System.Diagnostics.ProcessStartInfo]::new($env:SPARK_DINGTALK_LINK)
$env:SPARK_DINGTALK_LINK = $null
$info.UseShellExecute = $true
[void][System.Diagnostics.Process]::Start($info)
`

function launch(command: string, args: string[], env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: env.SystemRoot || '/', env, signal, shell: false, windowsHide: true, stdio: 'ignore',
    })
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('无法打开钉钉授权页')))
    // A Linux browser may stay attached to its launcher after the handoff.
    child.unref()
  })
}

/** Only the host calls this with a validated DingTalk URL. Neither the workspace
 * nor the studio's private environment should follow the user into the app. */
export function systemBrowser(desktopHome?: string, platform = process.platform, run = launch): OpenBrowser {
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', HOME: desktopHome, USERPROFILE: desktopHome }
  for (const key of ['LANG', 'LC_ALL', 'TMPDIR', 'TEMP', 'TMP', 'DISPLAY', 'WAYLAND_DISPLAY']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  let command = platform === 'darwin' ? '/usr/bin/open' : '/usr/bin/xdg-open'
  const args: string[] = []
  if (platform === 'win32') {
    env.SystemRoot = process.env.SystemRoot || 'C:\\Windows'
    env.PATH = win32.join(env.SystemRoot, 'System32')
    command = win32.join(env.PATH, 'rundll32.exe')
    args.push(win32.join(env.PATH, 'url.dll') + ',FileProtocolHandler')
  }
  return async (url, signal) => {
    signal.throwIfAborted()
    if (platform === 'darwin' || platform === 'win32') {
      const link = 'dingtalk://dingtalkclient/page/link?url=' + encodeURIComponent(url) + '&pc_slide=true'
      try {
        if (platform === 'darwin') {
          await run(command, ['-b', 'com.alibaba.DingTalkMac', link], env, signal)
        } else {
          await run(win32.join(env.PATH!, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
            ['-NoProfile', '-NonInteractive', '-Command', windowsDingTalk], { ...env, SPARK_DINGTALK_LINK: link }, signal)
        }
        return
      } catch {
        // Only a failed launch can fall back, never a cancellation or a late
        // launcher exit after the app has already returned a callback.
        signal.throwIfAborted()
      }
    }
    await run(command, [...args, url], env)
  }
}

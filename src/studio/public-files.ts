import { realpathSync, type BigIntStats } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { programBoundary } from '../program-paths.ts'

const privateName = /(?:^|[._ -])(?:env|secrets?|credentials?|auth|cookies?|passwords?|passwd|keys?|id_rsa|id_ed25519|tokens?|ssh|gnupg|config|settings|profiles?|keystore|private|pem|jks|p12|pfx|sqlite|db|bak|tmp|temp|swp|local|kube|netrc)(?:$|[._ -])|api[._ -]?key|access[._ -]?key|service[._ -]?account|密钥|口令|密码|私钥/i
const excluded = /^(?:node_modules|appdata|library|windows|system32|program files(?: \(x86\))?|programdata|lost\+found|__pycache__|target|dist|build|vendor|cache|tmp|temp|logs?|native|relay-data)$/i
export const sensitive = /-----BEGIN [^-\r\n]*PRIVATE KEY|(?:password|passwd|api[ _-]?key|access[ _-]?key|authorization|token|secret|cookie|private[ _-]?key|密码|密钥|令牌)["']?\s*[:=]|bearer\s+\S+|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[a-z0-9_-]{12,}|:\/\/[^/\s]+:[^/\s]+@/i

export function visible(name: string) {
  const normalized = name.normalize('NFKC')
  return name.length <= 160 && normalized === normalized.trim() && !!normalized &&
    !/^[.~]|[.~]$|[\\/:<>"|?*\p{Cc}\p{Cf}\uFFFD]/u.test(normalized) &&
    !privateName.test(normalized) && !excluded.test(normalized)
}

export function version(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

function inside(root: string, path: string) {
  const part = relative(root, path)
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep)
}

/** Path policy shared by file previews and user-approved exports. Callers pin the actual file separately. */
export function publicFiles(home: string, launchDirectory?: string) {
  const reserved = programBoundary(undefined, launchDirectory)
  const storage = realpathSync.native(home)
  const internal = ['native', 'desktop', 'updates', 'relay-data'].map(name => join(storage, name))

  function publicRoot(root: string) {
    if (dirname(root) === root || root === storage || !visible(basename(root))) return false
    // A registered subfolder of a private tree must not make that tree
    // public. The app's own managed workspace may live under a hidden home.
    const path = inside(storage, root) ? relative(storage, root) : root.replace(/^\/private\//, '/')
    if (/^\/(?:dev|proc|sys|etc)(?:\/|$)/.test(path)) return false
    return !path.normalize('NFKC').split(sep).some(name =>
      name.startsWith('.') || /^(?:credentials?|secrets?|keys?|auth|ssh|keystore|gnupg|config|settings|system32|appdata|private)$/i.test(name))
  }

  return (root: string, path: string) => {
    if (!publicRoot(root) || !inside(root, path) || internal.some(folder => inside(folder, path)) ||
        (!inside(storage, root) && inside(storage, path))) return false
    const local = relative(root, path)
    if (local && (local.length > 384 || local.split(sep).length > 12 || !local.split(sep).every(visible))) return false
    return !reserved(path, root)
  }
}

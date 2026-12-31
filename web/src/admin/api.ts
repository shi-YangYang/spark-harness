import type { Account, Accounts } from '../../../src/relay/accounts.ts'
import type { AdminAudit, AuditPage } from '../../../src/relay/audit.ts'
import type { InstallerTarget } from '../../../src/relay/desktop-files.ts'
import { androidVersionCode } from '../../../src/shared/android-version.ts'
import type { LoginSettings } from '../../../src/relay/login.ts'
import type { OfficialSettings } from '../../../src/relay/official-settings.ts'
import type { BundleState } from '../../../src/relay/release-bundle.ts'
import type { DesktopManifest, DesktopTarget } from '../../../src/shared/desktop-release.ts'
import type {
  ReleaseDetail, ReleaseItem, ReleaseMetadata, ReleaseQuery, ReleaseState,
} from '../../../src/relay/releases.ts'
import { serviceMessage } from '../service-message.ts'
import { requestDeadline } from './requestDeadline.ts'

export type AccountQuery = Parameters<Accounts['list']>[0]
export type AuditQuery = Parameters<AdminAudit['list']>[0]
export type LoginState = ReturnType<LoginSettings['status']>
type OfficialState = ReturnType<OfficialSettings['status']>
export type AdminAPI = ReturnType<typeof openSession>
export type ReleaseAPI = ReturnType<AdminAPI['channel']>
export type ReleaseChannel = DesktopTarget
export const channelNames = { 'darwin-arm64': 'macOS', 'win32-x64': 'Windows' }
export const channelDetails = {
  'darwin-arm64': '桌面应用 · macOS Apple Silicon', 'win32-x64': '桌面应用 · Windows x64',
}
export type Preview = { file: File; version: string; notes: string; size: number }
export type InstallerPreview = { file: File; version: string; target: InstallerTarget }
export const firstPage = { page: 1, limit: 20 }
export const allReleases: ReleaseQuery = { ...firstPage, q: '', status: 'all' }
export const secure = location.protocol === 'https:' ||
  (location.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname))

// Read only the bounded header. The relay checks the payload on upload; clients verify signatures.
async function readHeader(file: File, state: ReleaseState | BundleState) {
  if (!file.name.toLowerCase().endsWith('.spark')) throw new Error('请选择 .spark 更新包')
  if (file.size > state.maxBytes) throw new Error('更新包过大，请重新打包')
  const bytes = new Uint8Array(await file.slice(0, state.maxManifestBytes + 1).arrayBuffer())
  const end = bytes.indexOf(10)
  const invalid = new Error('无法读取版本信息，请选择完整的 Spark 更新包')
  if (end <= 0) throw invalid
  let data, header
  try {
    header = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end))
    data = JSON.parse(header)
  }
  catch { throw invalid }
  if (data?.app !== 'spark-harness' || JSON.stringify(data) !== header) throw invalid
  return { data, payloadSize: file.size - end - 1, invalid }
}

function validVersion(version: unknown): version is string {
  return typeof version === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(version)
}

// The signed headers are canonical. Check their layout before uploading a potentially large file.
function desktopHeader(item: DesktopManifest) {
  return item?.format === 2 && item.app === 'spark-harness' && item.kind === 'desktop' &&
    Object.keys(item).join(',') === 'format,app,kind,target,version,notes,size,sha256,signature' &&
    (item.target === 'darwin-arm64' || item.target === 'win32-x64') &&
    validVersion(item.version) && item.version.split('.').every(n => Number(n) <= 65535) &&
    typeof item.notes === 'string' && !!item.notes && item.notes.trim() === item.notes &&
    item.notes.length <= 2048 && !item.notes.includes('\0') && !/\p{Cs}/u.test(item.notes) &&
    Number.isSafeInteger(item.size) && item.size > 0 &&
    typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256) &&
    typeof item.signature === 'string' && item.signature.length === 88
}

export function previewInstaller(file: File, state: BundleState): InstallerPreview {
  const name = /^Spark-Harness-([\d.]+)-(darwin-arm64\.dmg|win32-x64\.exe|android\.apk)$/.exec(file.name)
  if (!name || !validVersion(name[1])) {
    throw new Error('请选择保留原名的 .dmg、.exe 或 .apk 安装包')
  }
  const version = name[1]
  const target = name[2] === 'android.apk' ? 'android' : name[2] === 'darwin-arm64.dmg' ? 'darwin-arm64' : 'win32-x64'
  if (target === 'android' ? !androidVersionCode(version) : version.split('.').some(n => Number(n) > 65535)) {
    throw new Error('安装包版本号超出平台支持的范围')
  }
  if (!file.size || file.size > state.maxInstallerBytes) throw new Error('安装包大小不符，请检查文件')
  const current = state.installers.find(item => item.target === target)
  if (current && version.localeCompare(current.version, 'en', { numeric: true }) < 0) {
    throw new Error('安装包版本不能低于 ' + current.version)
  }
  return { file, version, target }
}

export async function previewBundle(file: File, state: BundleState): Promise<Preview> {
  const { data, payloadSize, invalid } = await readHeader(file, state)
  if (data.format !== 4 || data.kind !== 'bundle' ||
    Object.keys(data).join(',') !== 'format,app,kind,macos,windows,signature') {
    throw new Error('请选择包含 macOS 和 Windows 的新版合并 .spark 更新包')
  }
  const { macos, windows } = data
  if (!desktopHeader(macos) || macos.target !== 'darwin-arm64' || !desktopHeader(windows) || windows.target !== 'win32-x64' ||
    typeof data.signature !== 'string' || data.signature.length !== 88 ||
    macos.version !== windows.version || macos.notes !== windows.notes ||
    macos.size > state.maxInstallerBytes || windows.size > state.maxInstallerBytes ||
    macos.size + windows.size !== payloadSize) throw invalid
  const { version, notes } = macos
  if (state.floor && version.localeCompare(state.floor, 'en', { numeric: true }) <= 0) {
    throw new Error('版本号须高于 ' + state.floor + '，请选择更新的发布包')
  }
  return { file, version, notes, size: file.size }
}

export async function preview(file: File, state: ReleaseState, channel: ReleaseChannel): Promise<Preview> {
  const { data, payloadSize, invalid } = await readHeader(file, state)
  if (data.format !== 2) throw new Error('请选择 ' + channelNames[channel] + ' 单平台 .spark 更新包')
  if (!desktopHeader(data) || data.size !== payloadSize) throw invalid
  const target: DesktopTarget = data.target
  if (target !== channel) throw new Error('请选择「' + channelNames[channel] + '」更新包，或切换到「' + channelNames[target] + '」后再上传')
  return { file, version: data.version, notes: data.notes, size: file.size }
}

export class AdminError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export type UploadEvents = { cancel: AbortSignal; progress(percent: number): void }
type Upload = UploadEvents & { file: File; metadata?: ReleaseMetadata }
type Write = {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  revision?: string
  json?: object
  upload?: Upload
}

// XHR observes bytes sent by the browser, not bytes read from disk. The request
// remains cancellable after the last byte while the relay validates and commits it.
async function sendFile(path: string, method: string, headers: Headers, signal: AbortSignal, upload: Upload) {
  const url = new URL(path, location.origin)
  const xhr = new XMLHttpRequest()
  const abort = () => xhr.abort()
  if (signal.aborted) throw new Error('已停止上传')
  xhr.open(method, url)
  headers.forEach((value, key) => xhr.setRequestHeader(key, value))
  signal.addEventListener('abort', abort, { once: true })
  try {
    await new Promise<void>((resolve, reject) => {
      xhr.upload.onprogress = event => upload.progress(Math.min(100, Math.floor(100 * event.loaded / upload.file.size)))
      xhr.upload.onload = () => upload.progress(100)
      xhr.onload = () => resolve()
      xhr.onabort = xhr.onerror = xhr.ontimeout = () => reject(new Error('上传中断'))
      xhr.send(upload.file)
    })
    if (signal.aborted || xhr.responseURL !== url.href) throw new Error('无法确认上传结果')
    return new Response(xhr.responseText, { status: xhr.status })
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

function params(query: Record<string, string | number>) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) search.set(key, String(value))
  return '?' + search
}

const resource = (item: ReleaseItem) => (item.status === 'draft' ? 'drafts/' : 'releases/') + item.id

function adminAuthorization(password: string) {
  // TextEncoder silently replaces unpaired surrogates instead of preserving the exact input.
  if (/\p{Cs}/u.test(password)) throw new Error('管理员密码包含无效字符')
  const bytes = new TextEncoder().encode('admin:' + password)
  const chunkSize = 16 * 1024
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return 'Basic ' + btoa(binary)
}

export function openSession(password: string, expired: () => void) {
  if (!secure) throw new Error('请通过 HTTPS 访问控制台')
  let authorization = adminAuthorization(password)
  const controller = new AbortController()
  function close() {
    authorization = ''
    controller.abort()
  }

  async function request<T>(path: string, write?: Write, cancel?: AbortSignal): Promise<T> {
    const headers = new Headers({ Authorization: authorization })
    if (write?.revision) headers.set('If-Match', '"' + write.revision + '"')
    if (write?.json) headers.set('Content-Type', 'application/json')
    if (write?.upload) {
      headers.set('Content-Type', 'application/octet-stream')
      if (write.upload.metadata) headers.set('X-Spark-Release-Metadata', encodeURIComponent(JSON.stringify(write.upload.metadata)))
    }
    const upload = write?.upload
    const deadline = requestDeadline(upload ? 30 * 60 * 1000 : 30_000, controller.signal, upload?.cancel ?? cancel)
    const url = '/v1/admin/' + path
    const method = write?.method ?? 'GET'
    try {
      const response = upload ? await sendFile(url, method, headers, deadline.signal, upload) : await fetch(url, {
        method, body: JSON.stringify(write?.json), headers,
        redirect: 'error', cache: 'no-store', mode: 'same-origin', credentials: 'omit',
        signal: deadline.signal,
      })
      if (response.status === 401) {
        if (authorization) expired()
        close()
        throw new AdminError(401, '管理员密码错误或中转未开启管理访问')
      }
      const data = await response.json()
      if (!response.ok) {
        const message = data.code === 'key_missing' || data.code === 'not_configured'
          ? '钉钉登录配置不完整，请刷新页面并检查登录设置。' : data.message
        throw new AdminError(response.status, serviceMessage(message, '操作未完成，请刷新后核对结果。'))
      }
      return data
    } catch (error) {
      if (error instanceof AdminError || cancel?.aborted) throw error
      const check = upload?.metadata ? '草稿' : '发布结果'
      if (upload?.cancel.aborted) throw new AdminError(0, '已停止上传，请重新加载并核对' + check)
      if (upload && deadline.timedOut) throw new AdminError(0, '上传超时，请重新加载并核对' + check)
      throw new AdminError(0, write ? '无法确认操作结果，请重新加载并核对后再操作' : '无法连接服务，请检查网络后重试')
    } finally { deadline.dispose() }
  }

  function channel(target: ReleaseChannel) {
    const root = 'desktop/' + target + '/'
    return {
      target,
      releases: (query: ReleaseQuery, signal?: AbortSignal) =>
        request<ReleaseState>(root + 'releases' + params(query), undefined, signal),
      detail: (id: string) => request<ReleaseDetail>(root + 'releases/' + id),
      saveDraft: (revision: string, file: File, metadata: ReleaseMetadata, events: UploadEvents, previousId?: string) =>
        request<ReleaseDetail>(root + (previousId ? 'drafts/' + previousId : 'drafts'), {
          method: previousId ? 'PUT' : 'POST', revision, upload: { file, metadata, ...events },
        }),
      edit: ({ item, revision }: ReleaseDetail, json: ReleaseMetadata) =>
        request<ReleaseDetail>(root + resource(item), { method: 'PATCH', revision, json }),
      remove: ({ item, revision }: ReleaseDetail) =>
        request<ReleaseState>(root + resource(item), { method: 'DELETE', revision }),
      publish: ({ item, revision }: ReleaseDetail) =>
        request<ReleaseState>(root + 'drafts/' + item.id + '/publish', { method: 'POST', revision }),
      withdraw: ({ item, revision }: ReleaseDetail) =>
        request<ReleaseState>(root + 'withdraw', { method: 'POST', revision, json: { id: item.id } }),
    }
  }

  return {
    close, channel,
    bundle: () => request<BundleState>('bundle'),
    publishBundle: (revision: string, file: File, events: UploadEvents) =>
      request<BundleState>('bundle', { method: 'POST', revision, upload: { file, ...events } }),
    publishInstaller: (revision: string, { file, version, target }: InstallerPreview, events: UploadEvents) =>
      request<BundleState>('installers/' + target + '/' + version, { method: 'POST', revision, upload: { file, ...events } }),
    withdrawInstaller: (revision: string, target: InstallerTarget, version: string) =>
      request<BundleState>('installers/' + target + '/' + version, { method: 'DELETE', revision }),
    accounts: (query: AccountQuery, signal?: AbortSignal) =>
      request<ReturnType<Accounts['list']>>('accounts' + params(query), undefined, signal),
    create: (json: Parameters<Accounts['create']>[0]) => request<Account>('accounts', { method: 'POST', json }),
    reset: ({ handle, revision }: Account, password: string) =>
      request<Account>('accounts/' + handle + '/password', { method: 'POST', revision, json: { password } }),
    toggle: ({ handle, revision, enabled }: Account) =>
      request<Account>('accounts/' + handle, { method: 'PATCH', revision, json: { enabled: !enabled } }),
    login: () => request<LoginState>('login'),
    saveLogin: (revision: string, json: Parameters<LoginSettings['save']>[0]) =>
      request<LoginState>('login', { method: 'PUT', revision, json }),
    official: (_query: object, signal: AbortSignal) => request<OfficialState>('official', undefined, signal),
    saveOfficial: (revision: string, key: string) =>
      request<OfficialState>('official', { method: 'PUT', revision, json: { key } }),
    audit: (query: AuditQuery, signal?: AbortSignal) => request<AuditPage>('audit' + params(query), undefined, signal),
  }
}

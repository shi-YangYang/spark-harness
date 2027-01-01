import { serviceMessage } from '../service-message.ts'
import { requestDeadline } from './requestDeadline.ts'

export class AdminError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type Options = {
  method: string; headers: Headers; body?: Blob | string; cancel?: AbortSignal
  progress?: (loaded: number) => void
}

// XHR exposes actual upload byte progress. The part's deadline is extended
// only on progress, then limits the wait for the relay's acknowledgement.
async function sendPart(path: string, { method, headers, body, progress }: Options,
  { signal, refresh }: ReturnType<typeof requestDeadline>) {
  const url = new URL(path, location.origin)
  const xhr = new XMLHttpRequest()
  const abort = () => xhr.abort()
  xhr.open(method, url)
  headers.forEach((value, key) => xhr.setRequestHeader(key, value))
  signal.addEventListener('abort', abort, { once: true })
  let sent = 0
  try {
    await new Promise<void>((resolve, reject) => {
      xhr.upload.onprogress = event => {
        if (event.loaded <= sent) return
        sent = event.loaded
        refresh()
        progress!(sent)
      }
      xhr.onload = () => resolve()
      xhr.onabort = xhr.onerror = xhr.ontimeout = () => reject(new Error('上传中断'))
      xhr.send(body)
    })
    if (signal.aborted || xhr.responseURL !== url.href) throw new Error('无法确认上传结果')
    return new Response(xhr.responseText, { status: xhr.status })
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export async function adminRequest<T>(path: string, options: Options, owner: AbortSignal): Promise<T> {
  const { method, headers, body, cancel } = options
  const deadline = requestDeadline(options.progress ? 90_000 : 30_000, owner, cancel)
  const url = '/v1/admin/' + path
  try {
    if (deadline.signal.aborted) throw new Error('已停止请求')
    const response = options.progress ? await sendPart(url, options, deadline) : await fetch(url, {
      method, body, headers, signal: deadline.signal, redirect: 'error', cache: 'no-store',
      mode: 'same-origin', credentials: 'omit',
    })
    if (response.status === 401) throw new AdminError(401, '管理员密码错误或中转未开启管理访问')
    if (!response.ok) {
      const data = await response.json().catch(() => null)
      const message = data?.code === 'key_missing' || data?.code === 'not_configured'
        ? '钉钉登录配置不完整，请刷新页面并检查登录设置。' : data?.message
      throw new AdminError(response.status, serviceMessage(message, '操作未完成，请刷新后核对结果。'))
    }
    return await response.json()
  } catch (error) {
    if (error instanceof AdminError || cancel?.aborted) throw error
    throw new AdminError(0, method === 'GET' ? '无法连接服务，请检查网络后重试' : '无法确认操作结果，请重新加载并核对后再操作')
  } finally { deadline.dispose() }
}

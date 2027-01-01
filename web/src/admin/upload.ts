import { UPLOAD_PART_BYTES, type UploadStatus } from '../../../src/shared/upload.ts'
import { requestDeadline } from './requestDeadline.ts'
import { AdminError, adminRequest } from './transport.ts'

export type Progress = {
  percent: number
  phase: 'preparing' | 'sending' | 'reconnecting' | 'processing' | 'checking'
  speed?: number
  seconds?: number
}
export type UploadEvents = { cancel: AbortSignal; progress(value: Progress): void }

const delays = [750, 1500, 3000, 6000, 12_000, 20_000]
const transient = (error: unknown) => error instanceof AdminError && [0, 408, 502, 503, 504].includes(error.status)

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    function stop() {
      window.clearTimeout(timer)
      reject(new Error('已停止上传'))
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
  })
}

// Read at most one part at a time. Neither the file name nor its modification
// time can prove that previously received bytes belong to this file.
async function fingerprint(file: File, signal: AbortSignal) {
  const hashes: string[] = []
  for (let offset = 0; offset < file.size; offset += UPLOAD_PART_BYTES) {
    if (signal.aborted) break
    const bytes = await file.slice(offset, offset + UPLOAD_PART_BYTES).arrayBuffer()
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    hashes.push(Array.from(digest, n => n.toString(16).padStart(2, '0')).join(''))
  }
  return hashes
}

function meter(total: number, progress: UploadEvents['progress'], initial: number) {
  let last = performance.now()
  let previous = initial
  let speed = 0
  return (sent: number) => {
    const now = performance.now()
    if (now - last >= 250 && sent > previous) {
      const rate = (sent - previous) * 1000 / (now - last)
      speed = speed ? 0.7 * speed + 0.3 * rate : rate
      last = now
      previous = sent
    }
    progress({
      phase: 'sending', percent: Math.min(99, Math.floor(100 * sent / total)),
      speed: speed || undefined, seconds: speed ? Math.max(1, Math.ceil((total - sent) / speed)) : undefined,
    })
  }
}

export async function sendFile<T>(path: string, method: string, headers: Headers,
  { file, cancel, progress }: UploadEvents & { file: File }, owner: AbortSignal): Promise<T> {
  const lifetime = requestDeadline(undefined, owner, cancel)
  const { signal } = lifetime
  const auth = new Headers({ Authorization: headers.get('Authorization')! })
  const partHeaders = new Headers(auth)
  partHeaders.set('Content-Type', 'application/octet-stream')
  const uncertain = () => new AdminError(0, (headers.has('X-Spark-Release-Metadata') ? '草稿保存结果' : '发布结果') +
    '未确认，请重新加载后核对')
  let id: string | undefined
  let submitted = false

  function check(status: UploadStatus<T>) {
    if (!status || !/^[a-f0-9-]{36}$/.test(status.id) || (id && status.id !== id) ||
        !Number.isSafeInteger(status.offset) || status.offset < 0 || status.offset > file.size ||
        (status.offset !== file.size && status.offset % UPLOAD_PART_BYTES !== 0) ||
        !['uploading', 'writing', 'processing', 'done'].includes(status.state)) throw uncertain()
    return status
  }
  async function read() {
    return check(await adminRequest<UploadStatus<T>>('uploads/' + id, { method: 'GET', headers: auth }, signal))
  }

  // Never repeat the publication itself. Only the exact upload's receipt can
  // turn a missed reply into success, even if another admin changed the list.
  async function confirm() {
    progress({ phase: 'checking', percent: 100 })
    for (const ms of [0, ...delays]) {
      if (ms) await pause(ms, signal)
      try {
        const status = await read()
        if (status.state === 'done' && status.offset === file.size && status.result) return status.result
        if (status.state !== 'processing') break
      } catch (error) {
        if (error instanceof AdminError && error.status === 401) throw error
        if (!transient(error) || signal.aborted) break
      }
    }
    throw uncertain()
  }

  try {
    const hashes = await fingerprint(file, signal).catch(() => {
      throw new AdminError(400, '无法读取文件，请重新选择')
    })
    const startHeaders = new Headers(headers)
    startHeaders.set('Content-Type', 'application/json')
    const body = JSON.stringify({ path, size: file.size, hashes })
    let offset = 0
    let failures = 0
    let track: ReturnType<typeof meter> | undefined
    while (offset < file.size) {
      if (failures) {
        if (failures > delays.length) throw new AdminError(0, '上传中断，网络恢复后请重新选择同一文件续传')
        progress({ phase: 'reconnecting', percent: Math.floor(100 * offset / file.size) })
        await pause(delays[failures - 1], signal)
      }
      try {
        if (!id || failures) {
          const status = id ? await read() : check(await adminRequest<UploadStatus<T>>('uploads', {
            method: 'POST', headers: startHeaders, body,
          }, signal))
          id = status.id
          if (status.state === 'writing') { failures++; continue }
          if (status.state !== 'uploading') {
            submitted = true
            return await confirm()
          }
          if (status.offset > offset) failures = 0
          offset = status.offset
          if (offset === file.size) break
          track = meter(file.size, progress, offset)
          track(offset)
        }
        const end = Math.min(offset + UPLOAD_PART_BYTES, file.size)
        const status = check(await adminRequest<UploadStatus<T>>('uploads/' + id + '/' + offset, {
          method: 'PUT', headers: partHeaders, body: file.slice(offset, end),
          progress: loaded => track!(offset + loaded),
        }, signal))
        if (status.offset < end) throw uncertain()
        offset = status.offset
        failures = 0
      } catch (error) {
        if (submitted || signal.aborted || !transient(error)) throw error
        failures++
      }
    }

    if (signal.aborted || !id) throw uncertain()
    submitted = true
    progress({ phase: 'processing', percent: 100 })
    headers.set('X-Spark-Upload-Id', id)
    try {
      return await adminRequest<T>(path, { method, headers }, signal)
    } catch (error) {
      if (signal.aborted || !transient(error) && !(error instanceof AdminError && [404, 500].includes(error.status))) throw error
      return await confirm()
    }
  } catch (error) {
    if (!cancel.aborted) throw error
    if (submitted) throw uncertain()
    // Navigation and refresh retain partial state. An explicit cancellation
    // may discard it, without another write attempt if connectivity is down.
    if (id && !owner.aborted && cancel.reason === 'stop') {
      void adminRequest('uploads/' + id, { method: 'DELETE', headers: auth }, owner).catch(() => {})
    }
    throw new AdminError(0, '已停止上传，请重新加载')
  } finally { lifetime.dispose() }
}

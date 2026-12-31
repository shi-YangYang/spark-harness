import { useEffect, useState } from 'react'
import { Button, StateDot, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WechatLoginView } from '../../../src/shared/studio.ts'
import { api, ApiError, type Team } from '../team.ts'

type Screen = WechatLoginView | {
  status: 'checking' | 'cancelling' | 'leaving' | 'unavailable' | 'locked' | 'retry'
}
type Scan = Extract<WechatLoginView, { attempt: string }> | { attempt: string; status?: never }
type Page = { state: Screen; act?: () => void; invalidImage?: () => void }
const checking: Screen = { status: 'checking' }
const labels: Record<Screen['status'], string> = {
  checking: '正在获取登录状态…',
  'signed-out': '未登录',
  pending: '已有扫码登录正在进行',
  starting: '正在获取二维码…',
  waiting: '请用手机微信扫码',
  scanned: '已扫码，请在手机上确认登录',
  connected: '已登录',
  expired: '二维码已过期',
  failed: '登录失败',
  disconnected: '微信连接已中断',
  cancelling: '正在取消登录…',
  leaving: '正在退出微信…',
  unavailable: '微信插件暂不可用',
  locked: '工作台登录已失效，请重新登录',
  retry: '暂时无法确认登录状态',
}

export function WechatTag({ client, wide }: { client: Team; wide: boolean }) {
  const connected = client.useValue(view => !view.issue && !!view.state?.wechatConnected)
  const label = connected ? labels.connected : labels['signed-out']
  return wide ? <Tag tone={connected ? 'success' : 'neutral'}>{label}</Tag>
    : <span role="img" aria-label={label}><StateDot state={connected ? 'done' : 'idle'} size={7} /></span>
}

function loginOwner({ state, sessionBlocked }: ReturnType<Team['snapshot']>) {
  if (state?.team && !sessionBlocked) return JSON.stringify([state.team.relay, state.team.user?.handle])
}

// Only the mounted view holds the attempt and image. A read can be
// superseded by cancel/logout, but mutations never overlap or replay on error.
function useLogin(client: Team) {
  const [page, setPage] = useState<Page>({ state: checking })
  useEffect(() => {
    const initial = client.snapshot()
    const owner = loginOwner(initial)
    // The first snapshot mounts a keyed login even for a local user without a team account.
    if (!owner) return
    let scan: Scan | undefined
    let current: Screen | undefined
    let request: AbortController | undefined
    let poll: number | undefined
    let expiry: number | undefined
    let writing: 'start' | 'end' | undefined
    let recheck = false
    let disposed = false
    let interrupted = !!initial.issue
    let connected = !!initial.state?.wechatConnected
    let connectionChecks = 0

    function pause() {
      window.clearTimeout(poll)
      if (!writing) request?.abort()
      current = undefined
    }
    // Keep the request ID even before the first phase is acknowledged, only in this mount.
    function remember(next?: Scan) {
      window.clearTimeout(expiry)
      scan = next
      if (next?.status === 'waiting') {
        expiry = window.setTimeout(() => {
          scan = undefined
          if (writing) return
          pause()
          show(checking)
          void load()
        }, next.expiresAt - Date.now())
      }
    }
    function abandon() {
      if (scan && loginOwner(client.snapshot()) === owner) {
        void api('wechatCancel', { attempt: scan.attempt }, AbortSignal.timeout(5000)).catch(() => {})
      }
      remember()
    }
    function show(state: Screen) {
      current = state
      setPage({
        state,
        act: () => { if (current === state) void load(state) },
        invalidImage() {
          if (current !== state) return
          pause()
          abandon()
          show({ status: 'failed' })
        },
      })
    }

    async function load(action?: Screen) {
      if (disposed || interrupted || document.hidden || writing || current?.status === 'locked') return
      window.clearTimeout(poll)
      request?.abort()
      const controller = request = new AbortController()
      const initialConnection = connected
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
      const read = !action || action.status === 'retry'
      const start = !read && !('attempt' in action) && action.status !== 'connected'
      if (action) {
        connectionChecks = 0
        writing = read ? undefined : start ? 'start' : 'end'
        show('attempt' in action ? { status: 'cancelling' }
          : action.status === 'connected' ? { status: 'leaving' } : checking)
      }
      try {
        if (start) remember({ attempt: crypto.randomUUID() })
        const attempt = scan?.attempt
        const phase = scan?.status
        const immediate = phase && scan !== current ? true : undefined
        const started = performance.now()
        const reply = read ? await api('wechatStatus', { attempt, phase, immediate }, signal)
          : 'attempt' in action ? await api('wechatCancel', { attempt: action.attempt }, signal)
            : action.status === 'connected' ? await api('wechatLogout', { revision: action.revision }, signal)
              : await api('wechatStart', { attempt }, signal)
        if (controller.signal.aborted || (recheck && !disposed)) return
        const state = reply.status === 'unchanged' ? scan : reply
        if (!state?.status) return show({ status: 'retry' })
        if (!immediate && 'attempt' in state && state.attempt === attempt && state.status === phase) {
          // Keep the image and its original expiry. An immediate repeat must not start a tight loop.
          poll = window.setTimeout(() => void load(), Math.max(0, 1200 - (performance.now() - started)))
          return
        }
        if (!('attempt' in state)) remember()
        else if (state.attempt !== scan?.attempt) {
          remember()
          if (!disposed) show({ status: 'retry' })
          return
        }
        if (disposed) return abandon()
        if (document.hidden) return
        if ('attempt' in state) {
          if (state.status === 'waiting' && state.expiresAt <= Date.now()) {
            remember()
            return show({ status: 'expired' })
          }
          remember(state)
        }
        // A rapid connect/disconnect may produce two identical offline snapshots.
        // Don't publish a login until the shared bit catches up; recheck only during this gap.
        if (state.status === 'connected' && !connected) {
          if (connectionChecks === 3) return show({ status: 'retry' })
          show(checking)
          if (!connectionChecks) window.dispatchEvent(new Event('spark:update'))
          poll = window.setTimeout(() => void load(), 500 * 3 ** connectionChecks++)
          return
        }
        connectionChecks = 0
        show(state)
        if ('attempt' in state || state.status === 'pending') {
          poll = window.setTimeout(() => void load(), state.status === 'pending' ? 2000 : 0)
        }
      } catch (error) {
        if (controller.signal.aborted) return
        // A host rejection is definitive; a transport error may have lost a successful receipt.
        if (start && error instanceof ApiError) remember()
        if (disposed) return abandon()
        if (error instanceof ApiError && ['locked', 'expired', 'forbidden', 'signed_out', 'session_changed'].includes(error.code)) {
          remember()
          return show({ status: 'locked' })
        }
        if (recheck) return
        show({ status: error instanceof ApiError && error.code === 'wechat_unavailable' ? 'unavailable' : 'retry' })
      } finally {
        if (request === controller) {
          request = undefined
          writing = undefined
          // An in-flight mutation must finish, but its response can predate an invalidation.
          if (recheck || (initialConnection !== connected && connected !== (current?.status === 'connected'))) {
            recheck = false
            void load()
          }
        }
      }
    }
    function visibility() {
      if (interrupted || current?.status === 'locked') return
      if (!document.hidden) return void load()
      connectionChecks = 0
      pause()
      show(checking)
    }
    // The host checks an established session and publishes only its connected bit.
    // Only the originating view waits for private scan progress.
    const unsubscribe = client.subscribe(() => {
      const view = client.snapshot()
      const changedOwner = loginOwner(view) !== owner
      if (changedOwner) remember()
      const next = !!view.state?.wechatConnected
      const unavailable = changedOwner || !!view.issue
      if (interrupted !== unavailable) {
        interrupted = unavailable
        connected = next
        if (current?.status === 'locked') return
        if (!interrupted) return void load()
        // Drop the image and its phase. Resume with a fresh read, even if a write is still settling.
        pause()
        if (scan) remember({ attempt: scan.attempt })
        recheck = !!writing
        connectionChecks = 0
        setPage({ state: checking })
        return
      }
      if (interrupted || connected === next) return
      connected = next
      // Invalidate an older read even when a rapid login/logout leaves the visible label unchanged.
      if (request || next !== (current?.status === 'connected')) {
        if (!next && current?.status === 'connected') show(checking)
        void load()
      }
    })
    document.addEventListener('visibilitychange', visibility)
    void load()
    return () => {
      disposed = true
      unsubscribe()
      document.removeEventListener('visibilitychange', visibility)
      pause()
      if (!writing) abandon()
      // An in-flight start may already be accepted. Cancel after it settles, not before it arrives.
      else if (writing !== 'start') remember()
    }
  }, [client])
  return page
}

function Login({ client }: { client: Team }) {
  const { state, act, invalidImage } = useLogin(client)
  const interrupted = client.useValue(view => !!view.issue)
  if (interrupted) return <span role="status">工作台连接已中断</span>
  const { status } = state
  const start = status === 'signed-out' || status === 'expired' || status === 'failed' || status === 'disconnected'
  const action = start ? status === 'signed-out' ? '扫码登录' : '重新扫码'
    : 'attempt' in state ? '取消登录' : status === 'connected' ? '退出登录' : status === 'retry' ? '重试' : undefined
  const error = status === 'failed' || status === 'disconnected' || status === 'unavailable' || status === 'retry' || status === 'locked'
  return <div className="spark-stack spark-wechat">
    <div className="spark-row">
      <StateDot state={error ? 'error' : status === 'connected' ? 'done' : status === 'signed-out' ? 'idle'
        : status === 'expired' || status === 'waiting' ? 'warning' : 'ongoing'} />
      <span className="spark-grow" role={error ? 'alert' : 'status'}>
        {labels[status]}{state.status === 'connected' && state.displayName && <> · <bdi>{state.displayName}</bdi></>}
      </span>
      {action && <Button variant={start ? 'primary' : 'outline'} onClick={act}>{action}</Button>}
    </div>
    {state.status === 'waiting' && <>
      <img src={'data:image/png;base64,' + state.qrPng} draggable={false} alt="微信登录二维码" onError={invalidImage} />
      <small className="spark-subtle">当前模型可看到微信查询结果。开启「完全权限」后，助手会直接执行你要求的操作，包括拆红包、收款和退回转账，不再逐项确认。</small>
    </>}
  </div>
}

export function Wechat({ client }: { client: Team }) {
  const owner = client.useValue(loginOwner)
  return <Login key={owner} client={client} />
}

export function WechatPanel({ client }: { client: Team }) {
  return <section className="spark-wechat-panel spark-scroll" aria-label="微信">
    <div className="spark-stack">
      <h1>微信</h1>
      <Wechat client={client} />
    </div>
  </section>
}

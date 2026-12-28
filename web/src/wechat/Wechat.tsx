import { useEffect, useState } from 'react'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WechatLoginView } from '../../../src/shared/studio.ts'
import { api, ApiError, type Team } from '../team.ts'

type Screen = WechatLoginView | {
  status: 'checking' | 'cancelling' | 'leaving' | 'unavailable' | 'locked' | 'retry'
}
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
  cancelling: '正在取消登录…',
  leaving: '正在退出微信…',
  unavailable: '微信插件暂不可用',
  locked: '工作台登录已失效，请重新登录',
  retry: '暂时无法确认登录状态',
}

// Only the mounted view holds the attempt and image. A read can be
// superseded by cancel/logout, but mutations never overlap or replay on error.
function useLogin(client: Team) {
  const [page, setPage] = useState<Page>({ state: checking })
  useEffect(() => {
    let attempt: string | undefined
    let current: Screen | undefined
    let request: AbortController | undefined
    let poll: number | undefined
    let expiry: number | undefined
    let writing = false
    let disposed = false

    function pause() {
      window.clearTimeout(poll)
      window.clearTimeout(expiry)
      if (!writing) request?.abort()
      current = undefined
    }
    function abandon() {
      if (attempt && !client.snapshot().issue) {
        void api('wechatCancel', { attempt }, AbortSignal.timeout(5000)).catch(() => {})
      }
      attempt = undefined
    }
    function show(state: Screen) {
      window.clearTimeout(expiry)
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
      if (state.status === 'waiting') {
        expiry = window.setTimeout(() => {
          pause()
          show(checking)
          void load()
        }, state.expiresAt - Date.now())
      }
    }

    async function load(action?: Screen) {
      if (disposed || document.hidden || writing || current?.status === 'locked') return
      window.clearTimeout(poll)
      request?.abort()
      const controller = request = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
      if (action) {
        writing = action.status !== 'retry'
        show('attempt' in action ? { status: 'cancelling' }
          : action.status === 'connected' ? { status: 'leaving' } : checking)
      }
      try {
        const read = !action || action.status === 'retry'
        const state = read ? await api('wechatStatus', { attempt }, signal)
          : 'attempt' in action ? await api('wechatCancel', { attempt: action.attempt }, signal)
            : action.status === 'connected' ? await api('wechatLogout', { revision: action.revision }, signal)
              : await api('wechatStart', {}, signal)
        if (controller.signal.aborted) return
        if (!read && state.status === 'starting') attempt = state.attempt
        if (!('attempt' in state)) attempt = undefined
        if (disposed) return abandon()
        if (document.hidden) return
        if ('attempt' in state && state.attempt !== attempt) return show({ status: 'retry' })
        if (state.status === 'waiting' && state.expiresAt <= Date.now()) return show({ status: 'expired' })
        show(state)
        const delay = state.status === 'connected' ? 12_000 : state.status === 'pending' ? 2000
          : 'attempt' in state ? read ? 1200 : 0 : undefined
        if (delay !== undefined) poll = window.setTimeout(() => void load(), delay)
      } catch (error) {
        if (controller.signal.aborted || disposed) return
        if (error instanceof ApiError && ['locked', 'expired', 'forbidden', 'signed_out', 'session_changed'].includes(error.code)) {
          attempt = undefined
          return show({ status: 'locked' })
        }
        show({ status: error instanceof ApiError && error.code === 'wechat_unavailable' ? 'unavailable' : 'retry' })
      } finally {
        if (request === controller) writing = false
      }
    }
    function visibility() {
      if (current?.status === 'locked') return
      if (!document.hidden) return void load()
      pause()
      show(checking)
    }
    document.addEventListener('visibilitychange', visibility)
    void load()
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', visibility)
      pause()
      if (!writing) abandon()
    }
  }, [client])
  return page
}

function Login({ client }: { client: Team }) {
  const { state, act, invalidImage } = useLogin(client)
  const { status } = state
  const start = status === 'signed-out' || status === 'expired' || status === 'failed'
  const action = start ? status === 'signed-out' ? '扫码登录' : '重新扫码'
    : 'attempt' in state ? '取消登录' : status === 'connected' ? '退出登录' : status === 'retry' ? '重试' : undefined
  const error = status === 'failed' || status === 'unavailable' || status === 'retry' || status === 'locked'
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
      <small className="spark-subtle">查询结果发送给当前模型，完全权限下可直接发送消息和附件。</small>
    </>}
  </div>
}

export function Wechat({ client }: { client: Team }) {
  const issue = client.useValue(view => view.issue)
  const owner = client.useValue(view => view.state?.team?.user?.handle)
  return issue ? <span role="status">工作台连接已中断</span> : <Login key={owner} client={client} />
}

export function WechatPanel({ client }: { client: Team }) {
  return <section className="spark-wechat-panel spark-scroll" aria-label="微信">
    <div className="spark-stack">
      <h1>微信</h1>
      <Wechat client={client} />
    </div>
  </section>
}

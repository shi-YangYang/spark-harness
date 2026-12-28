import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamMemberPage, User } from '../../../src/shared/team.ts'
import { api, describe } from '../team.ts'
import { DirectoryRows, DirectorySearch } from './DirectoryControls.tsx'
import { FriendAvatar, Identity } from './FriendIdentity.tsx'

const limit = 30

export function CompanyDirectory({ revision, online, action }: {
  revision: string; online: boolean; action: (member: User) => ReactNode
}) {
  const search = useRef<HTMLInputElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<TeamMemberPage | string>()
  const q = query.trim()

  // Contacts is already keyed by relay and account. Invalidate the displayed page
  // before paint on any further change, even if the previous read is still in flight.
  useLayoutEffect(() => {
    setResult(undefined)
    if (!online) return
    const stop = new AbortController()
    const timer = window.setTimeout(async () => {
      const timeout = AbortSignal.timeout(12_000)
      try {
        const data = await api('teamMembers', { q, page, limit }, AbortSignal.any([stop.signal, timeout]))
        if (stop.signal.aborted) return
        const last = Math.max(1, Math.ceil(data.total / limit))
        if (page > last) setPage(last)
        else setResult(data)
      } catch (error) {
        if (!stop.signal.aborted) setResult(timeout.aborted ? '读取团队成员超时' : describe(error))
      }
    }, q ? 180 : 0)
    return () => {
      window.clearTimeout(timer)
      stop.abort()
    }
  }, [revision, online, q, page, attempt])

  const pages = result && typeof result !== 'string' ? Math.ceil(result.total / limit) : 0
  function go(next: number) {
    search.current?.focus()
    setPage(next)
  }

  return <section className="spark-stack spark-directory spark-members" aria-label="团队成员">
    <div className="spark-row spark-contact-controls">
      <DirectorySearch search={search} rows={rows} label="搜索团队成员" placeholder="搜索姓名或 @账号"
        maxLength={64} query={query} onQuery={value => {
          setQuery(value)
          if (value.trim() !== q) setPage(1)
        }} />
    </div>
    <DirectoryRows search={search} rows={rows}>
      {!online ? <span className="spark-subtle" role="status">重新连接后显示团队成员</span>
        : typeof result === 'string' ? <div className="spark-stack spark-search-result">
          <span role="alert" className="spark-error">{result}</span>
          <Button variant="outline" onClick={() => { search.current?.focus(); setAttempt(n => n + 1) }}>重试</Button>
        </div>
          : !result ? <div role="status"><StateDot state="ongoing" /> 正在查找团队成员</div>
            : !result.items.length ? <span role="status" className="spark-subtle">
              {q ? '没有找到团队成员' : '同事用钉钉登录后，会显示在这里。'}
            </span>
              : result.items.map(user => <div className="spark-row spark-member" key={user.handle}
                role="group" aria-label={'@' + user.handle}>
                <FriendAvatar user={user} />
                <Identity user={user} compact />
                {action(user)}
              </div>)}
    </DirectoryRows>
    {pages > 1 && <div className="spark-row spark-member-pages">
      <Button size="sm" disabled={page === 1} onClick={() => go(page - 1)}>上一页</Button>
      <span role="status" className="spark-subtle">{page} / {pages}</span>
      <Button size="sm" disabled={page === pages} onClick={() => go(page + 1)}>下一页</Button>
    </div>}
  </section>
}

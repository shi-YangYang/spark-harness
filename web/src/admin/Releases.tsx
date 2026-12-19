import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReleaseItem, ReleaseQuery, ReleaseState } from '../../../src/relay/releases.ts'
import { type AdminAPI, allReleases, channelDetails, channelNames, type ReleaseAPI, type ReleaseChannel } from './api.ts'
import {
  Badge, Empty, Feedback, Filter, type Filters, Notice, PageHeader, Pager, Search, size, time, Toolbar, useData,
} from './controls.tsx'
import { Icon } from './icons.tsx'
import { ReleaseDrawer, statuses } from './ReleaseDrawer.tsx'

function Distribution({ state, inspect, loading }: {
  state: ReleaseState; inspect(id: string): void; loading: boolean
}) {
  const { active, history, floor } = state
  // A deleted latest release must not turn an older, superseded record into a paused release.
  const last = history[0]
  const paused = !active && last?.version === floor && last.withdrawnAt === null
  const version = active ?? (paused ? last : null)
  return <section className="distribution panel" aria-label="当前分发">
    <div className={'signal' + (active ? ' live' : '')}><Icon name="broadcast" size={27} /></div>
    <div className="current">
      <div className="line">
        <h2>当前分发</h2>
        {version && <Badge tone={active ? 'active' : 'paused'}>{active ? '分发中' : '已暂停'}</Badge>}
      </div>
      {version ? <>
        <strong className="current-version">{version.version}</strong>
        <p className="excerpt">{paused ? '请检查更新包是否完整，或撤回此版本。' : version.notes}</p>
      </> : <p>{floor ? '暂无分发中的版本。下一版本号须高于 ' + floor + '。' : '暂无分发中的版本'}</p>}
    </div>
    {version && <>
      <dl className="summary">
        <div><dt>更新包大小</dt><dd>{size(version.size)}</dd></div>
        <div><dt>发布时间</dt><dd>{time(version.publishedAt).slice(0, 16)}</dd></div>
      </dl>
      <button disabled={loading} onClick={() => inspect(version.id)}>查看详情<Icon name="right" size={15} /></button>
    </>}
  </section>
}

// A slow refresh can remove the row after the drawer has already returned focus.
function trackDetailFocus(button: HTMLButtonElement | null) {
  return () => {
    if (button === document.activeElement) document.querySelector<HTMLElement>('main h1')?.focus()
  }
}

function Records({ items, inspect, loading }: {
  items: ReleaseItem[]; inspect(id: string): void; loading: boolean
}) {
  return <table className="releases">
    <thead><tr>
      <th>版本号</th><th>内部标题与更新说明</th><th>状态</th><th>大小</th><th>更新时间</th><th>操作</th>
    </tr></thead>
    <tbody>{items.map(item =>
      <tr key={item.version} onClick={event => {
        const clickedButton = event.target instanceof Element && event.target.closest('button')
        if (!loading && (clickedButton || !window.getSelection()?.toString())) {
          event.currentTarget.querySelector('button')?.focus()
          inspect(item.id)
        }
      }}>
        <td><strong>{item.version}</strong></td>
        <td>
          {item.title && <strong className="truncate">{item.title}</strong>}
          <span className={'truncate' + (item.title ? ' secondary' : '')}>{item.notes}</span>
        </td>
        <td><Badge tone={item.status}>{statuses[item.status]}</Badge></td>
        <td>{size(item.size)}</td>
        <td><time title={time(item.updatedAt)}>{time(item.updatedAt).slice(0, 16)}</time></td>
        <td><button ref={trackDetailFocus} className="plain details-button" aria-label={'查看 ' + item.version + ' 详情'}
          aria-disabled={loading} tabIndex={loading ? -1 : undefined}>详情<Icon name="right" size={15} /></button></td>
      </tr>)}</tbody>
  </table>
}

export function useArchive() {
  const [target, select] = useState<ReleaseChannel>('workbench')
  const queries = {
    workbench: useRef(allReleases),
    'darwin-arm64': useRef(allReleases),
    'win32-x64': useRef(allReleases),
  }
  return { target, select, filters: queries[target] }
}

export function Releases({ api, back, view }: { api: AdminAPI; back(): void; view: ReturnType<typeof useArchive> }) {
  const { target, select, filters } = view
  const channel = useMemo(() => api.channel(target), [api, target])
  const previous = useRef(target)
  useEffect(() => {
    if (previous.current !== target) document.querySelector<HTMLButtonElement>('.channels [aria-pressed=true]')?.focus()
    previous.current = target
  }, [target])
  // A channel change must discard drafts, pending files and optimistic locks.
  return <Catalog key={target} api={channel} select={select} back={back} filters={filters} />
}

function Catalog({ api, select, back, filters }: {
  api: ReleaseAPI; select(target: ReleaseChannel): void; back(): void; filters: Filters<ReleaseQuery>
}) {
  const { data, query, loading, refresh, notice, error } = useData(api.releases, allReleases, { filters })
  const [drawer, setDrawer] = useState<{ state: ReleaseState; id?: string }>()
  const inspect = (id?: string) => { if (data && !loading && !error) setDrawer({ state: data, id }) }
  const filtered = !!query.q || query.status !== 'all' || query.page > 1
  const full = data && data.draftCount >= data.maxDrafts
  const reload = () => refresh()

  return <>
    <PageHeader title="历史版本管理" reload={reload} loading={loading}>
      <button className="primary" onClick={() => inspect()} disabled={loading || !!error || !data || full}>
        <Icon name="plus" />新建版本
      </button>
    </PageHeader>
    <div className="channels">
      <button className="plain" onClick={back}><Icon name="left" size={16} />返回版本管理</button>
      <div role="group" aria-label="更新通道">
        {(Object.keys(channelNames) as ReleaseChannel[]).map(target =>
          <button key={target} aria-pressed={target === api.target} disabled={!!drawer}
            onClick={() => select(target)}>{channelNames[target]}</button>)}
      </div>
      <small>{channelDetails[api.target]}</small>
    </div>
    <Feedback error={error} notice={notice} reload={reload} />
    {loading && !data && <p role="status">正在读取版本…</p>}
    {!error && data && <>
      {full && <Notice>已达到 {data.maxDrafts} 份草稿上限，请发布或删除草稿后再新建。</Notice>}
      <Distribution state={data} inspect={inspect} loading={loading} />
      <section className="panel" aria-label="版本记录" aria-busy={loading}>
        <Toolbar title="版本记录" total={data.total} loading={loading}
          reset={filtered ? () => refresh(allReleases) : undefined}>
          <Search label="搜索版本、标题或说明" value={query.q} change={q => refresh({ q, page: 1 })} />
          <Filter label="版本状态" options={{ all: '全部状态', ...statuses }} value={query.status}
            change={status => refresh({ status, page: 1 })} />
        </Toolbar>
        {data.items.length ? <Records items={data.items} inspect={inspect} loading={loading} />
          : filtered ? <Empty name="search" title="没有匹配的版本" /> : <Empty name="package" title="还没有版本记录">
            <p>单通道更新先保存为草稿，再确认发布。</p>
          </Empty>}
        <Pager data={data} loading={loading} change={page => refresh({ page })} />
      </section>
    </>}
    {drawer && <ReleaseDrawer {...drawer} api={api} close={() => setDrawer(undefined)}
      saved={created => refresh(created ? allReleases : {})}
      finish={message => {
        setDrawer(undefined)
        refresh({}, message)
      }} />}
  </>
}

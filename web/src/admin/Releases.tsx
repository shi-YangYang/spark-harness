import { useMemo, useState } from 'react'
import type { ReleaseItem, ReleaseState } from '../../../src/relay/releases.ts'
import { type AdminAPI, allReleases, channelDetails, channelNames, type ReleaseAPI, type ReleaseChannel } from './api.ts'
import { Badge, Empty, Feedback, Filter, Notice, PageHeader, Pager, Search, size, time, useData } from './controls.tsx'
import { Icon } from './icons.tsx'
import { ReleaseDrawer, statuses } from './ReleaseDrawer.tsx'

function Distribution({ state, inspect, loading }: {
  state: ReleaseState; inspect(id: string): void; loading: boolean
}) {
  const { active, history, configured, floor } = state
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
        <p className="excerpt">{paused ? '请检查发行公钥和更新包，或撤回此版本。' : version.notes}</p>
      </> : <p>{floor ? '暂无分发中的版本。下一版本号须高于 ' + floor + '。' : '暂无分发中的版本'}</p>}
    </div>
    {version ? <>
      <dl className="summary">
        <div><dt>更新包大小</dt><dd>{size(version.size)}</dd></div>
        <div><dt>发布时间</dt><dd>{time(version.publishedAt).slice(0, 16)}</dd></div>
      </dl>
      <button disabled={loading} onClick={() => inspect(version.id)}>查看详情<Icon name="right" size={15} /></button>
    </> : configured && <span className="signature"><Icon name="shield" size={17} />已配置发行公钥</span>}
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

export function Releases({ api, seed }: { api: AdminAPI; seed?: ReleaseState }) {
  const [current, select] = useState<{ target: ReleaseChannel; seed?: ReleaseState }>({ target: 'workbench', seed })
  const channel = useMemo(() => api.channel(current.target), [api, current.target])
  // Each channel owns its queries, drafts and optimistic lock. Never reuse the initial snapshot on return.
  return <Catalog key={current.target} api={channel} seed={current.seed} select={target => select({ target })} />
}

function Catalog({ api, seed, select }: { api: ReleaseAPI; seed?: ReleaseState; select(target: ReleaseChannel): void }) {
  const { data, query, loading, refresh, notice, error } = useData(api.releases, allReleases, seed)
  const [drawer, setDrawer] = useState<{ state: ReleaseState; id?: string }>()
  const inspect = (id?: string) => { if (data) setDrawer({ state: data, id }) }
  const filtered = !!query.q.trim() || query.status !== 'all' || query.page > 1
  const full = data && data.draftCount >= data.maxDrafts
  const reload = () => refresh()

  return <>
    <PageHeader title="版本管理" reload={reload} loading={loading}>
      <button className="primary" onClick={() => inspect()} disabled={loading || !!error || !data?.configured || full}>
        <Icon name="plus" />新建版本
      </button>
    </PageHeader>
    <div className="channels">
      <div role="group" aria-label="更新通道">
        {(Object.keys(channelNames) as ReleaseChannel[]).map(target =>
          <button key={target} aria-pressed={target === api.target} disabled={!!drawer}
            onClick={() => select(target)}>{channelNames[target]}</button>)}
      </div>
      <small>{channelDetails[api.target]}</small>
    </div>
    <Feedback error={error} notice={notice} reload={reload} />
    {!error && data && <>
      {!data.configured && <Notice>尚未配置发行公钥，请在中转设置 SPARK_UPDATE_PUBLIC_KEY 后再上传或发布版本。</Notice>}
      {full && <Notice>已达到 {data.maxDrafts} 份草稿上限，请发布或删除草稿后再新建。</Notice>}
      <Distribution state={data} inspect={inspect} loading={loading} />
      <section className="panel" aria-label="版本记录" aria-busy={loading}>
        <div className="toolbar">
          <h2>版本记录</h2>
          <Search label="搜索版本、标题或说明" value={query.q} change={q => refresh({ q, page: 1 })} />
          <Filter label="版本状态" options={{ all: '全部状态', ...statuses }} value={query.status}
            change={status => refresh({ status, page: 1 })} />
        </div>
        {data.items.length ? <Records items={data.items} inspect={inspect} loading={loading} />
          : filtered ? <Empty name="search" title="没有匹配的版本">
            <button onClick={() => refresh(allReleases)}>清除筛选</button>
          </Empty> : <Empty name="package" title="还没有版本记录">
            <p>{data.configured ? '新建版本并上传已签名的 .spark 更新包，先保存草稿，再确认发布。'
              : '配置发行公钥后，即可上传已签名的 .spark 更新包。'}</p>
          </Empty>}
        <Pager data={data} loading={loading} change={page => refresh({ page })} />
      </section>
    </>}
    {drawer && <ReleaseDrawer {...drawer} api={api} close={() => setDrawer(undefined)}
      saved={created => refresh(created ? allReleases : {})}
      finish={message => {
        setDrawer(undefined)
        refresh({ page: 1 }, message)
      }} />}
  </>
}

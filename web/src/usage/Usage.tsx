import { type Ref, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Button, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular,
  IconDownloadOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular, Input, SegmentedControl,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { UsageQuery, UsageReport, UsageRequest, UsageRow } from '../../../src/shared/studio.ts'
import { cacheHitRate, inputTokens, totalTokens } from '../../../src/plugins/vendor/token/shared/model.ts'
import { api, describe } from '../team.ts'
import { Activity } from './Activity.tsx'
import { exportUsage } from './usageCsv.ts'

const windows = [[1, '今天'], [7, '近 7 天'], [30, '近 30 天'], [0, '全部']] as const
const measures = [
  ['uncachedInputTokens', '未缓存输入'], ['cacheReadTokens', '缓存读取'],
  ['cacheWriteTokens', '缓存写入'], ['outputTokens', '输出'],
] as const
const views = [
  { value: 'models', label: '按模型' }, { value: 'sessions', label: '按会话' },
  { value: 'days', label: '按时间' }, { value: 'recent', label: '请求明细' },
] as const
type Detail = UsageRow | UsageRequest

const count = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 }).format
const timestamp = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false }).format

function cost(row: Detail) {
  const price = row.costUsd
  if (price === null) return 'requests' in row && !row.requests ? '—' : '未定价'
  const amount = price > 0 && price < 0.000001 ? '< $0.000001' : '$' + price.toFixed(price < 0.01 && price > 0 ? 6 : 2)
  return 'unpriced' in row && row.unpriced ? amount + ' *' : amount
}

function Summary({ report }: { report: UsageReport }) {
  const { totals, sessions, pricingDate } = report
  return <div className="spark-usage-summary">
    <div className="spark-usage-stats">
      <strong>{count(totalTokens(totals))} Token</strong>
      <span>{count(totals.requests)} 次请求 · {count(sessions.length)} 个会话</span>
      <span>缓存命中率 <b>{inputTokens(totals) ? percent(cacheHitRate(totals)) : '—'}</b></span>
      <span>预估费用 (USD) <b>{cost(totals)}</b></span>
    </div>
    <dl className="spark-usage-measures">
      {measures.map(([key, label]) => <div key={key}>
        <dt>{label}</dt>
        <dd>{count(totals[key])}</dd>
      </div>)}
    </dl>
    {totals.costUsd !== null && <div className="spark-subtle">
      {totals.unpriced > 0 && '* ' + count(totals.unpriced) + ' 次请求未定价，不计入费用。'}
      按 {pricingDate} 单价估算，实际费用以服务商账单为准。
    </div>}
  </div>
}

function UsageLine({ row, maximum, onRequests, requestRef }: {
  row: Detail; maximum: number; onRequests?: (label: string) => void; requestRef?: Ref<HTMLButtonElement>
}) {
  const total = totalTokens(row)
  const grouped = 'label' in row
  return <li className="spark-usage-line">
    <div className="spark-usage-label">
      <b>{grouped ? row.label : row.model}</b>
      {grouped && onRequests
        ? <Button ref={requestRef} size="sm" className="spark-subtle spark-usage-open" title="查看请求明细"
          aria-label={'查看 ' + row.label + ' 的请求明细'} aria-description={count(row.requests) + ' 次请求'}
          onClick={() => onRequests(row.label)}>
          {count(row.requests)} 次请求<IconChevronRightOutlineRegular size={13} />
        </Button>
        : <span className="spark-subtle">{grouped ? count(row.requests) + ' 次请求' : timestamp(row.time)}</span>}
      {grouped && <div aria-hidden="true"><i style={{ width: (maximum ? total * 100 / maximum : 0) + '%' }} /></div>}
    </div>
    <span data-label="Token 合计">{count(total)}</span>
    {measures.map(([key, label]) => <span key={key} data-label={label}>{count(row[key])}</span>)}
    <span data-label="预估费用">{cost(row)}</span>
    {!grouped && <div className="spark-usage-timing spark-subtle">
      <span>{row.session}</span>
      <span>首字延迟 {row.firstToken === null ? '—' : count(row.firstToken) + ' ms'}</span>
      <span>速度 {row.speed === null ? '—' : count(row.speed) + ' Token/s'}</span>
    </div>}
  </li>
}

const pageSize = 12
type View = typeof views[number]['value']
type Order = 'latest' | 'tokens' | 'requests' | 'cost'
type GroupOrigin = { view: 'models' | 'sessions'; text: string; order: Order; page: number }
type Search = { text: string; origin?: GroupOrigin }
const emptySearch: Search = { text: '' }

function matchingRows(rows: readonly Detail[], { text, origin }: Search) {
  const term = text.trim().toLowerCase()
  return !term ? rows : rows.filter(row => {
    if ('label' in row) return row.label.toLowerCase().includes(term)
    if (origin) return (origin.view === 'models' ? row.model : row.session) === text
    return row.model.toLowerCase().includes(term) || row.session.toLowerCase().includes(term)
  })
}

function rankedRows(rows: readonly Detail[], order: Order) {
  // Keep the chronological report intact for the default view and CSV export.
  if (order === 'latest') return rows
  return [...rows].sort((a, b) => {
    if (order === 'cost') {
      if (a.costUsd === null || b.costUsd === null) return Number(a.costUsd === null) - Number(b.costUsd === null)
      return b.costUsd - a.costUsd
    }
    if (order === 'requests' && 'requests' in a && 'requests' in b) return b.requests - a.requests
    return totalTokens(b) - totalTokens(a)
  })
}

function Breakdown({ report, days }: { report?: UsageReport; days: UsageQuery['days'] }) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const groupButton = useRef<HTMLButtonElement>(null)
  const focus = useRef<'search' | 'page' | null>(null)
  const [view, setView] = useState<View>('models')
  const [search, setSearch] = useState(emptySearch)
  const [sort, setSort] = useState<Order>()
  const [position, setPosition] = useState<{ page: number; target?: string }>({ page: 0 })
  const { origin } = search
  const today = days === 1
  const group = view === 'models' || view === 'sessions'
  const order = sort ?? (group ? 'tokens' : 'latest')
  const source = (view === 'days' && today ? report?.hours : report?.[view]) ?? []
  const ranked = useMemo(() => rankedRows(source, order), [source, order])
  const rows = useMemo(() => matchingRows(ranked, search), [ranked, search])
  const maximum = useMemo(() => view === 'recent' ? 0 : source.reduce((max, row) =>
    Math.max(max, totalTokens(row)), 0), [source, view])
  const pages = Math.ceil(rows.length / pageSize)
  // A refresh can move a group to another page or remove it altogether.
  const targetIndex = position.target ? rows.findIndex(row => 'label' in row && row.label === position.target) : -1
  const page = targetIndex >= 0 ? Math.floor(targetIndex / pageSize) : Math.min(position.page, Math.max(0, pages - 1))
  useEffect(() => {
    setSearch(emptySearch)
    setSort(undefined)
    setPosition({ page: 0 })
  }, [days])
  // Loading isn't an empty result. Only a completed report can shrink the saved page.
  useEffect(() => {
    if (report && (position.target || page !== position.page)) setPosition({ page })
  }, [report, page, position])
  useLayoutEffect(() => {
    if (position.target) {
      const target = groupButton.current ?? input.current
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'center' })
      return
    }
    if (!focus.current) return
    if (focus.current === 'search') {
      input.current?.focus({ preventScroll: true })
      input.current?.select()
    } else list.current?.focus({ preventScroll: true })
    root.current?.scrollIntoView({ block: 'start' })
    focus.current = null
  }, [view, page, position.target])
  if (!report?.totals.requests) return null
  const label = { models: '模型', sessions: '会话', days: today ? '小时' : '日期', recent: '模型 / 请求时间' }[view]
  const placeholder = view === 'recent' ? '搜索模型或会话' : '搜索' + label

  function setFilter(next: Search) {
    setSearch(next)
    setPosition({ page: 0 })
  }
  function clear() {
    setFilter(emptySearch)
    input.current?.focus()
  }
  function changeView(next: View, filter = emptySearch) {
    setView(next)
    setSort(undefined)
    setFilter(filter)
  }
  const openRequests = group ? (text: string) => {
    focus.current = 'search'
    changeView('recent', { text, origin: { view, text: search.text, order, page } })
  } : undefined
  function returnToGroup(origin: GroupOrigin) {
    setView(origin.view)
    setSearch({ text: origin.text })
    setSort(origin.order)
    setPosition({ page: origin.page, target: search.text })
  }
  function goTo(next: number) {
    focus.current = 'page'
    setPosition({ page: next })
  }

  return <div ref={root} className="spark-usage-breakdown">
    <div className="spark-row spark-usage-tools">
      <SegmentedControl id={id} label="统计维度" options={views} value={view} onChange={changeView} />
      <div className="spark-row spark-usage-controls">
        {view !== 'days' && <div className="spark-usage-search">
          <Input ref={input} icon={<IconSearchOutlineRegular size={16} />} placeholder={placeholder} aria-label={placeholder}
            autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
            value={search.text} onChange={event => setFilter({ text: event.currentTarget.value })}
            onKeyDown={event => {
              if (event.key !== 'Escape' || !search.text || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              event.preventDefault()
              clear()
            }} />
          {search.text && <Button size="sm" aria-label="清空搜索" title="清空搜索" onClick={clear}>
            <IconCloseOutlineRegular size={16} />
          </Button>}
        </div>}
        <select aria-label="明细排序" value={order} onChange={event => {
          setSort(event.currentTarget.value as Order)
          setPosition({ page: 0 })
        }}>
          {!group && <option value="latest">最新优先</option>}
          <option value="tokens">Token 最多</option>
          {view !== 'recent' && <option value="requests">请求最多</option>}
          <option value="cost">预估费用最高</option>
        </select>
      </div>
    </div>
    <div role="tabpanel" aria-labelledby={id + '-' + view} id={id + '-' + view + '-panel'}>
      <div className="spark-row spark-usage-match spark-subtle">
        {origin && <Button size="sm" icon={<IconChevronLeftOutlineRegular size={16} />}
          onClick={() => returnToGroup(origin)}>
          {origin.view === 'models' ? '返回模型列表' : '返回会话列表'}
        </Button>}
        <div role="status" className="spark-row">
          {search.text.trim() && <>
            <strong>{origin?.view === 'models' ? '仅此模型 · ' : origin ? '仅此会话 · ' : ''}
              {rows.length ? '匹配 ' + count(rows.length) + ' 条' : '没有匹配的结果'}</strong>
            <span>仅筛选下方明细，不影响总览和 CSV 导出。</span>
          </>}
        </div>
      </div>
      {rows.length > 0 && <>
        <div className="spark-usage-head spark-subtle">
          <span>{label}</span><span>Token 合计</span>
          {measures.map(([key, name]) => <span key={key}>{name}</span>)}
          <span>预估费用</span>
        </div>
        <ul ref={list} tabIndex={-1} aria-label={'第 ' + (page + 1) + ' 页，共 ' + pages + ' 页'}>
          {rows.slice(page * pageSize, (page + 1) * pageSize).map((row, i) =>
            <UsageLine key={'label' in row ? row.label : page * pageSize + i} row={row} maximum={maximum}
              requestRef={page * pageSize + i === targetIndex ? groupButton : undefined} onRequests={openRequests} />)}
        </ul>
        {pages > 1 && <div className="spark-row spark-usage-pages">
          <Button size="sm" disabled={!page} onClick={() => goTo(page - 1)}>上一页</Button>
          <span className="spark-subtle">{page + 1} / {pages}</span>
          <Button size="sm" disabled={page + 1 >= pages} onClick={() => goTo(page + 1)}>下一页</Button>
        </div>}
      </>}
    </div>
  </div>
}

type Result = { query: UsageQuery; report?: UsageReport; error?: string }

export function Usage() {
  const [query, setQuery] = useState<UsageQuery>({ channel: 'owner', days: 7 })
  const [result, setResult] = useState<Result>()
  // Keep the all-time chart stable, but never export a stale detail window.
  const current = result?.query === query ? result : undefined
  const report = current?.report
  useEffect(() => {
    const controller = new AbortController()
    api('usage', query, controller.signal).then(report => {
      if (!controller.signal.aborted) setResult({ query, report })
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ query, error: describe(error) })
    })
    return () => controller.abort()
  }, [query])

  const { days } = query
  const activity = result?.report?.activity
  const range = windows.find(([value]) => value === days)![1]
  return <section className="spark-usage" aria-label="Token 用量">
    <div className="spark-usage-body">
      <header className="spark-row">
        <h1 className="spark-grow">Token 用量</h1>
        <Button disabled={!current} icon={<IconRefreshOutlineRegular size={16} />}
          onClick={() => setQuery({ ...query })}>刷新</Button>
      </header>
      {current?.error && <p role="alert">{current.error}</p>}
      {!!result?.report?.partial && <p role="alert">{result.report.partial} 个会话未能更新，统计可能不完整。</p>}
      {activity && (!result?.report?.partial || activity.total > 0) && <Activity activity={activity} />}
      <div className="spark-usage-filters">
        <h2 className="spark-grow">用量明细</h2>
        <div className="spark-row" role="group" aria-label="明细和导出范围">
          {windows.map(([value, label]) => <Button key={value} size="sm" aria-pressed={days === value}
            onClick={() => { if (days !== value) setQuery({ ...query, days: value }) }}>{label}</Button>)}
        </div>
        <Button variant="outline" size="sm" disabled={!report?.recent.length} icon={<IconDownloadOutlineRegular size={15} />}
          title={'导出' + range + '的请求明细'} onClick={() => report && exportUsage(query, report.recent)}>导出 CSV</Button>
      </div>
      {!current && <p role="status">正在统计用量…</p>}
      {report && (report.totals.requests ? <Summary report={report} /> :
        !report.partial && <p role="status">此期间暂无用量</p>)}
      <Breakdown days={days} report={report} />
    </div>
  </section>
}

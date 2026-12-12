import { clsx } from 'clsx'
import { useState } from 'react'
import {
  ChartNoAxesCombined, ChevronDown, ChevronRight, CircleUserRound, FolderClosed, MessagesSquare,
  MessageSquare, PanelLeft, Search, Settings2, SquarePen, Users, X,
} from 'lucide-react'
import type { ReactNode } from 'react'
import type { StudioState, TeamState } from '../../src/shared/studio.ts'
import type { Friend } from '../../src/shared/team.ts'
import { Avatar, Button, Input, Spinner, stamp } from './ui.tsx'

export type View = { page: 'personal'; id?: string } | { page: 'friend'; id: string }
  | { page: 'contacts' | 'settings' | 'usage' }
export type Navigate = (view: View) => void

function Count({ value }: { value: number }) {
  return value > 0 ? <span className="count">{value > 99 ? '99+' : value}</span> : null
}

function FriendShortcut({ friend, selected, go }: { friend: Friend; selected: boolean; go: Navigate }) {
  const { last, unread, handle } = friend
  return <button className={clsx('nav-row', 'friend-shortcut', selected && 'selected')}
    aria-label={'与 @' + handle + ' 聊天'} aria-current={selected ? 'page' : undefined}
    onClick={() => go({ page: 'friend', id: friend.friendshipId })}>
    <Avatar user={friend} />
    <span className="grow">
      <span className="flex spread">
        <span className="truncate">{friend.displayName}</span>
        {last && <time>{stamp(last.createdAt)}</time>}
      </span>
      <span className="flex spread">
        <small className="truncate">{last ? (last.kind === 'reply' ? '助手：' :
          last.kind === 'ask' ? '提问：' : '') + last.text : '@' + handle}</small>
        <Count value={unread} />
      </span>
    </span>
  </button>
}

export function TeamStatus({ team }: { team: TeamState }) {
  return <span className={clsx('team-status', team.status)}>
    <i />{team.status === 'online' ? '中转在线' : team.status === 'offline' ? '重新连接中' : '未登录'}
  </span>
}

export function Sidebar({ view, state, go, close }: {
  view: View; state: StudioState; go: Navigate; close?: () => void
}) {
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const { sessions, active, team } = state
  const { user, snapshot } = team
  const matches = (value: string) => value.toLowerCase().includes(query.trim().toLowerCase())
  const chats = sessions.filter(s => matches(s.title))
  const friends = (snapshot?.friends ?? []).filter(f => matches(f.displayName + ' @' + f.handle))
  const clear = () => { setSearching(false); setQuery('') }
  return <aside className="sidebar" aria-label="对话导航">
    <div className="brand flex">
      <img src="/spark.svg" width={30} height={30} alt="" />
      <span className="grow">spark-harness</span>
      {close && <Button variant="ghost" size="icon" aria-label="关闭导航" onClick={close}><X /></Button>}
    </div>
    <div className="nav-main">
      <div className="flex">
        <Button className="new-button grow" onClick={() => { clear(); go({ page: 'personal' }) }}>
          <SquarePen />新建对话
        </Button>
        <Button variant="outline" className="search-button" aria-label="搜索" title="搜索"
          aria-pressed={searching} onClick={() => searching ? clear() : setSearching(true)}>
          <Search />
        </Button>
      </div>
      {searching && <Input autoFocus type="search" label={undefined} value={query} onChange={setQuery}
        placeholder="搜索对话或好友" aria-label="搜索对话或好友" onKeyDown={e => { if (e.key === 'Escape') clear() }}
        rightIcon={<Button variant="ghost" size="icon" aria-label="关闭搜索" onClick={clear}><X /></Button>} />}
      <button className={clsx('nav-row', view.page === 'contacts' && 'selected')} aria-label="通讯录"
        onClick={() => go({ page: 'contacts' })}>
        <Users /><span className="grow">通讯录</span>
        <Count value={snapshot?.incoming.length ?? 0} />
      </button>
    </div>
    <div className="nav-scroll">
      <section aria-label="好友消息">
        <h3>好友消息</h3>
        {friends.map(f => <FriendShortcut key={f.friendshipId} friend={f} go={go}
          selected={view.page === 'friend' && view.id === f.friendshipId} />)}
        {!friends.length && !query && <button className="nav-placeholder" onClick={() => go({ page: 'contacts' })}>
          <MessagesSquare />{user ? '添加好友' : '连接团队'}<ChevronRight />
        </button>}
        {!friends.length && query && <p className="nav-empty">没有匹配的好友</p>}
      </section>
      <section aria-label="个人对话">
        <h3>个人对话</h3>
        {chats.map(s => {
          const current = view.page === 'personal' && view.id === s.id
          return <button key={s.id} className={clsx('nav-row', 'session', current && 'selected')} title={s.title}
            aria-current={current ? 'page' : undefined} onClick={() => go({ page: 'personal', id: s.id })}>
            {active?.sessionId === s.id ? <Spinner /> : <MessageSquare />}
            <span className="truncate">{s.title}</span>
          </button>
        })}
        {!chats.length && <p className="nav-empty">{query ? '没有匹配的对话' : '暂无历史对话'}</p>}
      </section>
    </div>
    <div className="nav-foot">
      <button className={clsx('nav-row', view.page === 'usage' && 'selected')} onClick={() => go({ page: 'usage' })}>
        <ChartNoAxesCombined />用量
      </button>
      <button className={clsx('nav-row', view.page === 'settings' && 'selected')} onClick={() => go({ page: 'settings' })}>
        <Settings2 />设置
      </button>
      <button className="nav-row account" onClick={() => go({ page: 'contacts' })}>
        {user ? <><Avatar user={user} /><span className="grow"><span className="truncate">{user.displayName}</span>
          <TeamStatus team={team} /></span></> :
          <><CircleUserRound /><span className="grow">登录团队</span></>}
        <ChevronRight />
      </button>
    </div>
  </aside>
}

export function Header({ open, title, children, friend, workspace, settings, badge }: {
  open: () => void; title: string; children?: ReactNode; friend?: Friend; workspace?: string;
  settings?: () => void; badge: boolean
}) {
  const folder = workspace?.split(/[\\/]/).filter(Boolean).at(-1) || workspace
  return <header className="topbar">
    <Button variant="ghost" size="icon" aria-label="打开导航" className={clsx('drawer-button', badge && 'unread')} onClick={open}>
      <PanelLeft />
    </Button>
    {friend && <Avatar user={friend} />}
    <div className="grow top-title">
      <h1 className="truncate" title={title}>{title}</h1>
      {friend && <small className="truncate">@{friend.handle}</small>}
    </div>
    {workspace && <Button variant="ghost" size="sm" className="folder-button" title={workspace}
      aria-label="工作区设置" onClick={settings}>
      <FolderClosed /><span className="truncate">{folder}</span><ChevronDown />
    </Button>}
    {children}
  </header>
}

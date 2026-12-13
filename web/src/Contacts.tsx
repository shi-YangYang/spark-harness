import { useState } from 'react'
import {
  Button, IconChevronRightOutlineRegular, Input, Modal, StateDot, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../src/shared/studio.ts'
import type { Friend, User } from '../../src/shared/team.ts'
import { MessageTime } from './MessageParts.tsx'
import { api, useAction, type Team } from './team.ts'

export function Identity({ user }: { user: User }) {
  return <span className="spark-grow spark-identity">
    <span>{user.displayName}</span>
    <small className="spark-subtle">@{user.handle}</small>
  </span>
}

export function SignIn({ client, relay }: { client: Team; relay: string }) {
  const [register, setRegister] = useState(false)
  const { busy, run } = useAction(client)
  return <div className="spark-page">
    <form className="spark-signin spark-stack" onSubmit={event => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      const handle = String(data.get('handle')).trim().toLowerCase()
      const password = String(data.get('password'))
      void run(() => register
        ? api('register', { handle, password, displayName: String(data.get('displayName')).trim(),
          invite: String(data.get('invite')) })
        : api('login', { handle, password }))
    }}>
      <h1>{register ? '创建团队账号' : '登录团队'}</h1>
      <small className="spark-subtle">团队中转 · {relay}</small>
      <label>账号<Input name="handle" required minLength={3} maxLength={32} pattern="[a-zA-Z0-9_\-]{3,32}"
        autoCapitalize="none" autoCorrect="off" autoComplete="username" placeholder="3–32 位字母、数字、_ 或 -" /></label>
      {register && <label>昵称<Input name="displayName" required maxLength={48} autoComplete="nickname" /></label>}
      <label key={String(register)}>密码<Input name="password" type="password" minLength={8} maxLength={256} required
        autoComplete={register ? 'new-password' : 'current-password'} placeholder="至少 8 个字符" /></label>
      {register && <label>邀请码<Input name="invite" type="password" maxLength={256} autoComplete="off"
        placeholder="未设置时可留空" /></label>}
      <Button type="submit" variant="primary" disabled={busy}>{register ? '注册并登录' : '登录'}</Button>
      <Button disabled={busy} onClick={() => setRegister(!register)}>{register ? '返回登录' : '注册账号'}</Button>
    </form>
  </div>
}

function Requests({ users, incoming, client }: { users: User[]; incoming: boolean; client: Team }) {
  const { busy, run } = useAction(client)
  if (!users.length) return null
  return <section className="spark-stack">
    <h2>{incoming ? '好友申请' : '已发送的申请'}</h2>
    {users.map(user => <div className="spark-row" key={user.handle}>
      <Identity user={user} />
      {incoming && <Button size="sm" disabled={busy}
        onClick={() => void run(() => api('friend', { action: 'reject', handle: user.handle }))}>拒绝</Button>}
      <Button size="sm" variant={incoming ? 'primary' : 'outline'} disabled={busy}
        onClick={() => void run(() => api('friend', { action: incoming ? 'accept' : 'cancel', handle: user.handle }))}>
        {incoming ? '同意' : '撤回'}
      </Button>
    </div>)}
  </section>
}

function Contact({ client, friend, pending }: { client: Team; friend: Friend; pending: number }) {
  const { handle, friendshipId, last, unread } = friend
  const status = 'spark-contact-' + friendshipId
  return <Button className="spark-contact" aria-label={'与 @' + handle + ' 聊天'}
    aria-describedby={status} onClick={() => client.open(friend)}>
    <span className="spark-grow spark-contact-copy">
      <Identity user={friend} />
      {last && <span className="spark-subtle spark-preview" dir="auto">{last.text}</span>}
    </span>
    <span className="spark-contact-status spark-subtle" id={status}>
      {last && <MessageTime createdAt={last.createdAt} />}
      {(unread > 0 || pending > 0) && <span className="spark-row">
        {unread > 0 && <Tag tone="info">{unread} 条未读</Tag>}
        {pending > 0 && <Tag tone="warning">{pending} 条待答</Tag>}
      </span>}
    </span>
    <IconChevronRightOutlineRegular size={16} />
  </Button>
}

export function Contacts({ client, team, user }: { client: Team; team: TeamState; user: User }) {
  const { snapshot, relay } = team
  const [handle, setHandle] = useState('')
  const [confirm, setConfirm] = useState(false)
  const { busy, run } = useAction(client)
  return <div className="spark-page">
    <div className="spark-contacts">
      <header className="spark-stack">
        <h1>好友</h1>
        <div className="spark-row">
          <Identity user={user} />
          {team.status === 'online' && <Tag tone="success">在线</Tag>}
          <Button size="sm" onClick={() => setConfirm(true)}>退出登录</Button>
        </div>
        <small className="spark-subtle">团队中转 · {relay}</small>
      </header>
      <form className="spark-row" onSubmit={event => {
        event.preventDefault()
        void run(async () => {
          await api('friend', { action: 'request', handle: handle.trim().replace(/^@/, '').toLowerCase() })
          setHandle('')
        })
      }}>
        <Input className="spark-grow" aria-label="好友账号" placeholder="输入好友账号" autoCapitalize="none"
          value={handle} onChange={event => setHandle(event.target.value)} minLength={3} maxLength={33}
          required autoCorrect="off" autoComplete="off" disabled={busy} />
        <Button type="submit" variant="primary" disabled={busy || !handle.trim()}>发送申请</Button>
      </form>
      {snapshot ? <>
        <Requests client={client} users={snapshot.incoming} incoming />
        <Requests client={client} users={snapshot.outgoing} incoming={false} />
        <section className="spark-stack">
          <h2>通讯录 · {snapshot.friends.length}</h2>
          {!snapshot.friends.length && <span className="spark-subtle">暂无好友</span>}
          {snapshot.friends.map(friend => <Contact key={friend.friendshipId} client={client} friend={friend}
            pending={team.pendingByFriend[friend.friendshipId]?.length ?? 0} />)}
        </section>
      </> : <div className="spark-row"><StateDot state="ongoing" />正在同步通讯录</div>}
    </div>
    <Modal open={confirm} onClose={() => setConfirm(false)} closeLabel="关闭" title="退出团队账号？"
      description="将停止代答并撤销自动答复授权。个人会话和工作区不受影响。"
      footer={<>
        <Button onClick={() => setConfirm(false)}>取消</Button>
        <Button variant="primary" disabled={busy} onClick={() => void run(() => api('logout', {}))}>确认退出</Button>
      </>} />
  </div>
}

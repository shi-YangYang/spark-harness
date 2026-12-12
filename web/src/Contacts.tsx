import { useState } from 'react'
import { AtSign, ArrowRight, Check, Eye, EyeOff, LockKeyhole, LogOut, MessageCircle, UserPlus, Users } from 'lucide-react'
import type { StudioApi, TeamState } from '../../src/shared/studio.ts'
import type { User } from '../../src/shared/team.ts'
import { api } from './api.ts'
import { Avatar, Button, Input, Modal, Spinner, useAction } from './ui.tsx'
import { type Navigate, TeamStatus } from './navigation.tsx'

function Auth({ team }: { team: TeamState }) {
  const [register, setRegister] = useState(false)
  const [show, setShow] = useState(false)
  const { busy, perform } = useAction()
  return <div className="page-scroll auth-layout">
    <div className="auth-card stack">
      <div className="auth-head">
        <img src="/spark.svg" width={46} height={46} alt="" />
        <h2>{register ? '创建团队账号' : '登录团队'}</h2>
        <p className="muted">与好友和他们的助手对话</p>
      </div>
      <form className="stack" onSubmit={event => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const handle = String(form.get('handle')).trim().toLowerCase()
        const password = String(form.get('password'))
        void perform(() => register
          ? api('register', { handle, password, displayName: String(form.get('displayName')).trim(),
            invite: String(form.get('invite') || '') })
          : api('login', { handle, password }))
      }}>
        <Input name="handle" label="账号" required minLength={3} maxLength={32} pattern="[a-zA-Z0-9_\-]{3,32}"
          autoCapitalize="none" autoCorrect="off" autoComplete="username" leftIcon={<AtSign />}
          placeholder="3–32 位字母、数字、_ 或 -" />
        {register && <Input name="displayName" label="昵称" required maxLength={48} autoComplete="nickname"
          placeholder="好友看到的名字" />}
        <Input name="password" label="密码" type={show ? 'text' : 'password'} minLength={8} maxLength={256}
          leftIcon={<LockKeyhole />} required autoComplete={register ? 'new-password' : 'current-password'}
          placeholder="至少 8 个字符" rightIcon={<Button variant="ghost" size="icon"
            aria-label={show ? '隐藏密码' : '显示密码'} onClick={() => setShow(!show)}>{show ? <EyeOff /> : <Eye />}</Button>} />
        {register && <Input name="invite" label="邀请码" maxLength={256} autoComplete="off" type="password"
          placeholder="团队未设置时可留空" />}
        <Button type="submit" disabled={busy}>{busy && <Spinner />}{register ? '注册并登录' : '登录'}<ArrowRight /></Button>
      </form>
      <div className="auth-alt">
        <span className="muted">{register ? '已有账号？' : '还没有账号？'}</span>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setShow(false); setRegister(!register) }}>
          {register ? '返回登录' : '注册账号'}
        </Button>
      </div>
      <small className="server-address">团队中转 · {team.relay}</small>
    </div>
  </div>
}

function ContactName({ user }: { user: User }) {
  return <><Avatar user={user} /><div className="grow identity">
    <div className="truncate">{user.displayName}</div><small className="truncate">@{user.handle}</small>
  </div></>
}

function Requests({ title, users, incoming }: { title: string; users: User[]; incoming: boolean }) {
  const { busy, perform } = useAction()
  function act(handle: string, action: StudioApi['friend'][0]['action']) {
    void perform(() => api('friend', { action, handle }))
  }
  if (!users.length) return null
  return <section className="panel contacts-list">
    <h2>{title}<small>{users.length}</small></h2>
    {users.map(person => <div className="contact-row" key={person.handle}>
      <ContactName user={person} />
      {incoming ? <>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => act(person.handle, 'reject')}>拒绝</Button>
        <Button size="sm" disabled={busy} onClick={() => act(person.handle, 'accept')}><Check />同意</Button>
      </> : <Button variant="outline" size="sm" disabled={busy} onClick={() => act(person.handle, 'cancel')}>撤回</Button>}
    </div>)}
  </section>
}

export function Contacts({ team, go }: { team: TeamState; go: Navigate }) {
  const { user, snapshot } = team
  const [handle, setHandle] = useState('')
  const [confirm, setConfirm] = useState(false)
  const { busy, perform } = useAction()
  if (!user) return <Auth team={team} />
  return <div className="page-scroll">
    <div className="page-content stack">
      <section className="panel stack">
        <div className="flex account-full">
          <Avatar user={user} large />
          <div className="grow">
            <h2 className="truncate">{user.displayName}</h2>
            <div className="flex"><span className="truncate muted">@{user.handle}</span><TeamStatus team={team} /></div>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}><LogOut />退出登录</Button>
        </div>
        <small className="server-address">团队中转 · {team.relay}</small>
      </section>
      <section className="panel stack">
        <h2 className="flex"><UserPlus />添加好友</h2>
        <form className="flex add-friend" onSubmit={event => {
          event.preventDefault()
          void perform(async () => {
            await api('friend', { action: 'request', handle: handle.trim().replace(/^@/, '').toLowerCase() })
            setHandle('')
          }, '已发送好友申请')
        }}>
          <Input className="grow" leftIcon={<AtSign />} aria-label="好友账号" placeholder="输入好友账号"
            value={handle} onChange={setHandle} maxLength={33} autoCorrect="off" autoCapitalize="none"
            required minLength={3} />
          <Button type="submit" disabled={!handle.trim() || busy}>发送申请</Button>
        </form>
      </section>
      {snapshot ? <>
        <Requests title="好友申请" users={snapshot.incoming} incoming />
        <Requests title="已发送的申请" users={snapshot.outgoing} incoming={false} />
        <section className="panel contacts-list">
          <h2 className="flex"><Users />好友<small>{snapshot.friends.length}</small></h2>
          {snapshot.friends.map(friend => <button className="contact-row" key={friend.friendshipId}
            aria-label={'与 @' + friend.handle + ' 聊天'} onClick={() => go({ page: 'friend', id: friend.friendshipId })}>
            <ContactName user={friend} />
            {friend.unread > 0 && <span className="count">{friend.unread}</span>}
            <MessageCircle />
          </button>)}
          {!snapshot.friends.length && <p className="empty-block">暂无好友</p>}
        </section>
      </> : <div className="empty-block"><Spinner /> 正在同步通讯录</div>}
      {confirm && <Modal title="退出团队账号？" onClose={() => setConfirm(false)}>
        <p>将停止当前代答并清空自动答复授权。个人对话和工作区仍保留在本机。</p>
        <div className="modal-actions">
          <Button variant="outline" onClick={() => setConfirm(false)}>取消</Button>
          <Button variant="danger" disabled={busy} onClick={() => void perform(async () => {
            setConfirm(false)
            await api('logout', {})
          })}>确认退出</Button>
        </div>
      </Modal>}
    </div>
  </div>
}

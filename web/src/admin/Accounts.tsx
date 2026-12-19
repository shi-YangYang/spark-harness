import { useCallback, useRef, useState } from 'react'
import type { Account } from '../../../src/relay/accounts.ts'
import { type AccountQuery, type AdminAPI, firstPage } from './api.ts'
import {
  Badge, Empty, FailureNotice, Feedback, Filter, type Filters, PageHeader, Pager, Search, Toolbar, useAction, useData,
} from './controls.tsx'
import { Confirm, Drawer } from './dialogs.tsx'
import { Icon } from './icons.tsx'

export const accountDefaults: AccountQuery = { ...firstPage, q: '', status: 'all', source: 'all' }
const sources = { all: '全部来源', local: '本地密码', dingtalk: '钉钉' }
const revoke = '该账号的所有登录和关联授权将立即失效。好友关系和历史消息会保留。'

function MemberName({ member }: { member: Account }) {
  const hasName = member.displayName !== member.handle
  return <div>
    <strong>{hasName ? member.displayName : '@' + member.handle}</strong>
    {hasName && <p>@{member.handle}</p>}
  </div>
}

function AccountForm({ api, member, close, finish }: {
  api: AdminAPI; member?: Account; close(): void; finish(message?: string): void
}) {
  const [handle, setHandle] = useState('')
  const [name, setName] = useState('')
  const password = useRef<HTMLInputElement>(null)
  const repeat = useRef<HTMLInputElement>(null)
  const [visible, setVisible] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const { run, busy, blocked, error } = useAction()

  function save() {
    void run('正在保存…', async () => {
      const value = password.current!.value
      password.current!.value = ''
      setVisible(false)
      if (member) {
        repeat.current!.value = ''
        await api.reset(member, value)
        finish('已重置 @' + member.handle + ' 的密码')
      } else {
        const account = handle.trim()
        const result = await api.create({ handle: account, displayName: name.trim() || account, password: value })
        finish('已创建账号 @' + result.handle)
      }
    })
  }

  function submit() {
    if (blocked) return
    if (member && password.current!.value !== repeat.current!.value) {
      repeat.current!.setCustomValidity('两次输入的密码不一致')
      repeat.current!.reportValidity()
      return
    }
    if (member) setConfirm(true)
    else save()
  }
  return <Drawer title={member ? '重置密码' : '新建账号'} close={close} submit={submit} busy={busy}
    footer={<>
      <FailureNotice error={error} reload={() => finish()} />
      <div className="buttons">
        <button type="button" disabled={!!busy} onClick={close}>取消</button>
        <button className="primary" disabled={blocked}>{busy || (member ? '重置密码' : '创建账号')}</button>
      </div>
    </>}>
    {member ? <div className="member">
      <span className="avatar"><Icon name="person" /></span>
      <MemberName member={member} />
    </div> : <>
      <div className="field">
        <label htmlFor="account-handle">账号</label>
        <input id="account-handle" data-initial required autoCapitalize="none" spellCheck={false} disabled={blocked}
          value={handle} onChange={event => setHandle(event.target.value)} onBlur={() => setHandle(handle.trim())}
          aria-describedby="handle-format" pattern="\s*[a-z0-9_\-]{3,32}\s*"
          title="3 至 32 位小写字母、数字、下划线或短横线" />
        <small id="handle-format">3–32 位小写字母、数字、下划线或短横线</small>
      </div>
      <label className="field">昵称
        <input value={name} onChange={event => setName(event.target.value)} disabled={blocked}
          placeholder="选填，留空使用账号" maxLength={48} />
      </label>
    </>}
    <div className="field">
      <label htmlFor="member-password">{member ? '新密码' : '初始密码'}</label>
      <div className="password-entry">
        <input id="member-password" type={visible ? 'text' : 'password'} ref={password} disabled={blocked}
          autoComplete="new-password" spellCheck={false} autoCapitalize="none" autoCorrect="off"
          required minLength={8} maxLength={256} placeholder="8 至 256 位" data-initial={member ? true : undefined}
          onChange={event => {
            const input = event.currentTarget
            input.setCustomValidity(input.value && !input.value.trim() ? '密码不能全为空格' : '')
            repeat.current?.setCustomValidity('')
          }} />
        {!member && <button type="button" className="plain" disabled={blocked} aria-controls="member-password"
          aria-label="显示初始密码" aria-pressed={visible} onClick={() => setVisible(!visible)}>
          {visible ? '隐藏' : '显示'}
        </button>}
      </div>
    </div>
    {member && <label className="field">确认密码
      <input type="password" autoComplete="new-password" ref={repeat} required minLength={8} maxLength={256}
        disabled={blocked} placeholder="再次输入密码" onChange={event => event.target.setCustomValidity('')} />
    </label>}
    <p className="hint">{member ? revoke : '请私下交付初始密码，创建后无法查看。'}</p>
    {confirm && member && <Confirm title={'重置 @' + member.handle + ' 的密码？'} description={revoke}
      danger label="确认重置" cancel={() => setConfirm(false)} confirm={save} />}
  </Drawer>
}

export function Accounts({ api, filters, writing }: {
  api: AdminAPI; filters: Filters<AccountQuery>; writing(active: boolean): void
}) {
  const load = useCallback((query: AccountQuery) => api.accounts({
    ...query, q: query.q.trim().replace(/^@([a-z0-9_-]+)$/i, '$1'),
  }), [api])
  const { data, query, refresh, loading, error, notice } = useData(load, accountDefaults, { filters })
  const [form, setForm] = useState<{ member?: Account }>()
  const [target, setTarget] = useState<Account>()
  const action = useAction()
  const filtered = !!query.q || query.source !== 'all' || query.status !== 'all' || query.page > 1
  const disabled = action.blocked || loading
  const reload = () => { action.clear(); refresh() }

  function toggle(account: Account) {
    void action.run('正在更新…', async () => {
      writing(true)
      try {
        const result = await api.toggle(account)
        refresh({}, (result.enabled ? '已恢复 ' : '已停用 ') + '@' + account.handle)
      } finally { writing(false) }
    })
  }

  return <>
    <PageHeader title="账号管理" loading={loading || !!action.busy} reload={reload}>
      <button className="primary" disabled={disabled || !!error} onClick={() => setForm({})}>
        <Icon name="plus" />新建账号
      </button>
    </PageHeader>
    <Feedback error={error} notice={notice} reload={reload} />
    <FailureNotice error={action.error} reload={reload} />
    {loading && !data && <p role="status">正在读取账号…</p>}
    {data && !error && <section className="panel" aria-label="成员账号" aria-busy={loading || !!action.busy}>
      <Toolbar title="成员账号" total={data.total} loading={loading}
        reset={filtered ? () => refresh(accountDefaults) : undefined}>
        <Search label="搜索账号或昵称" value={query.q} change={q => refresh({ page: 1, q })} />
        <Filter label="账号来源" options={sources} value={query.source} change={source => refresh({ page: 1, source })} />
        <Filter label="账号状态" options={{ all: '全部状态', enabled: '已启用', disabled: '已停用' }}
          value={query.status} change={status => refresh({ page: 1, status })} />
      </Toolbar>
      {data.items.length ? <table className="accounts">
        <thead><tr><th>成员</th><th>登录来源</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>{data.items.map(member => <tr key={member.handle}>
          <td>
            <div className="member">
              <span className="avatar" aria-hidden="true">{Array.from(member.displayName)[0]}</span>
              <MemberName member={member} />
            </div>
          </td>
          <td><span className="source">
            <Icon size={16} name={member.source === 'local' ? 'key' : 'building'} />{sources[member.source]}
          </span></td>
          <td>{member.enabled ? <Badge tone="active">已启用</Badge> : <Badge>已停用</Badge>}</td>
          <td><div className="buttons">
            {member.source === 'local' && <button className="plain" disabled={disabled} onClick={() => setForm({ member })}>重置密码</button>}
            <button disabled={disabled} className={member.enabled ? 'plain danger' : 'plain'} onClick={() => setTarget(member)}>
              {member.enabled ? '停用' : '恢复'}
            </button>
          </div></td>
        </tr>)}</tbody>
      </table> : filtered ? <Empty name="search" title="没有匹配的账号" />
        : <Empty name="users" title="还没有成员账号" />}
      <Pager data={data} loading={disabled} change={page => refresh({ page })} />
    </section>}
    {form && <AccountForm api={api} member={form.member} close={() => setForm(undefined)}
      finish={message => { setForm(undefined); refresh(form.member ? {} : accountDefaults, message) }} />}
    {target && <Confirm title={(target.enabled ? '停用' : '恢复') + ' @' + target.handle + '？'}
      description={target.enabled ? revoke : '账号恢复后，成员需要重新登录并重新授权。'}
      label={target.enabled ? '确认停用' : '确认恢复'} danger={target.enabled}
      cancel={() => setTarget(undefined)} confirm={() => toggle(target)} />}
  </>
}

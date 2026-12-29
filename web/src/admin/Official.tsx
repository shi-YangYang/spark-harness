import { useRef, useState } from 'react'
import type { AdminAPI } from './api.ts'
import { Badge, FailureNotice, Feedback, Notice, PageHeader, useAction, useData } from './controls.tsx'
import { Confirm } from './dialogs.tsx'
import { Icon } from './icons.tsx'

export function Official({ api, writing }: { api: AdminAPI; writing(active: boolean): void }) {
  const { data, setData, loading, error, refresh } = useData(api.official, {})
  const action = useAction()
  const secret = useRef<HTMLInputElement>(null)
  const [filled, setFilled] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [notice, setNotice] = useState('')
  const unreadable = data?.configured && !data.available
  const canSave = filled && !action.blocked && !unreadable

  function reload() {
    action.clear()
    setFilled(false)
    setNotice('')
    refresh({})
  }

  function save() {
    if (!data || !canSave) return
    void action.run('正在保存…', async () => {
      const key = secret.current!.value.trim()
      secret.current!.value = ''
      setFilled(false)
      writing(true)
      try {
        const updated = await api.saveOfficial(data.revision, key)
        setData(updated)
        if (updated.available) setNotice(data.configured ? '密钥已更换' : '密钥已保存')
      } finally { writing(false) }
    })
  }

  return <>
    <PageHeader title="spark订阅" loading={loading || !!action.busy} reload={reload} />
    <Feedback error={error} notice={notice} reload={reload} />
    {loading && <p role="status">正在读取「spark订阅」…</p>}
    {data && <form autoComplete="off" className="panel official-settings" onSubmit={event => {
      event.preventDefault()
      if (canSave) {
        if (data.configured) setConfirm(true)
        else save()
      }
    }}>
      <div className="method">
        <div className="method-icon"><Icon name="key" size={21} /></div>
        <div>
          <h2>{data.model}</h2>
          <p>所有已登录的 Spark 用户共享这把密钥的额度。</p>
        </div>
        <Badge tone={unreadable ? 'withdrawn' : data.available ? 'active' : ''}>
          {unreadable ? '无法读取' : data.configured ? '已配置' : '未配置'}
        </Badge>
      </div>
      <div className="settings-body">
        {unreadable && <Notice>请恢复服务器上的密钥文件和权限，然后刷新。</Notice>}
        <label className="field">OpenCode Go API Key
          <input ref={secret} type="password" autoComplete="new-password" spellCheck={false}
            required maxLength={512} disabled={action.blocked || unreadable}
            placeholder={data.configured ? '输入新密钥' : '输入密钥'}
            onChange={event => {
              setFilled(!!event.currentTarget.value.trim())
              setNotice('')
              action.clear()
            }} />
        </label>
        <FailureNotice error={action.error} reload={reload} />
      </div>
      <footer>
        <p>密钥加密保存，保存后不可查看。</p>
        <button type="submit" className="primary" disabled={!canSave}>
          {action.busy || (data.configured ? '更换密钥' : '保存密钥')}
        </button>
      </footer>
      {confirm && <Confirm title="更换「spark订阅」密钥？" label="确认更换" cancel={() => setConfirm(false)} confirm={save}
        description="所有用户的新请求将立即使用新密钥，原密钥无法找回。" />}
    </form>}
  </>
}

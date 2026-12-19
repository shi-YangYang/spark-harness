import { useRef, useState } from 'react'
import type { AdminAPI, LoginState } from './api.ts'
import { Badge, Copy, FailureNotice, Feedback, Notice, PageHeader, useAction, useData } from './controls.tsx'
import { Confirm } from './dialogs.tsx'
import { Icon } from './icons.tsx'

function Settings({ api, state, finish, writing }: {
  api: AdminAPI; state: LoginState; finish(message?: string): void; writing(active: boolean): void
}) {
  const current = state.dingtalk
  const [expanded, setExpanded] = useState(!!(current.clientId || current.corpId || current.hasSecret ||
    (current.keyConfigured && current.callbackUrl)))
  const [enabled, setEnabled] = useState(current.enabled)
  const [clientId, setClientId] = useState(current.clientId)
  const [corpId, setCorpId] = useState(current.corpId)
  const secret = useRef<HTMLInputElement>(null)
  const [newSecret, setNewSecret] = useState(false)
  const [clearSecret, setClearSecret] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const { busy, blocked, error, run } = useAction()
  const changedApp = clientId.trim() !== current.clientId || corpId.trim() !== current.corpId
  const changed = changedApp || newSecret || clearSecret || enabled !== current.enabled
  const identifiers = clientId.trim() && corpId.trim()
  const ready = !!(current.keyConfigured && current.callbackUrl && identifiers && !clearSecret &&
    (newSecret || (current.ready && !changedApp)))
  const issue = changedApp && current.hasSecret && !newSecret && !clearSecret
    ? '更换应用或企业时，请填写新密钥，或关闭钉钉登录并清除原密钥。'
    : newSecret && !identifiers ? '保存密钥前，请补全 Client ID 和 CorpId。' : ''
  const unavailable = !current.callbackUrl ? '请联系运维配置钉钉登录的回调地址。'
    : !current.keyConfigured ? '请联系运维启用应用密钥加密。'
    : current.hasSecret && !current.ready && !newSecret ? '无法读取已保存的应用密钥，请恢复原加密密钥或重新填写应用密钥。' : ''
  const canSave = changed && !blocked && !issue && (!enabled || ready)
  const action = enabled !== current.enabled ? enabled ? '开启钉钉登录' : '关闭钉钉登录'
    : clearSecret ? '清除应用密钥' : newSecret && current.hasSecret ? '更换应用密钥' : '更新钉钉设置'

  function save() {
    if (!canSave) return
    void run('正在保存…', async () => {
      const clientSecret = secret.current!.value || undefined
      secret.current!.value = ''
      setNewSecret(false)
      writing(true)
      try {
        await api.saveLogin(state.revision, { enabled, clientId, corpId, clientSecret, clearSecret })
        finish('登录设置已保存')
      } finally { writing(false) }
    })
  }

  return <form autoComplete="off" className="panel login-settings"
    onSubmit={event => { event.preventDefault(); if (canSave) setConfirm(true) }}>
    <div className="method">
      <div className="method-icon"><Icon name="building" size={21} /></div>
      <div>
        <h2>钉钉企业登录</h2>
        {expanded && <p>仅限指定企业，首次登录时自动创建账号。</p>}
      </div>
      <label className="toggle">
        <span>{enabled ? '开启' : '关闭'}</span>
        <input type="checkbox" role="switch" aria-label="钉钉企业登录" checked={enabled}
          disabled={blocked || (!enabled && !ready)} onChange={event => setEnabled(event.target.checked)} />
      </label>
    </div>
    {!expanded ? <div className="setup-guide">
      <p>{unavailable}</p>
      <button type="button" onClick={() => setExpanded(true)}>配置企业应用<Icon name="down" size={15} /></button>
    </div> : <>
      <div className="settings-body">
        {unavailable && <Notice>{unavailable}</Notice>}
        {current.callbackUrl && <div className="callback">
          <Copy label="回调地址" value={current.callbackUrl} showLabel />
          <small>用于钉钉应用的重定向 URL</small>
        </div>}
        <div className="ids">
          <label className="field">应用 ID（Client ID）
            <input placeholder="输入 Client ID" value={clientId} disabled={blocked} maxLength={128}
              autoCapitalize="none" spellCheck={false} pattern="[a-zA-Z0-9._~\-]*"
              onChange={event => setClientId(event.target.value)} onBlur={() => setClientId(clientId.trim())} />
          </label>
          <label className="field">企业 ID（CorpId）
            <input placeholder="输入 CorpId" value={corpId} disabled={blocked} maxLength={128}
              autoCapitalize="none" spellCheck={false} pattern="[a-zA-Z0-9._~\-]*"
              onChange={event => setCorpId(event.target.value)} onBlur={() => setCorpId(corpId.trim())} />
          </label>
        </div>
        <div className="field">
          <div className="line">
            <label htmlFor="app-secret">应用密钥（Client Secret）</label>
            {current.hasSecret && <span className="signature"><Icon name="shield" size={15} />已保存</span>}
          </div>
          <input id="app-secret" ref={secret} type="password" autoComplete="new-password" maxLength={512}
            pattern="[!-~]+" title="仅允许非空格的可打印 ASCII 字符" disabled={blocked || clearSecret || !current.keyConfigured}
            placeholder={current.hasSecret ? '留空保留当前密钥，填写新值可更换' : '输入 Client Secret'}
            onChange={event => setNewSecret(!!event.target.value)} />
          {current.hasSecret && !enabled && <label className="checkbox">
            <input type="checkbox" checked={clearSecret} disabled={blocked} onChange={event => {
              secret.current!.value = ''
              setNewSecret(false)
              setClearSecret(event.target.checked)
            }} />清除已保存的密钥
          </label>}
        </div>
        {issue && <p className="field-error" role="alert">{issue}</p>}
        <FailureNotice error={error} reload={() => finish()} />
      </div>
      <footer>
        <p>{changed ? '尚未保存' : !ready && !unavailable ? '填写两项 ID 和应用密钥后可开启。' : ''}</p>
        <button type="submit" className="primary" disabled={!canSave}>{busy || '保存设置'}</button>
      </footer>
    </>}
    {confirm && <Confirm title={action + '？'} label="确认保存"
      description={(clearSecret ? '已保存的应用密钥将永久删除。' : '') +
        '现有钉钉登录和关联授权将失效，进行中的登录会中止。密码账号不受影响。'}
      danger={clearSecret || current.enabled} cancel={() => setConfirm(false)} confirm={save} />}
  </form>
}

export function Login({ api, writing }: { api: AdminAPI; writing(active: boolean): void }) {
  const [saving, setSaving] = useState(false)
  const { data, loading, error, notice, refresh } = useData(api.login, {})
  const reload = () => refresh()
  return <>
    <PageHeader title="登录管理" loading={loading || saving} reload={reload} />
    <Feedback error={error} notice={notice} reload={reload} />
    <section className="panel method">
      <div className="method-icon"><Icon name="key" size={21} /></div>
      <div><h2>账号密码登录</h2><p>仅管理员可创建账号。</p></div>
      <Badge tone="active">始终开启</Badge>
    </section>
    {loading && <p role="status">正在读取登录设置…</p>}
    {data && !loading && !error && <Settings api={api} state={data} finish={message => refresh({}, message)}
      writing={active => { setSaving(active); writing(active) }} />}
  </>
}

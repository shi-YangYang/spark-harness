import { useEffect, useId, useState } from 'react'
import { Button, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { personalPromptLimit } from '../../../src/shared/studio.ts'
import type { createPreferences } from './preferences.ts'
import { ConfirmSettingsChange, SettingsSection } from './SettingsSection.tsx'
import { api, describe, type Team } from '../team.ts'

function FriendSummaries({ client }: { client: Team }) {
  const { state, issue } = client.useView()
  const team = state?.team
  const choice = team?.friendSummaries
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function change(enabled: boolean) {
    if (!choice || busy) return
    setBusy(true)
    setError('')
    try {
      await api('setFriendSummaries', { enabled, ifMatch: choice.revision }, AbortSignal.timeout(10_000))
    } catch (error) {
      setError(describe(error))
    } finally {
      setBusy(false)
    }
  }
  return <section className="spark-stack">
    <div className="spark-row">
      <span className="spark-grow">好友模式带入本机 DSH 摘要</span>
      <Switch label="好友模式带入本机 DSH 摘要" checked={!!choice?.enabled}
        disabled={!choice || busy || (!choice.enabled && (!!issue || team?.status !== 'online'))}
        onChange={enabled => void change(enabled)} />
    </div>
    <span className="spark-subtle">仅你发起新好友模式会话时，读取一次已有摘要。摘要可能含私人信息，会保存在会话里并交给你的模型，不自动发给好友。好友来信不能开启。</span>
    <span className="spark-subtle">{team?.user
      ? '仅本机 @' + team.user.handle + ' 本次登录有效，退出或重启工作台后关闭。'
      : '登录团队账号后可开启。'}</span>
    {(error || issue) && <span role="alert">{error || issue}</span>}
  </section>
}

export function PersonalPreferences({ preferences, client }: {
  preferences: ReturnType<typeof createPreferences>; client: Team
}) {
  const promptId = useId()
  const { current, draft, pending, conflict, issue, notice } = preferences.useView()
  const [confirm, setConfirm] = useState(false)
  useEffect(preferences.open, [preferences])

  if (!current) return <SettingsSection className="spark-personal" title="个人偏好">
    {issue ? <div role="alert" className="spark-row">
      <span className="spark-grow">{issue}</span>
      <Button onClick={preferences.open}>重试</Button>
    </div> : <span role="status">正在读取个人模式…</span>}
    <FriendSummaries client={client} />
  </SettingsSection>

  const { enabled, prompt } = draft ?? current
  const busy = !!pending
  const status = enabled === current.enabled ? (enabled ? '已启用' : '已关闭') : (enabled ? '保存后启用' : '保存后关闭')
  const invalid = enabled && !prompt.trim() ? '请输入个人提示词。'
    : prompt.length > personalPromptLimit ? '提示词不能超过 32,768 个字符。' : ''
  const feedback = pending === 'read' ? '正在读取…' : busy ? '正在保存…' : notice || (draft ? '未保存' : '')

  return <SettingsSection className="spark-personal" title="个人偏好">
    <section className="spark-stack">
      <div className="spark-row">
        <span>个人模式</span>
        <Tag tone={enabled === current.enabled && enabled ? 'success' : 'neutral'}>{status}</Tag>
        <span className="spark-grow" />
        <Switch label="启用个人模式" checked={enabled} disabled={busy}
          onChange={enabled => preferences.edit({ enabled, prompt })} />
      </div>
      <span className="spark-subtle">启用后，个人会话和获授权的好友任务共用此偏好。提示词只发给自己的模型，不发给好友或中转。</span>
    </section>
    <div className="spark-stack">
      <div className="spark-row">
        <label className="spark-grow" htmlFor={promptId}>个人提示词</label>
        {current.source === 'environment' && !draft && <span className="spark-subtle">来自 SPARK_PERSONA</span>}
      </div>
      <textarea id={promptId} rows={7} value={prompt} disabled={busy} spellCheck={false}
        placeholder="例如：先给出最小可行方案，必要时再补充其他选择。"
        onChange={event => preferences.edit({ enabled, prompt: event.currentTarget.value })} />
      <span className="spark-subtle">{'可用变量：{{cwd}} 工作目录、{{provider}} 提供商、{{model}} 模型。'}</span>
      {(invalid || issue) && <span role="alert">{invalid || issue}</span>}
      {conflict && <span role="alert">其他窗口已更新偏好。放弃更改可载入新版本，覆盖保存会用这份草稿替换它。</span>}
      <div className="spark-row spark-personal-actions">
        <Button disabled={busy} onClick={() => setConfirm(true)}>恢复默认</Button>
        <span className="spark-subtle" role="status">{feedback}</span>
        {draft && <Button disabled={busy} onClick={preferences.discard}>放弃更改</Button>}
        <Button variant="primary" disabled={!draft || busy || !!invalid}
          onClick={() => void preferences.submit(false)}>{conflict ? '覆盖保存' : '保存'}</Button>
      </div>
    </div>
    <FriendSummaries client={client} />
    {confirm && <ConfirmSettingsChange title="恢复默认偏好？" label="确认恢复"
      description="将清除本机修改。若已设置 SPARK_PERSONA，将重新启用其中的提示词；否则将关闭个人模式。"
      close={() => setConfirm(false)} confirm={() => void preferences.submit(true)} />}
  </SettingsSection>
}

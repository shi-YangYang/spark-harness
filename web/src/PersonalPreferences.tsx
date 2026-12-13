import { useEffect, useId, useState } from 'react'
import { Button, Modal, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { personalPromptLimit } from '../../src/shared/studio.ts'
import type { createPreferences } from './preferences.ts'

export function PersonalPreferences({ preferences }: { preferences: ReturnType<typeof createPreferences> }) {
  const promptId = useId()
  const { current, draft, pending, conflict, issue, notice } = preferences.useView()
  const [confirm, setConfirm] = useState(false)
  useEffect(preferences.open, [preferences])

  if (!current) return issue ? <div role="alert" className="spark-row">
    {issue}
    <Button onClick={preferences.open}>重试</Button>
  </div> : <span role="status">正在读取个人模式…</span>

  const { enabled, prompt } = draft ?? current
  const busy = !!pending
  const status = enabled === current.enabled ? (enabled ? '已启用' : '已关闭') : (enabled ? '保存后启用' : '保存后关闭')
  const invalid = enabled && !prompt.trim() ? '请输入个人提示词。'
    : prompt.length > personalPromptLimit ? '提示词不能超过 32,768 个字符。' : ''
  const feedback = pending === 'read' ? '正在读取…' : busy ? '正在保存…' : notice || (draft ? '未保存' : '')

  return <div className="spark-personal spark-stack">
    <h2>个人偏好</h2>
    <section className="spark-stack">
      <div className="spark-row">
        <span>个人模式</span>
        <Tag tone={enabled === current.enabled && enabled ? 'success' : 'neutral'}>{status}</Tag>
        <span className="spark-grow" />
        <Switch label="启用个人模式" checked={enabled} disabled={busy}
          onChange={enabled => preferences.edit({ enabled, prompt })} />
      </div>
      <span className="spark-subtle">启用后，本人会话和获授权的好友来信都使用这份偏好。提示词只发送给自己的模型，不发给好友或中转。</span>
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
    <Modal open={confirm} title="恢复默认偏好？" closeLabel="关闭" onClose={() => setConfirm(false)}
      description="将清除本机修改。若已设置 SPARK_PERSONA，将重新启用其中的提示词；否则将关闭个人模式。"
      footer={<>
        <Button onClick={() => setConfirm(false)}>取消</Button>
        <Button variant="primary" onClick={() => { setConfirm(false); void preferences.submit(true) }}>确认恢复</Button>
      </>} />
  </div>
}

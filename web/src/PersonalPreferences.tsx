import { useEffect, useId, useState } from 'react'
import { Button, Modal, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { personalPromptLimit, type StudioApi, type UnregulatedState } from '../../src/shared/studio.ts'
import { api, describe } from './team.ts'

type Draft = StudioApi['saveUnregulated'][0]

export function PersonalPreferences() {
  const promptId = useId()
  const [current, setCurrent] = useState<UnregulatedState>()
  const [draft, setDraft] = useState<Draft>()
  const [retry, setRetry] = useState(0)
  const [issue, setIssue] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    api('unregulated', {}, controller.signal).then(value => {
      if (!controller.signal.aborted) setCurrent(value)
    }).catch(error => {
      if (!controller.signal.aborted) setIssue(describe(error))
    })
    return () => controller.abort()
  }, [retry])

  if (!current) return issue ? <div role="alert" className="spark-row">
    {issue}
    <Button onClick={() => { setIssue(''); setRetry(retry + 1) }}>重试</Button>
  </div> : <span role="status">正在读取个人模式…</span>

  const { enabled, prompt } = draft ?? current
  const dirty = enabled !== current.enabled || prompt !== current.prompt
  const invalid = enabled && !prompt.trim() ? '请输入个人提示词。'
    : prompt.length > personalPromptLimit ? '提示词不能超过 32,768 个字符。' : ''

  function edit(next: Draft) {
    setIssue('')
    setNotice('')
    setDraft(next)
  }

  async function submit(reset: boolean) {
    if (busy) return
    setConfirm(false)
    setIssue('')
    setNotice('')
    setBusy(true)
    try {
      const value = reset ? await api('resetUnregulated', {}) : await api('saveUnregulated', { enabled, prompt })
      setCurrent(value)
      setDraft(undefined)
      setNotice(reset ? '已恢复默认' : '已保存')
    } catch (error) {
      setIssue(describe(error))
    } finally {
      setBusy(false)
    }
  }

  return <div className="spark-personal spark-stack">
    <h2>个人偏好</h2>
    <section className="spark-stack">
      <div className="spark-row">
        <span>个人模式</span>
        <Tag tone={current.enabled ? 'success' : 'neutral'}>{current.enabled ? '已启用' : '已关闭'}</Tag>
        <span className="spark-grow" />
        <Switch label="启用个人模式" checked={enabled} disabled={busy} onChange={enabled => edit({ enabled, prompt })} />
      </div>
      <span className="spark-subtle">启用后，本人会话和获授权的好友来信都使用这份偏好。提示词只发送给自己的模型，不发给好友或中转。</span>
    </section>
    <div className="spark-stack">
      <div className="spark-row">
        <label className="spark-grow" htmlFor={promptId}>个人提示词</label>
        {current.source === 'environment' && !dirty && <span className="spark-subtle">来自 SPARK_PERSONA</span>}
      </div>
      <textarea id={promptId} rows={7} value={prompt} disabled={busy} spellCheck={false}
        placeholder="例如：先给出最小可行方案，必要时再补充其他选择。"
        onChange={event => edit({ enabled, prompt: event.currentTarget.value })} />
      <span className="spark-subtle">{'可用变量：{{cwd}} 工作目录、{{provider}} 提供商、{{model}} 模型。'}</span>
      {(invalid || issue) && <span role="alert">{invalid || issue}</span>}
      <div className="spark-row spark-personal-actions">
        <Button disabled={busy} onClick={() => setConfirm(true)}>恢复默认</Button>
        <span className="spark-subtle" role="status">{busy ? '正在保存…' : notice || (dirty ? '未保存' : '')}</span>
        <Button variant="primary" disabled={!dirty || busy || !!invalid} onClick={() => void submit(false)}>保存</Button>
      </div>
    </div>
    <Modal open={confirm} title="恢复默认偏好？" closeLabel="关闭" onClose={() => setConfirm(false)}
      description="将清除本机修改。若已设置 SPARK_PERSONA，将重新启用其中的提示词；否则将关闭个人模式。"
      footer={<>
        <Button onClick={() => setConfirm(false)}>取消</Button>
        <Button variant="primary" onClick={() => void submit(true)}>确认恢复</Button>
      </>} />
  </div>
}

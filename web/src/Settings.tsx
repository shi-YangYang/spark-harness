import { useState, type FormEvent } from 'react'
import { Check, Cpu, FolderOpen, KeyRound, Settings2, Sparkles, Trash2 } from 'lucide-react'
import type { Preferences, StudioState } from '../../src/shared/studio.ts'
import { api } from './api.ts'
import { Button, Input, Spinner, Switch, useAction } from './ui.tsx'

export function Settings({ state }: { state: StudioState }) {
  const { preferences, hasKey } = state
  const { busy, perform } = useAction()
  const [base, setBase] = useState(preferences.baseUrl)
  const [key, setKey] = useState<string>()
  const [vision, setVision] = useState(preferences.vision)
  const [personaEnabled, setPersonaEnabled] = useState(preferences.personaEnabled)
  const changed = base.trim().replace(/\/+$/, '') !== preferences.baseUrl
  const keepKey = hasKey && key === undefined && !changed
  const working = state.active || state.team.answering.length > 0

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const values: Preferences = {
      model: String(form.get('model')).trim(), baseUrl: base.trim(), workspace: String(form.get('workspace')),
      persona: String(form.get('persona')), personaEnabled,
      effort: String(form.get('effort')) as Preferences['effort'], vision,
      maxTokens: Number(form.get('maxTokens')), contextWindow: Number(form.get('contextWindow')),
    }
    void perform(async () => {
      await api('settings', { ...values, apiKey: key })
      setKey(undefined)
    }, '设置已保存')
  }

  return <div className="page-scroll">
    <form className="page-content stack settings" onSubmit={save}>
      <section className="panel stack">
        <h2 className="flex"><Cpu />模型连接</h2>
        <Input type="url" label="模型地址" required value={base} onChange={next => { setBase(next); setKey(undefined) }}
          maxLength={2048} placeholder="http://127.0.0.1:11434/v1" autoCorrect="off" autoComplete="off" />
        <small className="note">兼容 OpenAI Chat Completions，远程服务须使用 HTTPS。</small>
        <Input label="模型名称" name="model" required defaultValue={preferences.model} maxLength={256}
          autoCorrect="off" autoComplete="off" />
        <Input type="password" label="模型密钥" autoComplete="new-password" leftIcon={<KeyRound />}
          placeholder={keepKey ? '已配置，留空保留' : '本地无密钥服务可留空'}
          value={key ?? ''} maxLength={8192} onChange={setKey}
          rightIcon={(keepKey || key) && <Button variant="ghost" size="icon" aria-label="清除密钥" title="清除密钥"
            onClick={() => setKey('')}><Trash2 /></Button>} />
        <small className="note">{changed && hasKey ? '地址已更改，不会发送原密钥。' :
          key === '' && hasKey ? '保存后将清除当前进程的密钥。' : '输入的密钥仅在工作台进程运行期间有效。'}</small>
      </section>
      <section className="panel stack">
        <h2 className="flex"><Settings2 />模型能力</h2>
        <div className="pair">
          <Input type="number" name="contextWindow" label="上下文长度" min={512} max={10000000}
            required defaultValue={preferences.contextWindow} />
          <Input type="number" name="maxTokens" label="输出上限" min={1} max={2000000}
            required defaultValue={preferences.maxTokens} />
        </div>
        <label className="field"><span className="label">推理强度</span>
          <select name="effort" defaultValue={preferences.effort}>
            <option value="">默认</option><option value="low">低</option>
            <option value="medium">中</option><option value="high">高</option>
          </select>
        </label>
        <Switch label="图片输入" description="仅为支持图片的模型开启" checked={vision} onChange={setVision} />
      </section>
      <section className="panel stack">
        <h2 className="flex"><FolderOpen />本机工作区</h2>
        <Input label="工作区" name="workspace" required maxLength={4096} defaultValue={preferences.workspace}
          autoCapitalize="none" autoComplete="off" autoCorrect="off" />
        <small className="note">填写已有目录的绝对路径。只用于新对话，不影响已有会话。</small>
      </section>
      <section className="panel stack">
        <h2 className="flex"><Sparkles />个人偏好</h2>
        <Switch label="启用个人提示词" checked={personaEnabled} onChange={setPersonaEnabled}
          description="关闭后恢复默认风格，不影响好友代答" />
        <label className="field">
          <span className="label">个人提示词</span>
          <textarea name="persona" rows={4} defaultValue={preferences.persona} maxLength={32768}
            required={personaEnabled} placeholder="例如：请先给出简短结论，再解释原因。" />
        </label>
      </section>
      <div className="save-bar flex spread">
        <small>{working ? '请在当前任务完成后保存' : '设置仅保存在本机'}</small>
        <Button type="submit" disabled={busy || Boolean(working)}>{busy ? <Spinner /> : <Check />}保存设置</Button>
      </div>
    </form>
  </div>
}

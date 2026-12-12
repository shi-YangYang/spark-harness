import { useState } from 'react'
import { ShieldQuestion, CircleHelp } from 'lucide-react'
import type { Interaction, StudioApi } from '../../../src/shared/studio.ts'
import type { SdkUserQuestionAnswer } from '../../../src/sdk/index.ts'
import { api } from '../api.ts'
import { Button, Input, useAction } from '../ui.tsx'

type Answer = StudioApi['interact'][0]['answer']

export function InteractionCard({ item }: { item: Interaction }) {
  const { busy, perform } = useAction()
  const [rows, setRows] = useState<SdkUserQuestionAnswer['answers']>(() => item.kind === 'question' ?
    item.request.questions.map(q => ({ id: q.id, selected: [] })) : [])
  const respond = (answer: Answer) => void perform(() => api('interact', { id: item.id, answer }))
  if (item.kind === 'approval') return <div className="interaction stack">
    <h3 className="flex"><ShieldQuestion />允许这次操作？</h3>
    <p>工具：<code>{item.request.toolName}</code></p>
    {item.request.reason && <pre>{item.request.reason}</pre>}
    <div className="flex">
      <Button variant="outline" disabled={busy} onClick={() => respond({ outcome: 'rejected' })}>拒绝</Button>
      <Button disabled={busy} onClick={() => respond({ outcome: 'allowed-once' })}>仅允许一次</Button>
    </div>
  </div>

  const patch = (index: number, change: Partial<typeof rows[number]>) => setRows(current =>
    current.map((row, i) => i === index ? { ...row, ...change } : row))
  return <form className="interaction stack" onSubmit={e => {
    e.preventDefault()
    respond({ answers: rows.map(row => ({
      id: row.id, selected: row.selected, ...(row.custom?.trim() && { custom: row.custom.trim() }),
    })) })
  }}>
    {item.request.questions.map((q, i) => <fieldset className="stack" key={q.id}>
      <legend><CircleHelp />{q.header || '助手提问'}</legend>
      <h3>{q.question}</h3>
      {q.detail && <pre>{q.detail}</pre>}
      {q.options?.map(option => {
        const selected = rows[i].selected
        const on = selected.includes(option.label)
        return <label className="choice" key={option.label}>
          <input type={q.multiSelect ? 'checkbox' : 'radio'} name={q.id} checked={on}
            onChange={() => patch(i, { selected: q.multiSelect
              ? (on ? selected.filter(l => l !== option.label) : [...selected, option.label])
              : [option.label], custom: q.multiSelect ? rows[i].custom : '' })} />
          <span>{option.label}{option.description && <small>{option.description}</small>}</span>
        </label>
      })}
      <Input aria-label={'回答：' + q.question} placeholder={q.options?.length ? '或填写其他回答' : '输入回答'}
        value={rows[i].custom ?? ''} onChange={text => patch(i, {
          custom: text, selected: q.multiSelect ? rows[i].selected : [],
        })} />
    </fieldset>)}
    <div className="flex">
      <Button variant="outline" disabled={busy} onClick={() => respond({ cancelled: true })}>取消</Button>
      <Button type="submit" disabled={busy || rows.some(a => !a.selected.length && !a.custom?.trim())}>提交回答</Button>
    </div>
  </form>
}

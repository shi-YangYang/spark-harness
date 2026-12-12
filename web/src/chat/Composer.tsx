import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Bot, ChevronDown, ImagePlus, MessageCircle, Square, X } from 'lucide-react'
import type { Entry, Preferences } from '../../../src/shared/studio.ts'
import { Button, Spinner, useAction, useFeedback } from '../ui.tsx'

export type Draft = { text: string; kind: 'text' | 'ask'; image?: Entry['image']; clientId: string }
export const newDraft = (text = '', kind: Draft['kind'] = 'text'): Draft => ({
  text, kind, clientId: crypto.randomUUID(),
})
export type DraftProps = { draft: Draft; update: (draft: Draft) => void }

type ChatMode = { mode: 'personal'; preferences: Preferences; configure: () => void; running: boolean; stop?: () => Promise<unknown> }
  | { mode: 'friend'; name: string }

const types = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
type Image = NonNullable<Entry['image']>

async function readImage(file: File) {
  if (!types.includes(file.type)) throw new Error('请选择 PNG、JPEG、GIF 或 WebP 图片')
  if (file.size > 2.25 * 1024 * 1024) throw new Error('图片需小于 2.25 MB')
  return new Promise<Image>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('无法读取图片'))
    reader.onload = () => resolve({
      type: 'image', name: file.name.slice(0, 256), mimeType: file.type as Image['mimeType'],
      data: String(reader.result).split(',')[1],
    })
    reader.readAsDataURL(file)
  })
}

export function Composer(props: DraftProps & ChatMode & {
  onSend: (draft: Draft) => Promise<void>
}) {
  const { draft, update, onSend } = props
  const { busy, perform } = useAction()
  const { message } = useFeedback()
  const [loading, setLoading] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const personal = props.mode === 'personal'
  const asking = !personal && draft.kind === 'ask'
  const placeholder = personal ? '输入问题、任务或 / 命令…' :
    asking ? '向 ' + props.name + ' 的助手提问…' : '发一条私信…'
  const canSend = Boolean(draft.text.trim() || draft.image) && !busy && !loading && !(personal && props.running)

  useLayoutEffect(() => {
    const el = input.current!
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 'px'
  }, [draft.text])

  async function attach(selected: File) {
    if (!personal || loading || busy) return
    if (!props.preferences.vision) return message('请在设置中启用图片输入', true)
    setLoading(true)
    try { update({ ...draft, image: await readImage(selected) }) }
    catch (e) { message(e instanceof Error ? e.message : '无法读取图片', true) }
    finally { setLoading(false) }
  }

  function send() {
    if (!canSend) return
    void perform(async () => {
      await onSend(draft)
      update(newDraft('', draft.kind))
      input.current?.focus()
    })
  }

  return <form className="composer" onSubmit={e => { e.preventDefault(); send() }}
    onDragOver={e => { if (personal) e.preventDefault() }}
    onDrop={e => { e.preventDefault(); if (e.dataTransfer.files[0]) void attach(e.dataTransfer.files[0]) }}>
    {draft.image && <div className="attached">
      <img src={'data:' + draft.image.mimeType + ';base64,' + draft.image.data} alt="待发送图片" />
      <Button variant="outline" size="icon" aria-label="移除图片" disabled={busy}
        onClick={() => update({ ...draft, image: undefined })}><X /></Button>
    </div>}
    <textarea aria-label="消息" ref={input} rows={1} placeholder={placeholder}
      value={draft.text} readOnly={busy || loading} maxLength={personal ? 262144 : 16384}
      onChange={e => update({ ...draft, text: e.currentTarget.value, clientId: crypto.randomUUID() })}
      onPaste={e => {
        if (personal && e.clipboardData.files.length) {
          e.preventDefault()
          void attach(e.clipboardData.files[0])
        }
      }}
      onKeyDown={e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 &&
          (e.ctrlKey || e.metaKey || window.matchMedia('(pointer:fine)').matches)) {
          e.preventDefault()
          send()
        }
      }} />
    <div className="composer-tools flex spread">
      {personal ? <div className="flex grow">
        <input type="file" hidden ref={file} accept={types.join(',')} onChange={e => {
          const selected = e.target.files?.[0]
          e.target.value = ''
          if (selected) void attach(selected)
        }} />
        <Button variant="ghost" size="icon" title={props.preferences.vision ? '添加图片' : '在设置中启用图片输入'}
          aria-label="添加图片" disabled={loading || busy} onClick={() =>
            props.preferences.vision ? file.current?.click() : props.configure()}>
          {loading ? <Spinner /> : <ImagePlus />}
        </Button>
        <span className="divider" />
        <Button variant="ghost" size="sm" className="model-picker" aria-label="模型设置" title={props.preferences.model}
          onClick={props.configure}>
          <span className="truncate">{props.preferences.model}</span><ChevronDown />
        </Button>
      </div> : <div className="segmented">
        <button type="button" disabled={busy} aria-pressed={!asking} onClick={() =>
          update({ ...draft, kind: 'text', clientId: crypto.randomUUID() })}><MessageCircle />私信</button>
        <button type="button" disabled={busy} aria-pressed={asking} onClick={() =>
          update({ ...draft, kind: 'ask', clientId: crypto.randomUUID() })}><Bot />问助手</button>
      </div>}
      {personal && props.stop ? <Button variant="primary" size="icon" className="send-btn" aria-label="停止"
        disabled={busy} title="停止" onClick={() => void perform(props.stop!)}><Square fill="currentColor" /></Button> :
        <Button type="submit" className="send-btn" aria-label="发送" title="发送" disabled={!canSend} size="icon">
          {busy ? <Spinner /> : <ArrowUp />}</Button>}
    </div>
  </form>
}

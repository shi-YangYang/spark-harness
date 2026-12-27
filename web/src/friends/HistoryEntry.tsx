import { memo, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  Button, IconAgentPresetOutlineRegular, IconCheckOutlineRegular, IconCopyOutlineRegular, Toast, UserMessageBubble,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Message } from '../../../src/shared/team.ts'
import { AgentAnswer } from './AgentAnswer.tsx'
import type { HistoryHit } from './HistorySearch.tsx'
import { messageAuthor, messageStamp } from './MessageParts.tsx'
import { useCopy } from './useCopy.ts'

const copyHint = (navigator.userAgent.includes('Mac') ? '⌘C' : 'Ctrl+C') + ' 复制消息'

export const HistoryEntry = memo(function HistoryEntry({ message, previous, peer, answered, hit, tabStop, progress }: {
  message: Message; previous?: Message; answered: boolean; hit?: HistoryHit
  peer: string; tabStop: boolean; progress?: ReactNode
}) {
  const { kind, text, from } = message
  const own = from !== peer
  const author = messageAuthor(message, peer)
  const { joined, iso, exact, divider } = useMemo(() => messageStamp(message, previous), [message, previous])
  const [notice, setNotice] = useState<{ kind: 'time' | 'copy'; anchor: HTMLElement | null }>()
  const { copy, copied, copying, failed, reset } = useCopy(text)
  function show(target: HTMLElement, kind: 'time' | 'copy') {
    setNotice({ kind, anchor: target.closest<HTMLElement>('.spark-log') })
  }
  function dismiss() {
    setNotice(undefined)
    if (copied || failed) reset()
  }
  function copyMessage(target: HTMLElement) {
    void copy()
    show(target, 'copy')
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.altKey || event.shiftKey || event.nativeEvent.isComposing) return
    const { key, currentTarget } = event
    if (event.ctrlKey || event.metaKey) {
      // Leave native copy alone whenever the reader has selected any text.
      if (event.ctrlKey !== event.metaKey && key.toLowerCase() === 'c' && window.getSelection()?.isCollapsed) {
        event.preventDefault()
        if (!event.repeat) copyMessage(currentTarget)
      }
      return
    }
    if (key === 'Enter' || key === ' ') {
      event.preventDefault()
      show(currentTarget, 'time')
    } else if (key === 'Escape' && (notice?.kind === 'time' || copied || failed)) {
      event.stopPropagation()
      dismiss()
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      const row = currentTarget.closest('article')!
      const next = key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling
      const bubble = next?.querySelector<HTMLElement>('.spark-bubble')
      if (!bubble) return
      event.preventDefault()
      bubble.focus({ preventScroll: true })
      bubble.scrollIntoView({ block: 'nearest' })
    }
  }
  return <article className="spark-entry" data-own={own} data-message-id={message.id} data-joined={joined}
    data-agent={kind === 'reply'} title={exact} aria-label={author}>
    <time className={divider ? 'spark-divider spark-subtle' : 'spark-exact-time'} dateTime={iso}
      title={exact} aria-label={exact}>{divider ?? exact}</time>
    <small className="spark-row spark-subtle spark-entry-meta" data-copy-hint={copyHint}>
      <span className="spark-row spark-task-author">
        {kind === 'reply' && <IconAgentPresetOutlineRegular size={15} />}
        {author}
      </span>
      {kind === 'ask' && own && !answered && <span>未收到回复</span>}
    </small>
    <div className="spark-message-line">
      {/* Only the incoming message body counts as read, not its label or action. */}
      <UserMessageBubble className="spark-bubble" tabIndex={tabStop ? 0 : -1} onKeyDown={onKeyDown}
        aria-keyshortcuts="Control+C Meta+C"
        aria-description={'按上下方向键切换消息，按回车查看发送时间，未选中文字时按 ' + copyHint}
        onFocus={({ currentTarget }) => {
          // The host's clipboard fallback briefly focuses a temporary textarea.
          if (copying) show(currentTarget, 'copy')
          else if (currentTarget.matches(':focus-visible')) show(currentTarget, 'time')
        }}
        onBlur={dismiss}
        onClick={({ currentTarget }) => {
          // A drag or double-click belongs to native text selection.
          if (notice?.kind === 'time' || !window.getSelection()?.isCollapsed) dismiss()
          else show(currentTarget, 'time')
        }}>
        <div className={own ? undefined : 'spark-message'} dir="auto">{hit ? <>
          {text.slice(0, hit.start)}<mark>{text.slice(hit.start, hit.end)}</mark>{text.slice(hit.end)}
        </> : kind === 'reply' ? <AgentAnswer text={text} /> : text}</div>
      </UserMessageBubble>
      <Button size="sm" className="spark-copy-message" tabIndex={-1} aria-label="复制消息" title="复制消息"
        aria-busy={copying} onClick={({ currentTarget }) => {
          currentTarget.parentElement!.querySelector<HTMLElement>('.spark-bubble')!.focus({ preventScroll: true })
          copyMessage(currentTarget)
        }}>
        {copied ? <IconCheckOutlineRegular size={15} /> : <IconCopyOutlineRegular size={15} />}
      </Button>
    </div>
    {notice?.kind === 'time' && <Toast text={exact} anchor={notice.anchor} onDone={dismiss} />}
    {notice?.kind === 'copy' && (copied || failed) && <Toast anchor={notice.anchor}
      text={copied ? '消息已复制' : '复制失败，请选中消息后手动复制。'} tone={copied ? 'success' : undefined}
      holdMs={copied ? 1000 : 3500} onDone={dismiss} />}
    {progress}
  </article>
})

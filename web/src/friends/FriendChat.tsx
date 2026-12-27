import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  Button, IconAgentPresetOutlineRegular, IconCheckOutlineRegular, IconChevronLeftOutlineRegular, IconCopyOutlineRegular,
  IconRefreshOutlineRegular, IconSearchOutlineRegular, IconSettingsOutlineRegular,
  InlineEditor, isBehindModal, Modal, StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../../src/shared/studio.ts'
import type { Friend } from '../../../src/shared/team.ts'
import { AccessDecision } from './AccessDecision.tsx'
import { reviewOf, type Review } from './access.ts'
import { RequestAccess } from './RequestAccess.tsx'
import { ChatSettings, reasons, useAccessConnection } from './AgentAccess.tsx'
import { FriendAvatar, Identity } from './FriendIdentity.tsx'
import { maxDraftLength, staleDraft, taskRevision } from './drafts.ts'
import { History } from './History.tsx'
import { isPanelFind } from './panelFind.ts'
import { TaskQueue } from './PendingQuestions.tsx'
import { useCopy } from './useCopy.ts'
import type { Team } from '../team.ts'

type Props = { client: Team; friend: Friend; team: TeamState }
type Restriction = keyof typeof reasons | 'locked'

const retryHint = '原样重试不会多发一条，修改后再发是新消息。'

function CopyDraft({ text }: { text: string }) {
  const { copy, copied, copying, failed, reset } = useCopy(text)
  return <>
    <Button size="sm" variant="outline" className="spark-copy-draft"
      aria-busy={copying} onClick={() => void copy()}>
      {copied ? <IconCheckOutlineRegular size={15} /> : <IconCopyOutlineRegular size={15} />}
      <span aria-live="polite">{copied ? '草稿已复制' : '复制草稿'}</span>
    </Button>
    {failed && <Modal open title="草稿" closeLabel="关闭" onClose={reset}
      className="spark-modal spark-chat-dialog" contentClassName="spark-scroll">
      <div className="spark-stack">
        <span role="alert" className="spark-error">复制失败，请手动复制下方草稿。</span>
        <textarea className="spark-copy-text" aria-label="草稿" readOnly data-modal-autofocus
          rows={6} value={text} onFocus={event => event.currentTarget.select()} />
      </div>
    </Modal>}
  </>
}

function plainEscape(event: KeyboardEvent<HTMLElement>) {
  return event.key === 'Escape' && !event.defaultPrevented && !event.ctrlKey && !event.metaKey
    && !event.altKey && !event.shiftKey && !event.getModifierState('AltGraph')
    && event.target instanceof Node && event.currentTarget.contains(event.target) && !isBehindModal(event.currentTarget)
}

function MessageDraft({ client, friend, restriction }: Props & { restriction?: Restriction }) {
  const draft = client.drafts.useDraft(friend.friendshipId)
  const { text, sending, error, answered } = draft
  const revision = taskRevision(friend)
  const stale = text && staleDraft(draft, revision)
  const tooLong = text.length > maxDraftLength
  const hasContent = text.trim().length > 0
  const canSend = !sending && !answered && !restriction && !stale && !tooLong && hasContent
  const retry = canSend && error?.kind === 'unconfirmed'
  const action = retry ? '原样重试' : '发送消息'
  const noteId = useId()
  const note = restriction ? undefined : error?.kind === 'access' ? '请修改草稿后再发送。'
    : stale ? '对方的授权已变化，请修改草稿后再发送。' : retry && retryHint
  const editor = useRef<HTMLDivElement>(null)
  const restore = useRef(false)
  function send() {
    if (!canSend) return
    restore.current = !!editor.current?.contains(document.activeElement)
    void client.drafts.send(friend, draft)
  }
  // Disabling the field can move focus to the body. Restore it after sending
  // without stealing focus from a dialog or another chat.
  useLayoutEffect(() => {
    if (sending || !restore.current) return
    restore.current = false
    const input = editor.current?.querySelector<HTMLTextAreaElement>('textarea:enabled')
    if (input && document.activeElement === document.body && !isBehindModal(input)) input.focus()
  }, [sending])
  // InlineEditor always autofocuses on mount. Keep that for opening a chat,
  // but mount a newly unlocked field disabled and enable it before paint.
  const showEditor = !restriction || hasContent || !!sending
  const [editorReady, setEditorReady] = useState(showEditor)
  useLayoutEffect(() => { setEditorReady(showEditor) }, [showEditor])
  if (!showEditor) return null
  return <div className="spark-editor" ref={editor}>
    <div className="spark-stack spark-draft-notes">
      {tooLong && <small role="alert" className="spark-error">消息不能超过 16,384 个字符。</small>}
      {error && <small role="alert" className="spark-error">{error.message}</small>}
      {note && <small id={noteId} role="status" className="spark-subtle">{note}</small>}
    </div>
    <div className="spark-row spark-compose">
      <fieldset className="spark-compose-field" disabled={!editorReady || sending || !!restriction}
        aria-describedby={note ? noteId : undefined}
        onKeyDownCapture={event => {
          // Holding Enter to open a chat must not submit its restored draft.
          // Esc belongs to the IME first, not the editor's cancel action.
          if (event.key !== 'Escape' && (event.key !== 'Enter' || event.shiftKey)) return
          if (event.key === 'Escape' && !plainEscape(event)) {
            event.stopPropagation()
            return
          }
          const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
          // InlineEditor saves on any non-Shift Enter. Match the workbench's send gestures.
          const nonSubmit = event.key === 'Enter' && (event.altKey || event.getModifierState('AltGraph')
            || (event.ctrlKey && event.metaKey))
          if (!composing && !event.repeat && !nonSubmit) return
          event.stopPropagation()
          if (!composing) event.preventDefault()
        }}>
        <InlineEditor label="消息" value={text} onChange={text => client.drafts.edit(friend, text)}
          onSave={send} onCancel={() => client.open()} />
        {!text && <span aria-hidden="true">输入消息</span>}
      </fieldset>
      {restriction && !sending && hasContent && <CopyDraft key={draft.clientId} text={text} />}
    </div>
    {!restriction && <Button className="spark-send" variant="primary" disabled={!canSend} aria-busy={sending}
      aria-label="发送消息" aria-description={retry ? retryHint : undefined} title={action} onClick={send}>
      {sending ? <StateDot state="ongoing" /> : retry ? <IconRefreshOutlineRegular size={18} /> : (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="M2 7.54 6.73 2.81Q8 1.1 9.27 2.81L14 7.54M8 2v13" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
      )}
      <span className="spark-send-label">{action}</span>
    </Button>}
  </div>
}

// Opening a chat moves focus before the user releases Enter.
function preventRepeatedEnter(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key === 'Enter' && event.repeat) event.preventDefault()
}

export function FriendChat(props: Props) {
  const { client, friend, team } = props
  const { online } = useAccessConnection(client, team)
  const restriction = !online ? 'waiting'
    : !team.taskAccessSupported ? 'upgrade'
      : taskRevision(friend) !== undefined ? undefined
        : friend.agentAccess?.canAsk === false ? 'locked' : 'waiting'
  const pending = team.pendingByFriend[friend.friendshipId] ?? []
  const incoming = team.taskAccessSupported ? reviewOf(friend) : undefined
  const [review, setReview] = useState<Review>()
  const [showSettings, setShowSettings] = useState(false)
  const [showPending, setShowPending] = useState(false)
  const [searching, setSearching] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const searchButton = useRef<HTMLButtonElement>(null)
  const searchOrigin = useRef<HTMLElement | null>(null)
  function closeSearch() {
    searchOrigin.current ??= searchButton.current
    setSearching(false)
  }
  // A compact chat restores the draft and access buttons only after Find closes.
  useLayoutEffect(() => {
    const origin = searchOrigin.current
    if (searching || !origin) return
    searchOrigin.current = null
    // A message may be virtualized out, or access revoked, during search.
    const next = origin.isConnected && !origin.matches(':disabled') ? origin : searchButton.current
    next?.focus({ preventScroll: true })
  }, [searching])
  function escape(event: KeyboardEvent<HTMLDivElement>) {
    if (!plainEscape(event)) return
    // Outside Find, leave the editor and message feedback to their own handlers.
    if (!searching && event.target !== panel.current && !(event.target instanceof HTMLButtonElement)) return
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    event.preventDefault()
    if (event.repeat) return
    if (searching) closeSearch()
    else client.open()
  }
  const reviewAtCenter = incoming && restriction && !friend.last
  const invitation = incoming && <>
    <span>对方申请访问我的 Agent</span>
    <Button key={incoming.requestId} variant="primary" className="spark-view-request" aria-haspopup="dialog"
      onKeyDown={preventRepeatedEnter} onClick={() => setReview(incoming)}>查看申请</Button>
  </>
  const empty = !restriction && <div className="spark-stack spark-task-start">
    <IconAgentPresetOutlineRegular size={36} />
    <h2>发送给 <bdi>@{friend.handle}</bdi> 的 Agent</h2>
  </div>
  return <div className="spark-chat" onKeyDownCapture={event => {
    if (friend.last && isPanelFind(event)) {
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      if (searching) {
        const field = event.currentTarget.querySelector<HTMLInputElement>('.spark-history-search input')
        field?.focus()
        field?.select()
      } else {
        searchOrigin.current = event.target instanceof HTMLElement ? event.target : null
        setSearching(true)
      }
      return
    }
    // Only Find takes precedence over the editor's own cancel action.
    if (searching) escape(event)
  }} onKeyDown={searching ? undefined : escape}>
    <header className="spark-row">
      <Button size="sm" aria-label="返回好友列表" title="返回好友列表" onClick={() => client.open()}>
        <IconChevronLeftOutlineRegular size={16} />
      </Button>
      <FriendAvatar user={friend} />
      <Identity user={friend} compact agent />
      {pending.length > 0 && <span className="spark-row spark-chat-status">
        <Button size="sm" variant="outline" className="spark-pending" aria-haspopup="dialog"
          onClick={() => setShowPending(true)}>任务队列 {pending.length}</Button>
      </span>}
      {friend.last && <Button size="sm" ref={searchButton} className="spark-find" aria-label="搜索聊天记录"
        title="搜索聊天记录" aria-keyshortcuts="Control+F Meta+F" aria-expanded={searching}
        onClick={() => searching ? closeSearch() : setSearching(true)}>
        <IconSearchOutlineRegular size={17} />
      </Button>}
      <Button size="sm" className="spark-chat-options" aria-label="聊天设置" title="聊天设置" aria-haspopup="dialog"
        onKeyDown={preventRepeatedEnter} onClick={() => setShowSettings(true)}>
        <IconSettingsOutlineRegular size={16} /><span>聊天设置</span>
      </Button>
    </header>
    <div className="spark-chat-panel" ref={panel} tabIndex={-1} role="region" aria-label={'@' + friend.handle + ' 的 Agent 聊天'}>
      {invitation && !reviewAtCenter && <div className="spark-row spark-review-link">{invitation}</div>}
      <History {...props} obscured={showPending || !!review} empty={empty} searching={searching} closeSearch={closeSearch} />
      {restriction && <div className="spark-stack spark-access-step" data-empty={!friend.last || undefined}>
        {!friend.last && <IconAgentPresetOutlineRegular size={36} aria-hidden="true" />}
        {reviewAtCenter && invitation}
        {restriction === 'locked' ? <RequestAccess client={client} friend={friend} reverse={!!incoming}
          key={incoming?.requestId ?? friend.agentAccess?.canAskRevision}
          focusOnRequest={() => panel.current?.focus({ preventScroll: true })} />
          : <span className="spark-access-state" role="status">{reasons[restriction]}</span>}
      </div>}
      <MessageDraft {...props} restriction={restriction} />
    </div>
    {review && <AccessDecision client={client} team={team} review={review} onClose={() => setReview(undefined)} />}
    {showSettings && <ChatSettings {...props} onClose={() => setShowSettings(false)} />}
    {showPending && <TaskQueue {...props} ids={pending} onClose={() => setShowPending(false)} />}
  </div>
}

import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  Button, IconAgentPresetOutlineRegular, IconCheckOutlineRegular, IconChevronLeftOutlineRegular, IconCopyOutlineRegular,
  IconRefreshOutlineRegular, IconSearchOutlineRegular, IconSettingsOutlineRegular,
  InlineEditor, isBehindModal, Modal, StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TeamState } from '../../../src/shared/studio.ts'
import type { Friend } from '../../../src/shared/team.ts'
import { accessGuide, ChatSettings, reasons, useAccessConnection } from './AgentAccess.tsx'
import { FriendAvatar, Identity } from './FriendIdentity.tsx'
import { maxDraftLength, staleDraft, taskRevision } from './drafts.ts'
import { History } from './History.tsx'
import { isPanelFind } from './panelFind.ts'
import { TaskQueue } from './PendingQuestions.tsx'
import { useCopy } from './useCopy.ts'
import type { Team } from '../team.ts'

type Props = { client: Team; friend: Friend; team: TeamState }
type Restriction = keyof typeof reasons

const retryHint = '原样重试不会多发一条，修改后再发是新消息。'

function ComposerCopy({ kind, text }: { kind: 'draft' | 'guide'; text: string }) {
  const { copy, copied, copying, failed, reset } = useCopy(text)
  const draft = kind === 'draft'
  const label = draft ? '草稿' : '开通说明'
  return <>
    <Button size="sm" variant={draft ? 'outline' : undefined} className={'spark-copy-' + kind}
      aria-busy={copying} onClick={() => void copy()}>
      {copied ? <IconCheckOutlineRegular size={15} /> : <IconCopyOutlineRegular size={15} />}
      <span aria-live="polite">{copied ? (draft ? '草稿已复制' : '已复制') : '复制' + label}</span>
    </Button>
    {failed && <Modal open title={label} closeLabel="关闭" onClose={reset}
      className="spark-modal spark-chat-dialog" contentClassName="spark-scroll">
      <div className="spark-stack">
        <span role="alert" className="spark-error">复制失败，请手动复制下方{label}。</span>
        <textarea className="spark-copy-text" aria-label={label} readOnly data-modal-autofocus
          rows={6} value={text} onFocus={event => event.currentTarget.select()} />
      </div>
    </Modal>}
  </>
}

function MessageDraft({ client, friend, team, restriction }: Props & { restriction?: Restriction }) {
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
  const { displayName, handle } = friend
  const name = displayName && displayName !== handle && displayName !== '@' + handle ? displayName : '对方'
  const note = restriction === 'locked'
    ? <><bdi>{name}</bdi>未开启权限</>
    : restriction ? reasons[restriction]
      : error?.kind === 'access' ? '请修改草稿后再发送。'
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
  return <div className="spark-editor" ref={editor}>
    <div className="spark-stack spark-draft-notes">
      {tooLong && <small role="alert" className="spark-error">消息不能超过 16,384 个字符。</small>}
      {error && <small role="alert" className="spark-error">{error.message}</small>}
      {note && <div className="spark-row spark-task-route">
        <small id={noteId} role="status" className="spark-subtle">{note}</small>
        {restriction === 'locked' && team.user && <ComposerCopy kind="guide" text={accessGuide(team.user.handle)} />}
      </div>}
    </div>
    <div className="spark-row spark-compose">
      <fieldset className="spark-compose-field" disabled={sending || !!restriction} aria-describedby={note ? noteId : undefined}
        onKeyDownCapture={event => {
          // Holding Enter to open a chat must not submit its restored draft.
          // Esc belongs to the IME first, not the editor's cancel action.
          if (event.key !== 'Escape' && (event.key !== 'Enter' || event.shiftKey)) return
          const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
          if (composing || event.repeat) event.stopPropagation()
          if (event.repeat && !composing) event.preventDefault()
        }}>
        <InlineEditor label="消息" value={text} onChange={text => client.drafts.edit(friend, text)}
          onSave={send} onCancel={() => client.open()} />
        {!text && <span aria-hidden="true">{restriction ? '暂时无法发送' : '输入消息'}</span>}
      </fieldset>
      {restriction && !sending && hasContent && <ComposerCopy key={draft.clientId} kind="draft" text={text} />}
    </div>
    <Button className="spark-send" variant="primary" disabled={!canSend} aria-busy={sending}
      aria-label="发送消息" aria-description={retry ? retryHint : undefined} title={action} onClick={send}>
      {sending ? <StateDot state="ongoing" /> : retry ? <IconRefreshOutlineRegular size={18} /> : (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="M2 7.54 6.73 2.81Q8 1.1 9.27 2.81L14 7.54M8 2v13" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
      )}
      <span className="spark-send-label">{action}</span>
    </Button>
  </div>
}

export function FriendChat(props: Props) {
  const { client, friend, team } = props
  const { online } = useAccessConnection(client, team)
  const restriction = !online ? 'waiting'
    : !team.taskAccessSupported ? 'upgrade'
      : taskRevision(friend) !== undefined ? undefined
        : friend.agentAccess?.canAsk === false ? 'locked' : 'waiting'
  const pending = team.pendingByFriend[friend.friendshipId] ?? []
  const [showSettings, setShowSettings] = useState(false)
  const [showPending, setShowPending] = useState(false)
  const [searching, setSearching] = useState(false)
  const searchButton = useRef<HTMLButtonElement>(null)
  const searchOrigin = useRef<HTMLElement | null>(null)
  function closeSearch() {
    setSearching(false)
    const origin = searchOrigin.current
    searchOrigin.current = null
    // A message may be virtualized out, or access revoked, during search.
    const next = origin?.isConnected && !origin.matches(':disabled') ? origin : searchButton.current
    next?.focus({ preventScroll: true })
  }
  const empty = <div className="spark-stack spark-task-start">
    <IconAgentPresetOutlineRegular size={36} />
    <h2>{restriction === 'locked' ? reasons.locked : restriction ? '暂无消息'
      : <>发送给 <bdi>@{friend.handle}</bdi> 的 Agent</>}</h2>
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
    // Escape closes the search before InlineEditor can leave the conversation.
    if (!searching || event.key !== 'Escape' || event.defaultPrevented || isBehindModal(event.currentTarget)
      || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    event.preventDefault()
    if (!event.repeat) closeSearch()
  }}>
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
      <Button size="sm" className="spark-chat-options" aria-label="聊天设置" title="聊天设置" aria-haspopup="dialog" onClick={() => setShowSettings(true)}>
        <IconSettingsOutlineRegular size={16} /><span>聊天设置</span>
      </Button>
    </header>
    <div className="spark-chat-panel">
      <History {...props} obscured={showPending} empty={empty} searching={searching} closeSearch={closeSearch} />
      <MessageDraft {...props} restriction={restriction} />
    </div>
    {showSettings && <ChatSettings {...props} onClose={() => setShowSettings(false)} />}
    {showPending && <TaskQueue {...props} ids={pending} onClose={() => setShowPending(false)} />}
  </div>
}

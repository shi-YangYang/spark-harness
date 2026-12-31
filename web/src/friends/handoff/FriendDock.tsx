import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {} from '@deepseek-ai/dsh-agent-preset-registry/types'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { InputZone, SessionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  Button, IconChevronDownOutlineRegular, IconMailReadOutlineRegular, IconUsersOutlineRegular, isBehindModal, Modal, StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { FriendRecipient } from '../../../../src/shared/studio.ts'
import type { Friend } from '../../../../src/shared/team.ts'
import { FriendAvatar } from '../FriendIdentity.tsx'
import { RequestAccess, requestStatus } from '../RequestAccess.tsx'
import { FriendChoices } from '../FriendChoices.tsx'
import { SignInDialog } from '../SignIn.tsx'
import { taskRevision } from '../drafts.ts'
import { friendAddressSpan, friendDraftAddress } from './friend-address.ts'
import type { FriendHandoff } from './friend-handoff.ts'
import type { ClientContext } from '../../plugin.tsx'
import { api, type Team } from '../../team.ts'

const label = '选择好友 Agent'
type Dock = Pick<PropsRuntime<'conversation.input.left'>,
  'sessionId' | 'useSessions' | 'useSession' | 'useInput' | 'usePanelInfo' | 'inputActions'> & {
  ctx: ClientContext; client: Team; handoff: FriendHandoff; showFriends: () => void
}
type Editor = Pick<Dock, 'inputActions' | 'client'> & Pick<InputZone, 'input'> & {
  friends: Friend[]; openAgent: (friend?: Friend) => void; editor: () => SessionInput | undefined
  preserved: ReturnType<FriendHandoff['usePreserved']>
  notice: (content: ReactNode) => ReactNode
}

function personal(summary?: SessionSummary) {
  return summary?.projectionValues?.agentPreset === 'spark-friends' && !summary.parentId && !summary.origin &&
    (summary.retainedBy.mainView ?? 0) > 0
}

function processing({ session, input }: InputZone) {
  return session.running || session.awaitingFirstTurn || session.pendingSubmissions.length > 0 || input.queue.length > 0
}

type Directory = Pick<Editor, 'friends' | 'openAgent' | 'client'> & { close: () => void }

function Picker({ client, friends, openAgent, choose, close, warning, busy, changingFrom }: Directory & {
  choose: (friend: Friend) => void; warning?: string; busy?: boolean; changingFrom?: string
}) {
  const [query, setQuery] = useState('')
  return <Modal open title={label} closeLabel="关闭" onClose={close}
    className="spark-modal spark-people-dialog spark-choice-dialog" contentClassName="spark-scroll"
    description={changingFrom ? '选择后打开新的好友模式会话，原对话和草稿都会保留。' : '选择后只填入账号，写好任务再发送。'}>
    <FriendChoices client={client} openLocked={openAgent} busy={busy} friends={friends} excludeId={changingFrom} query={query} onQuery={setQuery} warning={warning}
      empty={<div className="spark-row">
        <span className="spark-subtle">还没有其他好友</span>
        <Button size="sm" onClick={() => openAgent()}>前往好友列表</Button>
      </div>}
      choice={friend => ({
        label: '选择 @' + friend.handle + ' 的 Agent',
        onPick: !changingFrom && warning ? undefined : () => choose(friend),
      })} />
  </Modal>
}

function SwitchPicker({ handoff, sessionId, ...directory }: Directory & Pick<Dock, 'handoff'> & {
  sessionId: SessionSummary['id']; changingFrom: string
}) {
  const action = handoff.useStart(sessionId)
  return <Picker {...directory} {...action} />
}

function RecipientButton({ friend, action, open, onClick }: {
  friend?: Friend; action: string; open: boolean; onClick: () => void
}) {
  const identity = friend && friend.displayName + ' @' + friend.handle
  return <Button size="sm" className="spark-choose" aria-label={action} aria-description={identity}
    title={identity ? identity + ' · ' + action : action} aria-haspopup="dialog" aria-expanded={open} onClick={onClick}>
    {friend ? <>
      <FriendAvatar user={friend} />
      <bdi className="spark-recipient">{friend.displayName}</bdi>
      <span className="spark-recipient-handle">@{friend.handle}</span>
    </> : <>
      <IconUsersOutlineRegular size={16} />
      <span className="spark-choose-label">{label}</span>
    </>}
    <IconChevronDownOutlineRegular size={12} />
  </Button>
}

function DockRequest({ client, friend, input, editor, canRequest = true }: Pick<Editor, 'client' | 'input' | 'editor'> & {
  friend: Friend; canRequest?: boolean
}) {
  const slot = useRef<HTMLSpanElement>(null)
  // The native editor and the team snapshot advance independently. Never act
  // on a stale draft, or focus the submit-capable editor while Enter is held.
  function current() {
    const live = editor()?.state.getSnapshot()
    return live?.phase === 'plain' && live.draftRev === input.draftRev && live.attachmentIds === input.attachmentIds
  }
  return <span ref={slot} className="spark-row spark-dock-access" tabIndex={-1} role="group" aria-label={'@' + friend.handle}>
    <span>@{friend.handle}</span>
    {canRequest ? <RequestAccess key={friend.friendshipId + ':' + friend.agentAccess?.canAskRevision}
      compact client={client} friend={friend} canRequest={current} focusOnRequest={() => slot.current?.focus()} />
      : <span className="spark-subtle" role="status">{requestStatus(friend, true) ?? '对方未授权'}</span>}
  </span>
}

function ChooseFriend({ client, friends, openAgent, input, inputActions, editor, preserved, notice }: Editor) {
  const [draft, setDraft] = useState<typeof input>()
  const [failed, setFailed] = useState(false)
  const resume = useRef<SessionInput | undefined>(undefined)
  // Modal restores its trigger on close. Only an actual edit transfers the
  // keyboard back to the same native editor, including its stored caret.
  useLayoutEffect(() => {
    const target = resume.current
    resume.current = undefined
    if (target && target === editor()) target.focus()
  }, [draft])
  const span = draft && friendAddressSpan(draft, friends)
  const changed = draft && (draft.draftRev !== input.draftRev || draft.attachmentIds !== input.attachmentIds)
  const warning = failed || changed ? '草稿或会话已变化，请关闭后重新选择。'
    : !span ? '草稿中可能已有称呼或指令，请先手动整理。' : undefined
  const address = friendDraftAddress(input, friends)
  const fill = preserved?.fill
  function feedback() {
    let message: string
    if (address) {
      if (preserved && address.friend.friendshipId !== preserved.friend.friendshipId) {
        message = '草稿中是 @' + address.friend.handle + '，未改为 @' + preserved.friend.handle
      } else if (taskRevision(address.friend) === undefined) {
        return <DockRequest client={client} friend={address.friend} input={input} editor={editor} />
      } else return null
    } else if (!preserved) return null
    else if (fill) message = '原草稿已保留'
    else {
      const content = input.attachmentIds.length ? input.draft ? '草稿和附件' : '附件' : '草稿'
      message = '已保留原' + content + '，请整理后手动选人'
    }
    return <span role="status" className="spark-subtle spark-kept-draft">{message}</span>
  }
  function choose(friend: Friend) {
    const target = editor()
    if (warning || !span || !target || !target.canInsertReferences() || taskRevision(friend) === undefined ||
      target.state.getSnapshot().attachmentIds !== draft?.attachmentIds ||
      !inputActions.insertText('@' + friend.handle + (span.keepSeparator ? '' : ' '), span)) {
      setFailed(true)
      return
    }
    resume.current = target
    setDraft(undefined)
  }
  return <>
    <RecipientButton friend={address?.friend} action={address ? '改选好友 Agent' : label} open={!!draft}
      onClick={() => { setFailed(false); setDraft(input) }} />
    {notice(<>
      {fill && <Button size="sm" className="spark-fill-address" onClick={fill}>
        填入 @{preserved.friend.handle}
      </Button>}
      {feedback()}
    </>)}
    {draft && <Picker client={client} friends={friends} openAgent={openAgent} choose={choose}
      close={() => setDraft(undefined)} warning={warning} />}
  </>
}

function Recipient({ session, handoff, ...props }: Editor & InputZone & Pick<Dock, 'handoff'>) {
  const [recipient, setRecipient] = useState<FriendRecipient | 'failed'>()
  const [attempt, retry] = useState(0)
  const [changing, setChanging] = useState(false)
  const { sessionId } = session
  const busy = processing({ session, input: props.input })
  // A binding is established by the actual tool dispatch, not by a draft,
  // a reply, or an inbox notification. Re-read after the native turn settles.
  useEffect(() => {
    if (busy) {
      setRecipient(current => current && current !== 'failed' && current.status === 'bound' ? current : undefined)
      return
    }
    const stop = new AbortController()
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(8000)])
    void api('friendRecipient', { sessionId }, signal).then(value => {
      if (!stop.signal.aborted) setRecipient(value)
    }, () => { if (!stop.signal.aborted) setRecipient('failed') })
    return () => stop.abort()
  }, [sessionId, busy, attempt])

  if (recipient && recipient !== 'failed' && recipient.status !== 'unbound') {
    const friend = recipient.status === 'bound' && props.friends.find(f => f.friendshipId === recipient.friendshipId)
    if (!friend) return props.notice(<span role="status">账号或好友关系已变化，请新建好友模式会话。</span>)
    // A conflicting address cannot override the thread's binding or request on its behalf.
    const locked = taskRevision(friend) === undefined
    const canRequest = locked && !busy && (props.input.draft.trimStart().startsWith('@')
      ? friendDraftAddress(props.input, props.friends)?.friend === friend
      : !!friendAddressSpan(props.input, props.friends))
    const unread = friend.unread
    const unreadLabel = unread ? unread + ' 条未读' : undefined
    return <>
      <RecipientButton friend={friend} action="换一位" open={changing} onClick={() => setChanging(true)} />
      {locked && props.notice(<DockRequest client={props.client} friend={friend} input={props.input}
        editor={props.editor} canRequest={canRequest} />)}
      <Button size="sm" className="spark-view-agent" aria-label="查看 Agent 聊天" title="查看 Agent 聊天"
        aria-description={unreadLabel} onClick={() => props.openAgent(friend)}>
        <IconMailReadOutlineRegular size={17} />
        {unread > 0 && <span className="spark-count" title={unreadLabel} aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
      </Button>
      <span role="status" className="spark-agent-notice">{unreadLabel && 'Agent 聊天有 ' + unreadLabel}</span>
      {changing && <SwitchPicker client={props.client} handoff={handoff} sessionId={sessionId} close={() => setChanging(false)}
        friends={props.friends} changingFrom={friend.friendshipId} openAgent={props.openAgent} />}
    </>
  }
  if (busy) return null
  if (recipient === 'failed') return props.notice(<>
    <span role="alert">暂时无法确认本会话的好友。</span>
    <Button size="sm" variant="outline" onClick={() => { setRecipient(undefined); retry(attempt + 1) }}>重试</Button>
  </>)
  if (!recipient) return <span role="status" aria-label="正在确认好友"><StateDot state="ongoing" /></span>
  if (!props.friends.length) return <Button size="sm" className="spark-choose" aria-label="前往好友列表" title="前往好友列表"
    onClick={() => props.openAgent()}><IconUsersOutlineRegular size={16} /><span className="spark-choose-label">前往好友列表</span></Button>
  if (props.input.phase !== 'plain') return null
  return <ChooseFriend {...props} />
}

function TeamRecipient({ client, showFriends, useSession, useInput, inputActions, ctx, handoff }: Dock) {
  const { state, issue, retry } = client.useView()
  const team = state?.team
  const session = useSession((s: InputZone['session']) => s)
  const input = useInput((s: InputZone['input']) => s)
  const { sessionId } = session
  // Only actionable feedback needs the full-width slot. Portal it so that draft
  // edits do not re-register the slot or remount a focused access request.
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'spark-friend-feedback', order: 15,
  }, owner => owner.sessionId === sessionId ? <div ref={setTarget} className="spark-row spark-friend-feedback" /> : null)),
  [ctx, sessionId])
  const notice = (content: ReactNode) => target && createPortal(content, target)
  const [loginRelay, setLoginRelay] = useState<string>()
  const signingIn = team && !team.user && loginRelay === team.relay
  // The team stream, not a late form response, determines when login is complete.
  // Cancel leaves focus restoration to Modal; success removes its trigger.
  useLayoutEffect(() => {
    if (loginRelay === undefined || signingIn) return
    setLoginRelay(undefined)
    if (team?.relay === loginRelay && !isBehindModal(document.body)) editor()?.focus()
  }, [loginRelay, signingIn, team?.relay])
  function open(friend?: Friend) {
    client.open(friend)
    showFriends()
  }
  const preserved = handoff.usePreserved(sessionId, editor, inputActions)
  const connection = issue && <>
    <span role="alert">{issue}</span>
    {retry && <Button size="sm" onClick={retry}>立即重试</Button>}
  </>
  if (issue && !signingIn) return notice(connection)
  if (team && !team.user) return <>
    <Button size="sm" className="spark-choose" aria-haspopup="dialog" aria-expanded={signingIn}
      aria-label="登录 Spark" title="登录 Spark" onClick={event => { event.currentTarget.focus(); setLoginRelay(team.relay) }}>
      <IconUsersOutlineRegular size={16} /><span className="spark-choose-label">登录 Spark</span>
    </Button>
    {signingIn && <SignInDialog relay={team.relay} onClose={() => setLoginRelay(undefined)}
      connection={connection || (team.error && <span role="alert" className="spark-error">{team.error}</span>)} />}
  </>
  if (team?.error || team?.status === 'offline') return notice(<span role="alert">{team.error || '连接已断开，正在重连'}</span>)
  if (!team?.snapshot || !team.user || team.status !== 'online') return <span role="status" aria-label="正在同步通讯录"><StateDot state="ongoing" /></span>
  if (!team.taskAccessSupported) return notice(<span role="status">请联系管理员升级服务后再使用好友的 Agent。</span>)
  const { friends } = team.snapshot
  function editor() {
    const binding = ctx.sessions.binding(sessionId)
    if (!binding || ctx.layout.panelInfo.getSnapshot().activePanelId !== null ||
      !personal(ctx.sessions.list.getSnapshot().byId[sessionId])) return
    const target = ctx.conversation.input.for(binding.ctx)
    const current = binding.session.getSnapshot()
    if (current.removed || current.openState !== 'open' || processing({ session: current, input: target.state.getSnapshot() })) return
    return target
  }
  return <Recipient client={client} key={JSON.stringify([sessionId, team.relay, team.user.handle, team.friendSummaries?.revision])}
    session={session} input={input} inputActions={inputActions} editor={editor} friends={friends} openAgent={open}
    handoff={handoff} preserved={preserved} notice={notice} />
}

export function FriendDock(props: Dock) {
  const { ctx, sessionId, useSession, useSessions, usePanelInfo } = props
  const main = usePanelInfo((info: PanelInfo) => info.activePanelId === null)
  const friendMode = useSessions((state: SessionListState) => personal(state.byId[sessionId]))
  const open = useSession((session: InputZone['session']) => !session.removed && !session.subagent && session.openState === 'open')
  const active = main && friendMode && open
  useEffect(() => {
    if (!active) return
    return ctx.slots.inject('conversation.input.placeholder', () => ctx.slots.register({
      name: 'conversation.input.placeholder', select: owner => owner.sessionId === sessionId ? true : null,
    }, () => '想让我的 Agent 请对方做什么？'))
  }, [active, sessionId, ctx])
  return active ? <div className="spark-row spark-friend-dock"><TeamRecipient key={sessionId} {...props} /></div> : null
}

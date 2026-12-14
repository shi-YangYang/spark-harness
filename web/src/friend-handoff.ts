import { useLayoutEffect, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { InputActions, InputState, SessionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { Friend } from '../../src/shared/team.ts'
import { taskRevision } from './drafts.ts'
import { keptAddressSpan } from './friend-address.ts'
import { useAction, type Team } from './team.ts'

type SessionId = SessionSummary['id']
type KeptDraft = {
  sessionId: SessionId; editor: SessionInput; input: InputState; plain: boolean
  selection: () => { friend: Friend; friends: Friend[] } | undefined
}

// openWorkspace, unlike startSession, exposes a guard before navigation commits.
// Inherit the current workspace, falling back to the host's recency rule only
// for the Friends panel. Changing friends stays in the source workspace.
function workspace(ctx: Context, source?: SessionId) {
  const { items, phase } = ctx.workspaces.list.getSnapshot()
  const sessions = ctx.sessions.list.getSnapshot()
  if (phase !== 'ready' || sessions.phase !== 'ready') return
  const active = source ?? Object.values<SessionSummary>(sessions.byId).find(s => s.retainedBy.mainView)?.id
  const current = active && items.find(item => item.sessionIds.includes(active))
  if (current || source) return current?.workspaceId
  let latest = -Infinity
  let recent
  for (const item of items) {
    const last = item.sessionIds.reduce((time, id) => Math.max(time, sessions.byId[id]?.updatedAt ?? -Infinity), -Infinity)
    const time = last === -Infinity ? Date.parse(item.createdAt) : last
    if (time > latest) {
      latest = time
      recent = item.workspaceId
    }
  }
  return recent
}

export function createFriendHandoff(ctx: Context, client: Team) {
  // The next active dock takes this once. Leaving it (including changing
  // presets) drops the suggestion even if the editor keeps its draft.
  let kept: KeptDraft | undefined
  function usePreserved(sessionId: SessionId, editor: () => SessionInput | undefined, actions: InputActions) {
    const [saved, setSaved] = useState(() => kept)
    function current() {
      if (!saved || saved.sessionId !== sessionId) return
      const target = editor()
      const summary = ctx.sessions.list.getSnapshot().byId[sessionId]
      const session = ctx.sessions.binding(sessionId)?.session.getSnapshot()
      if (target !== saved.editor || !target.canInsertReferences() || !summary?.blank || summary.running ||
        !session?.blank || session.subagent || session.promptAttempted) return
      const input = target.state.getSnapshot()
      if (input.phase !== 'plain' || input.draftRev !== saved.input.draftRev || input.draft !== saved.input.draft ||
        input.attachmentIds !== saved.input.attachmentIds) return
      const selected = saved.selection()
      if (!selected) return
      const span = saved.plain && keptAddressSpan(input, selected.friends)
      if (saved.plain && !span) return
      return { target, friend: selected.friend, span }
    }
    const match = current()
    const valid = !!match
    useLayoutEffect(() => {
      if (saved === kept) kept = undefined
      if (saved && !valid) setSaved(undefined)
    }, [saved, valid])
    if (!match) return
    function fill() {
      const live = current()
      setSaved(undefined)
      if (live?.span && actions.insertText('@' + live.friend.handle + ' ', live.span)) live.target.focus()
    }
    return { friend: match.friend, fill: match.span ? fill : undefined }
  }

  async function start(friend: Friend, signal: AbortSignal, source?: SessionId) {
    const { friendshipId, handle } = friend
    const revision = taskRevision(friend)
    const originTeam = client.snapshot().state?.team
    const login = originTeam?.friendSummaries?.revision
    const owner = originTeam?.user?.handle
    const relay = originTeam?.relay
    function selection() {
      const { issue, state } = client.snapshot()
      const team = state?.team
      if (issue || !team?.user || team.error || team.status !== 'online' || !team.taskAccessSupported ||
        team.relay !== relay || team.user.handle !== owner || team.friendSummaries?.revision !== login ||
        revision === undefined || !team.snapshot) return
      const { friends } = team.snapshot
      const peer = friends.find(f => f.friendshipId === friendshipId)
      if (peer && peer.handle === handle && taskRevision(peer) === revision) return { friend: peer, friends }
    }
    function current() {
      if (signal.aborted || !selection()) return false
      const { selected, channel } = client.snapshot()
      if (!source) return selected === friendshipId && channel === 'agent'
      const origin = ctx.sessions.list.getSnapshot().byId[source]
      return origin?.retainedBy.mainView && origin.projectionValues?.agentPreset === 'spark-friends'
    }
    const id = workspace(ctx, source)
    if (!id) throw new Error('请先打开工作区，再使用好友模式。')
    if (!current()) throw new Error('好友或授权已变化，请重新选择。')
    try {
      await ctx.uiWorkspace.openWorkspace(id, sessionId => {
        const binding = ctx.sessions.binding(sessionId)
        const summary = ctx.sessions.list.getSnapshot().byId[sessionId]
        // A freshly created blank can still be waiting for its first projection.
        const preset = summary?.projectionValues?.agentPreset
        if (!current() || !binding || sessionId === source || !summary?.blank || summary.parentId || summary.origin ||
          summary.running || (preset !== undefined && preset !== 'spark-friends')) throw new Error()
        const input = ctx.conversation.input
        const result = input.requestDraftInitialization(binding, { prompt: '@' + handle + ' ', whenDraftExists: 'keep' })
        if (result === 'blocked') throw new Error()
        kept = undefined
        if (result === 'preserved' && login) {
          const editor = input.for(binding.ctx)
          const draft = editor.state.getSnapshot()
          const selected = selection()
          if (selected) kept = { sessionId, editor, input: draft, selection, plain: !!keptAddressSpan(draft, selected.friends) }
        }
      }, { agentPreset: 'spark-friends' })
    } catch {
      throw new Error(current() ? '未能打开好友模式，请稍后重试。' : '好友或授权已变化，请重新选择。')
    }
  }

  function useStart(source?: SessionId) {
    const [warning, setWarning] = useState<string>()
    const { busy, run } = useAction(client, setWarning)
    const pending = useRef<AbortController>(undefined)
    useLayoutEffect(() => () => pending.current?.abort(), [])
    function choose(friend: Friend) {
      void run(() => {
        pending.current = new AbortController()
        return start(friend, pending.current.signal, source)
      })
    }
    return { choose, busy, warning }
  }
  return { usePreserved, useStart }
}

export type FriendHandoff = ReturnType<typeof createFriendHandoff>

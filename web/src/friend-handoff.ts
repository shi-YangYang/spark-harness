import { useLayoutEffect, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { InputState } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { Friend } from '../../src/shared/team.ts'
import { taskRevision } from './drafts.ts'
import { useAction, type Team } from './team.ts'

type SessionId = SessionSummary['id']
type KeptDraft = Pick<InputState, 'draftRev' | 'attachmentIds'> & {
  sessionId: SessionId; friendshipId: string; login?: string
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
  // A notice for this editor generation only, never a second draft or binding.
  let kept: KeptDraft | undefined
  function preserved(sessionId: SessionId, input: InputState) {
    const team = client.snapshot().state?.team
    if (!kept || kept.sessionId !== sessionId || kept.login !== team?.friendSummaries?.revision ||
      kept.draftRev !== input.draftRev || kept.attachmentIds !== input.attachmentIds) return
    const target = team?.snapshot?.friends.find(f => f.friendshipId === kept?.friendshipId)
    if (!target) return
    const content = input.attachmentIds.length ? input.draft ? '草稿和附件' : '附件' : '草稿'
    return '已保留原' + content + '，未填入 @' + target.handle + '。请先整理，再点「选择好友 Agent」。'
  }

  async function start(friend: Friend, signal: AbortSignal, source?: SessionId) {
    const { friendshipId, handle } = friend
    const revision = taskRevision(friend)
    const login = client.snapshot().state?.team.friendSummaries?.revision
    function current() {
      const { issue, state, selected, channel } = client.snapshot()
      const team = state?.team
      if (signal.aborted || issue || !team?.user || team.error || team.status !== 'online' || !team.taskAccessSupported ||
        team.friendSummaries?.revision !== login || revision === undefined) return false
      const peer = team.snapshot?.friends.find(f => f.friendshipId === friendshipId)
      if (!peer || peer.handle !== handle || taskRevision(peer) !== revision) return false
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
        if (result === 'preserved') {
          const { draftRev, attachmentIds } = input.for(binding.ctx).state.getSnapshot()
          kept = { sessionId, friendshipId, login, draftRev, attachmentIds }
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
  return { preserved, useStart }
}

export type FriendHandoff = ReturnType<typeof createFriendHandoff>

import { useSyncExternalStore } from 'react'
import type { StudioApi } from '../../src/shared/studio.ts'
import type { Friend, TeamChannel } from '../../src/shared/team.ts'

type Send = StudioApi['send'][0]
type Draft = Pick<Send, 'text' | 'clientId' | 'taskRevision'> & { sending?: boolean; error?: string }
const empty: Draft = { text: '', clientId: '' }

// A legacy question permission is not a grant for the recipient's Agent.
export function taskRevision(friend: Friend) {
  return friend.agentAccess?.canAsk ? friend.agentAccess.canAskRevision : undefined
}

/** Drafts and in-flight attempts outlive the panel, but never their account or friendship. */
export function createDrafts(sendMessage: (input: Send) => Promise<unknown>, describe: (error: unknown) => string) {
  const drafts = new Map<string, Partial<Record<TeamChannel, Draft>>>()
  const listeners = new Set<() => void>()
  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  function notify() {
    for (const listener of listeners) listener()
  }
  function write(id: string, channel: TeamChannel, draft?: Draft) {
    const pair = drafts.get(id) ?? {}
    if (draft) pair[channel] = draft
    else delete pair[channel]
    if (pair.chat || pair.agent) drafts.set(id, pair)
    else drafts.delete(id)
    notify()
  }

  function edit(friend: Friend, channel: TeamChannel, text: string) {
    const draft = drafts.get(friend.friendshipId)?.[channel] ?? empty
    if (draft.sending || text === draft.text) return
    // Only a real edit (not a tab change, snapshot or retry) can bind a replacement grant.
    write(friend.friendshipId, channel, text ? {
      text, clientId: crypto.randomUUID(), taskRevision: channel === 'agent' ? taskRevision(friend) : undefined,
    } : undefined)
  }

  function share(friend: Friend, text: string, confirmed?: string) {
    const id = friend.friendshipId
    const current = drafts.get(id)?.agent
    const revision = taskRevision(friend)
    if (current && current.clientId !== confirmed) return { id, clientId: current.clientId, revision }
    write(id, 'agent', { text, taskRevision: revision, clientId: crypto.randomUUID() })
  }

  async function send(friend: Friend, channel: TeamChannel, draft: Draft) {
    const { friendshipId, handle: peer } = friend
    if (draft.sending || drafts.get(friendshipId)?.[channel] !== draft) return
    const { text, clientId } = draft
    if (channel === 'agent' && (draft.taskRevision === undefined || draft.taskRevision !== taskRevision(friend))) return
    const pending = { ...draft, sending: true, error: undefined }
    write(friendshipId, channel, pending)
    let failed: Draft | undefined
    try {
      await sendMessage({
        peer, friendshipId, text, clientId,
        ...(channel === 'agent' ? { kind: 'ask', taskRevision: draft.taskRevision } : { kind: 'text' }),
      })
    } catch (error) {
      // A lost receipt must retry the identical operation, including the original grant.
      failed = { ...draft, error: describe(error) }
    }
    if (drafts.get(friendshipId)?.[channel] === pending) write(friendshipId, channel, failed)
  }

  return {
    useDraft(id: string | undefined, channel: TeamChannel) {
      return useSyncExternalStore(subscribe, () => id ? drafts.get(id)?.[channel] ?? empty : empty)
    },
    prepare(friend: Friend, channel: TeamChannel, text: string) {
      // A suggestion can start a draft, never replace one (including a pending or failed send).
      if (!drafts.get(friend.friendshipId)?.[channel]) edit(friend, channel, text)
    },
    prune(valid?: ReadonlySet<string>) {
      let changed = false
      for (const id of drafts.keys()) if (!valid?.has(id)) {
        drafts.delete(id)
        changed = true
      }
      if (changed) notify()
    },
    edit, share, send,
  }
}

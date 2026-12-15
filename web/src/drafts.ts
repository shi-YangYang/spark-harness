import { useSyncExternalStore } from 'react'
import type { StudioApi } from '../../src/shared/studio.ts'
import type { Friend } from '../../src/shared/team.ts'

type Send = StudioApi['send'][0]
type Draft = Pick<Send, 'text' | 'clientId' | 'taskRevision'> & { sending?: boolean; error?: string }
const empty: Draft = { text: '', clientId: '' }

// A legacy question permission is not a grant for the recipient's Agent.
export function taskRevision(friend: Friend) {
  return friend.agentAccess?.canAsk ? friend.agentAccess.canAskRevision : undefined
}

/** Drafts and in-flight attempts outlive the panel, but never their account or friendship. */
export function createDrafts(sendMessage: (input: Send) => Promise<unknown>, describe: (error: unknown) => string) {
  const drafts = new Map<string, Draft>()
  const listeners = new Set<() => void>()
  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  function notify() {
    for (const listener of listeners) listener()
  }
  function write(id: string, draft?: Draft) {
    if (draft) drafts.set(id, draft)
    else drafts.delete(id)
    notify()
  }

  function edit(friend: Friend, text: string) {
    const draft = drafts.get(friend.friendshipId) ?? empty
    if (draft.sending || text === draft.text) return
    // Only a real edit (not navigation, a snapshot or a retry) can bind a replacement grant.
    write(friend.friendshipId, text ? {
      text, clientId: crypto.randomUUID(), taskRevision: taskRevision(friend),
    } : undefined)
  }

  function share(friend: Friend, text: string, confirmed?: string) {
    const id = friend.friendshipId
    const current = drafts.get(id)
    const revision = taskRevision(friend)
    if (current && current.clientId !== confirmed) return { id, clientId: current.clientId, revision }
    write(id, { text, taskRevision: revision, clientId: crypto.randomUUID() })
  }

  async function send(friend: Friend, draft: Draft) {
    const { friendshipId, handle: peer } = friend
    if (draft.sending || drafts.get(friendshipId) !== draft) return
    const { text, clientId } = draft
    if (draft.taskRevision === undefined || draft.taskRevision !== taskRevision(friend)) return
    const pending = { ...draft, sending: true, error: undefined }
    write(friendshipId, pending)
    let failed: Draft | undefined
    try {
      await sendMessage({ peer, friendshipId, text, clientId, kind: 'ask', taskRevision: draft.taskRevision })
    } catch (error) {
      // A lost receipt must retry the identical operation, including the original grant.
      failed = { ...draft, error: describe(error) }
    }
    if (drafts.get(friendshipId) === pending) write(friendshipId, failed)
  }

  return {
    useDraft(id: string | undefined) {
      return useSyncExternalStore(subscribe, () => id ? drafts.get(id) ?? empty : empty)
    },
    prepare(friend: Friend, text: string) {
      // A suggestion can start a draft, never replace one (including a pending or failed send).
      if (!drafts.get(friend.friendshipId)) edit(friend, text)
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

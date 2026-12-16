import { useSyncExternalStore } from 'react'
import type { StudioApi } from '../../../src/shared/studio.ts'
import type { Friend } from '../../../src/shared/team.ts'

type Send = StudioApi['send'][0]
type SendFailure = { kind: 'access' | 'unconfirmed'; message: string }
type Draft = Pick<Send, 'text' | 'clientId' | 'taskRevision'> & {
  sending?: boolean; error?: SendFailure; answered?: true
}
export type DraftStatus = 'draft' | 'sending' | 'unconfirmed'
export type ShareConflict = { id: string; clientId: string; revision: number }
export type ShareDecision = ShareConflict & { action: 'append' | 'replace' }
export const maxDraftLength = 16_384
const paragraph = '\n\n'
const empty: Draft = { text: '', clientId: '' }

function statusOf(draft?: Draft): DraftStatus | undefined {
  if (!draft?.text.trim()) return
  if (draft.sending) return 'sending'
  return draft.error?.kind === 'unconfirmed' ? 'unconfirmed' : 'draft'
}

// A rejected send can arrive before the updated grant reaches the directory.
export function staleDraft(draft: Draft, revision: number | undefined) {
  return draft.error?.kind === 'access' || draft.taskRevision !== revision
}

export function appendIssue(draft: Draft, revision: number, text: string) {
  const status = statusOf(draft)
  if (status !== 'draft') return status ?? 'empty'
  if (staleDraft(draft, revision)) return 'stale'
  if (draft.text.length + paragraph.length + text.length > maxDraftLength) return 'tooLong'
}

// A legacy question permission is not a grant for the recipient's Agent.
export function taskRevision(friend: Friend) {
  return friend.agentAccess?.canAsk ? friend.agentAccess.canAskRevision : undefined
}

/** Drafts and in-flight attempts outlive the panel, but never their account or friendship. */
export function createDrafts(sendMessage: (input: Send) => Promise<unknown>, describe: (error: unknown) => SendFailure) {
  const drafts = new Map<string, Draft>()
  // The directory needs neither draft text nor a new snapshot for each keystroke.
  let statuses: ReadonlyMap<string, DraftStatus> | undefined
  function statusSnapshot() {
    if (statuses) return statuses
    const next = new Map<string, DraftStatus>()
    for (const [id, draft] of drafts) {
      const status = statusOf(draft)
      if (status) next.set(id, status)
    }
    statuses = next
    return statuses
  }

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
    if (statuses && statuses.get(id) !== statusOf(draft)) statuses = undefined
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

  function share(friend: Friend, text: string, decision?: ShareDecision): ShareConflict | 'shared' | undefined {
    const id = friend.friendshipId
    const current = drafts.get(id)
    const revision = taskRevision(friend)
    if (revision === undefined) return
    if (decision) {
      // A late receipt or a changed account, friendship or grant invalidates the choice.
      if (decision.id !== id || decision.revision !== revision || current?.clientId !== decision.clientId) return
      if (decision.action === 'append') {
        if (appendIssue(current, revision, text)) return
        text = current.text + paragraph + text
      }
    } else if (current) return { id, clientId: current.clientId, revision }
    write(id, { text, taskRevision: revision, clientId: crypto.randomUUID() })
    return 'shared'
  }

  async function send(friend: Friend, draft: Draft) {
    const { friendshipId, handle: peer } = friend
    if (draft.sending || draft.answered || drafts.get(friendshipId) !== draft) return
    const { text, clientId } = draft
    if (draft.taskRevision === undefined || staleDraft(draft, taskRevision(friend))) return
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
    // History needs to notice a late send failure, not every keystroke.
    useUnconfirmed(id: string) {
      return useSyncExternalStore(subscribe, () => {
        const draft = drafts.get(id)
        return draft?.error?.kind === 'unconfirmed' ? draft : undefined
      })
    },
    markAnswered(id: string, draft: Draft) {
      if (drafts.get(id) === draft && draft.error?.kind === 'unconfirmed') {
        write(id, { ...draft, error: undefined, answered: true })
      }
    },
    useStatuses() {
      return useSyncExternalStore(subscribe, statusSnapshot)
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
      if (changed) {
        statuses = undefined
        notify()
      }
    },
    edit, share, send,
  }
}

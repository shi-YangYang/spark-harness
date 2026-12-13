import { useSyncExternalStore } from 'react'
import type { StudioApi } from '../../src/shared/studio.ts'
import type { Friend } from '../../src/shared/team.ts'

type Send = StudioApi['send'][0]
type Content = Pick<Send, 'text' | 'kind'>
type Draft = Content & { clientId: string; shared?: boolean; sending?: boolean; error?: string }
const empty: Draft = { text: '', kind: 'text', clientId: '' }

// Older relays allow questions but don't advertise per-friend permissions.
export function canAsk(friend: Friend) {
  return friend.agentAccess?.canAsk !== false
}

/** One in-memory draft per friendship, independent of the mounted chat. */
export function createDrafts(sendMessage: (input: Send) => Promise<unknown>, describe: (error: unknown) => string) {
  const drafts = new Map<string, Draft>()
  const listeners = new Set<() => void>()
  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  function write(id: string, draft?: Draft) {
    if (draft) drafts.set(id, draft)
    else drafts.delete(id)
    for (const listener of listeners) listener()
  }

  function edit(id: string, change: Partial<Content>) {
    const draft = drafts.get(id) ?? empty
    const { text, kind } = { ...draft, ...change }
    if (draft.sending || (text === draft.text && kind === draft.kind)) return
    write(id, { text, kind, shared: draft.shared, clientId: crypto.randomUUID() })
  }

  function share(id: string, text: string, confirmed?: string) {
    const current = drafts.get(id)
    if (current?.text && current.clientId !== confirmed) return { id, clientId: current.clientId }
    write(id, { text, kind: 'ask', shared: true, clientId: crypto.randomUUID() })
  }

  async function send({ friendshipId, handle: peer }: Friend, draft: Draft) {
    if (draft.sending || drafts.get(friendshipId) !== draft) return
    const { text, kind, clientId } = draft
    const pending = { ...draft, sending: true, error: undefined }
    write(friendshipId, pending)
    let failed: Draft | undefined
    try {
      await sendMessage({ peer, friendshipId, text, kind, clientId })
    } catch (error) {
      // Retry an unchanged draft with the same id even if only the receipt was lost.
      failed = { ...draft, error: describe(error) }
    }
    // Sharing a replacement or changing accounts invalidates this specific attempt.
    if (drafts.get(friendshipId) === pending) write(friendshipId, failed)
  }

  return {
    useDraft(id?: string) {
      return useSyncExternalStore(subscribe, () => id ? drafts.get(id) ?? empty : empty)
    },
    prune(valid?: ReadonlySet<string>) {
      for (const id of drafts.keys()) if (!valid?.has(id)) write(id)
    },
    edit, share, send,
  }
}

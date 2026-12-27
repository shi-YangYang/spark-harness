import type { TeamState } from '../../../src/shared/studio.ts'
import type { Friend, User } from '../../../src/shared/team.ts'
import { taskRevision } from './drafts.ts'

// An absent request field means an older relay. An empty object is an invitation
// to request; revision zero is the first real generation, not a missing grant.
export function requestRevision(friend: Friend) {
  const access = friend.agentAccess
  if (access?.canAsk === false && access.onThisDevice !== undefined &&
      friend.accessRequest && !friend.accessRequest.outgoing) return access.canAskRevision
}

type RequestedGrant = { handle: string; revision: number }
export type RequestedGrants = ReadonlyMap<string, RequestedGrant>

// The relay removes the request when it grants access. Only its immediate
// successor can take the pending row's place, never a later manual grant.
export function trackRequestedGrants(friends: Friend[], previous?: RequestedGrants, selected?: string) {
  const next = new Map<string, RequestedGrant>()
  for (const friend of friends) {
    const { friendshipId, handle, accessRequest, agentAccess: access } = friend
    if (!accessRequest || access?.onThisDevice === undefined || access.canAskRevision === undefined) continue
    if (accessRequest.outgoing === 'pending' && !access.canAsk) {
      next.set(friendshipId, { handle, revision: access.canAskRevision + 1 })
    } else if (!accessRequest.outgoing && friendshipId !== selected) {
      const grant = previous?.get(friendshipId)
      if (grant?.handle === handle && grant.revision === taskRevision(friend)) next.set(friendshipId, grant)
    }
  }
  return next.size ? next : undefined
}

export function incomingId(friend: Friend) {
  const access = friend.agentAccess
  if (access?.allowed === false && access.onThisDevice !== undefined &&
      access.canAskRevision !== undefined) return friend.accessRequest?.incoming
}

export function incomingCount({ snapshot, taskAccessSupported }: TeamState) {
  if (!snapshot) return 0
  if (!taskAccessSupported) return snapshot.incoming.length
  return snapshot.friends.reduce((count, friend) => count + (incomingId(friend) ? 1 : 0), snapshot.incoming.length)
}

// Keep only the identity presented at review time, never the message preview.
export type Review = User & { friendshipId: string; requestId: string; revision: number }

export function reviewOf(friend: Friend): Review | undefined {
  const requestId = incomingId(friend)
  if (!requestId || !friend.agentAccess) return
  const { handle, displayName, friendshipId } = friend
  return { handle, displayName, friendshipId, requestId, revision: friend.agentAccess.revision }
}

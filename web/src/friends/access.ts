import type { TeamState } from '../../../src/shared/studio.ts'
import type { Friend, User } from '../../../src/shared/team.ts'

// An absent request field means an older relay. An empty object is an invitation
// to request; revision zero is the first real generation, not a missing grant.
export function requestRevision(friend: Friend) {
  const access = friend.agentAccess
  if (access?.canAsk === false && access.onThisDevice !== undefined &&
      friend.accessRequest && !friend.accessRequest.outgoing) return access.canAskRevision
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

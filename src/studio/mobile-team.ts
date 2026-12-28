import { friendQuery } from '../shared/friend-query.ts'
import type { MobileAction, MobileResult } from '../shared/mobile.ts'
import type { UsageQuery, UsageReport, UsageRow } from '../shared/studio.ts'
import { TeamError, type Friend, type Message } from '../shared/team.ts'
import { label, MobileFailure, reference, type MobileScope } from './mobile-access.ts'
import type { Social } from './social.ts'

type FriendAction = Extract<MobileAction, { action: 'friends' | 'friendAccessRequest' | 'friendHistory' | 'friendSend' | 'friendRead' }>

// Only the outgoing side belongs on a phone. Zero is a real initial version;
// a missing version or missing request capability is not an invitation.
function requestState({ agentAccess: access, accessRequest }: Friend) {
  if (!accessRequest || access?.canAsk !== false || access.onThisDevice === undefined ||
      access.canAskRevision === undefined) return
  return accessRequest.outgoing
    ? { accessRequest: accessRequest.outgoing }
    : { requestRevision: access.canAskRevision }
}

function entry({ from, id, kind, text, createdAt, replyTo }: Message, owner: string, preview = false) {
  const excerpt = preview && text.length > 128
  return {
    id, kind, mine: from === owner, createdAt, ...(replyTo && { replyTo }),
    text: excerpt ? text.slice(0, 128).toWellFormed() : text, ...(excerpt && { truncated: true }),
  }
}

/** Resolve contacts in the same live, versioned Agent directory the desktop
 * uses. Never negotiate a second channel or mint a grant on the phone's behalf. */
export async function mobileFriends(
  social: Social, scope: MobileScope, input: FriendAction, signal: AbortSignal,
): Promise<MobileResult> {
  scope.check()
  try {
    const { owner, friends, taskAccessSupported, check } = social.agentDirectory()
    if (scope.owner !== owner) throw new MobileFailure('denied')
    const id = (friendshipId: string) => reference('friend', owner, friendshipId)
    if (input.action === 'friends') {
      const { offset = 0, limit = 30 } = input
      const visible = input.query ? friends.filter(friendQuery(friends, input.query).matches) : friends
      const page = visible.slice(offset, offset + limit).map(friend => {
        const { handle, displayName, friendshipId, agentAccess, unread, last } = friend
        const canAsk = !!(taskAccessSupported && agentAccess?.canAsk && agentAccess.canAskRevision)
        return {
          id: id(friendshipId), handle, name: label(displayName, handle), unread, canAsk,
          ...(canAsk && { taskRevision: agentAccess!.canAskRevision }),
          ...(input.accessRequests && taskAccessSupported && requestState(friend)),
          ...(last && { last: entry(last, owner, true) }),
        }
      })
      return { action: 'friends', friends: page, total: visible.length }
    }
    const { friendId, action } = input
    const row = friends.find(friend => id(friend.friendshipId) === friendId)
    if (!row) throw new MobileFailure('not_found')
    const peer = { peer: row.handle, friendshipId: row.friendshipId }
    switch (action) {
      case 'friendAccessRequest': {
        const { requestRevision } = input
        if (!taskAccessSupported || !row.accessRequest) throw new MobileFailure('unsupported')
        if (requestState(row)?.requestRevision !== requestRevision) throw new MobileFailure('denied')
        await social.accessRequest({ ...peer, action: 'request', revision: requestRevision }, signal)
        scope.check()
        check()
        return { action, friendId, requestRevision }
      }
      case 'friendHistory': {
        const { messages, hasMore } = await social.history({ ...peer, before: input.before, channel: 'agent' })
        scope.check()
        check()
        const page = messages.slice(-(input.limit ?? 30))
        return { action, friendId, messages: page.map(message => entry(message, owner)), hasMore: hasMore || page.length < messages.length }
      }
      case 'friendRead': {
        await social.read({ ...peer, through: input.through, channel: 'agent' })
        scope.check()
        check()
        return { action, friendId, through: input.through }
      }
      case 'friendSend': {
        const { text, clientId, taskRevision } = input
        const message = await social.send({ ...peer, text, kind: 'ask', taskRevision, clientId: 'mobile:' + clientId }, signal)
        scope.check()
        check()
        return { action, friendId, clientId, messageId: message.id }
      }
    }
  } catch (error) {
    if (!(error instanceof TeamError)) throw error
    if (['not_friends', 'friendship_changed', 'unknown_message'].includes(error.code)) throw new MobileFailure('not_found')
    if (error.code === 'id_conflict') throw new MobileFailure('invalid_input')
    if (error.code === 'access_request_unsupported') throw new MobileFailure('unsupported')
    if (error.status === 401 || error.status === 403 ||
        ['agent_access_changed', 'access_request_declined'].includes(error.code)) throw new MobileFailure('denied')
    if (error.status === 429) throw new MobileFailure('busy')
    throw new MobileFailure('unavailable')
  }
}

export type DesktopUsage = (query: UsageQuery) => UsageReport | Promise<UsageReport>
type MobileUsageData = Pick<UsageReport, 'totals' | 'models' | 'partial'>
export type MobileUsage = (query: UsageQuery) => MobileUsageData | Promise<MobileUsageData>

function counts(row: UsageRow) {
  const { requests, uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = row
  return { requests, uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
}

/** Same computer, source and local calendar boundaries as the desktop.
 * No individual samples, session aliases, timestamps, prices or prompts. */
export async function mobileUsage(
  report: MobileUsage, scope: MobileScope, input: Extract<MobileAction, { action: 'usage' }>,
): Promise<MobileResult> {
  const { action, channel, days, offset = 0, limit = 30 } = input
  const { totals, models, partial } = await report({ channel, days })
  scope.check()
  return {
    action, channel, days, totals: counts(totals), total: models.length, partial,
    models: models.slice(offset, offset + limit).map(row => ({ label: label(row.label, '未知模型'), ...counts(row) })),
  }
}

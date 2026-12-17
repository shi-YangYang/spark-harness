import type { User } from '../../../src/shared/team.ts'

export function Identity({ user, compact, agent }: { user: User; compact?: boolean; agent?: boolean }) {
  const { displayName, handle } = user
  // Keep the distinguishing suffix of long accounts even when their prefixes match.
  return <span className="spark-grow spark-identity" title={displayName + ' @' + handle}>
    {agent ? <span className="spark-agent-name"><bdi>{displayName}</bdi> 的 Agent</span>
      : <span dir="auto">{displayName}</span>}
    {compact && handle.length > 8
      ? <small className="spark-subtle spark-handle"><span>@{handle.slice(0, -5)}</span>{handle.slice(-5)}</small>
      : <small className="spark-subtle">@{handle}</small>}
  </span>
}

const initials = new Intl.Segmenter()

export function FriendAvatar({ user }: { user: User }) {
  const initial = initials.segment(user.displayName).containing(0)?.segment
  let tint = 0
  for (const char of user.handle) tint = (tint * 31 + char.charCodeAt(0)) % 4
  return <span className="spark-avatar" aria-hidden="true" data-tint={tint}>{initial}</span>
}

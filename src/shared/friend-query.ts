import type { Friend } from './team.ts'

export function friendQuery(friends: Friend[], query: string) {
  const term = query.trim().toLowerCase()
  const byHandle = term.startsWith('@')
  const text = byHandle ? term.slice(1) : term
  // Resolve an explicit account before any filter can hide it and expose a namesake instead.
  const exact = byHandle ? friends.find(friend => friend.handle === text) : undefined
  const matches = ({ handle, displayName }: Friend) => exact ? handle === exact.handle
    : handle.includes(text) || (!byHandle && displayName.toLowerCase().includes(text))
  return { term, exact, matches }
}

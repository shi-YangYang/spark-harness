import type { InputState, TokenSpan } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { User } from '../../../../src/shared/team.ts'

type Draft = Pick<InputState, 'draft' | 'draftRev' | 'phase'> & {
  occurrences: readonly { offset: number; length: number }[]
}

type AddressSpan = TokenSpan & { keepSeparator?: true }

/** A safe edit range, not an interpretation of who the conversation is bound to. */
export function friendAddressSpan({ draft, draftRev, phase, occurrences }: Draft, friends: User[]): AddressSpan | undefined {
  if (phase !== 'plain') return
  // Reference clipboard text can itself look like @someone. No edit may
  // reach into a chip or depend on offsets on the far side of one.
  let plain = ''
  let cursor = 0
  for (const { offset, length } of occurrences) {
    plain += draft.slice(cursor, offset) + '\uFFFC'
    cursor = offset + length
  }
  plain += draft.slice(cursor)
  if (!plain.trim()) return { start: 0, end: plain.length, draftRev }

  // A strict subset of the host's mention boundaries. Keep handles ASCII even in Unicode mode.
  const prefix = /^(\s*)@([A-Za-z0-9_-]{3,32})(?:$|(\s|[，：](?=\p{Script=Han})))/u.exec(plain)
  if (prefix && !friends.some(friend => friend.handle === prefix[2].toLowerCase())) return
  const end = prefix?.[0].length ?? 0
  const body = plain.slice(end).trimStart().toLowerCase()
  // A name in the task itself isn't an address. Only guard the opening
  // salutation or a joined name; the host still resolves the actual prompt.
  if (/^\/|[@＠\p{Bidi_Control}]/u.test(body)) return
  const names = friends.flatMap(f => [f.handle, f.displayName.toLowerCase()])
  let opening = body
  while (opening) {
    const word = /^(?:请|麻烦|问|询问|让|找|叫|给|交给|交由|委托|联系|通知|告诉|转告|查找|一下|好友|和|与|或|及|、)/u.exec(opening)?.[0]
    // Check before consuming 和 in 和风, but don't split 一下 for a friend named 一.
    if (names.some(name => name.length >= (word?.length ?? 0) && opening.startsWith(name))) return
    if (!word) break
    opening = opening.slice(word.length).trimStart()
  }
  const start = prefix?.[1].length ?? 0
  const separator = prefix?.[3]
  // Leave punctuation and native line breaks outside the edit. An ordinary space
  // stays inside so the caret still lands after it when changing a recipient.
  if (separator && separator !== ' ') return { start, end: end - separator.length, draftRev, keepSeparator: true }
  return { start, end, draftRev }
}

/** A clue for the editor only. Reuse the picker's guards on references and ambiguous names. */
export function friendDraftAddress<T extends User>(input: Draft, friends: T[]) {
  if (!input.draft.trimStart().startsWith('@')) return
  const span = friendAddressSpan(input, friends)
  if (!span || span.start === span.end) return
  const address = input.draft.slice(span.start, span.end).trimEnd().toLowerCase()
  const friend = friends.find(f => '@' + f.handle === address)
  if (friend) return { friend, hasBody: !!input.draft.slice(span.end).trim() }
}

/** A handoff may only offer to prepend an address to untouched, plain text. */
export function keptAddressSpan(input: Draft & Pick<InputState, 'attachmentIds'>, friends: User[]) {
  // Native quote chips project as "> " in the clipboard text, not as occurrences.
  if (input.attachmentIds.length || input.occurrences.length || !input.draft.trim() || input.draft.includes('> ')) return
  const span = friendAddressSpan(input, friends)
  if (span?.start === 0 && span.end === 0) return span
}

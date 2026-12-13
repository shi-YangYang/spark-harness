import type { Message, PendingMessage } from '../shared/team.ts'

export type Exchange = { question: string; answer: string }

// Keep at most 4 × 2 × 512 characters, clipping each side rather than losing a whole turn.
const excerpt = (text: string) => text.length > 512 ? text.slice(0, 511).toWellFormed() + '…' : text

/** Input is one ascending page of this friendship. No private or incomplete turns leave this filter. */
export function completedExchanges(request: PendingMessage, through: number, messages: Message[]) {
  const questions = new Map<number, string>()
  const exchanges: Exchange[] = []
  for (const message of messages) {
    if (message.id <= through || message.id >= request.id) continue
    if (message.kind === 'ask' && message.from === request.from && message.to === request.to) {
      questions.set(message.id, message.text)
    } else if (message.kind === 'reply' && message.from === request.to && message.to === request.from && message.replyTo) {
      const question = questions.get(message.replyTo)
      if (question !== undefined) exchanges.push({ question: excerpt(question), answer: excerpt(message.text) })
    }
  }
  return exchanges.slice(-4)
}

import { z } from 'zod'

const short = z.string().min(1).max(160)
const option = z.strictObject({ label: short, description: z.string().max(512).optional() })
const question = z.strictObject({
  question: z.string().min(1).max(1024), header: short.optional(), detail: z.string().max(2048).optional(),
  options: z.array(option).max(16), multi: z.boolean(),
})
const choices = z.strictObject({
  kind: z.literal('question'), questions: z.array(question).min(1).max(8),
  cancellable: z.boolean(), continued: z.boolean(),
})
const desktop = z.strictObject({ kind: z.literal('desktop') })
const approval = z.strictObject({
  kind: z.literal('approval'), tool: z.enum(['read', 'todo_write', 'ask_user_question']),
  reason: z.string().min(1).max(400),
})
export const mobileCard = z.discriminatedUnion('kind', [desktop, choices, approval])
export const mobileAnswer = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('approval'), decision: z.enum(['allowed-once', 'rejected']) }),
  z.strictObject({
    kind: z.literal('question'),
    answers: z.array(z.strictObject({
      selected: z.array(z.int().min(0).max(15)).max(16),
      custom: z.string().trim().min(1).max(2048)
        .refine(text => text.isWellFormed() && !/\0|dsh-(?:session|plugin):/i.test(text)).optional(),
    })).min(1).max(8),
  }),
  z.strictObject({ kind: z.literal('cancel') }),
])

// Local, authenticated Studio UI only. The host needs a native call identity
// to correlate a tool, but it is never included in a phone response.
export const presentMobileCard = z.strictObject({
  ticket: z.uuid(), seat: z.uuid(), card: z.discriminatedUnion('kind', [
    desktop, choices.extend({ callId: z.string().min(1).max(256).optional() }),
    z.strictObject({ kind: z.literal('approval'), tool: approval.shape.tool, callId: z.string().min(1).max(256) }),
  ]).optional(),
})
export const finishMobileCard = z.strictObject({ ticket: z.uuid(), accepted: z.boolean() })
export type MobileCard = z.infer<typeof mobileCard>
export type MobileAnswer = z.infer<typeof mobileAnswer>
export type MobileTicket = { ticket: string; sessionId: string; revision: string }

import { z } from 'zod'
import {
  TeamError, displayNameSchema, friendAction, handleSchema, idSchema, messageInput, messageText, passwordSchema,
} from '../shared/team.ts'
import type { StudioApi } from '../shared/studio.ts'
import type { Personal } from './personal.ts'
import type { Social } from './social.ts'

const empty = z.strictObject({})
const credentials = z.strictObject({ handle: handleSchema, password: passwordSchema })
const registration = credentials.extend({ displayName: displayNameSchema, invite: z.string().max(256).optional() })
const friend = z.strictObject({ handle: handleSchema, action: friendAction })
const peer = z.strictObject({ peer: handleSchema, friendshipId: z.uuid() })
const history = peer.extend({ before: idSchema.optional() })
const read = peer.extend({ through: idSchema })
const auto = peer.extend({ enabled: z.boolean() })
const answer = peer.extend({ id: idSchema })
const send = peer.extend({
  text: messageText, kind: z.enum(['text', 'ask']), clientId: messageInput.shape.clientId,
})
const usage = z.strictObject({ days: z.literal([0, 1, 7, 30, 365]) })
const selected = z.strictObject({
  id: z.string(), selected: z.array(z.string()), custom: z.string().optional(),
})
const interaction = z.strictObject({
  id: z.uuid(),
  answer: z.union([
    z.strictObject({ outcome: z.enum(['allowed-once', 'rejected', 'cancelled']) }),
    z.strictObject({ cancelled: z.literal(true) }),
    z.strictObject({ answers: z.array(selected) }),
  ]),
})
const session = z.strictObject({ sessionId: z.uuid() })
const run = z.strictObject({
  sessionId: z.uuid().optional(),
  text: z.string().max(262144),
  image: z.strictObject({
    type: z.literal('image'),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
    data: z.string().min(4).max(3 * 1024 * 1024).pipe(z.base64()),
    name: z.string().max(256).optional(),
  }).optional(),
}).refine(input => input.text.trim() || input.image)

type Methods = {
  [K in keyof StudioApi]: (input: unknown) => StudioApi[K][1] | Promise<StudioApi[K][1]>
}
const ok = { ok: true } as const

/** Only explicitly enumerated methods are reachable; there is no generic SDK dispatch surface. */
export function studioRoutes(personal: Personal, social: Social) {
  const methods: Methods = {
    state(input) {
      empty.parse(input)
      return {
        preferences: personal.settings.preferences, hasKey: Boolean(personal.settings.key),
        active: personal.active, sessions: personal.history.sessions(), team: social.state(),
      }
    },
    async settings(input) {
      if (social.state().answering.length) throw new TeamError(409, 'busy', '助手正在答复好友，请稍后再修改设置')
      await personal.configure(input)
      return ok
    },
    usage: input => personal.usage.report(usage.parse(input).days),
    run: input => personal.run(run.parse(input)),
    personal: input => personal.history.entries(session.parse(input).sessionId),
    async stop(input) {
      await personal.stop(session.parse(input).sessionId)
      return ok
    },
    interact(input) {
      personal.interact(interaction.parse(input))
      return ok
    },
    login: input => social.login(credentials.parse(input)),
    register: input => social.register(registration.parse(input)),
    logout(input) {
      empty.parse(input)
      return social.logout()
    },
    friend: input => social.friend(friend.parse(input)),
    history: input => social.history(history.parse(input)),
    read: input => social.read(read.parse(input)),
    auto: input => social.auto(auto.parse(input)),
    answer: input => social.answer(answer.parse(input)),
    send: input => social.send(send.parse(input)),
  }
  return (name: string, input: unknown) => {
    if (!Object.hasOwn(methods, name)) throw new TeamError(404, 'not_found', '接口不存在')
    return methods[name as keyof StudioApi](input)
  }
}

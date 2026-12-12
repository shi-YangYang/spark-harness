import { z } from 'zod'
import {
  TeamError, displayNameSchema, friendAction, handleSchema, idSchema, messageInput, messageText, passwordSchema,
} from '../shared/team.ts'
import type { StudioApi } from '../shared/studio.ts'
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
type Methods = {
  [K in keyof StudioApi]: (input: unknown) => StudioApi[K][1] | Promise<StudioApi[K][1]>
}
/** Only explicitly enumerated methods are reachable; there is no generic SDK dispatch surface. */
export function studioRoutes(social: Social, model: string) {
  const methods: Methods = {
    state(input) {
      empty.parse(input)
      return { model, team: social.state() }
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

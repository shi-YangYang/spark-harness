import { z } from 'zod'
import {
  TeamError, channelSchema, displayNameSchema, friendRemoval, friendRequest, handleSchema, idSchema, messageInput,
  messageText, passwordSchema, taskAccessInput, taskUpgradeRequired,
} from '../shared/team.ts'
import { personalPromptLimit, type FriendRecipient, type StudioApi, type UsageQuery, type UsageReport } from '../shared/studio.ts'
import type { createRuntimeInspector } from './inspection.ts'
import type { ModelApi } from './model-api.ts'
import type { Social } from './social.ts'
import type { Unregulated } from './unregulated.ts'

const empty = z.strictObject({})
const modelChange = z.strictObject({ ifMatch: z.string().regex(/^[a-f0-9]{64}$/) })
const modelKey = modelChange.extend({
  model: z.string().trim().min(1).max(256).refine(id => id.isWellFormed() && !/\p{Cc}/u.test(id)),
  key: z.string().trim().max(8192).regex(/^[!-~]+$/).optional(),
})
const saveModelApi = z.discriminatedUnion('kind', [
  modelChange.extend({ kind: z.literal('launch') }),
  modelKey.extend({ kind: z.enum(['go', 'deepseek']) }),
  modelKey.extend({ kind: z.literal('custom'), baseUrl: z.string().trim().min(1).max(2048) }),
])
const clearModelKey = modelChange.extend({ provider: z.string().max(96) })
const usageQuery = z.strictObject({ channel: z.enum(['personal', 'peer']), days: z.literal([0, 1, 7, 30]) })
const preferenceChange = z.strictObject({ ifMatch: z.string().regex(/^[a-f0-9]{64}$/).optional() })
const friendSummaries = z.strictObject({ enabled: z.boolean(), ifMatch: z.uuid() })
const recipientQuery = z.strictObject({ sessionId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) })
const personalMode = preferenceChange.extend({
  enabled: z.boolean(),
  prompt: z.string().max(personalPromptLimit).refine(text => !text.includes('\0') && text.isWellFormed()),
}).refine(({ enabled, prompt }) => !enabled || prompt.trim().length > 0)
const credentials = z.strictObject({ handle: handleSchema, password: passwordSchema })
const registration = credentials.extend({ displayName: displayNameSchema, invite: z.string().max(256).optional() })
const friend = z.discriminatedUnion('action', [friendRequest, friendRemoval])
const peer = z.strictObject({ peer: handleSchema, friendshipId: z.uuid() })
const history = peer.extend({ before: idSchema.optional(), channel: channelSchema.optional() })
const read = peer.extend({ through: idSchema, channel: channelSchema.optional() })
const question = peer.extend({ id: idSchema })
const answer = question.extend({ resendId: z.uuid() })
const cancelAnswer = question.extend({ runId: z.uuid() })
const send = peer.extend({
  text: messageText, kind: z.enum(['text', 'ask']), clientId: messageInput.shape.clientId, taskRevision: idSchema.optional(),
})
type Methods = {
  [K in keyof StudioApi]: (input: unknown) => StudioApi[K][1] | Promise<StudioApi[K][1]>
}
/** Only explicitly enumerated methods are reachable; there is no generic SDK dispatch surface. */
export function studioRoutes(social: Social, friendRecipient: (sessionId: string) => FriendRecipient,
  model: () => string, personal: Unregulated, api: ModelApi,
  inspect: ReturnType<typeof createRuntimeInspector>, usage: (query: UsageQuery) => UsageReport | Promise<UsageReport>) {
  const methods: Methods = {
    state(input) {
      empty.parse(input)
      return { model: model(), ...(api.configuredModel() ? {} : { modelNeedsSetup: true }), team: social.state() }
    },
    inspectRuntime(input) {
      empty.parse(input)
      return inspect()
    },
    modelApi(input) {
      empty.parse(input)
      return api.state()
    },
    saveModelApi: input => api.save(saveModelApi.parse(input)),
    clearModelKey: input => api.clear(clearModelKey.parse(input)),
    usage: input => usage(usageQuery.parse(input)),
    unregulated(input) {
      empty.parse(input)
      return personal.state()
    },
    saveUnregulated: input => personal.save(personalMode.parse(input)),
    resetUnregulated: input => personal.reset(preferenceChange.parse(input)),
    setFriendSummaries: input => social.setFriendSummaries(friendSummaries.parse(input)),
    friendRecipient: input => friendRecipient(recipientQuery.parse(input).sessionId),
    login: input => social.login(credentials.parse(input)),
    register: input => social.register(registration.parse(input)),
    logout(input) {
      empty.parse(input)
      return social.logout()
    },
    friend: input => social.friend(friend.parse(input)),
    history: input => social.history(history.parse(input)),
    read: input => social.read(read.parse(input)),
    taskAccess: input => social.taskAccess(taskAccessInput.parse(input)),
    agentAccess: () => { throw taskUpgradeRequired() },
    auto: () => { throw taskUpgradeRequired() },
    pendingQuestion: input => social.pendingQuestion(question.parse(input)),
    answer: input => social.answer(answer.parse(input)),
    cancelAnswer: input => social.cancelAnswer(cancelAnswer.parse(input)),
    send: input => social.send(send.parse(input)),
  }
  return (name: string, input: unknown) => {
    if (!Object.hasOwn(methods, name)) throw new TeamError(404, 'not_found', '接口不存在')
    return methods[name as keyof StudioApi](input)
  }
}

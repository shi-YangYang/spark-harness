import { z } from 'zod'
import { application } from '../kernel.ts'
import {
  TeamError, accessRequestInput, channelSchema, friendRemoval, friendRequest, handleSchema, idSchema, messageInput,
  loginSchema, messageText, taskAccessInput, taskUpgradeRequired, teamMemberQuery,
} from '../shared/team.ts'
import { finishMobileCard, presentMobileCard } from '../shared/mobile-prompts.ts'
import { GO_DEFAULT_MODEL, modelId } from '../shared/model-endpoint.ts'
import { mobileOpen } from '../shared/mobile-wire.ts'
import {
  usageQuery, usageSummaryQuery, wechatLoginState, wechatStartQuery, wechatStatusQuery,
  type FriendRecipient, type StudioApi, type UsageSummary, type WechatLogin, type WechatLoginView,
} from '../shared/studio.ts'
import type { createUpdates } from '../updates/client.ts'
import type { createRuntimeInspector } from './inspection.ts'
import type { MobilePrompts } from './mobile-prompts.ts'
import type { DesktopUsage } from './mobile-team.ts'
import type { ModelApi } from './model-api.ts'
import type { Social } from './social.ts'
import { createUsagePricing } from './usage-pricing.ts'

export const empty = z.strictObject({})
const updateId = z.string().regex(/^[0-9a-f]{64}$/)
const updateTarget = z.strictObject({ id: updateId })
const updateConfirmation = updateTarget.extend({ confirmed: z.literal(true) })
const modelChange = z.strictObject({ ifMatch: z.string().regex(/^[a-f0-9]{64}$/) })
const launch = z.strictObject({ kind: z.literal('launch') })
const official = z.strictObject({ kind: z.literal('official') })
const key = z.string().trim().max(8192).regex(/^[!-~]+$/).optional()
const subscription = z.strictObject({ kind: z.enum(['go', 'deepseek']), key })
const custom = z.strictObject({ kind: z.literal('custom'), baseUrl: z.string().trim().min(1).max(2048), key })
const modelProbe = modelChange.extend({ target: z.discriminatedUnion('kind', [launch, subscription, custom]) })
const checkModel = z.union([
  modelChange.extend({ action: z.literal('test'), target: official, model: z.literal(GO_DEFAULT_MODEL) }),
  modelProbe.extend({ action: z.literal('list') }),
  modelProbe.extend({ action: z.literal('test'), model: modelId }),
])
const saveModelApi = z.discriminatedUnion('kind', [
  official.extend({ ...modelChange.shape, model: z.literal(GO_DEFAULT_MODEL) }),
  launch.extend({ ...modelChange.shape, model: modelId.optional() }),
  subscription.extend({ ...modelChange.shape, model: modelId }),
  custom.extend({ ...modelChange.shape, model: modelId }),
])
const clearModelKey = modelChange.extend({ provider: z.string().max(96) })
const setMobile = z.strictObject({
  ifMatch: z.uuid(),
  name: mobileOpen.shape.name.refine(name => name.isWellFormed()),
})
const friendSummaries = z.strictObject({ enabled: z.boolean(), ifMatch: z.uuid() })
const recipientQuery = z.strictObject({ sessionId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) })
export const credentials = loginSchema()
export const dingTalkAttempt = z.strictObject({ attempt: z.uuid() })
const friend = z.discriminatedUnion('action', [friendRequest, friendRemoval])
const peer = z.strictObject({ peer: handleSchema, friendshipId: z.uuid() })
const history = peer.extend({ before: idSchema.optional(), channel: channelSchema.optional() })
const read = peer.extend({ through: idSchema, channel: channelSchema.optional() })
const question = peer.extend({ id: idSchema })
const answer = question.extend({ resendId: z.uuid() })
const cancelAnswer = question.extend({ runId: z.uuid() })
const send = peer.extend({
  text: messageText, kind: z.literal('ask'), clientId: messageInput.shape.clientId, taskRevision: idSchema.optional(),
})
type Methods = {
  [K in keyof StudioApi]: (input: unknown, signal?: AbortSignal) => StudioApi[K][1] | Promise<StudioApi[K][1]>
}
export function updateRoutes(updates: ReturnType<typeof createUpdates> | undefined) {
  const disabled = () => { throw new TeamError(409, 'update_disabled', '在线更新未启用。') }
  const { check, install, restart, cancel } = updates ?? { check: disabled, install: disabled, restart: disabled, cancel: disabled }
  return {
    checkUpdate(input: unknown) {
      empty.parse(input)
      return check()
    },
    installUpdate: (input: unknown) => install(updateConfirmation.parse(input).id),
    restartUpdate: (input: unknown) => restart(updateConfirmation.parse(input).id),
    cancelUpdate: (input: unknown) => cancel(updateTarget.parse(input).id),
  }
}

export function wechatRoutes(wechat?: WechatLogin) {
  const attempt = z.strictObject({ attempt: z.uuid() })
  const session = z.strictObject({ revision: z.uuid() })
  async function read(run: (login: WechatLogin) => ReturnType<WechatLogin['status']>,
    owner?: { attempt?: string } | 'new'): Promise<WechatLoginView> {
    if (!wechat) throw new TeamError(503, 'wechat_unavailable', '微信插件暂不可用。')
    try {
      // Strip service-only fields. Neither an anonymous read nor an old page can claim a newer code.
      const state = wechatLoginState.parse(await run(wechat))
      if (!('attempt' in state)) return state
      if (owner === 'new') return { status: 'starting', attempt: state.attempt }
      if (state.attempt !== owner?.attempt) return { status: 'pending' }
      if (state.status === 'waiting' && state.expiresAt <= Date.now()) return { status: 'expired' }
      return state
    } catch {
      throw new TeamError(503, 'wechat_error', '微信操作未完成，请重试。')
    }
  }
  return {
    async wechatStatus(input: unknown, signal?: AbortSignal) {
      const query = wechatStatusQuery.parse(input)
      const state = await read(login => login.status(query, signal), query)
      return state.status === query.phase ? { status: 'unchanged' as const } : state
    },
    wechatStart(input: unknown) {
      const query = wechatStartQuery.parse(input)
      return read(login => login.start(query.attempt), query.attempt ? query : 'new')
    },
    wechatCancel(input: unknown) {
      const { attempt: id } = attempt.parse(input)
      return read(login => login.cancel(id))
    },
    wechatLogout(input: unknown) {
      const { revision } = session.parse(input)
      return read(login => login.logout(revision))
    },
  }
}

/** Only explicitly enumerated methods are reachable; there is no generic SDK dispatch surface. */
export function studioRoutes(social: Social, friendRecipient: (sessionId: string) => FriendRecipient,
  model: () => string, api: ModelApi,
  inspect: ReturnType<typeof createRuntimeInspector>,
  usage: { report: DesktopUsage; summary: (days: number) => Promise<UsageSummary> },
  prompts: MobilePrompts, developmentHandle?: string, wechat?: WechatLogin) {
  const login = loginSchema(developmentHandle)
  const usagePricing = createUsagePricing()
  const methods: Methods = {
    state(input) {
      empty.parse(input)
      return { model: model(), ...(api.configuredModel() ? {} : { modelNeedsSetup: true }),
        officialStatus: api.officialStatus(), officialProbeEpoch: social.official?.probeEpoch, team: social.state(),
        mobile: social.mobileState, mobileTickets: prompts.tickets(), wechatConnected: wechat?.connected,
        updates: { ...application, status: 'disabled' } }
    },
    presentMobileCard: input => prompts.present(presentMobileCard.parse(input)),
    finishMobileCard: input => prompts.finish(finishMobileCard.parse(input)),
    setMobile: input => social.setMobile(setMobile.parse(input)),
    signedDevices(input, signal) {
      empty.parse(input)
      return social.signedDevices(signal)
    },
    ...updateRoutes(undefined),
    ...wechatRoutes(wechat),
    async inspectRuntime(input) {
      empty.parse(input)
      if (api.isOfficial()) await social.official?.refresh()
      return inspect()
    },
    async modelApi(input) {
      empty.parse(input)
      await social.official?.refresh()
      return api.state()
    },
    checkModel: (input, signal) => api.checkModel(checkModel.parse(input), signal),
    saveModelApi: input => api.save(saveModelApi.parse(input)),
    clearModelKey: input => api.clear(clearModelKey.parse(input)),
    usage: input => usage.report(usageQuery.parse(input)),
    usageSummary: input => usage.summary(usageSummaryQuery.parse(input).days),
    usagePricing(input) {
      empty.parse(input)
      return usagePricing()
    },
    setFriendSummaries: input => social.setFriendSummaries(friendSummaries.parse(input)),
    friendRecipient: input => friendRecipient(recipientQuery.parse(input).sessionId),
    async loginMethods(input) {
      empty.parse(input)
      const methods = await social.loginMethods()
      return developmentHandle ? { ...methods, developmentHandle } : methods
    },
    login: input => social.login(login.parse(input)),
    loginDingTalk: (input, signal) => social.loginDingTalk(dingTalkAttempt.parse(input).attempt, signal),
    cancelDingTalk: input => social.cancelDingTalk(dingTalkAttempt.parse(input).attempt),
    logout(input) {
      empty.parse(input)
      return social.logout()
    },
    teamMembers: (input, signal) => social.teamMembers(teamMemberQuery.parse(input), signal),
    friend: input => social.friend(friend.parse(input)),
    history: input => social.history(history.parse(input)),
    read: input => social.read(read.parse(input)),
    accessRequest: (input, signal) => social.accessRequest(accessRequestInput.parse(input), signal),
    taskAccess: input => social.taskAccess(taskAccessInput.parse(input)),
    agentAccess: () => { throw taskUpgradeRequired() },
    auto: () => { throw taskUpgradeRequired() },
    pendingQuestion: input => social.pendingQuestion(question.parse(input)),
    answer: input => social.answer(answer.parse(input)),
    cancelAnswer: input => social.cancelAnswer(cancelAnswer.parse(input)),
    send: input => social.send(send.parse(input)),
  }
  return (name: string, input: unknown, signal?: AbortSignal) => {
    if (!Object.hasOwn(methods, name)) throw new TeamError(404, 'not_found', '接口不存在')
    return methods[name as keyof StudioApi](input, signal)
  }
}

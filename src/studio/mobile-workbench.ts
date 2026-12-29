import type { DatabaseSync } from 'node:sqlite'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionProjectionMap } from '@deepseek-ai/dsh-session-projection/types'
import type { UsageLedger } from '../plugins/usage.ts'
import type { MobileAction, MobileHistorySession, MobileResult, MobileSession } from '../shared/mobile.ts'
import { DesktopMobile } from './mobile.ts'
import { label, mobileAccess, MobileFailure, reference, type MobileScope, type MobileTarget } from './mobile-access.ts'
import type { mobileFiles } from './mobile-files.ts'
import { mobileImage } from './mobile-image.ts'
import type { MobilePrompts } from './mobile-prompts.ts'
import { mobileFriends, mobileUsage, type MobileUsage } from './mobile-team.ts'
import type { Social } from './social.ts'
import { mobileSignals } from './mobile-signals.ts'
import { mobileHistory } from './mobile-history.ts'
import { mobileModels, mobilePresets, modelId } from './mobile-models.ts'
import type { ModelApi } from './model-api.ts'

type Values = Partial<Pick<SessionProjectionMap, 'title' | 'modelSelection' | 'sessionListMetadata'>>
type WorkbenchScope = MobileScope & { awaitingFirstTurn: Set<string> }
type Options = {
  db: DatabaseSync
  api: ModelApi
  ledger: UsageLedger
  files: ReturnType<typeof mobileFiles>
  prompts: MobilePrompts
  social: Social
  usage: MobileUsage
  relay: string
  developmentHandle?: string
  notify(): void
}

function occupied(agent: Agent | undefined) {
  return !!agent && (agent.status !== 'idle' || !!agent.inbox.nextTurn.length ||
    agent.inbox.nextStep.some(m => m.source.kind === 'user'))
}

const sessionTitle = (values?: Values) => label(values?.title || '', '新会话')
const sessionUpdatedAt = (header: SessionHeader, values?: Values) =>
  Math.max(header.createdAt, values?.sessionListMetadata?.lastPromptAt ?? 0)

function failure(error: unknown): MobileResult {
  if (error instanceof MobileFailure) return { action: 'error', code: error.code }
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  switch (code) {
    case 'session/title-invalid': return { action: 'error', code: 'invalid_input' }
    case 'session/not-found':
    case 'workspace/not-found':
    case 'SESSION_QUERY_SESSION_NOT_FOUND': return { action: 'error', code: 'not_found' }
    case 'session/agent-busy':
    case 'session/writer-held': return { action: 'error', code: 'busy' }
    case 'session/model-unavailable': return { action: 'error', code: 'unavailable' }
    default: return { action: 'error', code: 'failed' }
  }
}

/** Explicit, closed business surface. No web request, native Peer, method
 * name, provider configuration or caller-selected working path is forwarded. */
export function mobileWorkbench(ctx: Context, options: Options) {
  const { api, db, ledger, relay, files, prompts } = options
  const access = mobileAccess(ctx, db, relay, id => ledger.isPeerSession(id))
  const signals = mobileSignals(ctx)
  const history = mobileHistory(ctx, {
    needsText: session => signals.needsText(session.id, desktop.state?.connections ?? 0),
    stream: signals.stream,
  })
  const registry = ctx.workspaceRegistry
  const writing = new Set<string>()

  function summary(header: SessionHeader, values?: Values, flags = {
    pinned: registry.pinnedSessionIds.includes(header.id),
    archived: registry.archivedSessionIds.includes(header.id),
  }): MobileSession {
    const agent = ctx.agents.get(header.id)
    const selection = agent?.model.current() ?? values?.modelSelection?.next ?? ctx.agentDefaultModel.currentSelection()
    return {
      id: reference('session', header.id),
      title: sessionTitle(values),
      updatedAt: sessionUpdatedAt(header, values),
      running: occupied(agent), modelId: modelId(selection),
      pinned: flags.pinned, archived: flags.archived,
    }
  }

  async function sessions(scope: WorkbenchScope, input: Extract<MobileAction, { action: 'sessions' }>, signal: AbortSignal) {
    const { workspaceId, query, offset = 0, limit = 30, archived = false } = input
    scope.workspace(workspaceId)
    const { items } = await ctx.sessionController.list({}, signal)
    const w = scope.workspace(workspaceId)
    const headers = new Map(w.workspace.getSessionHeaders().map(header => [header.id, header]))
    const archivedIds = new Set(registry.archivedSessionIds)
    const pinOrder = new Map(registry.pinnedSessionIds.map((id, index) => [id, index]))
    const needle = query?.trim().toLowerCase()
    const rows: { header: SessionHeader; values?: Values; rank: number; updatedAt: number }[] = []
    for (const item of items) {
      const header = headers.get(item.sessionId)
      if (!header || archivedIds.has(header.id) !== archived || !scope.owns(w, header)) continue
      const values = item.projections?.values
      const pin = pinOrder.get(header.id)
      if (values?.sessionListMetadata?.blank === false) scope.awaitingFirstTurn.delete(header.id)
      if (item.blank && !values?.title && !item.running && pin === undefined && !archived &&
          !scope.awaitingFirstTurn.has(header.id) && !occupied(ctx.agents.get(header.id))) continue
      if (needle && !sessionTitle(values).toLowerCase().includes(needle) && !await history.matches(header, needle, signal)) continue
      rows.push({ header, values, rank: pin ?? pinOrder.size, updatedAt: sessionUpdatedAt(header, values) })
    }

    // History may have yielded. Recheck every returned session against one
    // fresh workspace snapshot before projecting its opaque IDs and model.
    const current = scope.workspace(workspaceId)
    const page: MobileSession[] = []
    if (offset < rows.length) {
      rows.sort((a, b) => a.rank - b.rank || b.updatedAt - a.updatedAt)
      const latest = new Map(current.workspace.getSessionHeaders().map(header => [header.id, header]))
      const currentArchived = needle ? new Set(registry.archivedSessionIds) : archivedIds
      for (const { header, values } of rows.slice(offset, offset + limit)) {
        const live = latest.get(header.id)
        if (!live || live.createdAt !== header.createdAt || live.cwd !== header.cwd ||
            currentArchived.has(live.id) !== archived || !scope.owns(current, live)) throw new MobileFailure('not_found')
        page.push(summary(live, values, { pinned: pinOrder.has(live.id), archived }))
      }
    }
    return { action: 'sessions', sessions: page, total: rows.length } as const
  }

  async function details(scope: MobileScope, target: MobileTarget, signal: AbortSignal) {
    const { id } = scope.session(target)
    const projections = await ctx.sessionController.projections({ sessionId: id }, signal)
    if (!projections) throw new MobileFailure('not_found')
    return summary(scope.session(target), projections.values)
  }

  function editable(scope: MobileScope, target: MobileTarget) {
    const header = scope.session(target)
    if (registry.archivedSessionIds.includes(header.id)) throw new MobileFailure('denied')
    return header
  }

  async function choose(scope: MobileScope, target: MobileTarget, requested: string | undefined, signal: AbortSignal, vision = false) {
    const { id } = editable(scope, target)
    if (occupied(ctx.agents.get(id))) throw new MobileFailure('busy')
    const found = await ctx.sessionController.resolveAgent(id)
    if ('error' in found) throw found.error
    const { agent } = found
    editable(scope, target)
    const original = agent.model.current()
    const choice = requested ?? (original && modelId(original))
    const models = await mobileModels(ctx, api)
    const selected = choice && models.resolve(choice)
    if (!selected) throw new MobileFailure('unavailable')
    if (vision && !(await ctx.llm.resolveModelInfo(selected.provider, selected.model, signal)).inputModalities?.includes('image')) {
      throw new MobileFailure('unsupported')
    }
    await ctx.llm.resolveCallConfig(selected, signal)
    if (!await ctx.llm.isModelInCatalog(selected.provider, selected.model)) throw new MobileFailure('unavailable')
    editable(scope, target)
    const current = agent.model.current()
    if (ctx.agents.get(id) !== agent || occupied(agent) ||
        current?.provider !== original?.provider || current?.model !== original?.model) throw new MobileFailure('busy')
    // Native selectModel also writes a global default. A phone may modify
    // only this session's model; use the Agent's durable selection operation.
    if (!current || modelId(current) !== choice) agent.model.select(selected)
    return selected
  }

  async function dispatch(scope: WorkbenchScope, input: MobileAction, signal: AbortSignal, channel: string): Promise<MobileResult> {
    scope.check()
    switch (input.action) {
      case 'watch': return signals.watch(scope, input, signal, channel)
      case 'files': return files.list(scope, channel, input)
      case 'preview': return files.preview(scope, channel, input)
      case 'usage': return mobileUsage(options.usage, scope, input)
      case 'friends':
      case 'friendAccessRequest':
      case 'friendHistory':
      case 'friendSend':
      case 'friendRead':
        return mobileFriends(options.social, scope, input, signal)
      case 'pending':
      case 'respond': {
        const { id } = editable(scope, input)
        const valid = () => { editable(scope, input) }
        const prompt = await prompts.request(id, input, channel, signal, valid)
        valid()
        const session = await details(scope, input, signal)
        return input.action === 'pending' ? { action: 'pending', session, prompt }
          : { action: 'respond', session, promptId: input.promptId }
      }
    }
    if (input.action === 'overview') {
      const [{ models, defaultModelId }, { presets }] = await Promise.all([mobileModels(ctx, api), mobilePresets(ctx)])
      const workspaces = scope.workspaces()
      if (workspaces.length > 200 || models.length > 200 || presets.length > 100) throw new MobileFailure('too_large')
      return {
        action: 'overview', workspaces: workspaces.map(({ id, name }) => ({ id, name })), models, presets,
        defaultModelId, defaultWorkspaceId: (workspaces.find(w => w.current) ?? workspaces[0])?.id,
      }
    }
    if (input.action === 'sessions') return sessions(scope, input, signal)
    if (input.action === 'history') {
      const header = scope.session(input)
      using view = await ctx.sessionQuery.observeSession(header.id, { signal })
      if (view.header.createdAt !== header.createdAt || view.header.cwd !== header.cwd) throw new MobileFailure('denied')
      const session: MobileHistorySession = summary(scope.session(input), view.projections?.values)
      const { messages, outcome, officialFailure, hasMore } = await history.page(view, input, signal)
      scope.session(input)
      // A model can settle while a cold or long page is being read. Never
      // report an idle terminal state for a cut missing those new events.
      const live = ctx.sessions.get(header.id)
      if (live && live.seq > view.cursor + 1) session.running = true
      if (!session.running) {
        session.outcome = outcome
        if (input.officialFailures && officialFailure) session.officialFailure = officialFailure
      }
      return { action: 'history', session, messages, hasMore }
    }
    if (input.action === 'create') {
      const { workspaceId } = input
      scope.workspace(workspaceId)
      const agentPreset = (await mobilePresets(ctx)).resolve(input.presetId)
      if (!agentPreset) throw new MobileFailure('unavailable')
      if (input.modelId && !(await mobileModels(ctx, api)).resolve(input.modelId)) throw new MobileFailure('unavailable')
      const { workspace } = scope.workspace(workspaceId)
      const created = await ctx.sessionController.create({ workspaceId: workspace.id, agentPreset })
      // The phone must be able to find this target even if model selection or the reply fails.
      scope.awaitingFirstTurn.add(created.sessionId)
      const target = { workspaceId, sessionId: reference('session', created.sessionId) }
      if (input.modelId) await choose(scope, target, input.modelId, signal)
      return { action: 'create', session: await details(scope, target, signal) }
    }
    const { action } = input
    const { id } = input.action === 'archive' ? scope.session(input) : editable(scope, input)
    if (writing.has(id)) throw new MobileFailure('busy')
    writing.add(id)
    try {
      switch (input.action) {
        case 'selectModel':
          await choose(scope, input, input.modelId, signal)
          break
        case 'send': {
          const image = input.image && await mobileImage(input.image)
          const file = input.attachmentId ? await files.attachment(scope, channel, input.workspaceId, input.attachmentId) : undefined
          const text = file ? input.text + '\n\n' + file.excerpt : input.text
          const route = await choose(scope, input, input.modelId, signal, !!image)
          editable(scope, input)
          file?.check()
          const agent = ctx.agents.get(id)
          const current = agent?.model.current()
          if (!agent || occupied(agent) || !current || modelId(current) !== modelId(route)) throw new MobileFailure('busy')
          await ctx.sessionController.prompt({
            sessionId: id, requestId: prompts.requestId(agent), mode: 'queue',
            content: [{ type: 'text', text }, ...(image ? [image] : [])],
          }, signal)
          break
        }
        case 'stop':
          if (ctx.agents.get(id)?.status !== 'running') throw new MobileFailure('unavailable')
          ctx.sessionController.cancel({ sessionId: id })
          break
        case 'rename': {
          // Cold activation can outlive a connection. Resolve it first so an
          // expired caller cannot commit a title after the wait.
          const found = await ctx.sessionController.resolveAgent(id)
          if ('error' in found) throw found.error
          editable(scope, input)
          await ctx.sessionController.rename({ sessionId: id, title: input.title })
          break
        }
        case 'pin':
          if (input.pinned) await registry.pinSession(id)
          else await registry.unpinSession(id)
          break
        case 'archive':
          if (occupied(ctx.agents.get(id))) throw new MobileFailure('busy')
          if (input.archived) await registry.archiveSession(id)
          else await registry.unarchiveSession(id)
          break
        default:
          throw new MobileFailure('unsupported')
      }
      return { action, session: await details(scope, input, signal) }
    } finally {
      writing.delete(id)
    }
  }

  const desktop: DesktopMobile = new DesktopMobile({
    db, relay, developmentHandle: options.developmentHandle, friendsChanged: signals.friendsChanged,
    notify() {
      if (!desktop.state?.connections) signals.clear()
      options.notify()
    },
    unbind() { signals.clear(); files.clear(); access.unbind() },
    bind(owner) {
      access.bind(owner)
      const awaitingFirstTurn = new Set<string>()
      return async (input, signal, channel) => {
        try { return await dispatch({ ...access.scope(owner, signal), awaitingFirstTurn }, input, signal, channel) }
        catch (error) { return failure(error) }
      }
    },
  })
  return desktop
}

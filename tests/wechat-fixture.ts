import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { AssembleContext, PromptContext, PromptSection } from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { commandKind } from '../src/studio/wechat/commands.ts'
import { ownerTurns } from '../src/studio/wechat/access.ts'
import type { WechatSession } from '../src/studio/wechat/login.ts'
import type { WechatKit } from '../src/studio/wechat/kit.ts'
import { installWechatTools } from '../src/studio/wechat/tools.ts'

// A deterministic local queue boundary: no account, transport, scheduler or clock.
const bridge = String.raw`import {appendFileSync} from 'node:fs'
import {join} from 'node:path'
export function createOutbox(dir) {
  const log = event => appendFileSync(join(dir, 'queue'), event + '\n')
  const keys = new Set()
  log('create')
  return {
    async deliver(item, send) {
      log(item.idempotencyKey)
      if (keys.has(item.idempotencyKey)) return 'blocked'
      keys.add(item.idempotencyKey)
      if (item.content === 'defer') return 'deferred'
      if (item.content === 'blocked') return 'blocked'
      const queued = {...item, requestId:'server-request', content:item.content ?? '[media]'}
      if (item.content === 'mismatch') queued.conversationId = 'someone_else'
      try { await send(queued); return 'sent' } catch { return 'unknown' }
    },
    close() { log('closed') },
  }
}
`
export const room = '123@chatroom'
export const target = { conversation_id: room }
export const post = { ...target, text: '测试正文' }
export const message = { ...target, message_id: 'msg-1' }
export const exportMedia = { ...message, export_to_workspace: true }
export const exportMessages = { ...target, export_to_workspace: true }
export const storageKey = 'a'.repeat(64)
export const owner = (text = '测试') => ({
  id: randomUUID(), role: 'user', source: { kind: 'user', rpcId: randomUUID() }, content: [{ type: 'text', text }],
})
export const privateFields = { token: 'PRIVATE', readStateVersion: 'PRIVATE', avatar: 'https://PRIVATE/', path: '/PRIVATE' }

export function setup(t: TestContext, installed = true, register?: (kit: WechatKit) => void) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'wechat-tools-')))
  const root = join(home, 'app')
  const runtime = { root, launchDirectory: join(home, '.launch') }
  const plugin = join(root, 'dist', 'wechat')
  const directory = join(runtime.launchDirectory, 'files')
  const cwd = join(home, 'workspace')
  const native = join(home, 'native')
  const account = join(native, 'wechat', storageKey)
  for (const path of [plugin, directory, cwd, native]) mkdirSync(path, { recursive: true })
  writeFileSync(join(plugin, 'outbox.mjs'), bridge)
  const hooks = new Map<string, (...args: unknown[]) => unknown>()
  const tools = new Map<string, ToolDefinition>()
  const commands: (readonly string[])[] = []
  const asks: unknown[] = []
  const stop = new AbortController()
  const identity = new AbortController()
  const row = { id: 'msg-1', threadId: room, type: 1, body: '你好', senderId: 'wxid_a', ...privateFields }
  const chat = { id: room, displayName: '项目组', kind: 'group', ...privateFields }
  const acceptedText = { state: 'accepted', serverId: 'srv-1' }
  const state = {
    preset: 'standard', peer: false, remote: false, workspace: cwd, owner: identity.signal, turn: 0,
    mode: 'danger-full-access', chat, message: row, send: acceptedText as unknown,
    listed: undefined as unknown[] | undefined,
    memberPage: undefined as Record<string, unknown> | undefined,
    recentPage: undefined as Record<string, unknown> | undefined,
    beforeDispatch: undefined as ((args: readonly string[]) => void) | undefined,
    respond: undefined as ((args: readonly string[]) => unknown) | undefined,
    onCommand: undefined as ((args: readonly string[]) => void) | undefined,
    media: Buffer.from('test-media'), mediaOverrides: {} as Record<string, unknown>,
  }
  const session: WechatSession = {
    directory, storageKey, signal: stop.signal, revision: randomUUID(),
    async run(args, signal, check) {
      signal?.throwIfAborted()
      state.beforeDispatch?.(args)
      check?.(commandKind(args))
      commands.push(args)
      state.onCommand?.(args)
      const response = state.respond?.(args)
      if (response !== undefined) return response
      switch (args.slice(0, 2).join(' ')) {
        case 'messages list': return { items: state.listed ?? [state.message], ...privateFields }
        case 'messages get': return state.message
        case 'messages media': {
          const output = args[args.indexOf('--output') + 1]
          writeFileSync(output, state.media)
          return { state: 'available', output, byteLength: state.media.length, filename: '../../run.sh',
            contentType: 'image/png', ...privateFields, ...state.mediaOverrides }
        }
        case 'messages send':
          return state.send === acceptedText && ['--image', '--file', '--video', '--voice'].includes(args[3])
            ? { state: 'accepted', serverMessageId: 'srv-1', threadId: args[2] } : state.send
        case 'chats get': return state.chat
        case 'chats find': return state.recentPage ?? { items: state.listed ?? [chat], ...privateFields }
        case 'groups members': return state.memberPage ?? { items: state.listed ?? [{}, { id: 'wxid_a', displayName: '成员', ...privateFields }] }
        default: return { items: state.listed ?? [{ id: '--server' }, { displayName: 'PRIVATE' }, chat], ...privateFields }
      }
    },
  }
  let login: WechatSession | undefined = session
  const header = { id: 'session', createdAt: 1, cwd, parentSession: '', isSeeded: false, origin: '', delegationDepth: 0 }
  const inbox = { nextStep: [] as unknown[], nextTurn: [] as unknown[] }
  const agent = {
    id: header.id, status: 'running', inbox, session: { header, inheritedEventCount: 0 },
    ctx: { tools: { register(tool: ToolDefinition) {
      assert.ok(!tools.has(tool.name))
      tools.set(tool.name, tool)
      return () => tools.delete(tool.name)
    } } },
  }
  let section!: PromptSection
  let routes!: PromptContext
  let assembled = ''
  const ctx = {
    on: hooks.set.bind(hooks),
    systemPrompt: {
      getSectionOrder: () => 0, section(value: PromptSection) { section = value },
      getContextOrder: () => 0, context(value: PromptContext) { routes = value },
    },
    agents: { get: () => agent, turnBoundaryOf: () => ({ lastTurn: state.turn }) },
    workingDirectory: { get: () => state.workspace, host: () => state.remote },
    workspaceRegistry: {
      archivedSessionIds: [], resolveBySession: () => ({ getSessionHeaders: () => [header] }),
      environments: { mainDirectory: () => cwd },
    },
    agentPresets: { composedPreset: () => state.preset },
    sandboxPolicy: {
      defaultMode: 'read-only',
      resolve: (request: { session: unknown }) => {
        assert.deepEqual(Object.keys(request), ['session'])
        assert.equal(request.session, agent.session)
        return { mode: state.mode }
      },
    },
    userQuestions: { ask: async (request: unknown) => { asks.push(request); throw new Error('unexpected approval') } },
  } as unknown as Context

  const local = { owner: () => state.owner, isPeer: () => state.peer }
  const sessionOf = t.mock.fn(() => login)
  if (installed) installWechatTools(ctx, { ...local, runtime, home, session: sessionOf }, register && [register])
  else ownerTurns(ctx, local, [])
  const emit = (event: string, ...args: unknown[]) => hooks.get(event)!(...args)
  emit('agent/created', { agent })
  function guide() {
    assert.equal(routes.required, true)
    assert.ok(typeof routes.text === 'function')
    // Request-time context refresh, unlike section assembly, has no toolStep.
    return routes.text({ agent, session: agent.session, modelSelection: {} } as unknown as AssembleContext)
  }
  function prompt(overrides: object = {}) {
    const { text } = section
    assert.ok(typeof text === 'function')
    const toolStep = { agent, declares: (tool: ToolDefinition) => tools.get(tool.name) === tool }
    return text({ agent, session: agent.session, modelSelection: {}, toolStep, ...overrides } as unknown as AssembleContext)
  }
  function insert(message: unknown, target: keyof typeof inbox = 'nextTurn') {
    inbox[target].push(message)
    emit('agent/inbox/inserted', { agent, message })
  }
  async function claimNext() {
    const turn = ++state.turn
    const abort = new AbortController()
    agent.status = 'running'
    const messages = [...inbox.nextStep.splice(0), ...inbox.nextTurn.splice(0, 1)]
    for (const message of messages) emit('agent/inbox/claimed', { agent, message, turn })
    assembled = prompt({ signal: abort.signal })
    await emit('agent/pre-step', { agent, messages, turn, step: 1, signal: abort.signal },
      () => ({ kind: 'enter', messages }))
    return abort
  }
  async function start(message: unknown = owner(), notices: unknown[] = []) {
    emit('session/event', agent.session, { type: 'turn/end', data: { turn: state.turn, reason: { kind: 'completed' } } })
    agent.status = 'idle'
    for (const notice of notices) insert(notice, 'nextStep')
    insert(message)
    return claimNext()
  }
  function call(name: string, args: object, override: object = {}) {
    const definition = tools.get(name)
    assert.ok(definition, name)
    const toolStep = { agent, declares: (tool: ToolDefinition) => tool === definition }
    const exec = { agent, signal: new AbortController().signal, definition, name, callId: randomUUID(), toolStep, ...override }
    return definition.execute(args, exec as unknown as ToolRunContext).then(value => JSON.parse(String(value)))
  }
  t.after(() => {
    stop.abort()
    rmSync(home, { recursive: true, force: true })
    assert.deepEqual(asks, [])
  })
  const sends = () => commands.filter(args => args[1] === 'send')
  const queue = () => readFileSync(join(directory, 'queue'), 'utf8').trim().split('\n')
  return { tools, asks, cwd, home, native, account, directory, commands, state, agent, header, emit, start, call, stop, sends, queue,
    insert, claimNext, prompt, guide, sessionOf, get assembled() { return assembled },
    connected: (value: boolean) => { login = value ? session : undefined },
    replaceWechat: (key = storageKey) => { login = { ...session, storageKey: key, revision: randomUUID() } } }
}

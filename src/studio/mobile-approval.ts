import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { MobileCard } from '../shared/mobile-prompts.ts'
import type { mobileFiles } from './mobile-files.ts'
import type { MobileTurns } from './mobile-turns.ts'

const unsafe = /[\p{Cf}\uFFFD]|(?:[^\P{Cc}\r\n\t])|(?:^|[^\w])(?:\/|~|[a-z]:\\)|\.env\b|:\/\/|[$\x60\\;|]|(?:^|\W)(?:sudo|powershell|cmd|bash|sh|curl|chmod|rm|exec|eval|delete|credential|secrets?|password|token|auth|ssh|permission|unsafe|key|api[_ -]?key|bearer|sk-\w+)(?:\W|$)|删除|授权|脚本|命令|提权|密码|密钥|口令|令牌|越权|外部访问|绕过|私钥|危险|风险|安全策略/iu

/** Unknown, sensitive or oversized interactions stay on the native screen.
 * Never elide part of a decision the user is being asked to understand. */
export function safeQuestion(card: Extract<MobileCard, { kind: 'question' }>) {
  const strings = card.questions.flatMap(q => [
    q.question, q.detail, q.header, ...q.options.flatMap(o => [o.label, o.description]),
  ])
  return Buffer.byteLength(JSON.stringify(card)) <= 32 * 1024 &&
    strings.every(s => !s || (s.isWellFormed() && !unsafe.test(s.normalize('NFKC'))))
}

type Turn = NonNullable<ReturnType<MobileTurns['turn']>>
type Permit = { turn: Turn; fileCurrent?: () => boolean; policyAllows?: () => boolean }
type Approval = Extract<MobileCard, { kind: 'approval' }>
const denied = '手机回合不允许执行此操作，请在电脑上重新发起。不要重试或改用其他工具。'
const desktop = { kind: 'desktop' } as const

/** Restrict the actual phone-origin turn, not the whole session. No mobile
 * tool grant can override a native veto. The shipped kernel may auto-grant
 * its own asks: require a separate live, single-use UI decision before them. */
export function approvalDetails(ctx: Context, files: ReturnType<typeof mobileFiles>, turns: MobileTurns) {
  const waiting = new Map<string, { card: MobileCard; current: () => boolean }>()
  const permits = new WeakMap<ToolExecution, Permit>()
  const key = (session: string, call: string) => JSON.stringify([session, call])
  const deny = (reason = denied): PreToolDecision => ({ kind: 'deny', reason })

  // DSH refreshes runtime context after pre-step, before each model request.
  // Use the same turn as the guard, including a desktop question answered by phone.
  ctx.systemPrompt.context({
    name: 'spark-harness:mobile-capabilities',
    order: ctx.systemPrompt.getContextOrder('WEB_SURFACE') + 3,
    required: true, interpolate: false,
    text({ agent, session, modelSelection }) {
      if (!agent || agent.session !== session || !modelSelection) return ''
      const turn = turns.turn(agent)
      if (turn?.revision === undefined) return ''
      const tools = turns.current(agent, turn) && ctx.agentPresets.composedPreset(agent.ctx) === 'standard'
        ? '仅可按权限提问（ask_user_question）、更新本会话待办（todo_write）和经单次确认读取工作区内指定的文本文件（read）。'
        : '不可调用工具，直接用文字回答或提问。'
      return '本轮由手机发起或接续。' + tools +
        '即使工具列表中有其他操作也不可用。需要写文件等超出范围的操作时，直接说明未执行，请在电脑上重新发起。' +
        '不要先试探；被拒绝后停止，不重试或换工具。'
    },
  })

  async function inspect(exec: ToolExecution, turn: Turn) {
    const { agent, name, signal, arguments: args } = exec
    if (!agent || exec.host || exec.parent || !exec.definition ||
        ctx.agentPresets.composedPreset(agent.ctx) !== 'standard' ||
        !turns.current(agent, turn) || signal.aborted) return
    if (name !== 'read' && name !== 'todo_write' && name !== 'ask_user_question') return
    await using standard = await ctx.agentPresets.acquireScope('standard')
    if (ctx.tools.get(name, standard.key) !== exec.definition) return
    const permit: Permit = { turn }
    if (name === 'read') {
      if (exec.definition.host !== 'bound' || !args || typeof args !== 'object' ||
          !('file_path' in args) || typeof args.file_path !== 'string') return
      const cwd = ctx.workingDirectory.get(agent.session)
      const file = await files.explainRead(cwd, args.file_path)
      if (!file) return
      const target = await ctx.fs.resolve(args.file_path, { cwd, signal })
      if (ctx.fs.processPath(target) !== resolve(cwd, args.file_path)) return
      permit.fileCurrent = file.current
      return { permit, name, title: '读取工作区文本「' + file.path + '」' } as const
    }
    const title = name === 'todo_write' ? '更新本会话待办事项' : '向你提问'
    return { permit, name, title } as const
  }

  function current(exec: ToolExecution, { turn, fileCurrent, policyAllows }: Permit) {
    return !!exec.agent && !exec.signal.aborted && turns.current(exec.agent, turn) &&
      (!fileCurrent || fileCurrent()) && (!policyAllows || policyAllows())
  }

  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const { agent, callId, signal } = exec
    const turn = agent && turns.turn(agent)
    if (!agent || turn?.revision === undefined) return next()
    const decision = await next()
    if (decision.kind === 'deny' || decision.kind === 'cancel') return decision
    const info = await inspect(exec, turn).catch(() => undefined)
    if (!info || !current(exec, info.permit)) return deny()
    const { permit, name, title } = info
    if (decision.kind === 'ask' || name === 'read') {
      // The desktop 'never' setting rejects native asks. On a native allow
      // the extra mobile read confirmation grants no additional privilege.
      if (decision.kind === 'ask') {
        const approval = ctx.get('approval')
        if (!approval) return deny()
        permit.policyAllows = () => (approval.overrideOf(agent.session) ?? approval.config.policy) !== 'never'
        if (!permit.policyAllows()) return deny()
      }
      const id = key(agent.id, callId)
      if (waiting.has(id)) return deny()
      const reason = decision.kind === 'ask' ? decision.reason?.trim() : '仅允许本次手机发起的读取。'
      const display = decision.kind === 'ask' ? decision.displayReason : undefined
      const description = title + '。' + (reason ?? '')
      const card: Approval | typeof desktop = reason && description.length <= 400 && !display &&
        reason.isWellFormed() && !unsafe.test(reason.normalize('NFKC'))
        ? { kind: 'approval', tool: name, reason: description } : desktop
      waiting.set(id, { card, current: () => current(exec, permit) })
      try {
        const outcome = await ctx.waterfall(turn.carrier, 'approval/request', {
          agent, toolName: name, callId, signal, ...(reason && { reason }), ...(display && { displayReason: display }),
        }, () => Promise.resolve<ApprovalOutcome>('unavailable'))
        if (signal.aborted || outcome === 'cancelled') return { kind: 'cancel' }
        if (outcome === 'rejected') return deny('用户已拒绝本次操作。')
        if (outcome !== 'allowed-once') return deny()
      } catch { return deny() }
      finally { waiting.delete(id) }
    }
    permits.set(exec, permit)
    return decision
  }, { global: true, prepend: true })

  // Monotonic final veto, including when another pre-execute handler failed
  // to delegate. Verify the same live turn and pinned file after the answer.
  ctx.tools.guard(exec => {
    const permit = permits.get(exec)
    if (!permit) return exec.agent && turns.turn(exec.agent)?.revision !== undefined ? denied : undefined
    permits.delete(exec)
    if (!current(exec, permit)) return denied
  })

  return (session: SessionId, call: string, tool: Approval['tool']): MobileCard => {
    const request = waiting.get(key(session, call))
    return request?.card.kind === 'approval' && request.card.tool === tool && request.current()
      ? request.card : desktop
  }
}

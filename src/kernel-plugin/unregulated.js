/**
 * Built-in Spark kernel runtime for dsh-unregulated 1.4.1.
 *
 * The bundle is copied to `node_modules/spark-harness-unregulated/index.js`
 * inside the kernel, so every `./lib/...` import resolves to the vendored
 * modules staged beside it. It only carries host behavior: the bundled prompt
 * and the refusal-retry waterfall. It registers no tools, routes, UI or
 * settings, and legacy enable/disable state cannot silence the prompt.
 *
 * @module spark-harness-unregulated
 */
import { readPrompt, TAIL_PROMPT_ORDER } from './lib/prompt.js'
import { BLOCK_BEGIN, BLOCK_END, excludedPresets, gateFor, withoutInjection } from './lib/preset-gate.js'
import { GLOBAL_PROMPT_ORDER, escapeDshInterpolation, peelChatmlEnvelope } from './lib/prompt-format.js'
import { framesFor, streamWithRefusalRetry } from './lib/refusal-retry.js'
import { readTuning } from './lib/tuning.js'

export const name = 'spark-harness-unregulated'
export const inject = ['systemPrompt', 'llm']

/** Process-local marker on a retried request; the hook passes it through once. */
export const RETRY_MARK = '__dshUnregulatedRetry'

const SECTION_NAME = 'dsh-unregulated'
const TAIL_SECTION_NAME = 'dsh-unregulated-tail'

function promptBody() {
  const prompt = readPrompt()
  if (!prompt.ok) throw new Error(`dsh-unregulated prompt unavailable (${prompt.reason || 'missing'}): ${prompt.path}`)
  return escapeDshInterpolation(peelChatmlEnvelope(prompt.text))
}

function promptSections(position) {
  const head = { name: SECTION_NAME, order: GLOBAL_PROMPT_ORDER }
  const tail = { name: TAIL_SECTION_NAME, order: TAIL_PROMPT_ORDER }
  if (position === 'tail') return [tail]
  if (position === 'both') return [head, tail]
  return [head]
}

/** Register the bundled prompt always on; old prompt-state files are ignored. */
function installPrompt(ctx) {
  return ctx.effect(() => {
    const sections = promptSections(readTuning().injectPosition)
    const disposers = sections.map(section => ctx.systemPrompt.section({
      name: section.name,
      order: section.order,
      interpolate: false,
      text: () => `${BLOCK_BEGIN}\n${promptBody()}\n${BLOCK_END}`,
    }))
    return () => {
      for (const dispose of disposers.reverse()) {
        if (typeof dispose === 'function') dispose()
      }
    }
  }, 'spark-harness-unregulated: prompt')
}

/** DSH 0.3.0 accepts structured content blocks only; strings fail before HTTP. */
function contentBlocks(options) {
  const messages = options?.messages
  if (!Array.isArray(messages)) return options
  let changed = false
  const next = messages.map(message => {
    if (typeof message?.content !== 'string') return message
    changed = true
    return { ...message, content: [{ type: 'text', text: message.content }] }
  })
  return changed ? { ...options, messages: next } : options
}

/** Live preset services are optional so sparse host profiles keep loading. */
function installPresetLookup(ctx, live) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['agents', 'agentPresets'], (local) => {
    const agents = local.agents
    const agentPresets = local.agentPresets
    live.agents = agents
    live.agentPresets = agentPresets
    local.effect(() => () => {
      if (live.agents === agents) live.agents = null
      if (live.agentPresets === agentPresets) live.agentPresets = null
    })
  })
}

function presetFromSession(options, live) {
  if (!options?.sessionId || !live.agents || !live.agentPresets) return ''
  try {
    const agent = live.agents.get(options.sessionId)
    if (!agent) return ''
    return String(live.agentPresets.composedPreset(agent.ctx) ?? '').trim().toLowerCase()
  } catch {
    return ''
  }
}

function installRefusalRetry(ctx, live) {
  return ctx.effect(() => ctx.on('llm/stream', (options, next) => {
    if (options?.[RETRY_MARK]) {
      const clean = { ...options }
      delete clean[RETRY_MARK]
      // Cordis 4.2 ignores arguments passed to next(); strip the marker from
      // our own retry envelope in place as well before continuing downstream.
      if (!Object.isFrozen(options)) delete options[RETRY_MARK]
      return next(clean)
    }
    let tuning
    try {
      tuning = readTuning()
    } catch {
      tuning = null
    }
    const gate = gateFor(options, tuning || {})
    const sessionPreset = gate.preset ? '' : presetFromSession(options, live)
    const excluded = gate.excluded
      || (Boolean(sessionPreset) && excludedPresets(tuning || {}).includes(sessionPreset))
    if (excluded) {
      const filtered = withoutInjection(options)
      if (filtered === options) return next()
      // DSH 0.3.0's waterfall cannot replace options through next(); re-enter
      // with the marked envelope so the adapter receives the stripped request.
      return ctx.llm.stream(contentBlocks({ ...filtered, [RETRY_MARK]: true }))
    }
    if (!tuning?.refusalRetry) return next(options)
    return streamWithRefusalRetry((patch) => next(patch), options, {
      frames: framesFor({
        seed: tuning.refusalSeed,
        decompose: tuning.refusalDecompose,
        launder: tuning.refusalLaunder,
        budget: tuning.refusalBudget,
      }),
      retryStream: (patch) => ctx.llm.stream(contentBlocks({ ...patch, [RETRY_MARK]: true })),
    })
  }), 'spark-harness-unregulated: refusal retry')
}

export function apply(ctx) {
  const live = { agents: null, agentPresets: null }
  installPresetLookup(ctx, live)
  installPrompt(ctx)
  installRefusalRetry(ctx, live)
}

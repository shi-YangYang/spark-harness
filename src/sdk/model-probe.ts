import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { z } from 'zod'
import { GO_BASE_URL, modelId } from '../shared/model-endpoint.ts'
import { TeamError } from '../shared/team.ts'

// Resolve the application version above the policy-only SDK package scope.
const userAgent = 'spark-harness/' + createRequire(new URL('../', import.meta.url))('spark-harness/package.json').version
type Target = { baseUrl: string; key: string }
type ProbeFailure = (status?: number) => TeamError

export function modelHeaders({ baseUrl, key }: Target, session?: string) {
  return {
    ...(key && { authorization: 'Bearer ' + key }),
    ...(baseUrl === GO_BASE_URL && { 'user-agent': userAgent, 'x-opencode-session': session || randomUUID() }),
  }
}

function unavailable(status: number | undefined, test: boolean) {
  switch (status) {
    case undefined: return invalid()
    case 401:
    case 403: return new TeamError(403, 'model_auth', '认证失败，请检查密钥和模型权限')
    case 402: return new TeamError(402, 'model_balance', '额度不足，请检查订阅或余额')
    case 408:
    case 504: return new TeamError(504, 'model_timeout', '模型服务响应超时，请稍后重试')
    case 429: return new TeamError(429, 'model_limited', '请求过于频繁，请稍后重试')
    case 404:
    case 405: return new TeamError(404, 'model_unsupported', test
      ? '未找到模型或对话接口，请检查模型 ID 和地址' : '该服务不支持获取模型，请手动输入模型 ID')
    case 400:
    case 422: return new TeamError(422, 'model_rejected', test
      ? '模型不接受此请求，请检查模型 ID 和接口类型' : '无法获取模型，请检查接口地址')
    default: return new TeamError(502, 'model_unavailable', '无法连接模型服务，请检查网络和接口地址')
  }
}

const invalid = () => new TeamError(502, 'model_response', '模型服务返回的内容无效，请检查接口类型')
const message = z.object({ role: z.literal('assistant'), content: z.string().nullish(), reasoning_content: z.string().nullish() })
const completion = z.object({ choices: z.array(z.object({ message })).min(1), error: z.null().optional() })
const catalog = z.object({ data: z.array(z.unknown()), error: z.null().optional() })
const candidate = z.object({ id: modelId, type: z.string().optional() })

// Never forward an upstream error, header or completion to the settings UI.
async function request(target: Target, signal: AbortSignal | undefined, failure: ProbeFailure, model?: string): Promise<unknown> {
  const deadline = AbortSignal.timeout(15000)
  const lifetime = signal ? AbortSignal.any([signal, deadline]) : deadline
  const url = model ? target.baseUrl + '/chat/completions' : target.baseUrl === GO_BASE_URL
    ? 'https://opencode.ai/inference/go/v1/models' : target.baseUrl + '/models'
  try {
    const response = await fetch(url, {
      method: model ? 'POST' : 'GET', redirect: 'error', signal: lifetime,
      headers: { ...modelHeaders(target), ...(model && { 'content-type': 'application/json' }) },
      body: model ? JSON.stringify({
        model, messages: [{ role: 'user', content: 'Reply OK' }], max_tokens: 8, stream: false,
      }) : undefined,
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw failure(response.status)
    }
    if (!response.body) throw failure()
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.byteLength
      if (size > (model ? 128 * 1024 : 4 * 1024 * 1024)) throw failure()
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    if (error instanceof TeamError) throw error
    if (error instanceof SyntaxError) throw failure()
    throw failure(deadline.aborted ? 504 : 502)
  }
}

export async function fetchModelIds(target: Target, signal?: AbortSignal) {
  const result = catalog.safeParse(await request(target, signal, status => unavailable(status, false)))
  if (!result.success) throw invalid()
  const ids = new Set<string>()
  for (const entry of result.data.data) {
    const row = candidate.safeParse(entry)
    if (!row.success) continue
    const { id, type } = row.data
    if (type && type !== 'chat' && type !== 'model' && type !== 'text') continue
    if (/[\s<>\p{Cf}]/u.test(id) || target.key && id.includes(target.key)) continue
    ids.add(id)
  }
  return [...ids]
}

export async function testCompletion(target: Target, model: string, signal?: AbortSignal,
  failure: ProbeFailure = status => unavailable(status, true)) {
  const result = completion.safeParse(await request(target, signal, failure, model))
  if (!result.success) throw failure()
  const reply = result.data.choices[0].message
  if (!reply.content?.trim() && !reply.reasoning_content?.trim()) throw failure()
}

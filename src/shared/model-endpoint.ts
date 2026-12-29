import { z } from 'zod'
import { TeamError } from './team.ts'

export const GO_BASE_URL = 'https://opencode.ai/inference/go/openai/v1'
export const GO_DEFAULT_MODEL = 'deepseek-v4.1-flash'
export const OFFICIAL_PROVIDER = 'spark-official'
export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com'

export const modelId = z.string().trim().min(1).max(256).refine(id => id.isWellFormed() && !/\p{Cc}/u.test(id))

export function normalizeModelEndpoint(value: string) {
  const url = URL.parse(value)
  if (!url || url.username || url.password || /[?#]/.test(url.href) ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' &&
        ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw new TeamError(400, 'invalid_model_url', '远程模型请使用 HTTPS，地址不能包含凭据、查询参数或片段')
  }
  return url.href.replace(/\/+$/, '')
}

import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm-pi-ai'
import { GO_BASE_URL, normalizeModelEndpoint } from '../shared/model-endpoint.ts'

export type ModelHeaderOptions = { goGateway?: string; manualGoGateway?: string; officialGateway?: string }

/** Shared by the Web host and standalone SDK. Session IDs supplied by callers can include private labels. */
export function apply(ctx: Context, { goGateway, manualGoGateway, officialGateway }: ModelHeaderOptions) {
  ctx.on('llm-pi-ai/request-headers', ({ baseURL, sessionId }, headers, next) => {
    const base = normalizeModelEndpoint(baseURL)
    if (sessionId && (base === goGateway || base === manualGoGateway || base === officialGateway || base === GO_BASE_URL)) {
      headers.set('x-opencode-session', createHash('sha256').update(String(sessionId)).digest('base64url'))
    }
    return next()
  })
}

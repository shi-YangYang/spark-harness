import { z } from 'zod'
import { displayNameSchema } from '../shared/team.ts'
import type { DingTalkIdentity } from './accounts.ts'
import type { LoginSettings } from './login.ts'

type Application = ReturnType<LoginSettings['current']>
const tokenResponse = z.object({
  accessToken: z.string().regex(/^[!-~]{1,4096}$/), corpId: z.string().min(1),
})
const userResponse = z.object({
  unionId: z.string().regex(/^[!-~]{1,256}$/), nick: z.string().optional(),
})

export function authorizationUrl({ clientId, corpId, callbackUrl }: Application, state: string) {
  const params = new URLSearchParams({
    client_id: clientId, redirect_uri: callbackUrl, response_type: 'code', scope: 'openid corpid',
    prompt: 'consent', corpId, state,
  })
  return 'https://login.dingtalk.com/oauth2/auth?' + params.toString().replaceAll('+', '%20')
}

async function request(path: string, init: RequestInit): Promise<unknown> {
  const response = await fetch('https://api.dingtalk.com/v1.0/' + path, {
    ...init, credentials: 'omit', redirect: 'error', cache: 'no-store',
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('钉钉授权失败')
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 65536) throw new Error('钉钉响应过大')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

// Only the authenticated token response can prove the enterprise. Do not use
// a browser parameter, nickname, email or phone number to locate an account.
export async function verifyIdentity(app: Application, code: string, signal: AbortSignal): Promise<DingTalkIdentity> {
  const token = tokenResponse.parse(await request('oauth2/userAccessToken', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: app.clientId, clientSecret: app.clientSecret, code, grantType: 'authorization_code' }),
  }))
  if (token.corpId !== app.corpId) throw new Error('钉钉企业不匹配')
  signal.throwIfAborted()
  const user = userResponse.parse(await request('contact/users/me', {
    method: 'GET', signal, headers: { 'x-acs-dingtalk-access-token': token.accessToken },
  }))
  const name = displayNameSchema.safeParse(user.nick)
  return {
    corpId: token.corpId, unionId: user.unionId,
    displayName: name.success && name.data.isWellFormed() ? name.data : '钉钉成员',
  }
}

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import type { Account } from '../src/relay/accounts.ts'
import { fetchRelay } from '../src/shared/relay-http.ts'
import { type Credentials, relayApiRoot, TeamClient, TeamError, type User } from '../src/shared/team.ts'

export const adminPassword = randomBytes(32).toString('hex')

export function adminAuthorization(password: string) {
  return 'Basic ' + Buffer.from('admin:' + password, 'utf8').toString('base64')
}

/** Tests exercise the administrator and member APIs separately, just like a real team. */
export async function createAccount(relay: string, input: Credentials & User, password = adminPassword) {
  const response = await fetchRelay(relayApiRoot(relay) + '/admin/accounts', {
    method: 'POST', signal: AbortSignal.timeout(15_000), body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json', Authorization: adminAuthorization(password) },
  })
  const data = await response.json()
  if (!response.ok) throw new TeamError(response.status, data.code, data.message)
  assert.equal(response.status, 201)
  assert.equal(data.handle, input.handle)
  assert.equal('token' in data, false)
  return data as Account
}

/** Match the Android app's password login without changing the desktop SDK. */
export async function loginPhone(relay: string, { handle, password }: Credentials) {
  const response = await fetchRelay(relayApiRoot(relay) + '/login', {
    method: 'POST', signal: AbortSignal.timeout(15_000), body: JSON.stringify({ handle, password }),
    headers: { 'Content-Type': 'application/json', 'X-Spark-Platform': 'Android' },
  })
  const data = await response.json()
  if (!response.ok) throw new TeamError(response.status, data.code, data.message)
  return data as Awaited<ReturnType<TeamClient['login']>>
}

export async function provision(relay: string, input: Credentials & User, password = adminPassword) {
  await createAccount(relay, input, password)
  return new TeamClient(relay).login({ handle: input.handle, password: input.password })
}

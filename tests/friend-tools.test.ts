import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import * as friendTools from '../src/studio/friend-tools.ts'

test('friend preset filters Agent-local inclusions and respects stricter native restrictions', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  ctx.provide('systemPrompt', { tools() { return () => {} } } as unknown as Context['systemPrompt'])
  ctx.provide('sparkFriends', {} as Context['sparkFriends'])
  await ctx.plugin(ToolsService)
  ctx.tools.setRoot(new NativeToolRegistry())
  const preset = {}
  await createScope(ctx, preset).ctx.plugin(friendTools)
  const agent = {}
  // Model the provider's per-Agent inclusion even on hosts without computer use.
  const extra = new NativeToolRegistry()
  extra.register(defineTool({
    name: 'extra_tool', host: 'independent', description: 'Test-only tool', parameters: {},
    output: { schema: { type: 'string' }, render: () => [] },
    execute() { throw new Error('Lookup must not invoke a tool') },
  }))
  const local = createScope(ctx, agent, { parent: preset })
  await local.ctx.inject(['tools'], scoped => { scoped.tools.include(extra) })
  const names = () => ctx.tools.getAll(agent).map(tool => tool.name).sort()
  assert.deepEqual(names(), ['ask_friend_agent', 'get_friend_reply', 'list_friends'])
  assert.equal(ctx.tools.get('extra_tool', agent), undefined)
  assert.ok(ctx.tools.get('list_friends', agent))
  await local.ctx.inject(['tools'], scoped => { scoped.tools.restrict({ allow: [] }) })
  assert.deepEqual(names(), [])
  assert.equal(ctx.tools.get('list_friends', agent), undefined)
})

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export type ModelCall = {
  model: string
  stream: boolean
  messages: { role: string; content: unknown }[]
  tools?: { function: { name: string } }[]
}

export type Answer = string | { tool: string; args: Record<string, unknown> }

export function assertProgramRule(messages: ModelCall['messages']) {
  const title = 'Spark Harness 程序文件保护'
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n')
  assert.equal(system.split(title).length - 1, 1)
  assert.ok(!JSON.stringify(messages.filter(m => m.role !== 'system')).includes(title))
}

/** A deterministic OpenAI-compatible HTTP peer. The actual SDK and its subprocess are not mocked. */
export async function startProvider(reply: (call: ModelCall) => Answer | Promise<Answer> = () => '收到，来自本机助手。') {
  const calls: ModelCall[] = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end()
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const call = JSON.parse(Buffer.concat(chunks).toString()) as ModelCall
    calls.push(call)
    const answer = await reply(call)
    const id = 'chatcmpl-' + calls.length
    const base = { id, created: Math.floor(Date.now() / 1000), model: call.model }
    const usage = { prompt_tokens: 23, completion_tokens: 7, total_tokens: 30, prompt_tokens_details: { cached_tokens: 3 } }
    const delta = typeof answer === 'string'
      ? { content: answer }
      : { tool_calls: [{ index: 0, id: 'call-' + id, type: 'function',
          function: { name: answer.tool, arguments: JSON.stringify(answer.args) } }] }
    const reason = typeof answer === 'string' ? 'stop' : 'tool_calls'
    if (call.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      const send = (data: object) => res.write('data: ' + JSON.stringify({
        ...base, object: 'chat.completion.chunk', ...data,
      }) + '\n\n')
      for (const part of [{ role: 'assistant' }, delta]) {
        send({ choices: [{ index: 0, delta: part, finish_reason: null }] })
      }
      send({ choices: [{ index: 0, delta: {}, finish_reason: reason }] })
      send({ choices: [], usage })
      res.end('data: [DONE]\n\n')
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ...base, object: 'chat.completion', usage,
        choices: [{ index: 0, message: { role: 'assistant', ...delta }, finish_reason: reason }] }))
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.on('error', reject).listen(0, '127.0.0.1', resolve)
  })
  return {
    baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1',
    calls,
    close: () => { server.close(); server.closeAllConnections() },
  }
}

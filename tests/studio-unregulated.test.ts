import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { launchStyle, personalStyleVariable, personalTemplate } from '../src/studio/unregulated.ts'

const context = {
  session: { header: { cwd: '/work/{{model}}' } },
  modelSelection: { provider: 'spark-model', model: 'local-test' },
}
const brand = '你是 spark-harness 个人助手。'

function render(style: ReturnType<typeof launchStyle>, input: Parameters<typeof style>[0]) {
  return renderPrompt({
    sections: [{ name: 'spark-harness:persona', text: personalTemplate(), order: 1 }],
    variables: { [personalStyleVariable]: style(input) },
    contexts: [], tools: [], systemUpdates: () => [],
  })
}

test('only the explicit launch prompt is expanded at assembly and never in registry previews', () => {
  assert.equal(render(launchStyle(''), context), brand)
  const style = launchStyle('工作区 {{cwd}}\n模型 {{provider}} / {{model}}\n示例 {{unknown}}')
  assert.equal(style({}), '')
  assert.equal(render(style, {}), brand)
  assert.equal(render(style, context), brand + '\n工作区 /work/{{model}}\n模型 spark-model / local-test\n示例 { {unknown}}')
})

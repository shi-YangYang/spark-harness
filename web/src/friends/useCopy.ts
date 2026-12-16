import { useEffect, useState } from 'react'
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'

export function useCopy(text: string) {
  const [result, setResult] = useState<'copying' | 'copied' | 'failed'>()
  const copied = result === 'copied'
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setResult(undefined), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  async function copy() {
    if (result === 'copying' || copied) return
    setResult('copying')
    setResult(await writeClipboard(text) ? 'copied' : 'failed')
  }

  return { copy, copied, copying: result === 'copying', failed: result === 'failed', reset: () => setResult(undefined) }
}

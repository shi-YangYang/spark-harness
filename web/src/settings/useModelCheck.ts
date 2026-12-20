import { useEffect, useRef, useState } from 'react'
import type { ModelCheck } from '../../../src/shared/studio.ts'
import { api, ApiError, describe } from '../team.ts'

type Notice = { error?: boolean; text: string; tested?: string }

export function modelConflict(error: unknown) {
  if (!(error instanceof ApiError)) return
  if (error.code === 'api_changed') return '模型设置已在其他窗口更改。'
  if (error.code === 'api_selection_failed') return describe(error)
}

/** Scope a result to the live draft. Changing the model keeps the catalog;
 * changing the endpoint or credential invalidates both, including in-flight reads. */
export function useModelCheck(conflict: (message: string) => void) {
  const request = useRef<AbortController | undefined>(undefined)
  const [pending, setPending] = useState<ModelCheck['action']>()
  const [notice, setNotice] = useState<Notice>()
  const [models, setModels] = useState<string[]>()

  useEffect(() => () => request.current?.abort(), [])
  function reset(keepModels = false) {
    request.current?.abort()
    request.current = undefined
    setPending(undefined)
    setNotice(undefined)
    if (!keepModels) setModels(undefined)
  }
  async function check(input: ModelCheck) {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setPending(input.action)
    setNotice(undefined)
    try {
      const result = await api('checkModel', input, AbortSignal.any([controller.signal, AbortSignal.timeout(18000)]))
      if (controller.signal.aborted) return
      if ('models' in result) {
        setModels(result.models)
        if (result.models.length) {
          setNotice({ text: '已获取 ' + result.models.length + ' 个模型' })
          return result.models
        } else {
          setNotice({ error: true, text: '未获取到可用模型，请检查权限或手动输入模型 ID' })
        }
      } else if (input.action === 'test' && result.ok) {
        setNotice({ text: '连接成功 · ' + input.model, tested: input.model })
      } else {
        setNotice({ error: true, text: '未收到有效的测试结果' })
      }
    } catch (error) {
      if (controller.signal.aborted) return
      const changed = modelConflict(error)
      if (changed) return conflict(changed)
      if (input.action === 'list') setModels([])
      setNotice({
        error: true, text: error instanceof DOMException && error.name === 'TimeoutError'
          ? '模型服务响应超时，请稍后重试' : describe(error),
      })
    } finally {
      if (!controller.signal.aborted) {
        request.current = undefined
        setPending(undefined)
      }
    }
  }
  return { models, notice, pending, check, reset }
}

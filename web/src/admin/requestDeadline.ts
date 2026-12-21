// Keep cancellation active through the response body, even in WebViews
// without the static AbortSignal helpers. Dispose in the caller's finally.
export function requestDeadline(ms: number, owner: AbortSignal, cancel?: AbortSignal) {
  const sources = cancel ? [owner, cancel] : [owner]
  const controller = new AbortController()
  let timedOut = false
  const timer = window.setTimeout(() => {
    timedOut = true
    abort()
  }, ms)

  function dispose() {
    window.clearTimeout(timer)
    for (const source of sources) source.removeEventListener('abort', abort)
  }

  function abort() {
    dispose()
    controller.abort()
  }

  if (sources.some(source => source.aborted)) abort()
  else for (const source of sources) source.addEventListener('abort', abort, { once: true })

  return { signal: controller.signal, get timedOut() { return timedOut }, dispose }
}

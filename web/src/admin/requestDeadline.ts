// Keep cancellation active through the response body, even in WebViews
// without static AbortSignal helpers. An upload uses a separate idle timer
// per part, never a single deadline for the whole file.
export function requestDeadline(ms: number | undefined, owner: AbortSignal, cancel?: AbortSignal) {
  const sources = cancel ? [owner, cancel] : [owner]
  const controller = new AbortController()
  let timer: number | undefined

  function refresh() {
    if (!ms || controller.signal.aborted) return
    window.clearTimeout(timer)
    timer = window.setTimeout(abort, ms)
  }

  function dispose() {
    window.clearTimeout(timer)
    for (const source of sources) source.removeEventListener('abort', abort)
  }

  function abort() {
    dispose()
    controller.abort()
  }

  if (sources.some(source => source.aborted)) abort()
  else {
    for (const source of sources) source.addEventListener('abort', abort, { once: true })
    refresh()
  }

  return { signal: controller.signal, refresh, dispose }
}

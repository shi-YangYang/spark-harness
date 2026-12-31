// The desktop session gate publishes locks and application update changes.
const stream = new EventSource('/entry/live')

function lock() {
  stream.close()
  window.stop()
  document.documentElement.replaceChildren()
  try { sessionStorage.clear() } finally { location.replace('/') }
}

stream.onmessage = ({ data }) => {
  if (data === 'locked') lock()
  if (data === 'update') window.dispatchEvent(new Event('spark:update'))
}
stream.onerror = lock
window.addEventListener('pagehide', () => stream.close())
window.addEventListener('pageshow', event => { if (event.persisted) lock() })

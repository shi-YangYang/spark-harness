// Installed by the base application, not by an optional workbench update.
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
